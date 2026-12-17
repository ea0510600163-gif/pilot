-- Fair usage pricing
--   * 1 credit = $0.0018 of measured provider cost (CREDIT_COST_USD secret).
--     Every plan keeps ~40% gross margin: Starter $2.99 -> 1,000 credits ($1.80),
--     Plus $5.99 -> 2,000 credits ($3.60), Pro $9.99 -> 3,300 credits ($5.94).
--   * Welcome grant: 11 credits ($0.0198 of model cost) => ~50 new users per $1.
--   * Requests are charged their exact cost in millicredits. The sub-credit
--     remainder is carried in profiles.credit_fraction instead of rounding every
--     request up to a whole credit.

update public.plans set credits = 11 where id = 'free';
update public.plans set credits = 1000 where id = 'starter';
update public.plans set credits = 2000 where id = 'plus';
update public.plans set credits = 3300 where id = 'pro';

update public.welcome_credit_policy set daily_credit_budget = 1100 where singleton;

alter table public.profiles
  add column if not exists credit_fraction integer not null default 0
  check (credit_fraction >= 0 and credit_fraction < 1000);

create or replace function public.settle_usage(
  p_request_id text,
  p_input_tokens integer,
  p_output_tokens integer,
  p_millicredits bigint,
  p_model text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  u public.usage_events;
  v_balance integer;
  v_reserved integer;
  v_fraction integer;
  v_total bigint;
  v_requested integer;
  v_charge integer;
  v_unpaid integer;
  v_available bigint;
  v_input_tokens integer;
  v_output_tokens integer;
begin
  select * into u
    from public.usage_events
   where request_id = p_request_id
   for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'unknown_request');
  end if;
  if u.status <> 'reserved' then
    return jsonb_build_object('ok', true, 'already', u.status, 'charged', u.credits_charged, 'unpaid', u.unpaid_credits);
  end if;

  select credits, reserved, credit_fraction
    into v_balance, v_reserved, v_fraction
    from public.profiles
   where user_id = u.user_id
   for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'no_profile');
  end if;

  v_total := v_fraction::bigint + greatest(coalesce(p_millicredits, 0), 0);
  v_requested := least(v_total / 1000, 2147483647)::integer;
  v_fraction := (v_total % 1000)::integer;
  v_available := greatest(v_balance::bigint - v_reserved::bigint + u.credits_charged::bigint, 0);
  v_charge := least(v_requested::bigint, u.credits_charged::bigint, v_available)::integer;
  v_unpaid := v_requested - v_charge;
  v_input_tokens := greatest(coalesce(p_input_tokens, 0), 0);
  v_output_tokens := greatest(coalesce(p_output_tokens, 0), 0);

  update public.profiles
     set reserved = greatest(reserved - u.credits_charged, 0),
         credits = credits - v_charge,
         credit_fraction = v_fraction,
         updated_at = now()
   where user_id = u.user_id
   returning credits, reserved into v_balance, v_reserved;

  update public.usage_events
     set status = 'settled',
         input_tokens = v_input_tokens,
         output_tokens = v_output_tokens,
         credits_charged = v_charge,
         unpaid_credits = v_unpaid,
         model = p_model,
         settled_at = now()
   where id = u.id;

  if v_charge > 0 then
    insert into public.credit_ledger (user_id, delta, reason, ref, balance_after, meta)
    values (
      u.user_id, -v_charge, 'usage', p_request_id, v_balance,
      jsonb_build_object(
        'input_tokens', v_input_tokens,
        'output_tokens', v_output_tokens,
        'model', p_model,
        'millicredits', greatest(coalesce(p_millicredits, 0), 0),
        'unpaid_credits', v_unpaid
      )
    )
    on conflict do nothing;
  end if;

  return jsonb_build_object(
    'ok', true,
    'requested', v_requested,
    'charged', v_charge,
    'unpaid', v_unpaid,
    'balance', v_balance,
    'available', greatest(v_balance::bigint - v_reserved::bigint, 0)
  );
end;
$$;

revoke all on function public.settle_usage(text, integer, integer, bigint, text) from public, anon, authenticated;
grant execute on function public.settle_usage(text, integer, integer, bigint, text) to service_role;
