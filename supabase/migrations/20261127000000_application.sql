create table public.app_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null check (length(name) between 1 and 120),
  role text not null check (role in ('owner','manager','staff','vendor','customer','technician')),
  location_id uuid,
  customer_id uuid,
  active boolean not null default true
);

create table public.app_records (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind ~ '^[a-z][a-z_]{1,39}$'),
  title text not null check (length(title) between 1 and 180),
  status text not null check (status ~ '^[a-z][a-z_]{1,39}$'),
  data jsonb not null default '{}' check (jsonb_typeof(data) = 'object' and octet_length(data::text) <= 32000),
  customer_id uuid references public.app_records(id),
  location_id uuid references public.app_records(id),
  parent_id uuid references public.app_records(id),
  assignee_id uuid references public.app_profiles(id),
  starts_at timestamptz,
  ends_at timestamptz,
  hold_until timestamptz,
  amount_cents integer not null default 0 check (amount_cents >= 0),
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ends_at is null or starts_at is not null and ends_at > starts_at)
);
alter table public.app_profiles add foreign key (location_id) references public.app_records(id);
alter table public.app_profiles add foreign key (customer_id) references public.app_records(id);
create index app_records_kind on public.app_records(kind, starts_at, created_at desc);
create index app_records_customer on public.app_records(customer_id);
create index app_records_parent on public.app_records(parent_id);
create index app_records_assignee on public.app_records(assignee_id);

create table public.app_events (
  id bigint generated always as identity primary key,
  record_id uuid not null references public.app_records(id) on delete cascade,
  actor_id uuid references public.app_profiles(id) on delete set null,
  type text not null,
  detail jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index app_events_recent on public.app_events(record_id, created_at desc);

create table public.app_allocations (
  record_id uuid references public.app_records(id) on delete cascade,
  resource_id uuid references public.app_records(id),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  quantity integer not null check (quantity > 0),
  expires_at timestamptz,
  primary key (record_id, resource_id),
  check (record_id <> resource_id and ends_at > starts_at)
);
create index app_allocations_lookup on public.app_allocations(resource_id, starts_at, ends_at);

create table public.app_credit_uses (
  enrollment_id uuid primary key references public.app_records(id) on delete cascade,
  pass_id uuid not null references public.app_records(id),
  cycle integer not null default 0 check (cycle >= 0)
);
create index app_credit_uses_pass on public.app_credit_uses(pass_id,cycle);

create table public.app_portal_links (
  token_hash text primary key,
  record_id uuid not null references public.app_records(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create table public.app_intake (
  id uuid primary key,
  bucket text not null,
  record_id uuid not null references public.app_records(id) on delete cascade,
  created_at timestamptz not null default now()
);
create index app_intake_bucket on public.app_intake(bucket, created_at);

create table public.app_files (
  id uuid primary key default gen_random_uuid(),
  record_id uuid not null references public.app_records(id) on delete cascade,
  path text not null unique,
  filename text not null,
  mime text not null,
  created_at timestamptz not null default now()
);
create index app_files_record on public.app_files(record_id,created_at desc);

create function public.app_register_home_attachment(p_record uuid,p_path text,p_filename text,p_mime text)
returns uuid language plpgsql set search_path=public,pg_catalog as $$
declare file_id uuid;
begin
  perform id from public.app_records where id=p_record for update;
  if not found then raise exception 'ATTACHMENT: This record is unavailable.'; end if;
  if exists(select 1 from public.app_files where record_id=p_record offset 19 limit 1) then
    raise exception 'ATTACHMENT: This item already has 20 attachments.';
  end if;
  insert into public.app_files(record_id,path,filename,mime) values(p_record,p_path,p_filename,p_mime) returning id into file_id;
  return file_id;
end;
$$;
revoke all on function public.app_register_home_attachment(uuid,text,text,text) from public,anon,authenticated;
grant execute on function public.app_register_home_attachment(uuid,text,text,text) to service_role;

create table public.app_payments (
  id uuid primary key default gen_random_uuid(),
  record_id uuid not null references public.app_records(id),
  purpose text not null check (purpose in ('deposit','balance','invoice','booking','membership','class')),
  amount integer not null check (amount > 0),
  currency text not null check (currency = 'usd'),
  status text not null default 'open' check (status in ('open','paid','void','issue','refunded')),
  target_status text,
  period text check (period in ('month','year')),
  tender text not null default 'stripe' check (tender in ('stripe','cash','check','bank','other')),
  reference text,
  recorded_by uuid references public.app_profiles(id),
  provider_checkout text unique,
  provider_intent text,
  provider_subscription text,
  checkout_url text,
  refunded integer not null default 0 check (refunded >= 0 and refunded <= amount),
  paid_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index app_payments_open on public.app_payments(record_id, purpose) where status = 'open';
create index app_payments_record on public.app_payments(record_id, created_at desc);
create index app_payments_intent on public.app_payments(provider_intent);

create table public.app_home_credits (
  id uuid primary key,
  customer_id uuid not null references public.app_records(id),
  source_payment uuid unique references public.app_payments(id),
  amount integer not null check (amount>0),
  tender text check (tender in ('cash','check','bank','other')),
  notes text not null check (length(notes) between 1 and 400),
  recorded_at timestamptz not null default now(),
  recorded_by uuid not null references public.app_profiles(id),
  reversed_at timestamptz
);
create table public.app_home_credit_allocations (
  id uuid primary key,
  credit_id uuid not null references public.app_home_credits(id),
  invoice_id uuid not null references public.app_records(id),
  amount integer not null check (amount>0),
  applied_at timestamptz not null default now(),
  applied_by uuid not null references public.app_profiles(id),
  reversed_at timestamptz,
  reversal_reason text,
  reversed_by uuid references public.app_profiles(id)
);
create index app_home_credits_customer on public.app_home_credits(customer_id);
create index app_home_credit_allocations_invoice on public.app_home_credit_allocations(invoice_id) where reversed_at is null;
create index app_home_credit_allocations_credit on public.app_home_credit_allocations(credit_id) where reversed_at is null;
alter table public.app_home_credits enable row level security;
alter table public.app_home_credit_allocations enable row level security;
revoke all on public.app_home_credits,public.app_home_credit_allocations from anon,authenticated;
grant select,insert,update on public.app_home_credits,public.app_home_credit_allocations to service_role;

create function public.app_home_invoice_credit(p_invoice uuid)
returns integer language sql stable set search_path=public,pg_catalog as $$
  select coalesce(sum(amount),0)::integer from public.app_home_credit_allocations
  where invoice_id=p_invoice and reversed_at is null
$$;
revoke all on function public.app_home_invoice_credit(uuid) from public,anon,authenticated;
grant execute on function public.app_home_invoice_credit(uuid) to service_role;

create table public.app_provider_events (
  provider text not null,
  id text not null,
  category text not null,
  created_at timestamptz not null default now(),
  primary key (provider,id)
);

create table public.app_messages (
  id uuid primary key default gen_random_uuid(),
  record_id uuid not null references public.app_records(id),
  channel text not null check (channel in ('email','sms')),
  recipient text not null,
  subject text not null,
  body text not null check (length(body) between 1 and 4000),
  status text not null default 'queued' check (status in ('queued','sending','unconfirmed','sent','delivered','retry','failed','suppressed','simulated','received')),
  due_at timestamptz not null default now(),
  leased_at timestamptz,
  provider_id text,
  last_error text,
  document_cc text,
  document_snapshot jsonb check (document_snapshot is null or jsonb_typeof(document_snapshot)='array'),
  document_token_hash text unique,
  document_expires_at timestamptz,
  dedup_key text unique,
  attempts integer not null default 0,
  created_at timestamptz not null default now()
);
create index app_messages_due on public.app_messages(status,due_at);
create index app_messages_recent on public.app_messages(record_id, created_at desc);
create index app_messages_provider on public.app_messages(provider_id);
create table public.app_sms_opt_out (
  phone text primary key,
  recorded_at timestamptz not null default now()
);

alter table public.app_profiles enable row level security;
alter table public.app_records enable row level security;
alter table public.app_events enable row level security;
alter table public.app_allocations enable row level security;
alter table public.app_credit_uses enable row level security;
alter table public.app_portal_links enable row level security;
alter table public.app_intake enable row level security;
alter table public.app_files enable row level security;
alter table public.app_payments enable row level security;
alter table public.app_provider_events enable row level security;
alter table public.app_messages enable row level security;
alter table public.app_sms_opt_out enable row level security;

revoke all on public.app_profiles, public.app_records, public.app_events, public.app_allocations,
  public.app_credit_uses, public.app_portal_links, public.app_intake, public.app_files, public.app_payments,
  public.app_provider_events, public.app_messages, public.app_sms_opt_out from anon, authenticated;
grant select on public.app_profiles, public.app_records to authenticated;
grant all on public.app_profiles, public.app_records, public.app_events, public.app_allocations,
  public.app_credit_uses, public.app_portal_links, public.app_intake, public.app_files, public.app_payments,
  public.app_provider_events, public.app_messages, public.app_sms_opt_out to service_role;
grant usage, select on sequence public.app_events_id_seq to service_role;
create policy own_profile on public.app_profiles for select to authenticated using (id = (select auth.uid()));
-- Visitors and vendors use filtered server views so internal JSON fields remain private.
create policy staff_records on public.app_records for select to authenticated using (exists (
  select 1 from public.app_profiles p where p.id = (select auth.uid()) and p.active and (
    p.role in ('owner','manager') or p.role = 'staff' and
    (p.location_id is null or p.location_id = app_records.location_id)
  )
));

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('app-files', 'app-files', false, 5242880, array['image/jpeg','image/png','image/webp','application/pdf'])
on conflict (id) do nothing;

create function public.app_home_configuration_references(item jsonb)
returns table(id uuid) language sql immutable set search_path=public,pg_catalog as $$
  select distinct value::uuid
  from (
    values (item->>'parent_id'),(item->'data'->>'service'),(item->'data'->>'site'),(item->'data'->>'equipment')
    union all
    select jsonb_array_elements_text(case when jsonb_typeof(item->'data'->'technicians')='array'
      then item->'data'->'technicians' else '[]'::jsonb end)
  ) ids(value)
  where value~*'^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
$$;
create function public.app_home_configuration_in_use(stage text)
returns boolean language sql immutable strict set search_path=public,pg_catalog as $$
  select stage not in ('archived','cancelled','void','expired','refunded','declined','ended','done','completed','retired','inactive','paid')
$$;
revoke all on function public.app_home_configuration_references(jsonb),
  public.app_home_configuration_in_use(text) from public,anon,authenticated;
grant execute on function public.app_home_configuration_references(jsonb),
  public.app_home_configuration_in_use(text) to service_role;

create function public.app_save_record(p_actor uuid, p_row jsonb, p_resources uuid[] default '{}',
  p_quantity integer default 1, p_credit uuid default null, p_event jsonb default '{}')
returns public.app_records language plpgsql set search_path = public, pg_catalog as $$
declare
  saved public.app_records;
  previous public.app_records;
  rid uuid := (p_row->>'id')::uuid;
  res public.app_records;
  pass public.app_records;
  begin_at timestamptz := (p_row->>'starts_at')::timestamptz;
  finish_at timestamptz := (p_row->>'ends_at')::timestamptz;
  hold timestamptz := (p_row->>'hold_until')::timestamptz;
  cap integer;
  pass_cycle integer;
  task_job public.app_records;
  dependency public.app_records;
begin
  if p_row->>'kind'='job_task' then
    select * into task_job from public.app_records where id=(p_row->>'parent_id')::uuid and kind='job' for update;
    if task_job.id is null then raise exception 'SCHEDULE: Choose a job for this task.'; end if;
    if exists(select 1 from public.app_profiles where id=p_actor and role='technician'
      and (not active or task_job.assignee_id is distinct from p_actor or task_job.status not in ('scheduled','in_progress'))) then
      raise exception 'ACCESS: Use an active assigned job.';
    end if;
    if task_job.status in ('completed','cancelled','archived') and p_row->'data'->>'required_step'='true'
      and p_row->>'status' not in ('done','archived') then
      raise exception 'CHECKLIST: This job cannot accept unfinished required tasks.';
    end if;
  end if;
  select * into previous from public.app_records where id = rid for update;
  if p_event->>'origin'='job_task_create' and previous.kind='job_task' and previous.parent_id=task_job.id
    and previous.assignee_id=p_actor and previous.title=p_row->>'title'
    and previous.data->>'required_step'='false' then
    return previous;
  end if;
  if p_row->>'kind'='job' and p_row->>'status'='completed' and exists(
    select 1 from public.app_records where kind='job_task' and parent_id=rid
      and data->>'required_step'='true' and status not in ('done','archived')) then
    raise exception 'CHECKLIST: Complete the required job tasks before finishing.';
  end if;
  if previous.id is not null then
    if previous.kind <> p_row->>'kind' or previous.version <> coalesce((p_row->>'version')::integer,0) then
      raise exception 'STALE: This record changed. Refresh it before saving.';
    end if;
    if previous.hold_until is not null and previous.hold_until <= now()
      and cardinality(p_resources) > 0 and p_row->>'status' in ('confirmed','reserved','checked_in') then
      raise exception 'HOLD_EXPIRED: The hold expired. Create a new hold before confirming.';
    end if;
  elsif coalesce((p_row->>'version')::integer,0) <> 0 then
    raise exception 'STALE: This record is no longer available.';
  end if;

  if previous.kind in ('service','site','equipment','technician') and previous.status is distinct from 'archived'
    and p_row->>'status'='archived' and exists(
      select 1 from public.app_records active where active.id<>rid and public.app_home_configuration_in_use(active.status)
      and rid in (select id from public.app_home_configuration_references(to_jsonb(active)))
    ) then
    raise exception 'DEPENDENCY: Active records still reference this item. Update the linked work or configuration first.';
  end if;
  if public.app_home_configuration_in_use(p_row->>'status') then
    for dependency in
      select item.* from public.app_records item where item.kind in ('service','site','equipment','technician') and item.id<>rid
      and item.id in (select id from public.app_home_configuration_references(p_row))
      and (not coalesce(public.app_home_configuration_in_use(previous.status),false)
        or item.id not in (select id from public.app_home_configuration_references(to_jsonb(previous))))
      order by item.id for share
    loop
      if dependency.status='archived' then raise exception 'DEPENDENCY: A selected configuration item is archived.'; end if;
    end loop;
  end if;

  -- Lock the old and new resources in consistent order. Include released resources so a
  -- concurrent booking observes the end of a cancellation after acquiring the lock.
  perform id from public.app_records
    where id = any(p_resources) or id in (select resource_id from public.app_allocations where record_id = rid)
    order by id for update;
  if cardinality(p_resources) > 0 and
     (p_quantity < 1 or begin_at is null or finish_at is null or finish_at <= begin_at) then
    raise exception 'SCHEDULE: Enter a valid time range and quantity.';
  end if;
  for res in select * from public.app_records where id = any(p_resources) loop
    cap := coalesce((res.data->>'capacity')::integer,1);
    if res.id = rid or res.status in ('archived','cancelled','inactive') or
      (res.status = 'closed' and not exists (
        select 1 from public.app_allocations where record_id = rid and resource_id = res.id
          and starts_at = begin_at and ends_at = finish_at and quantity >= p_quantity
      )) then
      raise exception 'SCHEDULE: % is unavailable.', res.title;
    end if;
    if p_quantity > cap or exists (
      with occupied as (
        select greatest(a.starts_at,begin_at) as point, a.ends_at, a.quantity
        from public.app_allocations a
        where a.resource_id = res.id and a.record_id <> rid
          and a.starts_at < finish_at and a.ends_at > begin_at
          and (a.expires_at is null or a.expires_at > now())
      ), points as (
        select begin_at as point union select occupied.point from occupied
      )
      select 1 from points
      where p_quantity + (select coalesce(sum(quantity),0) from occupied
        where occupied.point <= points.point and occupied.ends_at > points.point) > cap
    ) then
      raise exception 'CAPACITY: % has no room for this time and quantity.', res.title;
    end if;
  end loop;
  if (select count(*) from public.app_records where id = any(p_resources)) <> cardinality(p_resources) then
    raise exception 'SCHEDULE: A selected resource could not be found.';
  end if;

  perform id from public.app_records where id = p_credit or id in (
    select pass_id from public.app_credit_uses where enrollment_id = rid
  ) order by id for update;
  if p_credit is not null then
    select * into pass from public.app_records where id = p_credit;
    if pass.kind is distinct from 'pass' or pass.status <> 'active'
      or pass.customer_id is distinct from (p_row->>'customer_id')::uuid or pass.customer_id is null
      or (pass.data->>'expires_on')::date < current_date then
      raise exception 'CREDIT: Select an active pass for this customer.';
    end if;
    select cycle into pass_cycle from public.app_credit_uses where enrollment_id = rid and pass_id = p_credit;
    pass_cycle := coalesce(pass_cycle,(pass.data->>'credit_cycle')::integer,0);
    if not coalesce((pass.data->>'unlimited')::boolean,false) and
      (select count(*) from public.app_credit_uses where pass_id = p_credit and cycle = pass_cycle and enrollment_id <> rid)
        >= coalesce((pass.data->>'credits')::integer,0) then
      raise exception 'CREDIT: This pass has no credits left.';
    end if;
  end if;
  if previous.kind = 'pass' and not coalesce((p_row->'data'->>'unlimited')::boolean,false)
    and (select count(*) from public.app_credit_uses where pass_id = rid and cycle = coalesce((previous.data->>'credit_cycle')::integer,0)) >
      coalesce((p_row->'data'->>'credits')::integer,0) then
    raise exception 'CREDIT: The pass has already used more credits than this new balance allows.';
  end if;
  if previous.id is not null and p_row->'data' ? 'capacity' and exists (
    with active as (
      select a.starts_at, a.ends_at, a.quantity from public.app_allocations a
      where a.resource_id = rid and a.ends_at > now() and (a.expires_at is null or a.expires_at > now())
    )
    select 1 from active origin where (select coalesce(sum(quantity),0) from active
      where starts_at <= greatest(origin.starts_at,now()) and ends_at > greatest(origin.starts_at,now())) >
      (p_row->'data'->>'capacity')::integer
  ) then
    raise exception 'CAPACITY: The new capacity is below existing reservations.';
  end if;
  if previous.id is not null and previous.kind = 'session'
    and (previous.starts_at is distinct from begin_at or previous.ends_at is distinct from finish_at)
    and exists (select 1 from public.app_allocations where resource_id = rid and (expires_at is null or expires_at > now())) then
    raise exception 'SCHEDULE: Resolve the existing enrollments before rescheduling this class.';
  end if;
  if previous.id is not null and previous.kind = 'departure'
    and (previous.starts_at is distinct from begin_at or previous.ends_at is distinct from finish_at)
    and exists (select 1 from public.app_allocations where resource_id = rid and (expires_at is null or expires_at > now())) then
    raise exception 'SCHEDULE: Resolve the current bookings before changing departure times.';
  end if;

  insert into public.app_records (id,kind,title,status,data,customer_id,location_id,parent_id,assignee_id,
    starts_at,ends_at,hold_until,amount_cents)
  values (rid,p_row->>'kind',p_row->>'title',p_row->>'status',coalesce(p_row->'data','{}'),
    (p_row->>'customer_id')::uuid,(p_row->>'location_id')::uuid,(p_row->>'parent_id')::uuid,
    (p_row->>'assignee_id')::uuid,begin_at,finish_at,hold,coalesce((p_row->>'amount_cents')::integer,0))
  on conflict (id) do update set title = excluded.title, status = excluded.status, data = excluded.data,
    customer_id = excluded.customer_id, location_id = excluded.location_id, parent_id = excluded.parent_id,
    assignee_id = excluded.assignee_id, starts_at = excluded.starts_at, ends_at = excluded.ends_at,
    hold_until = excluded.hold_until, amount_cents = excluded.amount_cents,
    version = app_records.version + 1, updated_at = now()
  returning * into saved;

  delete from public.app_allocations where record_id = rid;
  insert into public.app_allocations(record_id,resource_id,starts_at,ends_at,quantity,expires_at)
    select rid, unnest(p_resources), begin_at, finish_at, p_quantity, hold;
  delete from public.app_credit_uses where enrollment_id = rid;
  if p_credit is not null then
    insert into public.app_credit_uses(enrollment_id, pass_id, cycle) values (rid,p_credit,pass_cycle);
  end if;
  insert into public.app_events(record_id,actor_id,type,detail)
    values (rid,p_actor,case when previous.id is null then 'created'
      when previous.status <> saved.status then 'status_changed' else 'updated' end,
      jsonb_build_object('from',previous.status,'to',saved.status) || coalesce(p_event,'{}'));
  return saved;
end
$$;

create function public.app_create_intake(p_key uuid,p_bucket text,p_contact jsonb,p_row jsonb,
  p_resources uuid[],p_quantity integer,p_credit uuid,p_token_hash text,p_token_expires timestamptz)
returns public.app_records language plpgsql set search_path = public, pg_catalog as $$
declare
  found_record public.app_records;
  contact public.app_records;
  saved public.app_records;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_bucket,42));
  select r.* into found_record from public.app_records r join public.app_intake i on r.id = i.record_id
    where i.id = p_key and i.bucket = p_bucket;
  if found_record.id is not null then return found_record; end if;
  if (select count(*) from public.app_intake where bucket = p_bucket and created_at > now() - interval '15 min') >= 12 then
    raise exception 'RATE_LIMIT: Too many recent requests. Please try again in a few minutes.';
  end if;
  if p_contact->>'email' is not null then
    select * into contact from public.app_records where kind = 'customer'
      and lower(data->>'email') = lower(p_contact->>'email') order by created_at limit 1;
  end if;
  if contact.id is null and p_contact->>'name' is not null then
    insert into public.app_records(kind,title,status,data) values
      ('customer',p_contact->>'name','active',p_contact - 'name') returning * into contact;
  end if;
  if contact.id is not null then
    p_row := p_row || jsonb_build_object('customer_id',contact.id,
      'data',coalesce(p_row->'data','{}') || jsonb_build_object('customer',contact.id));
  end if;
  saved := public.app_save_record(null,p_row,p_resources,p_quantity,p_credit,
    jsonb_build_object('origin','public'));
  insert into public.app_portal_links(token_hash,record_id,expires_at)
    values (p_token_hash,saved.id,p_token_expires);
  insert into public.app_intake(id,bucket,record_id) values (p_key,p_bucket,saved.id);
  return saved;
end
$$;

create function public.app_begin_payment(p_record uuid,p_version integer,p_purpose text,p_amount integer,
  p_period text,p_target text) returns public.app_payments
language plpgsql set search_path = public, pg_catalog as $$
declare
  row_data public.app_records;
  result public.app_payments;
begin
  select * into row_data from public.app_records where id = p_record for update;
  if row_data.id is null or row_data.version <> p_version or row_data.status in ('cancelled','archived','refunded','void','declined','ended')
    or row_data.hold_until <= now() then
    raise exception 'PAYMENT: The record changed or its hold expired. Refresh it before collecting payment.';
  end if;
  select * into result from public.app_payments
    where record_id = p_record and purpose = p_purpose and status = 'open' for update;
  if result.id is not null then
    if result.amount <> p_amount then
      raise exception 'PAYMENT: A checkout for an earlier amount is still open. Resolve it before charging again.';
    end if;
    return result;
  end if;
  if row_data.kind='invoice' and p_amount > row_data.amount_cents-coalesce((row_data.data->>'paid_cents')::integer,0) then
    raise exception 'PAYMENT: Refresh the invoice balance before paying.';
  end if;
  if exists (select 1 from public.app_payments where record_id = p_record and purpose = p_purpose and status = 'issue') then
    raise exception 'PAYMENT: This charge has already been collected or needs reconciliation.';
  end if;
  insert into public.app_payments (record_id,purpose,amount,currency,period,target_status)
    values (p_record,p_purpose,p_amount,'usd',p_period,p_target) returning * into result;
  return result;
end
$$;

create function public.app_apply_payment(p_event_id text,p_payment uuid,p_category text,p_amount integer,
  p_currency text,p_checkout text,p_intent text,p_subscription text,p_occurred_at bigint default 0)
returns text language plpgsql set search_path = public, pg_catalog as $$
declare
  pay public.app_payments;
  item public.app_records;
  state text;
  paid_total integer;
begin
  insert into public.app_provider_events(provider,id,category) values ('stripe',p_event_id,p_category)
    on conflict do nothing;
  if not found then return 'duplicate'; end if;
  select * into pay from public.app_payments where id = p_payment;
  if pay.id is null or pay.tender <> 'stripe' then return 'unlinked'; end if;
  -- Payment creation follows the same record-then-payment lock order.
  select * into item from public.app_records where id = pay.record_id for update;
  select * into pay from public.app_payments where id = p_payment for update;
  if p_category = 'refund' then
    if pay.paid_at is null or p_amount < pay.refunded or p_amount > pay.amount then return 'unmatched'; end if;
    update public.app_payments set refunded = p_amount,
      status = case when p_amount = amount then 'refunded' else status end where id = pay.id;
    select coalesce(sum(amount-refunded),0)::integer into paid_total from public.app_payments
      where record_id = item.id and status in ('paid','refunded');
    paid_total:=paid_total+public.app_home_invoice_credit(item.id);
    update public.app_records set data = data || jsonb_build_object('paid_cents',paid_total,
      'payment_status',case when paid_total = 0 then 'refunded' else 'partial' end),
      version=version+1,updated_at=now() where id=item.id;
    insert into public.app_events(record_id,type,detail) values
      (item.id,'payment_refunded',jsonb_build_object('amount',p_amount,'payment',pay.id));
    return 'refunded';
  end if;

  if p_category in ('renewal','renewal_failed','subscription_ended') then
    if pay.period is null or pay.provider_subscription is null
      or pay.provider_subscription is distinct from p_subscription then return 'unmatched'; end if;
    state := case when p_category = 'renewal' then 'active'
      when p_category = 'subscription_ended' then 'ended' else 'overdue' end;
    if item.status not in ('cancelled','archived','ended') and
      p_occurred_at >= coalesce((item.data->>'last_billing_timestamp')::bigint,0) then
      update public.app_records set status=case when status = 'paused' and state <> 'ended' then status else state end, data=data ||
        jsonb_build_object('payment_status',case when p_category = 'renewal' then 'paid'
          when p_category = 'subscription_ended' then 'ended' else 'failed' end,
          'credit_cycle',coalesce((data->>'credit_cycle')::integer,0)+case when p_category = 'renewal' then 1 else 0 end,
          'last_billing_amount',p_amount,'last_billing_at',now(),'last_billing_timestamp',p_occurred_at),
        version=version+1,updated_at=now() where id=item.id;
    end if;
    insert into public.app_events (record_id,type,detail)
      values (item.id,p_category,jsonb_build_object('amount',p_amount,'payment',pay.id));
    return state;
  end if;
  if pay.status <> 'open' then return 'already_processed'; end if;
  if pay.provider_checkout is not null and pay.provider_checkout is distinct from p_checkout then return 'unmatched'; end if;
  if p_category = 'expired' then
    update public.app_payments set status='void' where id=pay.id;
    return 'void';
  end if;
  if p_category <> 'paid' then return 'ignored'; end if;
  perform id from public.app_records where id in (
    select resource_id from public.app_allocations where record_id = item.id
  ) order by id for update;
  if p_amount is distinct from pay.amount or p_currency is distinct from pay.currency or
    item.status in ('cancelled','archived','expired','refunded','void','declined','ended') or item.hold_until <= clock_timestamp() then
    update public.app_payments set status='issue',provider_intent=p_intent,
      provider_subscription=p_subscription,paid_at=now() where id=pay.id;
    update public.app_records set data = data || jsonb_build_object('payment_status','needs_review'),
      version=version+1,updated_at=now() where id=item.id;
    insert into public.app_events (record_id,type,detail)
      values (item.id,'payment_needs_review',jsonb_build_object('payment',pay.id,'received',p_amount));
    return 'needs_review';
  end if;
  update public.app_payments set status='paid',provider_intent=p_intent,provider_subscription=p_subscription,
    paid_at=now() where id=pay.id;
  select coalesce(sum(amount-refunded),0)::integer into paid_total from public.app_payments
    where record_id = item.id and status in ('paid','refunded');
  paid_total:=paid_total+public.app_home_invoice_credit(item.id);
  update public.app_records set
    status=coalesce(pay.target_status,status),
    hold_until=case when pay.target_status in ('confirmed','reserved') then null else hold_until end,
    data=data || jsonb_build_object('paid_cents',paid_total,
      'payment_status',case when paid_total >= greatest(item.amount_cents,p_amount) then 'paid' else 'partial' end),
    version=version+1,updated_at=now() where id=item.id;
  if pay.target_status in ('confirmed','reserved') then
    update public.app_allocations set expires_at = null where record_id=item.id;
  end if;
  insert into public.app_events (record_id,type,detail)
    values (item.id,'payment_received',jsonb_build_object('amount',p_amount,'payment',pay.id));
  return 'paid';
end
$$;

create function public.app_claim_messages(p_limit integer default 20) returns setof public.app_messages
language sql set search_path = public, pg_catalog as $$
  update public.app_messages set status='sending', leased_at=now(), attempts=attempts+1
    where id in (select id from public.app_messages where attempts < 5 and due_at <= now() and
      (status in ('queued','retry') or status='sending' and leased_at < now()-interval '10 minutes')
      order by due_at limit least(greatest(p_limit,1),40) for update skip locked)
    returning *
$$;

revoke all on function public.app_save_record(uuid,jsonb,uuid[],integer,uuid,jsonb),
  public.app_create_intake(uuid,text,jsonb,jsonb,uuid[],integer,uuid,text,timestamptz),
  public.app_begin_payment(uuid,integer,text,integer,text,text),
  public.app_apply_payment(text,uuid,text,integer,text,text,text,text,bigint),
  public.app_claim_messages(integer) from public, anon, authenticated;
grant execute on function public.app_save_record(uuid,jsonb,uuid[],integer,uuid,jsonb),
  public.app_create_intake(uuid,text,jsonb,jsonb,uuid[],integer,uuid,text,timestamptz),
  public.app_begin_payment(uuid,integer,text,integer,text,text),
  public.app_apply_payment(text,uuid,text,integer,text,text,text,text,bigint),
  public.app_claim_messages(integer) to service_role;

create function public.app_record_offline_payment(
  p_actor uuid,p_record uuid,p_key uuid,p_amount integer,p_tender text,p_note text,
  p_received timestamptz,p_purpose text,p_target text
) returns public.app_records language plpgsql set search_path = public, pg_catalog as $$
declare
  item public.app_records;
  prior public.app_payments;
  paid_total integer;
  applied integer;
  extra integer;
begin
  select * into item from public.app_records where id=p_record for update;
  if item.id is null then raise exception 'PAYMENT: This billing record is unavailable.'; end if;
  select * into prior from public.app_payments where id=p_key;
  if prior.id is not null then
    if prior.record_id<>p_record or (prior.amount+coalesce((select amount from public.app_home_credits where source_payment=prior.id),0))<>p_amount or prior.tender<>p_tender or prior.reference is distinct from p_note
      or prior.paid_at is distinct from p_received then
      raise exception 'PAYMENT: This payment request has already been used.';
    end if;
    return item;
  end if;
  if not exists (select 1 from public.app_profiles where id=p_actor and active and role in ('owner','manager')) then
    raise exception 'PAYMENT: A manager is needed to record offline payments.';
  end if;
  if item.kind not in ('invoice','pass','reservation','sale') or item.status not in ('open','overdue','pending','confirmed')
      or item.hold_until <= clock_timestamp() then
    raise exception 'PAYMENT: This record does not currently accept payment.';
  end if;
  if p_tender not in ('cash','check','bank','other') or p_amount is null or p_amount<=0 then
    raise exception 'PAYMENT: Enter a positive amount and choose a tender.';
  end if;
  if exists (select 1 from public.app_payments where record_id=item.id and status in ('open','issue')) then
    raise exception 'PAYMENT: Finish or expire the active online checkout before recording an offline payment.';
  end if;
  select coalesce(sum(amount-refunded),0)::integer into paid_total from public.app_payments
    where record_id=item.id and status in ('paid','refunded');
  paid_total:=paid_total+public.app_home_invoice_credit(item.id);
  applied:=least(p_amount,item.amount_cents-paid_total);
  extra:=p_amount-applied;
  if applied<=0 or (extra>0 and (item.kind<>'invoice' or item.customer_id is null)) then
    raise exception 'PAYMENT: This receipt exceeds the remaining balance.';
  end if;
  insert into public.app_payments (id,record_id,purpose,amount,currency,status,tender,reference,paid_at,recorded_by)
    values(p_key,item.id,p_purpose,applied,'usd','paid',p_tender,p_note,p_received,p_actor);
  if extra>0 then
    insert into public.app_home_credits(id,customer_id,source_payment,amount,tender,notes,recorded_at,recorded_by)
      values(gen_random_uuid(),item.customer_id,p_key,extra,p_tender,'Overpayment · '||coalesce(p_note,''),p_received,p_actor);
  end if;
  paid_total := paid_total + applied;
  update public.app_records set
    status = case when paid_total>=item.amount_cents then coalesce(p_target,status) else status end,
    hold_until = case when paid_total>=item.amount_cents and p_target in ('confirmed','reserved') then null else hold_until end,
    data=data || jsonb_build_object('paid_cents',paid_total,'payment_status',
      case when paid_total>=item.amount_cents then 'paid' else 'partial' end),
    version=version+1,updated_at=now() where id=item.id returning * into item;
  if paid_total>=item.amount_cents and p_target in ('confirmed','reserved') then
    update public.app_allocations set expires_at=null where record_id=item.id;
  end if;
  insert into public.app_events(record_id,actor_id,type,detail) values(item.id,p_actor,'offline_payment_received',
    jsonb_build_object('payment',p_key,'amount',p_amount,'tender',p_tender,'received_at',p_received));
  return item;
end;
$$;

create function public.app_reverse_offline_payment(p_actor uuid,p_record uuid,p_payment uuid,p_reason text)
returns public.app_records language plpgsql set search_path = public, pg_catalog as $$
declare
  item public.app_records;
  payment public.app_payments;
  paid_total integer;
begin
  if not exists (select 1 from public.app_profiles where id=p_actor and active and role in ('owner','manager')) then
    raise exception 'PAYMENT: A manager is needed to reverse offline payments.';
  end if;
  select * into item from public.app_records where id=p_record for update;
  select * into payment from public.app_payments where id=p_payment and record_id=p_record for update;
  if item.id is null or payment.id is null or payment.tender='stripe' then
    raise exception 'PAYMENT: This offline receipt is unavailable.';
  end if;
  if payment.status='refunded' then return item; end if;
  if exists (select 1 from public.app_payments where record_id=item.id and status in ('open','issue')) then
    raise exception 'PAYMENT: Finish or expire the active online checkout before reversing an offline payment.';
  end if;
  perform id from public.app_home_credits where source_payment=payment.id for update;
  if exists(select 1 from public.app_home_credit_allocations a
    join public.app_home_credits c on c.id=a.credit_id where c.source_payment=payment.id and a.reversed_at is null) then
    raise exception 'PAYMENT: Reverse applied overpayment credit before reversing this receipt.';
  end if;
  update public.app_home_credits set reversed_at=now() where source_payment=payment.id;
  update public.app_payments set status='refunded',refunded=amount where id=payment.id;
  select coalesce(sum(amount-refunded),0)::integer into paid_total from public.app_payments
    where record_id=item.id and status in ('paid','refunded');
  paid_total:=paid_total+public.app_home_invoice_credit(item.id);
  update public.app_records set status=case when kind in ('invoice','sale') and status='paid' then 'open' else status end,
    data=data || jsonb_build_object('paid_cents',paid_total,'payment_status',
      case when paid_total=0 then 'unpaid' else 'partial' end),
    version=version+1, updated_at=now() where id=item.id returning * into item;
  insert into public.app_events(record_id,actor_id,type,detail) values(item.id,p_actor,'offline_payment_reversed',
    jsonb_build_object('payment',p_payment,'amount',payment.amount,'reason',p_reason));
  return item;
end;
$$;

revoke all on function public.app_record_offline_payment(uuid,uuid,uuid,integer,text,text,timestamptz,text,text),
  public.app_reverse_offline_payment(uuid,uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.app_record_offline_payment(uuid,uuid,uuid,integer,text,text,timestamptz,text,text),
  public.app_reverse_offline_payment(uuid,uuid,uuid,text) to service_role;

create table public.app_document_sequence (
  kind text primary key check (kind in ('job','invoice')),
  last_number bigint not null default 0 check (last_number>=0)
);
insert into public.app_document_sequence(kind) values ('job'),('invoice');
alter table public.app_document_sequence enable row level security;
revoke all on public.app_document_sequence from public, anon, authenticated;
grant all on public.app_document_sequence to service_role;
create unique index app_document_number on public.app_records(kind,(data->>'document_number'))
  where kind in ('job','invoice');
create function public.app_set_document_number()
returns trigger language plpgsql set search_path = public, pg_catalog as $$
declare
  document_prefix text;
  next_number bigint;
  defaults jsonb;
begin
  if new.kind not in ('job','invoice','estimate') then return new; end if;
  if tg_op = 'UPDATE' then
    if old.data ? 'document_number' then
      new.data := new.data || jsonb_build_object('document_number',old.data->>'document_number');
    end if;
    return new;
  end if;
  select data into defaults from public.app_records where kind='document_settings' and status='active'
    order by created_at desc,id desc limit 1;
  if new.kind in ('job','invoice') then
    update public.app_document_sequence set last_number=last_number+1 where kind=new.kind
      returning last_number into next_number;
    document_prefix := upper(regexp_replace(coalesce(defaults->>(new.kind||'_prefix'),''),'[^A-Za-z0-9]','','g'));
    document_prefix := coalesce(nullif(left(document_prefix,10),''),case when new.kind='job' then 'JOB' else 'INV' end);
    new.data := new.data || jsonb_build_object('document_number',document_prefix||'-'||next_number::text);
  end if;
  if new.kind in ('estimate','invoice') then
    new.data := new.data || jsonb_strip_nulls(jsonb_build_object('document_footer',defaults->>'footer',
      'document_terms',defaults->>'payment_terms','document_cc',defaults->>'cc'));
    new.data := new.data || jsonb_strip_nulls(jsonb_build_object('document_logo',nullif(defaults->>'logo_url',''),
      'document_sender',nullif(defaults->>'sender_name','')));
  end if;
  return new;
end;
$$;
create trigger app_number_home_document before insert or update on public.app_records
  for each row execute function public.app_set_document_number();

create function public.app_operator_search(p_actor uuid,p_term text,p_kinds text[])
returns setof public.app_records language sql stable set search_path=public,pg_catalog as $$
  select item.*
  from public.app_records item
  join public.app_profiles actor on actor.id=p_actor and actor.active and actor.role in ('owner','manager','staff')
  where (actor.role<>'staff' or actor.location_id is null or item.location_id=actor.location_id or item.id=actor.location_id)
    and item.kind=any(p_kinds) and length(trim(p_term)) between 2 and 100
    and (strpos(lower(concat_ws(' ',item.title,item.data->>'company',item.data->>'document_number',
           item.data->>'address',item.data->>'email',item.data->>'code')),lower(trim(p_term)))>0
      or (length(regexp_replace(p_term,'[^0-9]','','g'))>=4
        and strpos(regexp_replace(coalesce(item.data->>'phone',''),'[^0-9]','','g'),regexp_replace(p_term,'[^0-9]','','g'))>0))
  order by (lower(item.title)=lower(trim(p_term))) desc,item.updated_at desc
  limit 60;
$$;
revoke all on function public.app_operator_search(uuid,text,text[]) from public,anon,authenticated;
grant execute on function public.app_operator_search(uuid,text,text[]) to service_role;

create table public.app_job_time (
  id uuid primary key, job_id uuid references public.app_records(id),
  location_id uuid references public.app_records(id),
  person_id uuid not null references public.app_profiles(id),
  started_at timestamptz not null, ended_at timestamptz, note text,
  version integer not null default 1,
  check(ended_at is null or ended_at>started_at)
);
create unique index app_job_time_running on public.app_job_time(person_id) where ended_at is null;
create index app_job_time_job on public.app_job_time(job_id,started_at desc);
alter table public.app_job_time enable row level security;
revoke all on public.app_job_time from public,anon,authenticated;
grant all on public.app_job_time to service_role;

create function public.app_log_job_time(p_job uuid,p_actor uuid,p_action text,p_request uuid,p_person uuid,
  p_start timestamptz,p_end timestamptz,p_note text) returns public.app_job_time
language plpgsql set search_path=public,pg_catalog as $$
declare
  job public.app_records;
  actor public.app_profiles;
  result public.app_job_time;
begin
  select * into job from public.app_records where id=p_job and kind='job' for update;
  select * into actor from public.app_profiles where id=p_actor and active;
  if job.id is null or actor.id is null or actor.role='technician' and job.assignee_id is distinct from actor.id or
      actor.role not in ('owner','manager','staff','technician') then raise exception 'SCHEDULE: This job is unavailable.'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_person::text,82));
  if p_action='stop' then
    select * into result from public.app_job_time where id=p_request and job_id=p_job and person_id=p_actor for update;
    if result.id is null then raise exception 'SCHEDULE: You have no running timer on this job.'; end if;
    if result.ended_at is not null then return result; end if;
    update public.app_job_time set ended_at=greatest(clock_timestamp(),started_at+interval '1 second'),version=version+1
      where id=result.id returning * into result;
    return result;
  end if;
  select * into result from public.app_job_time where id=p_request;
  if result.id is not null then
    if result.job_id<>p_job or result.person_id<>p_person then raise exception 'SCHEDULE: This request has been used.'; end if;
    return result;
  end if;
  if p_action='start' and p_actor=p_person and job.status in ('scheduled','in_progress') then
    if exists(select 1 from public.app_job_time where person_id=p_person and
      (ended_at is null or ended_at>clock_timestamp())) then
      raise exception 'SCHEDULE: Stop your current timer or review overlapping logged hours.';
    end if;
    insert into public.app_job_time(id,job_id,location_id,person_id,started_at) values(p_request,p_job,job.location_id,p_actor,clock_timestamp()) returning * into result;
  elsif p_action='manual' and actor.role<>'technician' and p_start is not null and p_end>p_start and
    exists(select 1 from public.app_profiles where id=p_person and active and role<>'customer'
      and (location_id is null or location_id=job.location_id)) then
    if exists(select 1 from public.app_job_time where person_id=p_person and started_at<p_end and
      coalesce(ended_at,'infinity'::timestamptz)>p_start) then
      raise exception 'SCHEDULE: This entry overlaps the worker’s logged time.';
    end if;
    insert into public.app_job_time(id,job_id,location_id,person_id,started_at,ended_at,note)
      values(p_request,p_job,job.location_id,p_person,p_start,p_end,p_note) returning * into result;
  else raise exception 'SCHEDULE: Check the job or manual labor times.'; end if;
  return result;
end;
$$;
revoke all on function public.app_log_job_time(uuid,uuid,text,uuid,uuid,timestamptz,timestamptz,text) from public,anon,authenticated;
grant execute on function public.app_log_job_time(uuid,uuid,text,uuid,uuid,timestamptz,timestamptz,text) to service_role;

create table public.app_material_usage (
  id uuid primary key,job_id uuid not null references public.app_records(id),
  part_id uuid not null references public.app_records(id),part_name text not null,
  quantity integer not null check(quantity>0),unit_cost integer not null check(unit_cost>=0),
  created_at timestamptz not null default now(),reversed_at timestamptz
);
alter table public.app_material_usage enable row level security;
revoke all on public.app_material_usage from public,anon,authenticated;
grant all on public.app_material_usage to service_role;

create function public.app_use_job_material(p_job uuid,p_actor uuid,p_request uuid,p_action text,p_part uuid,p_quantity integer,p_note text)
returns public.app_material_usage language plpgsql set search_path=public,pg_catalog as $$
declare
  job public.app_records;
  part public.app_records;
  result public.app_material_usage;
  current_stock integer;
  worker public.app_profiles;
begin
  select * into job from public.app_records where id=p_job and kind='job' for update;
  select * into worker from public.app_profiles where id=p_actor and active;
  if job.id is null or worker.id is null or worker.role not in ('owner','manager','staff','technician') or
    (worker.role='staff' and worker.location_id is not null and job.location_id is distinct from worker.location_id) or
    (worker.role='technician' and (job.assignee_id is distinct from p_actor or job.status not in ('scheduled','in_progress'))) then
    raise exception 'ACCESS: Use an active assigned job.';
  end if;
  select * into result from public.app_material_usage where id=p_request for update;
  if result.id is not null and result.job_id<>job.id then raise exception 'SCHEDULE: This usage request has already been used.'; end if;
  if p_action='reverse' then
    if result.id is null then raise exception 'SCHEDULE: The material usage does not exist.'; end if;
    if result.reversed_at is not null then return result; end if;
    update public.app_records set data=jsonb_set(data,'{on_hand}',to_jsonb(coalesce((data->>'on_hand')::integer,0)+result.quantity)),
      version=version+1,updated_at=now() where id=result.part_id;
    update public.app_material_usage set reversed_at=now() where id=result.id returning * into result;
    insert into public.app_events(record_id,actor_id,type,detail) values(job.id,p_actor,'material_returned',
      jsonb_build_object('part',result.part_id,'quantity',result.quantity,'reason',p_note));
    return result;
  end if;
  if result.id is not null then
    if result.part_id is distinct from p_part or result.quantity is distinct from p_quantity then
      raise exception 'STALE: This stock request was already used.';
    end if;
    return result;
  end if;
  select * into part from public.app_records where id=p_part and kind='part' and status='active' for update;
  current_stock:=coalesce((part.data->>'on_hand')::integer,0);
  if job.status in ('completed','archived','cancelled') or part.id is null or
      part.location_id is not null and part.location_id is distinct from job.location_id or
      p_quantity is null or p_quantity<=0 or p_quantity>current_stock then
    raise exception 'CAPACITY: The requested stock is unavailable for this job.';
  end if;
  update public.app_records set data=jsonb_set(data,'{on_hand}',to_jsonb(current_stock-p_quantity)),
    version=version+1,updated_at=now() where id=part.id;
  insert into public.app_material_usage(id,job_id,part_id,part_name,quantity,unit_cost)
    values(p_request,p_job,part.id,part.title,p_quantity,coalesce((part.data->>'cost')::integer,0)) returning * into result;
  insert into public.app_events(record_id,actor_id,type,detail) values(job.id,p_actor,'material_issued',
    jsonb_build_object('part',part.id,'quantity',p_quantity));
  return result;
end;
$$;
revoke all on function public.app_use_job_material(uuid,uuid,uuid,text,uuid,integer,text) from public,anon,authenticated;
grant execute on function public.app_use_job_material(uuid,uuid,uuid,text,uuid,integer,text) to service_role;

create table public.app_message_attempts (
  message_id uuid not null references public.app_messages(id) on delete cascade,
  attempt integer not null check (attempt>0),
  status text not null,
  error text,
  created_at timestamptz not null default now(),
  primary key (message_id,attempt)
);
alter table public.app_message_attempts enable row level security;
revoke all on public.app_message_attempts from anon,authenticated;
grant select,insert,update on public.app_message_attempts to service_role;
create function public.app_log_document_delivery()
returns trigger language plpgsql set search_path=public,pg_catalog as $$
begin
  if new.status is distinct from old.status and new.document_snapshot is not null and new.attempts>0 then
    insert into public.app_message_attempts(message_id,attempt,status,error)
    values(new.id,new.attempts,new.status,new.last_error)
    on conflict(message_id,attempt) do update set status=excluded.status,error=excluded.error;
  end if;
  return new;
end;
$$;
create trigger app_log_document_delivery after update on public.app_messages
  for each row execute function public.app_log_document_delivery();

create function public.app_change_home_credit(p_actor uuid,p_invoice uuid,p_reference uuid,p_key uuid,
  p_action text,p_amount integer,p_reason text)
returns public.app_records language plpgsql set search_path=public,pg_catalog as $$
declare item public.app_records; credit public.app_home_credits;
  entry public.app_home_credit_allocations; total integer; used integer;
begin
  if not exists(select 1 from public.app_profiles where id=p_actor and active and role in ('owner','manager')) then
    raise exception 'PAYMENT: This action requires a manager.';
  end if;
  if p_action='apply' then
    select * into credit from public.app_home_credits where id=p_reference for update;
  elsif p_action='reverse' then
    select * into entry from public.app_home_credit_allocations where id=p_reference and invoice_id=p_invoice;
    select * into credit from public.app_home_credits where id=entry.credit_id for update;
  else raise exception 'PAYMENT: Choose a credit action.';
  end if;
  select * into item from public.app_records where id=p_invoice and kind='invoice' for update;
  if item.id is null or credit.id is null or credit.customer_id is distinct from item.customer_id or exists (
    select 1 from public.app_payments where id=credit.source_payment and record_id=item.id
  ) then
    raise exception 'PAYMENT: Choose a credit belonging to the invoice customer.';
  end if;
  if p_action='apply' then
    select * into entry from public.app_home_credit_allocations where id=p_key;
    if entry.id is not null then
      if entry.credit_id=credit.id and entry.invoice_id=item.id and entry.amount=p_amount then return item; end if;
      raise exception 'PAYMENT: This request key is already in use.';
    end if;
  elsif (select reversed_at from public.app_home_credit_allocations where id=entry.id) is not null then
    return item;
  end if;
  if item.status not in ('open','overdue','paid') or credit.reversed_at is not null or exists(
    select 1 from public.app_payments where record_id=item.id and status in ('open','issue')
  ) then raise exception 'PAYMENT: Resolve the invoice or active checkout before adjusting credit.';
  end if;
  select coalesce(sum(amount-refunded),0)::integer into total from public.app_payments
    where record_id=item.id and status in ('paid','refunded');
  if p_action='apply' then
    select coalesce(sum(amount),0)::integer into used from public.app_home_credit_allocations
      where credit_id=credit.id and reversed_at is null;
    if p_amount<=0 or p_amount>credit.amount-used or p_amount>item.amount_cents-total-public.app_home_invoice_credit(item.id) then
      raise exception 'PAYMENT: This amount exceeds available credit or the invoice balance.';
    end if;
    insert into public.app_home_credit_allocations(id,credit_id,invoice_id,amount,applied_by)
      values(p_key,credit.id,item.id,p_amount,p_actor);
    insert into public.app_events(record_id,actor_id,type,detail) values(item.id,p_actor,'credit_applied',
      jsonb_build_object('allocation',p_key,'amount',p_amount));
  else
    if length(trim(p_reason)) not between 2 and 400 then raise exception 'PAYMENT: Enter a reversal reason.'; end if;
    update public.app_home_credit_allocations set reversed_at=now(),reversal_reason=p_reason,reversed_by=p_actor where id=entry.id;
    insert into public.app_events(record_id,actor_id,type,detail) values(item.id,p_actor,'credit_reversed',
      jsonb_build_object('allocation',entry.id,'amount',entry.amount,'reason',p_reason));
  end if;
  total:=total+public.app_home_invoice_credit(item.id);
  update public.app_records set
    status=case when total>=item.amount_cents then 'paid' when status='paid' then 'open' else status end,
    data=data||jsonb_build_object('paid_cents',total,'payment_status',
      case when total>=item.amount_cents then 'paid' when total=0 then 'unpaid' else 'partial' end),
    version=version+1,updated_at=now() where id=item.id returning * into item;
  return item;
end;
$$;
revoke all on function public.app_change_home_credit(uuid,uuid,uuid,uuid,text,integer,text) from public,anon,authenticated;
grant execute on function public.app_change_home_credit(uuid,uuid,uuid,uuid,text,integer,text) to service_role;

create unique index app_home_status_labels on public.app_records((data->>'target'),(data->>'stage'))
  where kind='status_label' and status='active';
create unique index app_home_status_label_name on public.app_records((data->>'target'),lower(title))
  where kind='status_label' and status='active';

create function public.app_link_home_job_site(p_actor uuid,p_job uuid,p_version integer)
returns public.app_records language plpgsql set search_path=public,pg_catalog as $$
declare visit public.app_records; site public.app_records; addr text;
begin
  select * into visit from public.app_records where id=p_job and kind='job' for update;
  if visit.id is null or not exists(select 1 from public.app_profiles p where p.id=p_actor and p.active and
    (p.role in ('owner','manager') or p.role='staff' and (p.location_id is null or p.location_id=visit.location_id))) then
    raise exception 'SCHEDULE: This job is unavailable.';
  end if;
  if length(coalesce(visit.data->>'site',''))>0 then return visit;end if;
  addr:=nullif(trim(visit.data->>'address'),'');
  if visit.version<>p_version then raise exception 'STALE: Reload the job before linking its site.';end if;
  if addr is null or visit.customer_id is null then raise exception 'SCHEDULE: Add a customer and a visit address.';end if;
  perform pg_advisory_xact_lock(hashtextextended(visit.customer_id::text,83));
  select * into site from public.app_records r where r.kind='site' and r.status='active' and r.customer_id=visit.customer_id
    and r.location_id is not distinct from visit.location_id and lower(trim(r.data->>'address'))=lower(addr)
    order by r.created_at limit 1;
  if site.id is null then
    insert into public.app_records(kind,title,status,data,customer_id,location_id)
      values('site',left(regexp_replace(addr,'[[:space:]]+',' ','g'),180),'active',jsonb_build_object(
        'address',addr,'customer',visit.customer_id,'location',visit.location_id,'source_job',visit.id),
        visit.customer_id,visit.location_id) returning * into site;
    insert into public.app_events(record_id,actor_id,type,detail) values(site.id,p_actor,'created',
      jsonb_build_object('origin','job_address'));
  end if;
  update public.app_records set data=data||jsonb_build_object('site',site.id),version=version+1,updated_at=now()
    where id=visit.id returning * into visit;
  insert into public.app_events(record_id,actor_id,type,detail) values(visit.id,p_actor,'service_site_linked',
    jsonb_build_object('site',site.id));
  return visit;
end;
$$;
revoke all on function public.app_link_home_job_site(uuid,uuid,integer) from public,anon,authenticated;
grant execute on function public.app_link_home_job_site(uuid,uuid,integer) to service_role;

create function public.app_home_job_history(p_actor uuid,p_job uuid,p_offset integer)
returns jsonb language plpgsql stable set search_path=public,pg_catalog as $$
declare worker public.app_profiles; job public.app_records; field_only boolean;
begin
  select * into worker from public.app_profiles where id=p_actor and active;
  select * into job from public.app_records where id=p_job and kind='job';
  field_only:=worker.role='technician';
  if job.id is null or worker.id is null or worker.role not in ('owner','manager','staff','technician') or
    (worker.role='staff' and worker.location_id is not null and job.location_id is distinct from worker.location_id) or
    (field_only and job.assignee_id is distinct from worker.id) then
    raise exception 'ACCESS: The job is unavailable.';
  end if;
  if field_only then
    return (
      with visits as (
        select md5(prior.id::text||job.id::text) as key,case when prior.assignee_id=worker.id then prior.id end as id,
          coalesce(service.title,'Service visit') as title,prior.status,'Visit' as type,
          coalesce(prior.starts_at,prior.created_at) as date,nullif(prior.data->>'completion','') as completion
        from public.app_records prior
        left join public.app_records service on service.id=(prior.data->>'service')::uuid and service.kind='service'
        where prior.kind='job' and prior.customer_id=job.customer_id and prior.id<>job.id
          and prior.location_id is not distinct from job.location_id
          and (prior.status='completed' or prior.status='archived' and prior.data ? 'completed_at')
          and coalesce(prior.starts_at,prior.created_at)<coalesce(job.starts_at,now())
          and (case when job.data->>'site' is not null then prior.data->>'site'=job.data->>'site'
            else nullif(trim(job.data->>'address'),'') is not null
              and lower(trim(prior.data->>'address'))=lower(trim(job.data->>'address')) end)
        order by date desc,prior.id
        offset greatest(0,p_offset) limit 21
      )
      select jsonb_build_object('rows',coalesce((select jsonb_agg(to_jsonb(row) order by row.date desc,row.key)
        from (select * from visits limit 20) row),'[]'::jsonb),'more',(select count(*)>20 from visits))
    );
  end if;
  return (
    with related as materialized (
      select record.* from public.app_records record
      where record.customer_id=job.customer_id and record.kind in ('job','invoice')
        and (worker.role<>'staff' or worker.location_id is null or record.location_id=worker.location_id)
    ), charges as materialized (
      select payment.id,payment.record_id,related.title,payment.status,payment.paid_at,
        payment.amount+coalesce(credit.amount,0) as amount,
        payment.refunded+case when credit.reversed_at is not null then credit.amount else 0 end as refunded
      from related join public.app_payments payment on payment.record_id=related.id
      left join public.app_home_credits credit on credit.source_payment=payment.id
      where related.kind='invoice' and payment.status in ('paid','refunded') and payment.paid_at is not null
    ), timeline as (
      select related.kind||':'||related.id as key,related.id,related.title,related.status,
        case when related.kind='job' then 'Visit' else 'Invoice' end as type,
        coalesce(related.starts_at,related.created_at) as date,
        case when related.kind='invoice' then related.amount_cents end as amount,null::integer as refunded
      from related where related.id<>job.id
      union all
      select 'payment:'||charges.id,charges.record_id,charges.title,charges.status,'Receipt',
        charges.paid_at,charges.amount,charges.refunded from charges
    ), page as (
      select * from timeline order by date desc,key offset greatest(0,p_offset) limit 21
    )
    select jsonb_build_object('summary',jsonb_build_object(
      'visits',(select count(*) from related where kind='job' and (status='completed' or status='archived' and data ? 'completed_at')),
      'invoiced',(select coalesce(sum(amount_cents),0) from related where kind='invoice' and status not in ('draft','void')),
      'received',(select coalesce(sum(amount),0) from charges),'refunded',(select coalesce(sum(refunded),0) from charges)),
      'rows',coalesce((select jsonb_agg(to_jsonb(row) order by row.date desc,row.key) from (select * from page limit 20) row),'[]'::jsonb),
      'more',(select count(*)>20 from page))
  );
end;
$$;
revoke all on function public.app_home_job_history(uuid,uuid,integer) from public,anon,authenticated;
grant execute on function public.app_home_job_history(uuid,uuid,integer) to service_role;

create table public.app_job_time_edits (
  request_id uuid primary key,
  entry_id uuid not null references public.app_job_time(id),
  actor_id uuid not null references public.app_profiles(id),
  reason text not null,
  old_start timestamptz not null, old_end timestamptz not null,
  new_start timestamptz not null, new_end timestamptz not null,
  created_at timestamptz not null default now()
);
alter table public.app_job_time_edits enable row level security;
revoke all on public.app_job_time_edits from public,anon,authenticated;
grant select,insert on public.app_job_time_edits to service_role;
create index app_job_time_report_span on public.app_job_time(started_at,ended_at) where ended_at is not null;

create function public.app_change_work_hours(p_actor uuid,p_request uuid,p_action text,p_entry uuid,p_version integer,
  p_worker uuid,p_location uuid,p_start timestamptz,p_end timestamptz,p_reason text)
returns public.app_job_time language plpgsql set search_path=public,pg_catalog as $$
declare actor public.app_profiles; entry public.app_job_time; audit public.app_job_time_edits; worker uuid; site uuid;
begin
  select * into actor from public.app_profiles where id=p_actor and active and role in ('owner','manager','staff');
  if actor.id is null then raise exception 'ACCESS: A staff account is required.'; end if;
  if p_start is null or p_end is null or p_end<=p_start or length(trim(coalesce(p_reason,'')))<2 then
    raise exception 'SCHEDULE: Enter valid times and a correction reason.';
  end if;
  if p_action='correct' then
    select * into entry from public.app_job_time where id=p_entry and ended_at is not null;
    if entry.id is null then raise exception 'SCHEDULE: Choose a completed time entry.'; end if;
    worker:=entry.person_id;site:=entry.location_id;
    if entry.job_id is not null then perform id from public.app_records where id=entry.job_id for update; end if;
  elsif p_action='add' then
    worker:=p_worker;site:=p_location;
    if not exists(select 1 from public.app_records where id=site and kind='location' and status='active') or
      not exists(select 1 from public.app_profiles where id=worker and active and role in ('owner','manager','staff','technician')
        and (location_id is null or location_id=site)) then
      raise exception 'SCHEDULE: Select a worker and an eligible location.';
    end if;
  else raise exception 'SCHEDULE: Choose a valid hours action.'; end if;
  if actor.role='staff' and actor.location_id is not null and site is distinct from actor.location_id then
    raise exception 'ACCESS: Choose an entry at your location.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(worker::text,82));
  if p_action='correct' then
    select * into entry from public.app_job_time where id=p_entry for update;
    select * into audit from public.app_job_time_edits where request_id=p_request;
    if audit.request_id is not null then
      if audit.entry_id is distinct from p_entry or audit.actor_id is distinct from p_actor or
        audit.new_start is distinct from p_start or audit.new_end is distinct from p_end or audit.reason is distinct from p_reason then
        raise exception 'STALE: This correction request was already used.';
      end if;
      return entry;
    end if;
    if entry.version<>p_version then raise exception 'STALE: Refresh the time entry before correcting it.'; end if;
  else
    select * into entry from public.app_job_time where id=p_request for update;
    if entry.id is not null then
      if entry.person_id=worker and entry.location_id=site and entry.job_id is null and
        entry.started_at=p_start and entry.ended_at=p_end and entry.note=p_reason then return entry; end if;
      raise exception 'STALE: This time entry request was already used.';
    end if;
  end if;
  if exists(select 1 from public.app_job_time where person_id=worker and id is distinct from p_entry and
    started_at<p_end and coalesce(ended_at,'infinity'::timestamptz)>p_start) then
    raise exception 'SCHEDULE: These hours overlap another entry for this worker.';
  end if;
  if p_action='add' then
    insert into public.app_job_time(id,location_id,person_id,started_at,ended_at,note)
      values(p_request,site,worker,p_start,p_end,p_reason) returning * into entry;
  else
    insert into public.app_job_time_edits(request_id,entry_id,actor_id,reason,old_start,old_end,new_start,new_end)
      values(p_request,entry.id,p_actor,p_reason,entry.started_at,entry.ended_at,p_start,p_end);
    update public.app_job_time set started_at=p_start,ended_at=p_end,note=p_reason,version=version+1
      where id=p_entry returning * into entry;
    if entry.job_id is not null then
      insert into public.app_events(record_id,actor_id,type,detail) values(entry.job_id,p_actor,'labor_corrected',
        jsonb_build_object('entry',entry.id,'message',p_reason));
    end if;
  end if;
  return entry;
end;
$$;
revoke all on function public.app_change_work_hours(uuid,uuid,text,uuid,integer,uuid,uuid,timestamptz,timestamptz,text) from public,anon,authenticated;
grant execute on function public.app_change_work_hours(uuid,uuid,text,uuid,integer,uuid,uuid,timestamptz,timestamptz,text) to service_role;

create function public.app_work_hours_report(p_actor uuid,p_location uuid,p_worker uuid,p_from timestamptz,p_through timestamptz)
returns table(id uuid,version integer,worker text,job text,location text,zone text,starts_at timestamptz,ends_at timestamptz,counted_seconds numeric,note text,
  correction_count bigint)
language sql stable set search_path=public,pg_catalog as $$
  select entry.id,entry.version,person.name,coalesce(job.title,'Standalone hours'),coalesce(place.title,''),
    coalesce(place.data->>'timezone',''),entry.started_at,entry.ended_at,
    extract(epoch from least(entry.ended_at,p_through)-greatest(entry.started_at,p_from)),entry.note,
    (select count(*) from public.app_job_time_edits edit where edit.entry_id=entry.id)
  from public.app_job_time entry
  join public.app_profiles actor on actor.id=p_actor and actor.active and actor.role in ('owner','manager','staff')
  join public.app_profiles person on person.id=entry.person_id
  left join public.app_records job on job.id=entry.job_id
  left join public.app_records place on place.id=entry.location_id
  where entry.ended_at>p_from and entry.started_at<p_through
    and (actor.role<>'staff' or actor.location_id is null or entry.location_id=actor.location_id)
    and (p_location is null or entry.location_id=p_location)
    and (p_worker is null or entry.person_id=p_worker)
  order by entry.started_at,entry.id
$$;
revoke all on function public.app_work_hours_report(uuid,uuid,uuid,timestamptz,timestamptz) from public,anon,authenticated;
grant execute on function public.app_work_hours_report(uuid,uuid,uuid,timestamptz,timestamptz) to service_role;
