-- Capabilities refer to the authorization at issuance, independently of routine record edits.
alter table public.app_records add column access_generation uuid not null default gen_random_uuid();
alter table public.app_portal_links
  add column recipient_customer_id uuid,
  add column record_generation uuid,
  add column contact_generation uuid;
alter table public.app_messages
  add column recipient_customer_id uuid,
  add column record_generation uuid,
  add column contact_generation uuid,
  add column portal_expires_at timestamptz;

-- The original recipient of an older live link cannot be established safely.
update public.app_portal_links set expires_at=least(expires_at,now());
update public.app_messages set status='suppressed',leased_at=null,
  last_error='Recipient authorization unavailable. Review and queue a new message.'
  where status in ('queued','retry','sending');

create function public.app_rotate_access_generation() returns trigger
language plpgsql set search_path=public,pg_catalog as $$
begin
  if old.customer_id is distinct from new.customer_id or old.location_id is distinct from new.location_id
    or old.kind='customer' and (old.data->>'email' is distinct from new.data->>'email'
      or old.data->>'phone' is distinct from new.data->>'phone'
      or old.title is distinct from new.title or old.status is distinct from new.status) then
    new.access_generation:=gen_random_uuid();
  end if;
  return new;
end
$$;
create trigger app_rotate_access_generation before update on public.app_records
  for each row execute function public.app_rotate_access_generation();

create function public.app_recipient_current(p_record uuid,p_customer uuid,p_generation uuid,p_contact_generation uuid)
returns boolean language plpgsql set search_path=public,pg_catalog as $$
begin
  perform r.id from public.app_records r join public.app_records c on c.id=r.customer_id
    where r.id=p_record and c.id=p_customer and c.kind='customer' and c.status='active'
      and r.access_generation=p_generation and c.access_generation=p_contact_generation
    for share of r,c;
  return found;
end
$$;

create function public.app_bind_portal_link() returns trigger
language plpgsql set search_path=public,pg_catalog as $$
begin
  -- Public intake creates the record and link in the same transaction.
  if new.record_generation is null then
    select r.customer_id,r.access_generation,c.access_generation
      into new.recipient_customer_id,new.record_generation,new.contact_generation
      from public.app_records r join public.app_records c on c.id=r.customer_id where r.id=new.record_id;
  end if;
  if not public.app_recipient_current(new.record_id,new.recipient_customer_id,new.record_generation,new.contact_generation) then
    raise exception 'STALE: The linked customer changed. Refresh and create a new link.';
  end if;
  return new;
end
$$;
create trigger app_bind_portal_link before insert on public.app_portal_links
  for each row execute function public.app_bind_portal_link();

create function public.app_portal_record(p_hash text) returns setof public.app_records
language plpgsql set search_path=public,pg_catalog as $$
declare link public.app_portal_links;
begin
  select * into link from public.app_portal_links where token_hash=p_hash and expires_at>now();
  if link.record_id is not null and public.app_recipient_current(link.record_id,link.recipient_customer_id,
    link.record_generation,link.contact_generation) then
    return query select * from public.app_records where id=link.record_id;
  end if;
end
$$;

-- A guest mutation rechecks the capability inside the record transaction.
create function public.app_guard_portal(p_hash text,p_record uuid) returns void
language plpgsql set search_path=public,pg_catalog as $$
begin
  perform id from public.app_records where id=p_record for update;
  if not exists(select 1 from public.app_portal_record(p_hash) where id=p_record) then
    raise exception 'NOT_FOUND: This link is missing or expired.';
  end if;
end
$$;

alter function public.app_save_record(uuid,jsonb,uuid[],integer,uuid,jsonb) rename to app_save_record_base;
create function public.app_save_record(p_actor uuid,p_row jsonb,p_resources uuid[] default '{}',
  p_quantity integer default 1,p_credit uuid default null,p_event jsonb default '{}')
returns public.app_records language plpgsql set search_path=public,pg_catalog as $$
begin
  if p_event ? 'portal_hash' then
    perform public.app_guard_portal(p_event->>'portal_hash',(p_row->>'id')::uuid);
  end if;
  return public.app_save_record_base(p_actor,p_row,p_resources,p_quantity,p_credit,p_event-'portal_hash');
end
$$;

create function public.app_guest_message(p_hash text,p_record uuid,p_text text) returns void
language plpgsql set search_path=public,pg_catalog as $$
begin
  perform public.app_guard_portal(p_hash,p_record);
  insert into public.app_events(record_id,type,detail) values(p_record,'guest_message',jsonb_build_object('message',p_text));
end
$$;

alter function public.app_begin_payment(uuid,integer,text,integer,text,text) rename to app_begin_payment_base;
create function public.app_begin_payment(p_record uuid,p_version integer,p_purpose text,p_amount integer,
  p_period text,p_target text,p_portal_hash text default null)
returns public.app_payments language plpgsql set search_path=public,pg_catalog as $$
begin
  if p_portal_hash is not null then perform public.app_guard_portal(p_portal_hash,p_record); end if;
  return public.app_begin_payment_base(p_record,p_version,p_purpose,p_amount,p_period,p_target);
end
$$;

create function public.app_enqueue_customer_message(p_message jsonb,p_portal_hash text)
returns boolean language plpgsql set search_path=public,pg_catalog as $$
declare m public.app_messages:=jsonb_populate_record(null::public.app_messages,p_message);
begin
  if not public.app_recipient_current(m.record_id,m.recipient_customer_id,m.record_generation,m.contact_generation) then
    raise exception 'STALE: The linked customer changed. Refresh and queue the message again.';
  end if;
  insert into public.app_messages(record_id,channel,recipient,subject,body,due_at,dedup_key,document_snapshot,
    document_token_hash,document_expires_at,document_cc,recipient_customer_id,record_generation,contact_generation,portal_expires_at)
  values(m.record_id,m.channel,m.recipient,m.subject,m.body,m.due_at,m.dedup_key,m.document_snapshot,
    m.document_token_hash,m.document_expires_at,m.document_cc,m.recipient_customer_id,m.record_generation,m.contact_generation,m.portal_expires_at)
  on conflict(dedup_key) do nothing;
  if not found then return false; end if;
  if p_portal_hash is not null then
    insert into public.app_portal_links(token_hash,record_id,expires_at,recipient_customer_id,record_generation,contact_generation)
      values(p_portal_hash,m.record_id,m.portal_expires_at,m.recipient_customer_id,m.record_generation,m.contact_generation);
  end if;
  return true;
end
$$;

revoke all on function public.app_recipient_current(uuid,uuid,uuid,uuid),public.app_portal_record(text),
  public.app_guard_portal(text,uuid), public.app_guest_message(text,uuid,text),
  public.app_save_record(uuid,jsonb,uuid[],integer,uuid,jsonb),
  public.app_begin_payment(uuid,integer,text,integer,text,text,text),
  public.app_enqueue_customer_message(jsonb,text) from public,anon,authenticated;
grant execute on function public.app_recipient_current(uuid,uuid,uuid,uuid),public.app_portal_record(text),
  public.app_guard_portal(text,uuid),public.app_guest_message(text,uuid,text),
  public.app_save_record(uuid,jsonb,uuid[],integer,uuid,jsonb),
  public.app_begin_payment(uuid,integer,text,integer,text,text,text),
  public.app_enqueue_customer_message(jsonb,text) to service_role;
