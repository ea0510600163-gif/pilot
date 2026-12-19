create table public.transcribe_jobs (
  id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  audio_hash text not null check (audio_hash ~ '^[0-9a-f]{64}$'),
  model text not null,
  tariff text not null,
  hour_nano_usd bigint not null check (hour_nano_usd > 0),
  credit_nano_usd bigint not null check (credit_nano_usd > 0),
  price_basis_points integer not null check (price_basis_points = 12500),
  exempt boolean not null,
  measured_ms integer not null check (measured_ms > 0),
  bound_ms integer not null check (bound_ms >= measured_ms),
  billed_ms integer check (billed_ms >= measured_ms),
  state text not null check (state in ('working','ready','failed','unknown')),
  transcript text,
  millicredits bigint,
  charged integer not null default 0,
  provider_request text,
  error text,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
alter table public.transcribe_jobs enable row level security;
revoke all on public.transcribe_jobs from anon, authenticated, public;
grant select, insert, update, delete on public.transcribe_jobs to service_role;
create index transcribe_jobs_user_date on public.transcribe_jobs(user_id, created_at);

create function public.transcribe_millicredits(ms bigint, hour_nano_usd bigint, credit_nano_usd bigint, price_basis_points integer)
returns bigint language sql immutable set search_path = public as $$
  select ceil(ms::numeric * hour_nano_usd * price_basis_points / (3600000::numeric * credit_nano_usd * 10))::bigint
$$;

create function public.transcribe_claim(p jsonb, daily_ms integer, minute_limit integer)
returns jsonb language plpgsql security invoker set search_path = public as $$
declare
  j transcribe_jobs;
  e transcribe_jobs;
  used bigint;
  amount integer;
  r jsonb;
begin
  j := jsonb_populate_record(null::transcribe_jobs, p);
  if j.price_basis_points is distinct from 12500 then return jsonb_build_object('error','invalid_price'); end if;
  if j.measured_ms is null or j.measured_ms <= 0 or j.bound_ms is null or j.bound_ms < j.measured_ms then
    return jsonb_build_object('error','invalid_duration');
  end if;
  perform pg_advisory_xact_lock(hashtext('stt:' || j.user_id::text));
  select * into e from transcribe_jobs where id = j.id;
  if found then
    if e.user_id <> j.user_id or e.audio_hash <> j.audio_hash then return jsonb_build_object('error','request_mismatch'); end if;
    return jsonb_build_object('error','already_requested','state',e.state,'transcript',e.transcript,'billed_ms',e.billed_ms);
  end if;
  select f.lifetime_access into j.exempt from profiles f join plans l on l.id = f.plan_id
   where f.user_id = j.user_id and round(l.credit_usd * 1000000000) = j.credit_nano_usd;
  if not found then return jsonb_build_object('error','quote_changed'); end if;
  select coalesce(sum(coalesce(billed_ms, bound_ms)), 0) into used from transcribe_jobs
   where user_id = j.user_id and created_at > now() - interval '1 day' and state <> 'failed';
  if used + j.bound_ms > daily_ms then
    return jsonb_build_object('error','daily_limit','used_ms',used,'limit_ms',daily_ms);
  end if;
  amount := case when j.exempt then 0
    else ceil(transcribe_millicredits(j.bound_ms, j.hour_nano_usd, j.credit_nano_usd, j.price_basis_points) / 1000.0)::integer end;
  r := claim_reservation(j.user_id, j.id, j.model, amount, false, minute_limit, 0);
  if not coalesce((r->>'ok')::boolean, false) then return r; end if;
  insert into transcribe_jobs(id,user_id,audio_hash,model,tariff,hour_nano_usd,credit_nano_usd,price_basis_points,exempt,measured_ms,bound_ms,state)
    values(j.id,j.user_id,j.audio_hash,j.model,j.tariff,j.hour_nano_usd,j.credit_nano_usd,j.price_basis_points,j.exempt,j.measured_ms,j.bound_ms,'working');
  return jsonb_build_object('ok',true,'reserved',amount,'exempt',j.exempt);
end $$;

create function public.transcribe_finish(job text, p_billed_ms integer, p_transcript text, p_provider_request text)
returns jsonb language plpgsql security invoker set search_path = public as $$
declare
  j transcribe_jobs;
  m bigint;
  r jsonb;
begin
  select * into j from transcribe_jobs where id = job for update;
  if not found then return jsonb_build_object('error','not_found'); end if;
  if j.state = 'ready' then return jsonb_build_object('ok',true,'already',true,'charged',j.charged,'millicredits',j.millicredits); end if;
  if j.state <> 'working' then return jsonb_build_object('error','job_' || j.state); end if;
  if p_billed_ms is null or p_billed_ms < j.measured_ms or p_transcript is null then return jsonb_build_object('error','invalid_usage'); end if;
  m := case when j.exempt then 0 else transcribe_millicredits(p_billed_ms, j.hour_nano_usd, j.credit_nano_usd, j.price_basis_points) end;
  r := settle_usage(j.id, 0, 0, m, j.model, p_billed_ms::numeric * j.hour_nano_usd / 3600000 / 1000000000, p_provider_request);
  if not coalesce((r->>'ok')::boolean, false) or (r->>'already') is not null then
    return jsonb_build_object('error','settlement_unavailable');
  end if;
  update transcribe_jobs set state = 'ready', billed_ms = p_billed_ms, transcript = p_transcript, millicredits = m,
    charged = (r->>'charged')::integer, provider_request = p_provider_request, finished_at = now() where id = j.id;
  return jsonb_build_object('ok',true,'charged',(r->>'charged')::integer,'millicredits',m,'unpaid',(r->>'unpaid')::integer);
end $$;

create function public.transcribe_fail(job text, code text, uncertain boolean)
returns jsonb language plpgsql security invoker set search_path = public as $$
declare
  j transcribe_jobs;
  r jsonb;
begin
  select * into j from transcribe_jobs where id = job for update;
  if not found then return jsonb_build_object('error','not_found'); end if;
  if j.state <> 'working' then return jsonb_build_object('error','job_' || j.state); end if;
  r := release_credits(j.id);
  if not coalesce((r->>'ok')::boolean, false) then return jsonb_build_object('error','release_unavailable'); end if;
  update transcribe_jobs set state = case when uncertain then 'unknown' else 'failed' end, error = code, finished_at = now() where id = j.id;
  return jsonb_build_object('ok',true);
end $$;

create function public.transcribe_expire()
returns integer language plpgsql security invoker set search_path = public as $$
declare
  j transcribe_jobs;
  n integer := 0;
begin
  for j in select * from transcribe_jobs where state = 'working' and created_at < now() - interval '5 minutes' for update skip locked loop
    perform release_credits(j.id);
    update transcribe_jobs set state = 'unknown', error = 'reconciliation_required', finished_at = now() where id = j.id;
    n := n + 1;
  end loop;
  update transcribe_jobs set transcript = null where transcript is not null and finished_at < now() - interval '1 hour';
  return n;
end $$;

revoke execute on function public.transcribe_millicredits(bigint,bigint,bigint,integer), public.transcribe_claim(jsonb,integer,integer),
  public.transcribe_finish(text,integer,text,text), public.transcribe_fail(text,text,boolean), public.transcribe_expire() from public, anon, authenticated;
grant execute on function public.transcribe_millicredits(bigint,bigint,bigint,integer), public.transcribe_claim(jsonb,integer,integer),
  public.transcribe_finish(text,integer,text,text), public.transcribe_fail(text,text,boolean), public.transcribe_expire() to service_role;

select cron.schedule('pilot-transcribe-expire', '*/5 * * * *', 'select public.transcribe_expire()');
