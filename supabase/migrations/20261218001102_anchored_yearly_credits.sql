create or replace function public.gumroad_credits_due(
  p_entitlement integer, p_retained integer, p_amount integer, p_state text, p_months integer, p_paid timestamptz
)
returns integer
language sql
stable
set search_path = ''
set "TimeZone" to 'UTC'
as $$
  select case
    when p_state in ('refunded', 'disputed') or p_amount <= 0 or p_months not in (1, 12) then 0
    else floor(p_entitlement::numeric * p_retained / p_amount *
      (select count(*) from generate_series(0, p_months - 1) as cycle(i)
       where i = 0 or p_paid + make_interval(months => i) <= now())
      / p_months)::integer
  end;
$$;

revoke all on function public.gumroad_credits_due(integer, integer, integer, text, integer, timestamptz) from public, anon, authenticated;
grant execute on function public.gumroad_credits_due(integer, integer, integer, text, integer, timestamptz) to service_role;
