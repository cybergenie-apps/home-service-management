create table public.app_record_requests (
  actor_id uuid not null references public.app_profiles(id) on delete cascade,
  request_id uuid not null,
  request_digest text not null,
  record_id uuid not null references public.app_records(id) on delete cascade,
  primary key(actor_id,request_id)
);
create table public.app_plan_occurrences (
  plan_id uuid not null references public.app_records(id) on delete cascade,
  due_on date not null,
  record_id uuid not null unique references public.app_records(id) on delete cascade,
  primary key(plan_id,due_on)
);
alter table public.app_record_requests enable row level security;
alter table public.app_plan_occurrences enable row level security;
revoke all on public.app_record_requests,public.app_plan_occurrences from anon,authenticated;
grant select,insert on public.app_record_requests,public.app_plan_occurrences to service_role;

create function public.app_record_retry(p_actor uuid,p_request uuid,p_digest text) returns setof public.app_records
language plpgsql set search_path=public,pg_catalog as $$
declare prior public.app_record_requests;
begin
  select * into prior from public.app_record_requests where actor_id=p_actor and request_id=p_request;
  if prior.record_id is null then return; end if;
  if prior.request_digest is distinct from p_digest then raise exception 'STALE: This creation attempt already exists with different details.'; end if;
  return query select * from public.app_records where id=prior.record_id;
end
$$;

create function public.app_local_today(p_data jsonb) returns date
language sql stable set search_path=public,pg_catalog as $$
  select (now() at time zone public.app_effective_zone(p_data))::date
$$;

alter function public.app_save_record(uuid,jsonb,uuid[],integer,uuid,jsonb) rename to app_save_record_v6;
create function public.app_save_record(p_actor uuid,p_row jsonb,p_resources uuid[] default '{}',
  p_quantity integer default 1,p_credit uuid default null,p_event jsonb default '{}')
returns public.app_records language plpgsql set search_path=public,pg_catalog as $$
declare saved public.app_records; plan public.app_records; request_key uuid:=(p_event->>'request_id')::uuid;
  digest text:=p_event->>'request_digest'; plan_key uuid:=(p_event->>'plan_id')::uuid;
  due date:=(p_event->>'plan_due')::date; legacy_hex text; legacy_id uuid; step_days integer; next_due date;
begin
  if request_key is not null then
    if p_actor is null or digest is null then raise exception 'STALE: Refresh this record creation attempt.'; end if;
    perform pg_advisory_xact_lock(hashtextextended(p_actor::text||':'||request_key::text,73));
    select * into saved from public.app_record_retry(p_actor,request_key,digest);
    if saved.id is not null then return saved; end if;
  end if;
  if plan_key is not null then
    if due is null or p_row->>'kind'<>'job' or (p_row->'data'->>'plan')::uuid is distinct from plan_key then
      raise exception 'SCHEDULE: Choose the service plan for this occurrence.';
    end if;
    select * into plan from public.app_records where id=plan_key and kind='plan' for update;
    if plan.id is null or p_actor is not null and not exists(select 1 from public.app_profiles where id=p_actor and active
      and (role in ('owner','manager') or role='staff' and (location_id is null or location_id=plan.location_id))) then
      raise exception 'ACCESS: This plan is unavailable.';
    end if;
    select r.* into saved from public.app_records r join public.app_plan_occurrences o on o.record_id=r.id
      where o.plan_id=plan_key and o.due_on=due;
    if saved.id is null then
      if plan.status<>'active' or plan.version is distinct from (p_event->>'plan_version')::integer or public.app_safe_date(plan.data->>'next_due') is distinct from due
        or plan.customer_id is distinct from (p_row->>'customer_id')::uuid
        or plan.location_id is not null and plan.location_id is distinct from (p_row->>'location_id')::uuid then
        raise exception 'STALE: The service plan changed. Refresh it before creating another visit.';
      end if;
      -- Recover a visit created by the earlier worker if it stopped before advancing the plan.
      legacy_hex:=encode(sha256(convert_to('recurrence:'||plan_key::text||':'||due::text,'UTF8')),'hex');
      legacy_id:=(substr(legacy_hex,1,8)||'-'||substr(legacy_hex,9,4)||'-4'||substr(legacy_hex,14,3)||
        '-a'||substr(legacy_hex,18,3)||'-'||substr(legacy_hex,21,12))::uuid;
      select * into saved from public.app_records where id=legacy_id and kind='job' and data->>'plan'=plan_key::text;
      if saved.id is null then
        saved:=public.app_save_record_v6(p_actor,p_row,p_resources,p_quantity,p_credit,p_event-'request_id'-'request_digest');
      end if;
      insert into public.app_plan_occurrences(plan_id,due_on,record_id) values(plan_key,due,saved.id);
      step_days:=greatest(1,coalesce((plan.data->>'interval_days')::integer,30));
      next_due:=due+step_days*greatest(1,((public.app_local_today(plan.data)-due)/step_days)+1);
      update public.app_records set data=data||jsonb_build_object('next_due',next_due),version=version+1,updated_at=now() where id=plan_key;
      insert into public.app_events(record_id,actor_id,type,detail) values(plan_key,p_actor,'plan_visit_created',
        jsonb_build_object('job',saved.id,'occurrence',due,'next_due',next_due));
    end if;
  else
    saved:=public.app_save_record_v6(p_actor,p_row,p_resources,p_quantity,p_credit,p_event-'request_id'-'request_digest');
  end if;
  if request_key is not null then
    insert into public.app_record_requests(actor_id,request_id,request_digest,record_id) values(p_actor,request_key,digest,saved.id);
  end if;
  return saved;
end
$$;

create function public.app_due_service_plans(p_limit integer default 20) returns setof public.app_records
language sql stable set search_path=public,pg_catalog as $$
  select p.* from public.app_records p where p.kind='plan' and p.status='active' and
    public.app_safe_date(p.data->>'next_due')<=public.app_local_today(p.data) and not exists(
      select 1 from public.app_plan_occurrences o where o.plan_id=p.id and o.due_on=public.app_safe_date(p.data->>'next_due'))
    order by p.data->>'next_due',p.id limit greatest(1,least(p_limit,100))
$$;

create function public.app_age_home_invoices(p_limit integer default 200) returns integer
language plpgsql set search_path=public,pg_catalog as $$
declare affected integer;
begin
  update public.app_records set status='overdue',version=version+1,updated_at=now()
    where id in(select id from public.app_records where kind='invoice' and status='open' and amount_cents>0
      and public.app_invoice_age(data)='overdue' order by data->>'due_on',id limit greatest(1,least(p_limit,500)) for update skip locked);
  get diagnostics affected=row_count;
  return affected;
end
$$;

create function public.app_due_invoice_reminders(p_limit integer default 30)
returns table(record_id uuid,reminder_date date) language sql stable set search_path=public,pg_catalog as $$
  with eligible as (
    select i.id,case when public.app_local_today(i.data)-public.app_safe_date(i.data->>'due_on')>=7
      then public.app_safe_date(i.data->>'due_on')+7 else public.app_safe_date(i.data->>'due_on') end as milestone
    from public.app_records i join public.app_records c on c.id=i.customer_id and c.kind='customer' and c.status='active'
    where i.kind='invoice' and i.status in ('open','overdue') and i.data->>'payment_status' is distinct from 'needs_review'
      and i.amount_cents>coalesce((i.data->>'paid_cents')::integer,0)
      and public.app_safe_date(i.data->>'due_on')<=public.app_local_today(i.data) and coalesce(c.data->>'email','')<>''
  )
  select id,milestone from eligible where not exists(select 1 from public.app_messages
    where dedup_key='invoice:'||eligible.id::text||':'||eligible.milestone::text)
  order by milestone,id limit greatest(1,least(p_limit,100))
$$;

create or replace function public.app_claim_messages(p_limit integer default 20) returns setof public.app_messages
language plpgsql set search_path=public,pg_catalog as $$
begin
  update public.app_messages set status='unconfirmed',leased_at=null,
    last_error='Delivery could not be confirmed. Review before resending.'
    where status='sending' and attempts>=5 and coalesce(leased_at,'-infinity'::timestamptz)<now()-interval '10 minutes';
  return query update public.app_messages set status='sending',leased_at=now(),attempts=attempts+1
    where id in(select id from public.app_messages where attempts<5 and due_at<=now() and
      (status in ('queued','retry') or status='sending' and coalesce(leased_at,'-infinity'::timestamptz)<now()-interval '10 minutes')
      order by due_at limit least(greatest(p_limit,1),40) for update skip locked) returning *;
end
$$;

revoke all on function public.app_record_retry(uuid,uuid,text),public.app_local_today(jsonb),
  public.app_save_record(uuid,jsonb,uuid[],integer,uuid,jsonb),public.app_due_service_plans(integer),
  public.app_age_home_invoices(integer),public.app_due_invoice_reminders(integer) from public,anon,authenticated;
grant execute on function public.app_record_retry(uuid,uuid,text),public.app_local_today(jsonb),
  public.app_save_record(uuid,jsonb,uuid[],integer,uuid,jsonb),public.app_due_service_plans(integer),
  public.app_age_home_invoices(integer),public.app_due_invoice_reminders(integer) to service_role;
