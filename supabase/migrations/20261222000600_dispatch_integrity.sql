create function public.app_guard_dispatch(p_row jsonb,p_resources uuid[]) returns void
language plpgsql set search_path=public,pg_catalog as $$
declare rid uuid:=(p_row->>'id')::uuid; previous public.app_records; slots uuid[]; selected_actor uuid:=(p_row->>'assignee_id')::uuid;
begin
  select * into previous from public.app_records where id=rid for update;
  if p_row->>'kind'='technician' then
    if previous.id is not null and (p_row->>'status'<>'active' or previous.assignee_id is distinct from selected_actor
      or previous.location_id is distinct from (p_row->>'location_id')::uuid)
      and exists(select 1 from public.app_records where kind='job' and status in ('scheduled','in_progress')
        and (data->'technicians' ? rid::text or id in (select record_id from public.app_allocations where resource_id=rid))) then
      raise exception 'SCHEDULE: Move the active visits before changing this technician slot.';
    end if;
    return;
  end if;
  if previous.id is not null and (previous.assignee_id is distinct from selected_actor
    or previous.location_id is distinct from (p_row->>'location_id')::uuid or p_row->>'status' not in ('scheduled','in_progress'))
    and exists(select 1 from public.app_job_time where job_id=rid and ended_at is null) then
    raise exception 'SCHEDULE: Stop the running timer before reassigning or closing this job.';
  end if;
  if p_row->>'status' not in ('scheduled','in_progress') then return; end if;
  select coalesce(array_agg(distinct value::uuid order by value::uuid),'{}') into slots
    from jsonb_array_elements_text(case when jsonb_typeof(p_row->'data'->'technicians')='array'
      then p_row->'data'->'technicians' else '[]'::jsonb end);
  if cardinality(slots)=0 or not (slots @> p_resources and p_resources @> slots) then
    raise exception 'SCHEDULE: Choose capacity-tracked technician slots to schedule this job.';
  end if;
  -- Use the same old/new resource locking order as the capacity transaction.
  perform id from public.app_records where id=any(slots) or id in(select resource_id from public.app_allocations where record_id=rid)
    order by id for update;
  if (select count(*) from public.app_records where id=any(slots) and kind='technician' and status='active'
    and (location_id is null or location_id=(p_row->>'location_id')::uuid))<>cardinality(slots) then
    raise exception 'SCHEDULE: Choose active technician slots at this location.';
  end if;
  if selected_actor is null and exists(select 1 from public.app_records where id=any(slots) and assignee_id is not null)
    or selected_actor is not null and not exists(select 1 from public.app_records slot join public.app_profiles person on person.id=slot.assignee_id
      where slot.id=any(slots) and slot.assignee_id=selected_actor and person.active and person.role in ('owner','manager','staff','technician')
      and (person.location_id is null or person.location_id=(p_row->>'location_id')::uuid)) then
    raise exception 'SCHEDULE: Choose an assigned account linked to the selected technician slots.';
  end if;
end
$$;
revoke all on function public.app_guard_dispatch(jsonb,uuid[]) from public,anon,authenticated;
grant execute on function public.app_guard_dispatch(jsonb,uuid[]) to service_role;

alter table public.app_messages add column workflow_guard jsonb;

create or replace function public.app_save_record(p_actor uuid,p_row jsonb,p_resources uuid[] default '{}',
  p_quantity integer default 1,p_credit uuid default null,p_event jsonb default '{}')
returns public.app_records language plpgsql set search_path=public,pg_catalog as $$
declare previous public.app_records; rid uuid:=(p_row->>'id')::uuid;
begin
  if p_event ? 'portal_hash' then perform public.app_guard_portal(p_event->>'portal_hash',rid); end if;
  if p_row->>'kind' in ('job','technician') then perform public.app_guard_dispatch(p_row,p_resources); end if;
  if p_row->>'kind'='invoice' then
    select * into previous from public.app_records where id=rid for update;
    if p_row->>'status'='paid' and coalesce((p_row->>'amount_cents')::integer,0)>public.app_invoice_total(rid) then
      raise exception 'PAYMENT: Collect the remaining balance before marking an invoice paid.';
    end if;
    if p_row->>'status' in ('void','archived') and p_row->>'status' is distinct from previous.status
      and exists(select 1 from public.app_payments where record_id=rid and status in ('open','issue')) then
      raise exception 'PAYMENT: Reconcile the active checkout before closing this invoice.';
    end if;
  end if;
  return public.app_save_record_base(p_actor,p_row,p_resources,p_quantity,p_credit,p_event-'portal_hash');
end
$$;


create or replace function public.app_enqueue_customer_message(p_message jsonb,p_portal_hash text)
returns boolean language plpgsql set search_path=public,pg_catalog as $$
declare m public.app_messages:=jsonb_populate_record(null::public.app_messages,p_message);
begin
  if not public.app_recipient_current(m.record_id,m.recipient_customer_id,m.record_generation,m.contact_generation) then
    raise exception 'STALE: The linked customer changed. Refresh and queue the message again.';
  end if;
  insert into public.app_messages(record_id,channel,recipient,subject,body,due_at,dedup_key,document_snapshot,
    document_token_hash,document_expires_at,document_cc,recipient_customer_id,record_generation,contact_generation,portal_expires_at,portal_token_hash,request_digest,workflow_guard)
  values(m.record_id,m.channel,m.recipient,m.subject,m.body,m.due_at,m.dedup_key,m.document_snapshot,
    m.document_token_hash,m.document_expires_at,m.document_cc,m.recipient_customer_id,m.record_generation,m.contact_generation,m.portal_expires_at,p_portal_hash,m.request_digest,m.workflow_guard)
  on conflict(dedup_key) do nothing;
  if not found then
    if not exists(select 1 from public.app_messages where dedup_key=m.dedup_key and record_id=m.record_id
      and request_digest is not distinct from m.request_digest) then
      raise exception 'STALE: This message attempt already exists with different details.';
    end if;
    return false;
  end if;
  if p_portal_hash is not null then
    insert into public.app_portal_links(token_hash,record_id,expires_at,recipient_customer_id,record_generation,contact_generation)
      values(p_portal_hash,m.record_id,m.portal_expires_at,m.recipient_customer_id,m.record_generation,m.contact_generation);
  end if;
  return true;
end
$$;

create function public.app_message_guard_current(item public.app_records,guard jsonb) returns boolean
language plpgsql stable set search_path=public,pg_catalog as $$
declare entry record;
begin
  if guard is null then return true; end if;
  for entry in select key,value from jsonb_each(guard) loop
    if entry.key='collect_invoice' then
      if item.kind<>'invoice' or item.status not in ('open','overdue') or item.amount_cents<=public.app_invoice_total(item.id)
        or item.data->>'payment_status'='needs_review' then return false; end if;
    elsif entry.key='starts_at' then
      if item.starts_at is distinct from (entry.value#>>'{}')::timestamptz then return false; end if;
    elsif entry.key='ends_at' then
      if item.ends_at is distinct from (entry.value#>>'{}')::timestamptz then return false; end if;
    elsif entry.key='status' then
      if to_jsonb(item.status) is distinct from entry.value then return false; end if;
    elsif coalesce(item.data->entry.key,'null'::jsonb) is distinct from entry.value then return false;
    end if;
  end loop;
  return true;
end
$$;

create function public.app_reserve_message(p_id uuid,p_attempt integer,p_mode text) returns text
language plpgsql set search_path=public,pg_catalog as $$
declare job public.app_messages; item public.app_records; contact public.app_records;
begin
  select * into job from public.app_messages where id=p_id;
  if job.id is null then return 'lost'; end if;
  if job.channel='sms' then perform pg_advisory_xact_lock(hashtextextended(job.recipient,83)); end if;
  if not public.app_recipient_current(job.record_id,job.recipient_customer_id,job.record_generation,job.contact_generation) then
    return 'suppressed';
  end if;
  select * into job from public.app_messages where id=p_id and status='sending' and attempts=p_attempt for update;
  if job.id is null then return 'lost'; end if;
  select * into item from public.app_records where id=job.record_id;
  select * into contact from public.app_records where id=job.recipient_customer_id;
  if not public.app_message_guard_current(item,job.workflow_guard) or job.portal_expires_at<=clock_timestamp()
    or job.portal_token_hash is not null and not exists(select 1 from public.app_portal_links
      where token_hash=job.portal_token_hash and record_id=job.record_id and expires_at>clock_timestamp())
    or job.channel='email' and job.recipient is distinct from contact.data->>'email'
    or job.channel='sms' and (job.recipient<>public.app_consent_phone(contact.data->>'phone')
      or not public.app_sms_consent_current(job.record_id,contact.id)
      or exists(select 1 from public.app_sms_opt_out where phone=job.recipient and active)) then
    return 'suppressed';
  end if;
  if p_mode<>'live' then return 'ready'; end if;
  if job.channel='email' then
    if job.submitted_at<=now()-interval '23 hours' then return 'held'; end if;
    update public.app_messages set submitted_at=coalesce(submitted_at,now()) where id=job.id;
  else
    update public.app_messages set status='unconfirmed',leased_at=null,submitted_at=now(),
      last_error='Provider delivery has not been confirmed.' where id=job.id;
  end if;
  return 'ready';
end
$$;

create function public.app_revoke_message_links(p_actor uuid,p_record uuid,p_message uuid) returns void
language plpgsql set search_path=public,pg_catalog as $$
declare job public.app_messages; hash text; legacy_token text;
begin
  if not exists(select 1 from public.app_profiles where id=p_actor and active and role in ('owner','manager')) then
    raise exception 'ACCESS: This action requires a manager.';
  end if;
  perform id from public.app_records where id=p_record for update;
  select * into job from public.app_messages where id=p_message and record_id=p_record for update;
  if job.id is null then raise exception 'NOT_FOUND: Message unavailable.'; end if;
  hash:=job.portal_token_hash;
  if hash is null then
    legacy_token:=substring(job.body from '/portal/([A-Za-z0-9_-]{43})');
    if legacy_token is not null then hash:=encode(sha256(convert_to(legacy_token,'UTF8')),'hex'); end if;
  end if;
  update public.app_portal_links set expires_at=least(expires_at,now()) where token_hash=hash and record_id=p_record;
  update public.app_messages set document_expires_at=least(document_expires_at,now()),portal_expires_at=least(portal_expires_at,now()),
    status=case when status in ('queued','retry') or status='sending' and submitted_at is null then 'suppressed' else status end
    where id=job.id;
  insert into public.app_events(record_id,actor_id,type,detail) values(p_record,p_actor,'customer_links_revoked',jsonb_build_object('message',job.id));
end
$$;
revoke all on function public.app_message_guard_current(public.app_records,jsonb),public.app_reserve_message(uuid,integer,text),
  public.app_revoke_message_links(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.app_message_guard_current(public.app_records,jsonb),public.app_reserve_message(uuid,integer,text),
  public.app_revoke_message_links(uuid,uuid,uuid) to service_role;
