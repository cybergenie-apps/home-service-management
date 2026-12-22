alter table public.app_intake add column request_digest text;
create index app_intake_recent on public.app_intake(created_at);
alter table public.app_messages add column request_digest text,add column submitted_at timestamptz;

-- Older consent flags lack evidence of the number and the opt-in.
update public.app_records set data=data||jsonb_build_object('sms_consent',false),version=version+1
  where kind='customer' and data->>'sms_consent'='true';

create function public.app_consent_phone(input text) returns text language sql immutable set search_path=public,pg_catalog as $$
  select case when coalesce(btrim(input),'') !~ '^[+]?[0-9().[:space:]-]+$' then ''
    when length(digits)=10 and left(btrim(input),1)<>'+' then '+1'||digits
    when length(digits)=11 and left(digits,1)='1' or left(btrim(input),1)='+' and digits~'^[1-9][0-9]{7,14}$'
      then '+'||digits else '' end from (select regexp_replace(coalesce(input,''),'[^0-9]','','g') digits) normalized
$$;

create function public.app_bind_sms_consent() returns trigger language plpgsql set search_path=public,pg_catalog as $$
declare phone text;
begin
  if new.kind<>'customer' then return new; end if;
  phone:=public.app_consent_phone(new.data->>'phone');
  if new.data->>'sms_consent'='true' and tg_op='UPDATE' and old.data->>'sms_consent'='true' then
    if old.data->>'sms_consent_phone'=phone and phone<>'' and old.title=new.title
      and old.data->>'email' is not distinct from new.data->>'email' and old.status=new.status then
      new.data:=new.data||jsonb_build_object('sms_consent_phone',phone,'sms_consent_at',old.data->>'sms_consent_at',
        'sms_consent_source',old.data->>'sms_consent_source','sms_consent_subject',old.data->>'sms_consent_subject',
        'sms_consent_recorded_by',old.data->>'sms_consent_recorded_by','sms_consent_request',old.data->>'sms_consent_request');
      return new;
    end if;
    new.data:=new.data||jsonb_build_object('sms_consent',false);
  end if;
  if new.data->>'sms_consent'='true' then
    if phone='' or coalesce(new.data->>'sms_consent_source','') not in ('operator','public-intake','local-fixture')
      or coalesce(new.data->>'sms_consent_subject','')='' then
      raise exception 'CONSENT: Record permission for a valid mobile number and customer.';
    end if;
    new.data:=new.data||jsonb_build_object('sms_consent_phone',phone,'sms_consent_at',clock_timestamp(),
      'sms_consent_subject',case when new.data->>'sms_consent_source'='public-intake' then new.data->>'sms_consent_subject' else new.id::text end);
  else
    new.data:=new.data-'sms_consent_phone'-'sms_consent_at'-'sms_consent_source'-'sms_consent_subject'-'sms_consent_recorded_by'-'sms_consent_request';
  end if;
  return new;
end
$$;
create trigger app_bind_sms_consent before insert or update on public.app_records
  for each row execute function public.app_bind_sms_consent();

create function public.app_sms_consent_history() returns trigger language plpgsql set search_path=public,pg_catalog as $$
declare evidence jsonb;
begin
  if new.kind<>'customer' then return new; end if;
  if new.data->>'sms_consent'='true' and (tg_op='INSERT' or old.data->>'sms_consent_at' is distinct from new.data->>'sms_consent_at') then
    evidence:=new.data;
    insert into public.app_events(record_id,type,detail) values(new.id,'sms_consent_recorded',
      jsonb_build_object('number',evidence->>'sms_consent_phone','source',evidence->>'sms_consent_source',
        'subject',evidence->>'sms_consent_subject','at',evidence->>'sms_consent_at','recorded_by',evidence->>'sms_consent_recorded_by','request',evidence->>'sms_consent_request'));
  elsif tg_op='UPDATE' and old.data->>'sms_consent'='true' and new.data->>'sms_consent' is distinct from 'true' then
    insert into public.app_events(record_id,type,detail) values(new.id,'sms_consent_withdrawn',
      jsonb_build_object('number',old.data->>'sms_consent_phone'));
  end if;
  return new;
end
$$;
create trigger app_sms_consent_history after insert or update on public.app_records
  for each row execute function public.app_sms_consent_history();

create function public.app_intake_retry(p_key uuid,p_bucket text,p_digest text,p_hash text)
returns setof public.app_records language plpgsql set search_path=public,pg_catalog as $$
declare prior public.app_intake; item public.app_records;
begin
  select * into prior from public.app_intake where id=p_key;
  if prior.id is null then return; end if;
  if prior.bucket is distinct from p_bucket or prior.request_digest is distinct from p_digest or p_digest is null then
    raise exception 'STALE: This request attempt has already been used. Start a new request if the details changed.';
  end if;
  select * into item from public.app_portal_record(p_hash) where id=prior.record_id;
  if item.id is null then raise exception 'NOT_FOUND: The previous request link expired. Contact the business for help.'; end if;
  return next item;
end
$$;
revoke all on function public.app_intake_retry(uuid,text,text,text) from public,anon,authenticated;
grant execute on function public.app_intake_retry(uuid,text,text,text) to service_role;

create or replace function public.app_create_intake(p_key uuid,p_bucket text,p_contact jsonb,p_row jsonb,
  p_resources uuid[],p_quantity integer,p_credit uuid,p_token_hash text,p_token_expires timestamptz)
returns public.app_records language plpgsql set search_path=public,pg_catalog as $$
declare contact public.app_records; saved public.app_records;
  digest text:=p_contact->>'request_digest';
begin
  perform pg_advisory_xact_lock(hashtextextended('home-service-intake',42));
  select * into saved from public.app_intake_retry(p_key,p_bucket,digest,p_token_hash);
  if saved.id is not null then return saved; end if;
  if digest is null then raise exception 'STALE: Refresh the public request form.'; end if;
  if (select count(*) from public.app_intake where created_at>now()-interval '15 min')>=120
    or (select count(*) from public.app_intake where bucket=p_bucket and created_at>now()-interval '15 min')>=12 then
    raise exception 'RATE_LIMIT: Too many recent requests. Please try again in a few minutes.';
  end if;
  -- A public email assertion establishes contact for the new request only.
  if p_row->>'kind'<>'request' and p_contact->>'email' is not null then
    select * into contact from public.app_records where kind='customer' and lower(data->>'email')=lower(p_contact->>'email')
      order by created_at limit 1;
  end if;
  if contact.id is null then
    insert into public.app_records(kind,title,status,data) values('customer',p_contact->>'name','active',
      (p_contact-'name'-'request_digest')||jsonb_build_object('sms_consent_source','public-intake','sms_consent_subject',p_row->>'id','sms_consent_request',p_key)) returning * into contact;
  end if;
  p_row:=p_row||jsonb_build_object('customer_id',contact.id,'data',coalesce(p_row->'data','{}')||jsonb_build_object('customer',contact.id));
  saved:=public.app_save_record(null,p_row,p_resources,p_quantity,p_credit,jsonb_build_object('origin','public'));
  insert into public.app_portal_links(token_hash,record_id,expires_at) values(p_token_hash,saved.id,p_token_expires);
  insert into public.app_intake(id,bucket,record_id,request_digest) values(p_key,p_bucket,saved.id,digest);
  return saved;
end
$$;

create table public.app_guest_message_requests (
  id uuid primary key,
  token_hash text not null references public.app_portal_links(token_hash) on delete cascade,
  record_id uuid not null references public.app_records(id) on delete cascade,
  body_hash text not null,
  created_at timestamptz not null default now()
);
create index app_guest_message_budget on public.app_guest_message_requests(token_hash,created_at);
alter table public.app_guest_message_requests enable row level security;
revoke all on public.app_guest_message_requests from anon,authenticated;
grant select,insert on public.app_guest_message_requests to service_role;

alter function public.app_guest_message(text,uuid,text) rename to app_guest_message_base;
create function public.app_guest_message(p_hash text,p_record uuid,p_text text,p_request uuid default null) returns void
language plpgsql set search_path=public,pg_catalog as $$
declare prior public.app_guest_message_requests; digest text:=encode(sha256(convert_to(p_text,'UTF8')),'hex');
begin
  perform public.app_guard_portal(p_hash,p_record);
  if length(btrim(p_text)) not between 1 and 1500 then raise exception 'STALE: Enter a message.'; end if;
  select * into prior from public.app_guest_message_requests where id=p_request;
  if prior.id is not null then
    if prior.token_hash<>p_hash or prior.record_id<>p_record or prior.body_hash<>digest then
      raise exception 'STALE: This message attempt already exists.';
    end if;
    return;
  end if;
  if not exists(select 1 from public.app_records where id=p_record and status not in ('cancelled','refunded','closed','completed','expired','archived','declined')) then
    raise exception 'STALE: This request no longer accepts messages.';
  end if;
  if (select count(*) from public.app_guest_message_requests where token_hash=p_hash and created_at>now()-interval '15 min')>=20 then
    raise exception 'RATE_LIMIT: Too many recent messages. Please try again in a few minutes.';
  end if;
  insert into public.app_guest_message_requests(id,token_hash,record_id,body_hash) values(coalesce(p_request,gen_random_uuid()),p_hash,p_record,digest);
  insert into public.app_events(record_id,type,detail) values(p_record,'guest_message',jsonb_build_object('message',p_text));
end
$$;

revoke all on function public.app_guest_message(text,uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.app_guest_message(text,uuid,text,uuid) to service_role;

create or replace function public.app_enqueue_customer_message(p_message jsonb,p_portal_hash text)
returns boolean language plpgsql set search_path=public,pg_catalog as $$
declare m public.app_messages:=jsonb_populate_record(null::public.app_messages,p_message);
begin
  if not public.app_recipient_current(m.record_id,m.recipient_customer_id,m.record_generation,m.contact_generation) then
    raise exception 'STALE: The linked customer changed. Refresh and queue the message again.';
  end if;
  insert into public.app_messages(record_id,channel,recipient,subject,body,due_at,dedup_key,document_snapshot,
    document_token_hash,document_expires_at,document_cc,recipient_customer_id,record_generation,contact_generation,portal_expires_at,portal_token_hash,request_digest)
  values(m.record_id,m.channel,m.recipient,m.subject,m.body,m.due_at,m.dedup_key,m.document_snapshot,
    m.document_token_hash,m.document_expires_at,m.document_cc,m.recipient_customer_id,m.record_generation,m.contact_generation,m.portal_expires_at,p_portal_hash,m.request_digest)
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


create table public.app_sms_inbox (
  provider_sid text primary key,
  phone text not null,
  subject text not null,
  body text not null,
  received_at timestamptz not null default now(),
  record_id uuid references public.app_records(id),
  resolved_by uuid references public.app_profiles(id),
  reviewed_at timestamptz
);
create index app_sms_inbox_review on public.app_sms_inbox(received_at) where record_id is null and reviewed_at is null;
create index app_sms_customer_phone on public.app_records(public.app_consent_phone(data->>'phone'))
  where kind='customer' and status='active';
create index app_sms_submission on public.app_messages(recipient,submitted_at desc) where channel='sms';
alter table public.app_sms_inbox enable row level security;
revoke all on public.app_sms_inbox from anon,authenticated;
grant select,insert,update,delete on public.app_sms_inbox to service_role;

create function public.app_attach_sms_reply(p_sid text,p_record uuid,p_actor uuid default null)
returns void language plpgsql set search_path=public,pg_catalog as $$
declare inbox public.app_sms_inbox; item public.app_records; contact public.app_records;
begin
  if p_actor is not null and not exists(select 1 from public.app_profiles where id=p_actor and active and role in ('owner','manager')) then
    raise exception 'ACCESS: This action requires a manager.';
  end if;
  select * into inbox from public.app_sms_inbox where provider_sid=p_sid for update;
  if inbox.provider_sid is null then raise exception 'NOT_FOUND: Reply unavailable.'; end if;
  if inbox.record_id=p_record then return; end if;
  if inbox.record_id is not null or inbox.reviewed_at is not null then raise exception 'STALE: This reply has already been assigned.'; end if;
  select * into item from public.app_records where id=p_record and kind in ('request','estimate','job','invoice','plan','project') for share;
  select * into contact from public.app_records where id=item.customer_id and kind='customer' and status='active' for share;
  if contact.id is null or public.app_consent_phone(contact.data->>'phone')<>inbox.phone then
    raise exception 'ACCESS: Choose a record belonging to a customer at this number.';
  end if;
  if p_actor is null and (select count(*) from public.app_records where kind='customer' and status='active'
    and public.app_consent_phone(data->>'phone')=inbox.phone)<>1 then return; end if;
  insert into public.app_messages(record_id,channel,recipient,subject,body,status,provider_id,dedup_key,
    recipient_customer_id,record_generation,contact_generation)
  values(item.id,'sms',inbox.phone,inbox.subject,inbox.body,'received',p_sid,'twilio:'||p_sid,
    contact.id,item.access_generation,contact.access_generation) on conflict(dedup_key) do nothing;
  update public.app_sms_inbox set record_id=item.id,resolved_by=p_actor,reviewed_at=now(),body='' where provider_sid=p_sid;
end
$$;

create function public.app_route_sms_reply(p_sid text,p_phone text,p_subject text,p_body text) returns void
language plpgsql set search_path=public,pg_catalog as $$
declare customer uuid; latest public.app_messages;
begin
  insert into public.app_sms_inbox(provider_sid,phone,subject,body) values(p_sid,p_phone,p_subject,p_body) on conflict do nothing;
  if not found then return; end if;
  if (select count(*) from public.app_records where kind='customer' and status='active' and public.app_consent_phone(data->>'phone')=p_phone)<>1 then return; end if;
  select id into customer from public.app_records where kind='customer' and status='active' and public.app_consent_phone(data->>'phone')=p_phone;
  if exists(select 1 from public.app_messages m left join public.app_records r on r.id=m.record_id
    left join public.app_records c on c.id=r.customer_id
    where m.recipient=p_phone and m.channel='sms' and m.status in ('sent','delivered','unconfirmed')
      and (m.submitted_at is null or m.recipient_customer_id is distinct from customer or r.customer_id is distinct from customer
        or m.record_generation is distinct from r.access_generation or m.contact_generation is distinct from c.access_generation)) then return; end if;
  if (select count(distinct record_id) from public.app_messages where recipient=p_phone and channel='sms'
    and status in ('sent','delivered','unconfirmed'))<>1 then return; end if;
  select * into latest from public.app_messages where recipient=p_phone and channel='sms' and status in ('sent','delivered')
    and recipient_customer_id=customer order by submitted_at desc limit 1;
  if latest.id is null or exists(select 1 from public.app_messages where recipient=p_phone and channel='sms'
    and status in ('sent','delivered') and submitted_at=latest.submitted_at and record_id<>latest.record_id) then return; end if;
  if not public.app_recipient_current(latest.record_id,latest.recipient_customer_id,latest.record_generation,latest.contact_generation) then return; end if;
  perform public.app_attach_sms_reply(p_sid,latest.record_id);
end
$$;
revoke all on function public.app_route_sms_reply(text,text,text,text),public.app_attach_sms_reply(text,uuid,uuid) from public,anon,authenticated;
grant execute on function public.app_route_sms_reply(text,text,text,text),public.app_attach_sms_reply(text,uuid,uuid) to service_role;

create function public.app_sms_consent_current(p_record uuid,p_customer uuid) returns boolean
language sql stable set search_path=public,pg_catalog as $$
  with recursive ancestry as (
    select id,parent_id,customer_id,0 as depth from public.app_records where id=p_record and customer_id=p_customer
    union all
    select p.id,p.parent_id,p.customer_id,a.depth+1 from ancestry a join public.app_records p on p.id=a.parent_id
      where p.customer_id=p_customer and a.depth<8
  )
  select exists(select 1 from public.app_records c where c.id=p_customer and c.kind='customer' and c.status='active'
    and c.data->>'sms_consent'='true' and public.app_consent_phone(c.data->>'phone')<>''
    and c.data->>'sms_consent_phone'=public.app_consent_phone(c.data->>'phone') and c.data->>'sms_consent_at' is not null
    and ((c.data->>'sms_consent_source' in ('operator','local-fixture') and c.data->>'sms_consent_subject'=c.id::text)
      or c.data->>'sms_consent_source'='public-intake' and exists(select 1 from ancestry where id::text=c.data->>'sms_consent_subject')))
$$;

create function public.app_dismiss_sms_reply(p_actor uuid,p_sid text) returns void
language plpgsql set search_path=public,pg_catalog as $$
begin
  if not exists(select 1 from public.app_profiles where id=p_actor and active and role in ('owner','manager')) then
    raise exception 'ACCESS: This action requires a manager.';
  end if;
  update public.app_sms_inbox set reviewed_at=now(),resolved_by=p_actor,body=''
    where provider_sid=p_sid and record_id is null and reviewed_at is null;
end
$$;
revoke all on function public.app_sms_consent_current(uuid,uuid),public.app_dismiss_sms_reply(uuid,text) from public,anon,authenticated;
grant execute on function public.app_sms_consent_current(uuid,uuid),public.app_dismiss_sms_reply(uuid,text) to service_role;

create or replace function public.app_apply_twilio_sms_consent(
  p_phone text, p_message_sid text, p_active boolean, p_occurred_at timestamptz
) returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if p_active is null or (not p_active and p_occurred_at is null) then
    raise exception 'A Twilio opt-in requires a verified receive time.';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_phone,83));
  insert into public.app_provider_events (provider, id, category)
    values ('twilio_sms_consent', p_message_sid, case when p_active then 'stop' else 'start' end)
    on conflict (provider, id) do nothing;
  if not found then
    return;
  end if;

  -- Keep the last state so a delayed callback cannot reverse a later decision.
  -- Twilio's receive times have second precision. STOP wins a tie.
  insert into public.app_sms_opt_out (phone, active, recorded_at)
    values (p_phone, p_active, coalesce(p_occurred_at, clock_timestamp()))
    on conflict (phone) do update
      set active = excluded.active, recorded_at = excluded.recorded_at
      where excluded.recorded_at > app_sms_opt_out.recorded_at
         or (excluded.recorded_at = app_sms_opt_out.recorded_at and excluded.active);
end;
$$;
