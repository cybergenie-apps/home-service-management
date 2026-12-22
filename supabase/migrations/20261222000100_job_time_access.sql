create or replace function public.app_log_job_time(p_job uuid,p_actor uuid,p_action text,p_request uuid,p_person uuid,
  p_start timestamptz,p_end timestamptz,p_note text) returns public.app_job_time
language plpgsql set search_path=public,pg_catalog as $$
declare
  job public.app_records;
  actor public.app_profiles;
  result public.app_job_time;
begin
  select * into job from public.app_records where id=p_job and kind='job' for update;
  select * into actor from public.app_profiles where id=p_actor and active;
  if job.id is null or actor.id is null or actor.role not in ('owner','manager','staff','technician')
    or actor.role='technician' and job.assignee_id is distinct from actor.id
    or actor.role='staff' and actor.location_id is not null and actor.location_id is distinct from job.location_id then
    raise exception 'ACCESS: This job is unavailable.';
  end if;
  if p_action not in ('start','stop','manual') or p_action in ('start','stop') and p_person is distinct from p_actor
    or p_action='manual' and (actor.role='technician' or p_start is null or p_end is null or p_end<=p_start or not exists(
      select 1 from public.app_profiles where id=p_person and active and role<>'customer'
        and (location_id is null or location_id=job.location_id))) then
    raise exception 'SCHEDULE: Check the job or manual labor times.';
  end if;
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
    if result.job_id is distinct from p_job or result.person_id is distinct from p_person
      or result.location_id is distinct from job.location_id
      or p_action='manual' and (result.started_at is distinct from p_start or result.ended_at is distinct from p_end
        or result.note is distinct from p_note) then
      raise exception 'SCHEDULE: This request has been used.';
    end if;
    return result;
  end if;
  if p_action='start' and job.status in ('scheduled','in_progress') then
    if exists(select 1 from public.app_job_time where person_id=p_person and
      (ended_at is null or ended_at>clock_timestamp())) then
      raise exception 'SCHEDULE: Stop your current timer or review overlapping logged hours.';
    end if;
    insert into public.app_job_time(id,job_id,location_id,person_id,started_at)
      values(p_request,p_job,job.location_id,p_actor,clock_timestamp()) returning * into result;
  elsif p_action='manual' then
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
