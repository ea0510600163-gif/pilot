alter table public.voice_jobs
  add column price_basis_points integer not null default 10000
  check (price_basis_points in (10000, 12500));

create function public.voice_claim(p jsonb, budget integer, amount integer, p_price_basis_points integer)
returns jsonb language plpgsql security invoker set search_path = public as $$
declare
  r jsonb;
begin
  if p_price_basis_points is distinct from 12500 then
    return jsonb_build_object('error','invalid_voice_price');
  end if;
  r := voice_claim(p,budget,amount);
  if (r->>'ok')::boolean then
    update voice_jobs set price_basis_points=p_price_basis_points where id=p->>'id';
  end if;
  return r;
end $$;

revoke execute on function public.voice_claim(jsonb,integer,integer,integer) from public,anon,authenticated;
grant execute on function public.voice_claim(jsonb,integer,integer,integer) to service_role;

create or replace function public.voice_finish(job text)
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
  m := ceil(j.units::numeric*j.unit_nano_usd*j.price_basis_points/(j.credit_nano_usd*10));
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
