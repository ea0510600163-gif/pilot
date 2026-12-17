alter table public.billing_products add column yearly_checkout_enabled boolean not null default false;

drop function public.get_billing_catalog();
create function public.get_billing_catalog()
returns table(id text, name text, price_usd_cents integer, yearly_price_usd_cents integer, credits integer, "interval" text, checkout_available boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id, p.name, p.price_usd_cents,
         case when coalesce(b.checkout_enabled and b.yearly_checkout_enabled, false) then p.yearly_price_usd_cents end,
         p.credits, p.interval,
         coalesce(b.checkout_enabled and p.gumroad_product_id is not null, false)
    from public.plans p
    left join public.billing_products b on b.plan_id = p.id
   where p.active
   order by p.sort;
$$;

revoke all on function public.get_billing_catalog() from public, anon, authenticated;
grant execute on function public.get_billing_catalog() to anon, authenticated, service_role;
