-- Plan economics from scripts/pricing.mjs (card payment, Gumroad 10% + $0.50, card 2.9% + $0.30 on a
-- price carrying up to 20% tax, OpenRouter 5.5% funding fee). credit_usd is the real dollars one credit
-- buys, so total cost per month after every fee is $1.90 / $4.20 / $7.50 at full use.
-- Yearly memberships cost 12 x monthly minus 20% (Starter, Plus) or 30% (Pro); their credits are released
-- one month at a time so a refund or chargeback never outruns what was granted.

alter table public.plans
  add column credit_usd numeric(12, 9),
  add column yearly_price_usd_cents integer check (yearly_price_usd_cents is null or yearly_price_usd_cents > 0);

update public.plans set credit_usd = 0.000696, credits = 28 where id = 'free';
update public.plans set credit_usd = 0.000696, credits = 1000, yearly_price_usd_cents = 2870 where id = 'starter';
update public.plans set credit_usd = 0.000864, credits = 3000, yearly_price_usd_cents = 5750 where id = 'plus';
update public.plans set credit_usd = 0.000892, credits = 6000, yearly_price_usd_cents = 8392 where id = 'pro';

alter table public.plans alter column credit_usd set not null;
alter table public.plans add constraint plans_credit_usd_positive check (credit_usd > 0);

update public.welcome_credit_policy set daily_credit_budget = 2800 where singleton;

alter table public.gumroad_payments
  add column months smallint not null default 1 check (months in (1, 12));

alter table public.usage_events
  add column provider_cost_usd numeric(14, 8) check (provider_cost_usd is null or provider_cost_usd >= 0),
  add column generation_id text;

create function public.gumroad_credits_due(
  p_entitlement integer, p_retained integer, p_amount integer, p_state text, p_months integer, p_paid timestamptz
)
returns integer
language sql
stable
set search_path = ''
set "TimeZone" to 'UTC'
as $$
  select case
    when p_state in ('refunded', 'disputed') or p_amount <= 0 then 0
    else floor(
      p_entitlement::numeric * p_retained / p_amount
      * least(p_months, greatest(0, (extract(year from age(now(), p_paid)) * 12 + extract(month from age(now(), p_paid)))::integer) + 1)
      / p_months
    )::integer
  end;
$$;

revoke all on function public.gumroad_credits_due(integer, integer, integer, text, integer, timestamptz) from public, anon, authenticated;
grant execute on function public.gumroad_credits_due(integer, integer, integer, text, integer, timestamptz) to service_role;

create or replace function public.apply_gumroad_payment(p_payment jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
set "TimeZone" to 'UTC'
as $function$
declare
  v_sale text := p_payment->>'sale_id';
  v_subscription text := p_payment->>'subscription_id';
  v_paid timestamptz := (p_payment->>'paid_at')::timestamptz;
  v_seen timestamptz := (p_payment->>'observed_at')::timestamptz;
  v_cancelled timestamptz := (p_payment->>'cancelled_at')::timestamptz;
  v_state text := p_payment->>'state';
  v_cancelled_observation timestamptz;
  v_amount integer := (p_payment->>'amount_cents')::integer;
  v_retained integer := (p_payment->>'retained_cents')::integer;
  v_provider_status text := p_payment->>'provider_status';
  v_email text := lower(trim(p_payment->>'email'));
  v_ticket uuid := (p_payment->>'ticket')::uuid;
  v_months integer := coalesce((p_payment->>'months')::integer, 1);
  v_plan public.plans;
  v_payment public.gumroad_payments;
  v_latest public.gumroad_payments;
  v_membership public.subscriptions;
  v_existing_owner uuid;
  v_owner uuid;
  v_credits integer;
  v_delta integer;
  v_result jsonb;
  v_status text;
  v_period_end timestamptz;
begin
  if v_months not in (1, 12) then
    return jsonb_build_object('status', 'unsupported_recurrence');
  end if;

  select * into v_plan from public.plans
   where gumroad_product_id = p_payment->>'product_id' and interval = 'month' and price_usd_cents > 0;
  if not found then
    return jsonb_build_object('status', 'unknown_product');
  end if;

  perform pg_advisory_xact_lock(hashtextextended('gumroad-subscription:' || v_subscription, 0));

  select * into v_payment from public.gumroad_payments where sale_id = v_sale for update;
  if found and (v_payment.subscription_id <> v_subscription or v_payment.plan_id <> v_plan.id or v_payment.months <> v_months) then
    raise exception 'conflicting_payment_identity';
  end if;

  if v_payment.observed_at > v_seen then
    return jsonb_build_object('status', 'stale');
  end if;

  if v_payment.state = 'refunded' then
    v_state := 'refunded';
    v_retained := 0;
  end if;

  select * into v_membership from public.subscriptions where gumroad_subscription_id = v_subscription;
  if found and v_membership.plan_id <> v_plan.id then
    raise exception 'conflicting_subscription_plan';
  end if;
  v_existing_owner := coalesce(v_membership.user_id, v_payment.user_id);
  if v_existing_owner is not null and not exists (select 1 from public.profiles where user_id = v_existing_owner) then
    return jsonb_build_object('status', 'owner_closed');
  end if;

  v_owner := v_existing_owner;
  if v_owner is null and v_ticket is not null then
    select t.user_id into v_owner
      from public.billing_checkout_tickets t
      join auth.users u on u.id = t.user_id
     where t.id = v_ticket and t.plan_id = v_plan.id and t.email = v_email
       and (t.sale_id is null or t.sale_id = v_sale)
       and v_paid between t.expires_at - interval '35 minutes' and t.expires_at
       and u.email_confirmed_at is not null and u.is_anonymous = false
     for update of t;

    if v_owner is not null then
      update public.billing_checkout_tickets set sale_id = v_sale where id = v_ticket;
    end if;
  end if;

  if v_owner is null and not coalesce((p_payment->>'renewal')::boolean, false) then
    select min(u.id::text)::uuid into v_owner
      from auth.users u
     where lower(u.email) = v_email and u.email_confirmed_at is not null and u.is_anonymous = false
    having count(*) = 1;
  end if;

  if v_owner is not null then
    insert into public.profiles(user_id, email, plan_id)
    select id, email, 'free' from auth.users where id = v_owner
    on conflict (user_id) do nothing;
    perform 1 from public.profiles where user_id = v_owner for update;
    if not found then
      raise exception 'wallet_missing';
    end if;
  end if;

  v_credits := coalesce(v_payment.entitlement, v_plan.credits * v_months);
  v_delta := case when v_owner is null then 0
    else public.gumroad_credits_due(v_credits, v_retained, v_amount, v_state, v_months, v_paid) end
    - coalesce(v_payment.applied, 0);

  insert into public.gumroad_payments(
    sale_id, subscription_id, plan_id, user_id, buyer_email, amount_cents, retained_cents,
    paid_at, observed_at, cancelled_at, provider_status, state, entitlement, applied, revision, months
  ) values (
    v_sale, v_subscription, v_plan.id, v_owner, case when v_owner is null then v_email end,
    v_amount, v_retained,
    v_paid, v_seen, v_cancelled, v_provider_status, v_state, v_credits,
    coalesce(v_payment.applied, 0) + v_delta,
    coalesce(v_payment.revision, 0) + (v_delta <> 0)::integer,
    v_months
  )
  on conflict (sale_id) do update set
    user_id = excluded.user_id, buyer_email = excluded.buyer_email,
    observed_at = excluded.observed_at, cancelled_at = excluded.cancelled_at, provider_status = excluded.provider_status,
    state = excluded.state, retained_cents = excluded.retained_cents, applied = excluded.applied, revision = excluded.revision
  returning * into v_payment;

  if v_owner is null then
    return jsonb_build_object('status', 'pending_account');
  end if;

  if v_delta <> 0 then
    v_result := public.grant_credits(
      v_owner, v_delta, 'gumroad_payment', v_sale || ':' || v_payment.revision::text,
      jsonb_build_object('sale_id', v_sale, 'plan_id', v_plan.id, 'state', v_state, 'months', v_months));
    if v_result->>'ok' is distinct from 'true' or (v_result->>'granted')::integer is distinct from v_delta then
      raise exception 'credit_write_failed';
    end if;
  end if;

  select * into v_latest from public.gumroad_payments
   where subscription_id = v_subscription and user_id = v_owner
   order by paid_at desc, sale_id desc limit 1;

  select provider_status, cancelled_at into v_provider_status, v_cancelled_observation
    from public.gumroad_payments where subscription_id = v_subscription
   order by observed_at desc, sale_id desc limit 1;

  v_status := case when v_latest.state in ('refunded', 'disputed') then v_latest.state else v_provider_status end;
  v_period_end := coalesce(v_cancelled_observation, v_latest.paid_at + make_interval(months => v_latest.months));
  insert into public.subscriptions(user_id, plan_id, gumroad_subscription_id, gumroad_sale_id, status, current_period_end, cancelled_at)
  values (v_owner, v_plan.id, v_subscription, v_latest.sale_id, v_status, v_period_end, v_cancelled_observation)
  on conflict (gumroad_subscription_id) where gumroad_subscription_id is not null do update
    set gumroad_sale_id = excluded.gumroad_sale_id, status = excluded.status,
        current_period_end = excluded.current_period_end, cancelled_at = excluded.cancelled_at, updated_at = now();

  select * into v_membership from public.subscriptions where user_id = v_owner
   order by (status in ('active', 'cancelled', 'past_due') and current_period_end > now()) desc,
            current_period_end desc nulls last, id limit 1;

  update public.profiles
     set plan_id = v_membership.plan_id,
         subscription_status = case when v_membership.status = 'ended' then 'cancelled' else v_membership.status end,
         current_period_end = v_membership.current_period_end, updated_at = now()
   where user_id = v_owner;

  return jsonb_build_object('status', 'applied', 'delta', v_delta);
end;
$function$;

create function public.release_yearly_credits()
returns integer
language plpgsql
security definer
set search_path = ''
set "TimeZone" to 'UTC'
as $function$
declare
  v_sale text;
  v_payment public.gumroad_payments;
  v_delta integer;
  v_result jsonb;
  v_released integer := 0;
begin
  for v_sale in
    select sale_id from public.gumroad_payments
     where months > 1 and user_id is not null and state in ('paid', 'partial_refund') and applied < entitlement
     order by paid_at
  loop
    select * into v_payment from public.gumroad_payments where sale_id = v_sale;
    perform pg_advisory_xact_lock(hashtextextended('gumroad-subscription:' || v_payment.subscription_id, 0));
    select * into v_payment from public.gumroad_payments where sale_id = v_sale for update;
    continue when v_payment.state not in ('paid', 'partial_refund')
      or not exists (select 1 from public.profiles where user_id = v_payment.user_id);

    v_delta := public.gumroad_credits_due(v_payment.entitlement, v_payment.retained_cents, v_payment.amount_cents,
      v_payment.state, v_payment.months, v_payment.paid_at) - v_payment.applied;
    continue when v_delta <= 0;

    update public.gumroad_payments
       set applied = applied + v_delta, revision = revision + 1
     where sale_id = v_sale
     returning * into v_payment;

    v_result := public.grant_credits(
      v_payment.user_id, v_delta, 'gumroad_payment', v_sale || ':' || v_payment.revision::text,
      jsonb_build_object('sale_id', v_sale, 'plan_id', v_payment.plan_id, 'state', v_payment.state, 'months', v_payment.months));
    if v_result->>'ok' is distinct from 'true' or (v_result->>'granted')::integer is distinct from v_delta then
      raise exception 'credit_write_failed';
    end if;
    v_released := v_released + v_delta;
  end loop;
  return v_released;
end;
$function$;

revoke all on function public.release_yearly_credits() from public, anon, authenticated;
grant execute on function public.release_yearly_credits() to service_role;

drop function public.get_billing_catalog();
create function public.get_billing_catalog()
returns table(id text, name text, price_usd_cents integer, yearly_price_usd_cents integer, credits integer, "interval" text, checkout_available boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id, p.name, p.price_usd_cents, p.yearly_price_usd_cents, p.credits, p.interval,
         coalesce(b.checkout_enabled and p.gumroad_product_id is not null, false)
    from public.plans p
    left join public.billing_products b on b.plan_id = p.id
   where p.active
   order by p.sort;
$$;

revoke all on function public.get_billing_catalog() from public, anon, authenticated;
grant execute on function public.get_billing_catalog() to anon, authenticated, service_role;

drop function public.settle_usage(text, integer, integer, bigint, text);
create function public.settle_usage(
  p_request_id text, p_input_tokens integer, p_output_tokens integer, p_millicredits bigint,
  p_model text default null, p_provider_cost_usd numeric default null, p_generation_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = 'public'
as $function$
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
         provider_cost_usd = p_provider_cost_usd,
         generation_id = p_generation_id,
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
        'provider_cost_usd', p_provider_cost_usd,
        'generation_id', p_generation_id,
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
$function$;

revoke all on function public.settle_usage(text, integer, integer, bigint, text, numeric, text) from public, anon, authenticated;
grant execute on function public.settle_usage(text, integer, integer, bigint, text, numeric, text) to service_role;

create extension if not exists pg_cron;
select cron.schedule('nt-release-yearly-credits', '7 * * * *', 'select public.release_yearly_credits()');
