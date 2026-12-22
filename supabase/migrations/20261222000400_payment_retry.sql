alter table public.app_payments add column checkout_tracked boolean not null default false,
  add column provider_received_cents integer, add column provider_received_currency text,
  add column reconciliation_note text;
alter table public.app_payments alter column checkout_tracked set default true;
alter table public.app_provider_events add column detail jsonb not null default '{}';

create table public.app_checkout_attempts (
  payment_id uuid primary key references public.app_payments(id) on delete cascade,
  parameters jsonb not null,
  started_at timestamptz not null default now()
);
create table public.app_refund_requests (
  id uuid primary key,
  payment_id uuid not null references public.app_payments(id) on delete cascade,
  requested_amount integer,
  amount integer not null check(amount>0),
  baseline_refunded integer not null,
  status text not null default 'pending' check(status in ('pending','submitted','settled','failed')),
  provider_refund_id text,
  created_at timestamptz not null default now()
);
create unique index app_pending_refund on public.app_refund_requests(payment_id) where status in ('pending','submitted');
create table public.app_refund_observations (
  provider_intent text primary key,
  currency text not null,
  amount integer not null check(amount>=0),
  result text not null default 'pending'
);
alter table public.app_checkout_attempts enable row level security;
alter table public.app_refund_requests enable row level security;
alter table public.app_refund_observations enable row level security;
revoke all on public.app_checkout_attempts,public.app_refund_requests,public.app_refund_observations from anon,authenticated;
grant select,insert,update on public.app_checkout_attempts,public.app_refund_requests,public.app_refund_observations to service_role;

create function public.app_prepare_checkout(p_payment uuid,p_parameters jsonb)
returns public.app_checkout_attempts language plpgsql set search_path=public,pg_catalog as $$
declare pay public.app_payments; attempt public.app_checkout_attempts;
begin
  select * into pay from public.app_payments where id=p_payment for update;
  if pay.id is null or pay.tender<>'stripe' or pay.status<>'open' or not pay.checkout_tracked then
    raise exception 'PAYMENT: This checkout requires manager reconciliation.';
  end if;
  insert into public.app_checkout_attempts(payment_id,parameters) values(p_payment,p_parameters) on conflict do nothing;
  select * into attempt from public.app_checkout_attempts where payment_id=p_payment;
  return attempt;
end
$$;

create function public.app_close_unsubmitted_checkout(p_actor uuid,p_record uuid,p_payment uuid,p_demo boolean)
returns text language plpgsql set search_path=public,pg_catalog as $$
declare pay public.app_payments;
begin
  if not exists(select 1 from public.app_profiles where id=p_actor and active and role in ('owner','manager')) then
    raise exception 'ACCESS: This action requires a manager.';
  end if;
  perform id from public.app_records where id=p_record for update;
  select * into pay from public.app_payments where record_id=p_record and id=p_payment for update;
  if pay.id is null or pay.tender<>'stripe' then raise exception 'PAYMENT: Checkout unavailable.'; end if;
  if pay.status='void' then return 'void'; end if;
  if pay.status<>'open' or pay.provider_checkout is not null or
    (not p_demo and (not pay.checkout_tracked or exists(select 1 from public.app_checkout_attempts where payment_id=p_payment))) then
    raise exception 'PAYMENT: Verify the checkout with the provider before closing it.';
  end if;
  update public.app_payments set status='void' where id=pay.id;
  insert into public.app_events(record_id,actor_id,type,detail)
    values(p_record,p_actor,'checkout_closed',jsonb_build_object('payment',pay.id));
  return 'void';
end
$$;

create function public.app_begin_refund(p_actor uuid,p_record uuid,p_payment uuid,p_request uuid,p_requested integer)
returns public.app_refund_requests language plpgsql set search_path=public,pg_catalog as $$
declare pay public.app_payments; op public.app_refund_requests; amount_to_refund integer;
begin
  if not exists(select 1 from public.app_profiles where id=p_actor and active and role in ('owner','manager')) then
    raise exception 'ACCESS: This action requires a manager.';
  end if;
  perform id from public.app_records where id=p_record for update;
  select * into pay from public.app_payments where id=p_payment and record_id=p_record for update;
  if pay.id is null then raise exception 'PAYMENT: Payment unavailable.'; end if;
  select * into op from public.app_refund_requests where id=p_request;
  if op.id is not null then
    if op.payment_id<>pay.id or op.requested_amount is distinct from p_requested then
      raise exception 'PAYMENT: This refund request has already been used.';
    end if;
    return op;
  end if;
  amount_to_refund:=coalesce(p_requested,pay.amount-pay.refunded);
  if pay.tender<>'stripe' or pay.status not in ('paid','issue') or pay.provider_intent is null
    or (pay.reconciliation_note is not null and pay.reconciliation_note<>'Payment received after checkout closed.')
    or coalesce(pay.provider_received_cents,pay.amount)<>pay.amount
    or coalesce(pay.provider_received_currency,pay.currency)<>pay.currency
    or amount_to_refund<=0 or amount_to_refund>pay.amount-pay.refunded then
    raise exception 'PAYMENT: Reconcile the payment before refunding this amount.';
  end if;
  if exists(select 1 from public.app_refund_requests where payment_id=pay.id and status in ('pending','submitted')) then
    raise exception 'PAYMENT: A refund is already awaiting provider reconciliation.';
  end if;
  insert into public.app_refund_requests(id,payment_id,requested_amount,amount,baseline_refunded)
    values(p_request,p_payment,p_requested,amount_to_refund,pay.refunded) returning * into op;
  return op;
end
$$;

alter function public.app_apply_payment(text,uuid,text,integer,text,text,text,text,bigint) rename to app_apply_payment_v3;

create function public.app_reconcile_observed_refund(p_intent text) returns text
language plpgsql set search_path=public,pg_catalog as $$
declare observed public.app_refund_observations; pay public.app_payments; outcome text;
begin
  select * into observed from public.app_refund_observations where provider_intent=p_intent;
  if observed.provider_intent is null then return 'pending'; end if;
  if (select count(*) from public.app_payments where provider_intent=p_intent)<>1 then return 'pending'; end if;
  select * into pay from public.app_payments where provider_intent=p_intent;
  perform id from public.app_records where id=pay.record_id for update;
  select * into pay from public.app_payments where id=pay.id for update;
  if pay.paid_at is null or pay.tender<>'stripe' then return 'pending'; end if;
  if observed.result='currency_conflict' or observed.currency<>pay.currency or observed.amount>pay.amount
    or coalesce(pay.provider_received_cents,pay.amount)<>pay.amount then
    update public.app_refund_observations set result=case when result='currency_conflict' then result else 'needs_review' end where provider_intent=p_intent;
    update public.app_payments set reconciliation_note='Refund amount or currency needs reconciliation.' where id=pay.id;
    update public.app_records set data=data||jsonb_build_object('payment_status','needs_review'),version=version+1 where id=pay.record_id;
    return 'needs_review';
  end if;
  if observed.amount>pay.refunded then
    outcome:=public.app_apply_payment_v3('refund-reconcile:'||p_intent||':'||observed.amount,pay.id,'refund',
      observed.amount,observed.currency,null,p_intent,null,0);
  else outcome:='refunded'; end if;
  update public.app_refund_observations set result=outcome where provider_intent=p_intent;
  update public.app_payments set reconciliation_note=null where id=pay.id and status='refunded'
    and reconciliation_note='Payment received after checkout closed.';
  if found then update public.app_records set data=data,version=version+1 where id=pay.record_id; end if;
  update public.app_refund_requests set status='settled' where payment_id=pay.id and status in ('pending','submitted')
    and baseline_refunded+amount<=(select refunded from public.app_payments where id=pay.id);
  return outcome;
end
$$;

create function public.app_observe_stripe_refund(p_event_id text,p_intent text,p_amount integer,p_currency text)
returns text language plpgsql set search_path=public,pg_catalog as $$
begin
  insert into public.app_provider_events(provider,id,category,detail) values('stripe',p_event_id,'refund',
    jsonb_build_object('intent',p_intent,'amount',p_amount,'currency',p_currency)) on conflict do nothing;
  if not found then return 'duplicate'; end if;
  if p_intent is null or p_amount<0 or p_currency is null then return 'unmatched'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_intent,64));
  insert into public.app_refund_observations(provider_intent,currency,amount) values(p_intent,p_currency,p_amount)
    on conflict(provider_intent) do update set
      amount=case when app_refund_observations.currency=excluded.currency then greatest(app_refund_observations.amount,excluded.amount)
        else app_refund_observations.amount end,
      result=case when app_refund_observations.currency<>excluded.currency then 'currency_conflict' else app_refund_observations.result end;
  return public.app_reconcile_observed_refund(p_intent);
end
$$;

create function public.app_apply_payment(p_event_id text,p_payment uuid,p_category text,p_amount integer,
  p_currency text,p_checkout text,p_intent text,p_subscription text,p_occurred_at bigint default 0)
returns text language plpgsql set search_path=public,pg_catalog as $$
declare pay public.app_payments; outcome text; bad_link boolean; receipt jsonb;
begin
  if p_category='refund' then
    if exists(select 1 from public.app_payments where provider_intent=p_intent and id<>p_payment) then
      return 'unmatched';
    end if;
    return public.app_observe_stripe_refund(p_event_id,p_intent,p_amount,p_currency);
  end if;
  if p_category<>'paid' then
    return public.app_apply_payment_v3(p_event_id,p_payment,p_category,p_amount,p_currency,p_checkout,p_intent,p_subscription,p_occurred_at);
  end if;
  if p_intent is not null then perform pg_advisory_xact_lock(hashtextextended(p_intent,64)); end if;
  select * into pay from public.app_payments where id=p_payment;
  if pay.id is not null then
    perform id from public.app_records where id=pay.record_id for update;
    select * into pay from public.app_payments where id=p_payment for update;
  end if;
  receipt:=jsonb_build_object('payment',p_payment,'checkout',p_checkout,'intent',p_intent,'amount',p_amount,'currency',p_currency);
  bad_link:=(pay.provider_checkout is not null and pay.provider_checkout is distinct from p_checkout)
    or (pay.provider_intent is not null and pay.provider_intent is distinct from p_intent)
    or exists(select 1 from public.app_payments where provider_intent=p_intent and id<>p_payment)
    or (pay.status in ('paid','refunded') and (p_amount is distinct from pay.amount or p_currency is distinct from pay.currency));
  if pay.id is not null and pay.tender='stripe' and (bad_link or pay.status='void') then
    insert into public.app_provider_events(provider,id,category,detail) values('stripe',p_event_id,p_category,receipt)
      on conflict do nothing;
    if not found then return 'duplicate'; end if;
    update public.app_payments set status=case when status in ('open','void') then 'issue' else status end,
      reconciliation_note=case when bad_link then 'Provider payment linkage requires review.' else 'Payment received after checkout closed.' end,
      provider_intent=case when bad_link then provider_intent else p_intent end,
      provider_checkout=case when bad_link then provider_checkout else coalesce(provider_checkout,p_checkout) end,
      provider_received_cents=case when bad_link then provider_received_cents else p_amount end,
      provider_received_currency=case when bad_link then provider_received_currency else p_currency end,
      paid_at=case when bad_link then paid_at else now() end
      where id=pay.id;
    update public.app_records set data=data||jsonb_build_object('payment_status','needs_review'),version=version+1 where id=pay.record_id;
    return 'needs_review';
  end if;
  outcome:=public.app_apply_payment_v3(p_event_id,p_payment,p_category,p_amount,p_currency,p_checkout,p_intent,p_subscription,p_occurred_at);
  if outcome<>'duplicate' then
    update public.app_provider_events set detail=receipt||jsonb_build_object('result',outcome)
      where provider='stripe' and id=p_event_id;
  end if;
  if outcome in ('paid','needs_review') then
    update public.app_payments set provider_checkout=coalesce(provider_checkout,p_checkout),
      provider_received_cents=p_amount,provider_received_currency=p_currency where id=p_payment;
  end if;
  if p_intent is not null and outcome in ('paid','needs_review','already_processed') then
    perform public.app_reconcile_observed_refund(p_intent);
  end if;
  return outcome;
end
$$;

revoke all on function public.app_prepare_checkout(uuid,jsonb),public.app_close_unsubmitted_checkout(uuid,uuid,uuid,boolean),
  public.app_begin_refund(uuid,uuid,uuid,uuid,integer),public.app_reconcile_observed_refund(text),
  public.app_observe_stripe_refund(text,text,integer,text),
  public.app_apply_payment(text,uuid,text,integer,text,text,text,text,bigint) from public,anon,authenticated;
grant execute on function public.app_prepare_checkout(uuid,jsonb),public.app_close_unsubmitted_checkout(uuid,uuid,uuid,boolean),
  public.app_begin_refund(uuid,uuid,uuid,uuid,integer),public.app_reconcile_observed_refund(text),
  public.app_observe_stripe_refund(text,text,integer,text),
  public.app_apply_payment(text,uuid,text,integer,text,text,text,text,bigint) to service_role;

create or replace function public.app_enforce_invoice_settlement() returns trigger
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
  review:=exists(select 1 from public.app_payments where record_id=new.id and (status='issue' or reconciliation_note is not null))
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
