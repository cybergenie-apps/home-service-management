create table public.app_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null check (length(name) between 1 and 120),
  role text not null check (role in ('owner','manager','staff','vendor','customer')),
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

create table public.app_payments (
  id uuid primary key default gen_random_uuid(),
  record_id uuid not null references public.app_records(id),
  purpose text not null check (purpose in ('deposit','balance','invoice','booking','membership','class')),
  amount integer not null check (amount > 0),
  currency text not null check (currency = 'usd'),
  status text not null default 'open' check (status in ('open','paid','void','issue','refunded')),
  target_status text,
  period text check (period in ('month','year')),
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
  status text not null default 'queued' check (status in ('queued','sending','sent','delivered','retry','failed','suppressed','simulated','received')),
  due_at timestamptz not null default now(),
  leased_at timestamptz,
  provider_id text,
  last_error text,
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
begin
  select * into previous from public.app_records where id = rid for update;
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
  if exists (select 1 from public.app_payments where record_id = p_record and purpose = p_purpose and status in ('paid','issue')) then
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
  if pay.id is null then return 'unlinked'; end if;
  -- Payment creation follows the same record-then-payment lock order.
  select * into item from public.app_records where id = pay.record_id for update;
  select * into pay from public.app_payments where id = p_payment for update;
  if p_category = 'refund' then
    if pay.paid_at is null or p_amount < pay.refunded or p_amount > pay.amount then return 'unmatched'; end if;
    update public.app_payments set refunded = p_amount,
      status = case when p_amount = amount then 'refunded' else status end where id = pay.id;
    select coalesce(sum(amount-refunded),0)::integer into paid_total from public.app_payments
      where record_id = item.id and status in ('paid','refunded');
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
    where record_id = item.id and status='paid';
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
