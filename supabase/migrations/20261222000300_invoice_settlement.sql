-- Preserve invoice financial ownership and derive settlement from the posted ledger.
create or replace function public.app_home_invoice_credit(p_invoice uuid)
returns integer language sql stable set search_path=public,pg_catalog as $$
  select coalesce(sum(a.amount),0)::integer from public.app_home_credit_allocations a
    join public.app_home_credits c on c.id=a.credit_id
    join public.app_records r on r.id=a.invoice_id
  where a.invoice_id=p_invoice and a.reversed_at is null and c.reversed_at is null
    and c.customer_id=r.customer_id
$$;

create function public.app_invoice_total(p_invoice uuid) returns integer
language sql stable set search_path=public,pg_catalog as $$
  select coalesce(sum(amount-refunded),0)::integer+public.app_home_invoice_credit(p_invoice)
    from public.app_payments where record_id=p_invoice and status in ('paid','refunded')
$$;

create function public.app_safe_date(value text) returns date language sql stable set search_path=public,pg_catalog as $$
  select case when value~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' and pg_input_is_valid(value,'date') then value::date end
$$;
create function public.app_effective_zone(p_data jsonb) returns text language sql stable set search_path=public,pg_catalog as $$
  select coalesce((select name from pg_timezone_names where name=p_data->>'timezone' limit 1),'America/Los_Angeles')
$$;
create function public.app_invoice_age(p_data jsonb) returns text
language sql stable set search_path=public,pg_catalog as $$
  select case when public.app_safe_date(p_data->>'due_on')<(now() at time zone public.app_effective_zone(p_data))::date
    then 'overdue' else 'open' end
$$;

create function public.app_enforce_invoice_settlement() returns trigger
language plpgsql set search_path=public,pg_catalog as $$
declare total integer; review boolean;
begin
  if new.kind<>'invoice' then return new; end if;
  if tg_op='UPDATE' and (new.customer_id is distinct from old.customer_id or new.amount_cents is distinct from old.amount_cents)
    and (exists(select 1 from public.app_payments where record_id=old.id and (status<>'void' or paid_at is not null))
      or exists(select 1 from public.app_home_credit_allocations where invoice_id=old.id)) then
    raise exception 'PAYMENT: Resolve the invoice financial history before changing its customer or total.';
  end if;
  total:=public.app_invoice_total(new.id);
  review:=exists(select 1 from public.app_payments where record_id=new.id and status='issue')
    or exists(select 1 from public.app_home_credit_allocations a join public.app_home_credits c on c.id=a.credit_id
      where a.invoice_id=new.id and a.reversed_at is null and (c.customer_id is distinct from new.customer_id or c.reversed_at is not null));
  if new.status in ('open','overdue','paid') then
    if total>=new.amount_cents and (new.amount_cents>0 or new.status='paid') then
      new.status:='paid';
    elsif new.status='paid' or tg_op='UPDATE' and old.status='paid' then
      new.status:=public.app_invoice_age(new.data);
    end if;
  end if;
  new.data:=new.data||jsonb_build_object('paid_cents',total,'payment_status',
    case when review then 'needs_review' when total>=new.amount_cents and new.status='paid' then 'paid'
      when total=0 then 'unpaid' else 'partial' end);
  return new;
end
$$;
create trigger app_enforce_invoice_settlement before insert or update on public.app_records
  for each row execute function public.app_enforce_invoice_settlement();

-- Reconcile stored status and cached balance for installations with older records.
update public.app_records set data=data,version=version+1,updated_at=now() where kind='invoice';

create or replace function public.app_save_record(p_actor uuid,p_row jsonb,p_resources uuid[] default '{}',
  p_quantity integer default 1,p_credit uuid default null,p_event jsonb default '{}')
returns public.app_records language plpgsql set search_path=public,pg_catalog as $$
declare previous public.app_records; rid uuid:=(p_row->>'id')::uuid;
begin
  if p_event ? 'portal_hash' then perform public.app_guard_portal(p_event->>'portal_hash',rid); end if;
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

create or replace function public.app_begin_payment(p_record uuid,p_version integer,p_purpose text,p_amount integer,
  p_period text,p_target text,p_portal_hash text default null)
returns public.app_payments language plpgsql set search_path=public,pg_catalog as $$
declare item public.app_records;
begin
  if p_portal_hash is not null then perform public.app_guard_portal(p_portal_hash,p_record); end if;
  select * into item from public.app_records where id=p_record for update;
  if item.kind='invoice' and (item.status not in ('open','overdue') or item.data->>'payment_status'='needs_review'
    or p_purpose is distinct from 'invoice' or p_target is distinct from 'paid'
    or p_amount is distinct from item.amount_cents-public.app_invoice_total(item.id) or p_amount<=0) then
    raise exception 'PAYMENT: Refresh or reconcile the invoice before collecting its balance.';
  end if;
  return public.app_begin_payment_base(p_record,p_version,p_purpose,p_amount,p_period,p_target);
end
$$;

revoke all on function public.app_invoice_total(uuid),public.app_invoice_age(jsonb) from public,anon,authenticated;
grant execute on function public.app_invoice_total(uuid),public.app_invoice_age(jsonb) to service_role;

create or replace function public.app_apply_payment(p_event_id text,p_payment uuid,p_category text,p_amount integer,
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
    item.status in ('cancelled','archived','expired','refunded','void','declined','ended') or item.hold_until <= clock_timestamp()
    or item.kind='invoice' and (item.status not in ('open','overdue') or item.data->>'payment_status'='needs_review'
      or p_amount is distinct from item.amount_cents-public.app_invoice_total(item.id)) then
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


create or replace function public.app_record_offline_payment(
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
  if item.data->>'payment_status'='needs_review' then
    raise exception 'PAYMENT: Reconcile the existing financial activity before recording a receipt.';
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


create or replace function public.app_change_home_credit(p_actor uuid,p_invoice uuid,p_reference uuid,p_key uuid,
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
  if item.id is null or credit.id is null or p_action='apply' and (credit.customer_id is distinct from item.customer_id or item.data->>'payment_status'='needs_review') or exists (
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
  if p_action='apply' and (item.status not in ('open','overdue','paid') or credit.reversed_at is not null) or exists(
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
