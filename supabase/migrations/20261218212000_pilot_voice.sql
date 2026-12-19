create table public.voice_jobs (
  id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  mode text not null check (mode in ('test','calibration','production')),
  voice text not null,
  model text not null,
  state text not null check (state in ('working','pending','ready','failed','unknown')),
  estimate integer not null check (estimate > 0),
  characters integer not null,
  bytes integer not null,
  unit_nano_usd bigint not null check (unit_nano_usd > 0),
  credit_nano_usd bigint not null check (credit_nano_usd > 0),
  tariff text not null,
  provider_request text,
  history_id text,
  units integer,
  millicredits bigint,
  charged integer not null default 0,
  duration_ms integer,
  audio text,
  error text,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
alter table public.voice_jobs enable row level security;
revoke all on public.voice_jobs from anon, authenticated, public;
grant select, insert, update, delete on public.voice_jobs to service_role;
create index voice_jobs_user_date on public.voice_jobs(user_id,created_at);

create function public.voice_claim(p jsonb, budget integer, amount integer)
returns jsonb language plpgsql security invoker set search_path = public as $$
declare
  j voice_jobs;
  r jsonb;
begin
  j := jsonb_populate_record(null::voice_jobs,p);
  perform pg_advisory_xact_lock(hashtext('voice:' || j.id));
  if exists(select 1 from voice_jobs where id=j.id) then
    return jsonb_build_object('error','already_requested');
  end if;
  if j.mode <> 'production' then
    perform pg_advisory_xact_lock(hashtext('voice:' || j.mode));
    if coalesce((select sum(greatest(coalesce(units,0),estimate)) from voice_jobs where mode=j.mode and tariff=j.tariff),0)+j.estimate>budget then
      return jsonb_build_object('error','test_budget_exhausted');
    end if;
  else
    if not exists (select 1 from profiles f join plans l on l.id=f.plan_id where f.user_id=j.user_id and round(l.credit_usd*1000000000)=j.credit_nano_usd) then
      return jsonb_build_object('error','quote_changed');
    end if;
    r := claim_reservation(j.user_id,j.id,j.model,amount,false,15,0);
    if not coalesce((r->>'ok')::boolean,false) then return r; end if;
  end if;
  insert into voice_jobs(id,user_id,mode,voice,model,state,estimate,characters,bytes,unit_nano_usd,credit_nano_usd,tariff)
    values(j.id,j.user_id,j.mode,j.voice,j.model,'working',j.estimate,j.characters,j.bytes,j.unit_nano_usd,j.credit_nano_usd,j.tariff);
  return jsonb_build_object('ok',true);
end $$;

create function public.voice_finish(job text)
returns jsonb language plpgsql security invoker set search_path = public as $$
declare
  j voice_jobs;
  r jsonb;
  m bigint;
begin
  select * into j from voice_jobs where id=job for update;
  if not found then return jsonb_build_object('error','not_found'); end if;
  if j.state='ready' then return jsonb_build_object('ok',true,'charged',j.charged); end if;
  if j.state <> 'pending' or j.units is null or j.units<=0 or j.audio is null or j.duration_ms is null or j.duration_ms<=0 then
    return jsonb_build_object('error','usage_pending');
  end if;
  m := ceil(j.units::numeric*j.unit_nano_usd*1000/j.credit_nano_usd);
  if j.mode='production' then
    r := settle_usage(j.id,0,0,case when exists(select 1 from usage_events where request_id=j.id and credits_charged=0) then 0 else m end,
       j.model,j.units::numeric*j.unit_nano_usd/1000000000,j.provider_request);
    if not coalesce((r->>'ok')::boolean,false) or (r->>'already') is not null then
      return jsonb_build_object('error','settlement_unavailable');
    end if;
    j.charged := (r->>'charged')::integer;
  end if;
  update voice_jobs set state='ready',millicredits=m,charged=j.charged,finished_at=now() where id=j.id;
  return jsonb_build_object('ok',true,'charged',j.charged);
end $$;

create function public.voice_expire()
returns integer language plpgsql security invoker set search_path = public as $$
declare
  j voice_jobs;
  n integer := 0;
begin
  for j in select * from voice_jobs where state in ('working','pending') and created_at<now()-interval '8 minutes' for update skip locked loop
    if j.mode='production' then perform release_credits(j.id); end if;
    update voice_jobs set state='unknown',error='reconciliation_required',finished_at=now() where id=j.id;
    n := n+1;
  end loop;
  return n;
end $$;
revoke execute on function public.voice_claim(jsonb,integer,integer), public.voice_finish(text), public.voice_expire() from public,anon,authenticated;
grant execute on function public.voice_claim(jsonb,integer,integer), public.voice_finish(text), public.voice_expire() to service_role;

select cron.schedule('pilot-voice-expire','*/5 * * * *','select public.voice_expire()');
