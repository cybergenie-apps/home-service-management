alter table public.app_sms_opt_out
  add column active boolean not null default true;

create function public.app_apply_twilio_sms_consent(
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

revoke all on function public.app_apply_twilio_sms_consent(text, text, boolean, timestamptz)
  from public, anon, authenticated;
grant execute on function public.app_apply_twilio_sms_consent(text, text, boolean, timestamptz)
  to service_role;
