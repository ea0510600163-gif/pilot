import assert from 'node:assert/strict'
import { PGlite } from 'npm:@electric-sql/pglite@0.3.14'
import { normalizePayment } from '../functions/_shared/billing.ts'
import { creditsFor, millicreditsFor, modelRates, planCreditUsd, supabaseKeys } from '../functions/_shared/util.ts'

const starter = 'JRwNtPP8qpc0xs9_qttjPw=='
const buyer = '9f9b651e-31e4-4f60-be44-af9edab52d03'
const other = '596a3bf6-709f-4f8e-9864-0e78307ea0a8'
const newBuyer = '4b35f916-78d5-4b8b-9e55-115ac9a284bd'
const email = 'customer@example.test'
const instant = '2026-12-07T12:00:00.000Z'

Deno.test('credit rates are explicit and charge measured cost plus the funding fee at the plan credit value', () => {
  Deno.env.delete('INPUT_COST_PER_MTOK')
  Deno.env.delete('OUTPUT_COST_PER_MTOK')
  Deno.env.delete('UPSTREAM_FUNDING_FEE')
  assert.equal(modelRates(), null)

  Deno.env.set('INPUT_COST_PER_MTOK', '0')
  Deno.env.set('OUTPUT_COST_PER_MTOK', '0')
  Deno.env.set('UPSTREAM_FUNDING_FEE', '0.055')
  const freeRates = modelRates()
  assert.ok(freeRates)
  assert.equal(creditsFor(1000, 2000, freeRates, 0.000696), 1)

  Deno.env.set('INPUT_COST_PER_MTOK', '0.07')
  Deno.env.set('OUTPUT_COST_PER_MTOK', '0.35')
  const museRates = modelRates()
  assert.ok(museRates)
  assert.equal(creditsFor(1_000_000, 1_000_000, museRates, 0.000844), 525)
  assert.equal(millicreditsFor(0.002, museRates, 0.000844), 2500)
  assert.throws(() => millicreditsFor(-1, museRates, 0.000696))
  assert.equal(planCreditUsd({ credit_usd: '0.000864' }), 0.000864)
  assert.equal(planCreditUsd([{ credit_usd: 0.000892 }]), 0.000892)
  assert.equal(planCreditUsd({ credit_usd: 0 }), null)
  assert.equal(planCreditUsd(null), null)

  Deno.env.set('UPSTREAM_FUNDING_FEE', '1')
  assert.equal(modelRates(), null)
})

Deno.test('Supabase key dictionaries and legacy key variables are both supported', () => {
  Deno.env.delete('SUPABASE_ANON_KEY')
  Deno.env.delete('SUPABASE_SERVICE_ROLE_KEY')
  Deno.env.set('SUPABASE_PUBLISHABLE_KEYS', '{"default":"publishable-test"}')
  Deno.env.set('SUPABASE_SECRET_KEYS', '{"default":"secret-test"}')
  assert.deepEqual(supabaseKeys(), { publishable: 'publishable-test', secret: 'secret-test' })

  Deno.env.delete('SUPABASE_PUBLISHABLE_KEYS')
  Deno.env.delete('SUPABASE_SECRET_KEYS')
  Deno.env.set('SUPABASE_ANON_KEY', 'legacy-publishable-test')
  Deno.env.set('SUPABASE_SERVICE_ROLE_KEY', 'legacy-secret-test')
  assert.deepEqual(supabaseKeys(), { publishable: 'legacy-publishable-test', secret: 'legacy-secret-test' })
})

Deno.test('Gumroad sale verification, recurring membership and refunds', () => {
  const subscriber = { id: 'subscription', product_id: starter, purchase_ids: ['receipt'], recurrence: 'monthly', status: 'alive' }
  const sale = {
    id: 'receipt',
    product_id: starter,
    seller_id: 'seller',
    subscription_id: subscriber.id,
    is_recurring_billing: true,
    price: 299,
    currency: 'usd',
    paid: true,
    created_at: instant,
    purchase_email: ' Customer@Example.Test ',
    url_params: { nt_checkout: buyer }
  }
  assert.equal(normalizePayment(sale, subscriber, instant)?.email, email)
  assert.equal(normalizePayment(sale, subscriber, instant)?.ticket, buyer)
  assert.equal(normalizePayment(sale, { ...subscriber, purchase_ids: [] }, instant), null)
  assert.equal(normalizePayment(sale, { ...subscriber, product_id: 'wrong' }, instant), null)
  assert.equal(normalizePayment(sale, { ...subscriber, recurrence: 'yearly' }, instant)?.months, 12)
  assert.equal(normalizePayment(sale, subscriber, instant)?.months, 1)
  assert.equal(normalizePayment(sale, { ...subscriber, recurrence: 'quarterly' }, instant), null)
  assert.equal(normalizePayment(sale, { ...subscriber, recurrence: 'constructor' }, instant), null)
  assert.equal(normalizePayment({ ...sale, paid: false }, subscriber, instant), null)
  assert.equal(normalizePayment({ ...sale, price: 0 }, subscriber, instant), null)
  assert.equal(normalizePayment({ ...sale, refunded: true }, subscriber, instant)?.retained_cents, 0)
  assert.equal(normalizePayment({ ...sale, partially_refunded: true, amount_refundable_in_currency: '1.99' }, subscriber, instant)?.retained_cents, 199)
  assert.throws(() => normalizePayment({ ...sale, partially_refunded: true, amount_refundable_in_currency: 'bad' }, subscriber, instant))
  assert.equal(normalizePayment({ ...sale, disputed: true }, subscriber, instant)?.state, 'disputed')
  assert.equal(normalizePayment({ ...sale, disputed: true, dispute_won: true }, subscriber, instant)?.state, 'paid')
  assert.equal(normalizePayment(sale, { ...subscriber, status: 'pending_cancellation' }, instant)?.provider_status, 'cancelled')
})

Deno.test('wallet transaction grants once, reverses receipts and enforces ownership and permissions', async () => {
  const db = new PGlite()
  try {
    await db.exec(
      "create role anon; create role authenticated; create role service_role bypassrls;" +
      "create schema auth;" +
      "create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz, is_anonymous boolean not null default false);" +
      "create function auth.uid() returns uuid language sql stable as 'select nullif(current_setting(''request.jwt.claim.sub'', true), '''')::uuid';" +
      "grant usage on schema auth to authenticated, anon;"
    )
    const base = await Deno.readTextFile(new URL('../migrations/202612070001_subscriptions_core.sql', import.meta.url))
    const migration = await Deno.readTextFile(new URL('../migrations/20261207155741_verified_gumroad_payments.sql', import.meta.url))
    const overages = await Deno.readTextFile(new URL('../migrations/20261208172716_settle_credit_overages.sql', import.meta.url))
    const ownerAccess = await Deno.readTextFile(new URL('../migrations/20261209100000_owner_lifetime_access.sql', import.meta.url))
    const cappedSettle = await Deno.readTextFile(new URL('../migrations/20261209130000_atomic_claim_and_capped_settle.sql', import.meta.url))
    await db.exec(base.replace('create extension if not exists pgcrypto;', ''))
    await db.exec(migration)
    await db.exec(overages)
    await db.exec(ownerAccess)
    await db.exec(cappedSettle)
    assert.equal((await db.query('select * from public.get_billing_catalog()')).rows.length, 4)
    assert.ok((await db.query<{ checkout_available: boolean }>('select * from public.get_billing_catalog()')).rows.every((plan) => !plan.checkout_available))
    await db.query('insert into auth.users(id,email,email_confirmed_at) values ($1,$2,now()), ($3,$4,now())', [buyer, email, other, 'other@example.test'])

    const payment = {
      sale_id: 'receipt-1', subscription_id: 'subscription-1', product_id: starter,
      email, amount_cents: 299, retained_cents: 299, state: 'paid', provider_status: 'active',
      paid_at: instant, observed_at: instant
    }
    const apply = async (overrides: Record<string, unknown> = {}) =>
      (await db.query<{ ok: { status: string; delta?: number } }>(
        'select public.apply_gumroad_payment($1::jsonb) as ok', [JSON.stringify({ ...payment, ...overrides })])).rows[0].ok
    const balance = async (id = buyer) =>
      (await db.query<{ credits: number }>('select credits from public.profiles where user_id = $1', [id])).rows[0].credits

    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [buyer])
    await db.exec('set role authenticated')
    assert.equal((await db.query<{ result: { status: string } }>("select public.claim_welcome_credits(repeat('a',64)) as result")).rows[0].result.status, 'granted')
    assert.equal((await db.query<{ result: { status: string } }>("select public.claim_welcome_credits(repeat('b',64)) as result")).rows[0].result.status, 'already_claimed')
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [other])
    assert.equal((await db.query<{ result: { status: string } }>("select public.claim_welcome_credits(repeat('a',64)) as result")).rows[0].result.status, 'already_claimed')
    await db.exec('reset role')
    assert.equal((await apply({ product_id: 'unknown' })).status, 'unknown_product')
    assert.equal((await apply()).delta, 1000)
    assert.equal((await apply()).delta, 0)
    assert.equal(await balance(), 1100)
    assert.equal((await apply({ state: 'partial_refund', retained_cents: 150, observed_at: '2026-12-08T12:00:00Z' })).delta, -499)
    assert.equal((await apply({ state: 'disputed', retained_cents: 0, observed_at: '2026-12-09T12:00:00Z' })).delta, -501)
    assert.equal((await apply({ state: 'partial_refund', retained_cents: 150, observed_at: '2026-12-10T12:00:00Z' })).delta, 501)
    assert.equal((await apply({ state: 'refunded', retained_cents: 0, observed_at: '2026-12-11T12:00:00Z' })).delta, -501)
    assert.equal((await apply({ state: 'paid' })).status, 'stale')
    assert.equal((await apply({ state: 'paid', observed_at: '2026-12-12T12:00:00Z' })).delta, 0)
    assert.equal(await balance(), 100)
    assert.equal((await apply({ sale_id: 'renewal', email: 'other@example.test', renewal: true,
      paid_at: '2027-01-07T12:00:00Z', observed_at: '2027-01-07T12:00:00Z' })).delta, 1000)
    assert.equal(await balance(other), 0)
    assert.equal(await balance(), 1100)
    assert.equal((await apply({ state: 'refunded', retained_cents: 0, provider_status: 'cancelled',
      cancelled_at: '2027-02-07T12:00:00Z', observed_at: '2027-01-09T12:00:00Z' })).delta, 0)
    assert.equal((await db.query<{ subscription_status: string }>('select subscription_status from public.profiles where user_id = $1', [buyer])).rows[0].subscription_status, 'cancelled')
    assert.equal(await balance(), 1100)

    const missing = { sale_id: 'receipt-2', subscription_id: 'subscription-2', email: 'new@example.test' }
    assert.equal((await apply(missing)).status, 'pending_account')
    await db.query('insert into auth.users(id,email,email_confirmed_at) values ($1,$2,now())', [newBuyer, missing.email])
    assert.equal((await apply(missing)).delta, 1000)
    assert.equal(await balance(newBuyer), 1000)

    const allowed = await db.query<{ value: boolean }>(
      "select has_function_privilege('authenticated','public.apply_gumroad_payment(jsonb)','EXECUTE') as value")
    assert.equal(allowed.rows[0].value, false)
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [buyer])
    await db.exec('set role authenticated')
    await assert.rejects(db.query("select public.create_billing_checkout('starter')"), /checkout_unavailable/)
    await db.exec('reset role')
    await db.query("update public.billing_products set checkout_enabled = true where plan_id = 'starter'")
    await db.exec('set role authenticated')
    const request = () => db.query<{ ticket: string }>("select public.create_billing_checkout('starter') as ticket")
    const ticket = (await request()).rows[0].ticket
    assert.equal((await request()).rows[0].ticket, ticket)
    await db.exec('reset role')
    const purchase = await apply({ sale_id: 'receipt-3', subscription_id: 'subscription-3',
      email: 'other@example.test', ticket, paid_at: new Date().toISOString(), observed_at: new Date().toISOString() })
    assert.equal(purchase.delta, 1000)
    assert.equal(await balance(), 1100)
    assert.equal(await balance(other), 1000)

    const overageBuyer = 'e0502d3b-9193-4c8c-9c0d-d7f77e9b3a1a'
    const limitedBuyer = '790af37b-d150-43b0-9f98-2a6c59789cf3'
    await db.query('insert into auth.users(id,email,email_confirmed_at) values ($1,$2,now()), ($3,$4,now())',
      [overageBuyer, 'overage@example.test', limitedBuyer, 'limited@example.test'])
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [overageBuyer])
    await db.exec('set role authenticated')
    assert.equal((await db.query<{ result: { status: string } }>("select public.claim_welcome_credits(repeat('c',64)) as result")).rows[0].result.status, 'granted')
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [limitedBuyer])
    assert.equal((await db.query<{ result: { status: string } }>("select public.claim_welcome_credits(repeat('d',64)) as result")).rows[0].result.status, 'granted')
    await db.exec('reset role')
    const reserve = async (user: string, amount: number, request: string) =>
      (await db.query<{ result: { ok: boolean; available?: number } }>(
        'select public.reserve_credits($1,$2,$3) as result', [user, amount, request])).rows[0].result
    const settle = async (request: string, credits: number) =>
      (await db.query<{ result: { ok: boolean; charged: number; unpaid: number; balance: number } }>(
        'select public.settle_credits($1,12,24,$2,$3) as result', [request, credits, 'subq-savant-1.4'])).rows[0].result

    assert.equal((await reserve(overageBuyer, 20, 'settle-overage')).ok, true)
    const overage = await settle('settle-overage', 40)
    assert.equal(overage.ok, true)
    assert.equal(overage.charged, 20)
    assert.equal(overage.unpaid, 20)
    assert.equal(overage.balance, 80)
    assert.equal(await balance(overageBuyer), 80)

    assert.equal((await reserve(limitedBuyer, 80, 'other-request')).available, 20)
    assert.equal((await reserve(limitedBuyer, 20, 'settle-limited')).available, 0)
    const limited = await settle('settle-limited', 80)
    assert.equal(limited.ok, true)
    assert.equal(limited.charged, 20)
    assert.equal(limited.unpaid, 60)
    assert.equal(limited.balance, 80)
    assert.equal(await balance(limitedBuyer), 80)
    assert.equal((await db.query<{ reserved: number }>(
      'select reserved from public.profiles where user_id = $1', [limitedBuyer])).rows[0].reserved, 80)
    const settledUsage = (await db.query<{ credits_charged: number; unpaid_credits: number; status: string }>(
      "select credits_charged, unpaid_credits, status from public.usage_events where request_id = 'settle-limited'"))
      .rows[0]
    assert.equal(settledUsage.credits_charged, 20)
    assert.equal(settledUsage.unpaid_credits, 60)
    assert.equal(settledUsage.status, 'settled')
    assert.equal((await settle('settle-limited', 80)).charged, 20)
    assert.equal(await balance(limitedBuyer), 80)
    assert.equal((await db.query<{ result: { released: number } }>(
      "select public.release_credits('other-request') as result")).rows[0].result.released, 80)
    assert.equal((await db.query<{ reserved: number }>(
      'select reserved from public.profiles where user_id = $1', [limitedBuyer])).rows[0].reserved, 0)

    const claim = async (user: string, amount: number, request: string, minuteLimit = 20) =>
      (await db.query<{ result: { ok: boolean; error?: string; available?: number } }>(
        'select public.claim_reservation($1,$2,$3,$4,false,$5,40) as result',
        [user, request, 'subq-savant-1.4', amount, minuteLimit])).rows[0].result
    const claimed = await claim(overageBuyer, 10, 'claim-capped')
    assert.equal(claimed.ok, true)
    assert.equal(claimed.available, 70)
    assert.equal((await claim(overageBuyer, 1000, 'claim-too-big')).error, 'insufficient_credits')
    assert.equal((await claim(overageBuyer, 1, 'claim-rate', 1)).error, 'rate_limited')
    const cappedClaim = await settle('claim-capped', 50)
    assert.equal(cappedClaim.charged, 10)
    assert.equal(cappedClaim.unpaid, 40)
    assert.equal(await balance(overageBuyer), 70)
    for (const file of [
      '20261209130100_enable_checkout.sql',
      '20261217030000_fair_usage_pricing.sql',
      '20261217040000_plan_credit_value_and_yearly.sql',
      '20261217050000_yearly_checkout_gate.sql',
      '20261218001102_anchored_yearly_credits.sql'
    ]) {
      const sql = await Deno.readTextFile(new URL('../migrations/' + file, import.meta.url))
      await db.exec(sql.split('create extension if not exists pg_cron;')[0])
    }
    await db.exec('update public.billing_products set yearly_checkout_enabled = true')
    const catalog = await db.query<{ id: string; credits: number; yearly_price_usd_cents: number; gumroad_product_id: string }>(
      'select c.*, p.gumroad_product_id from public.get_billing_catalog() c join public.plans p using (id) where c.checkout_available')
    assert.deepEqual(catalog.rows.map(p => [p.id, p.credits, p.yearly_price_usd_cents]).sort(),
      [['plus', 3000, 5750], ['pro', 6000, 8392], ['starter', 1000, 2870]])

    const upgradeBuyer = '864cf5d3-c72a-4672-8e45-228693b6221d'
    const upgradeEmail = 'upgrade@example.test'
    await db.query('insert into auth.users(id,email,email_confirmed_at) values ($1,$2,now())', [upgradeBuyer, upgradeEmail])
    const paidOn = (daysAgo: number) => new Date(Date.now() - daysAgo * 86400000).toISOString()
    const monthlyStarter = {
      sale_id: 'upgrade-starter', subscription_id: 'upgrade-sub-starter', email: upgradeEmail,
      paid_at: paidOn(2), observed_at: paidOn(2)
    }
    assert.equal((await apply(monthlyStarter)).delta, 1000)
    assert.equal((await claim(upgradeBuyer, 400, 'upgrade-usage')).ok, true)
    const usage = await db.query<{ result: { charged: number } }>(
      'select public.settle_usage($1,12,24,$2,$3) as result', ['upgrade-usage', 400000, 'subq-savant-1.4'])
    assert.equal(usage.rows[0].result.charged, 400)
    assert.equal(await balance(upgradeBuyer), 600)

    const pro = catalog.rows.find(plan => plan.id === 'pro')!
    const monthlyPro = {
      sale_id: 'upgrade-pro', subscription_id: 'upgrade-sub-pro', product_id: pro.gumroad_product_id,
      email: upgradeEmail, amount_cents: 999, retained_cents: 999, paid_at: paidOn(1), observed_at: paidOn(1)
    }
    assert.equal((await apply(monthlyPro)).delta, 6000)
    assert.equal((await apply(monthlyPro)).delta, 0)
    assert.equal(await balance(upgradeBuyer), 6600)
    const selectedPlan = async () => (await db.query<{ plan_id: string }>(
      'select plan_id from public.profiles where user_id = $1', [upgradeBuyer])).rows[0].plan_id
    assert.equal(await selectedPlan(), 'pro')
    assert.deepEqual((await db.query('select plan_id, status from public.subscriptions where user_id = $1 order by plan_id',
      [upgradeBuyer])).rows, [{ plan_id: 'pro', status: 'active' }, { plan_id: 'starter', status: 'active' }])

    const starterRenewal = { ...monthlyStarter, sale_id: 'upgrade-starter-renewal', renewal: true, paid_at: paidOn(0), observed_at: paidOn(0) }
    assert.equal((await apply(starterRenewal)).delta, 1000)
    assert.equal(await balance(upgradeBuyer), 7600)
    assert.equal(await selectedPlan(), 'starter')

    for (const plan of catalog.rows) {
      const annual = {
        sale_id: 'annual-' + plan.id, subscription_id: 'sub-' + plan.id, product_id: plan.gumroad_product_id,
        months: 12, amount_cents: plan.yearly_price_usd_cents, retained_cents: plan.yearly_price_usd_cents,
        paid_at: new Date().toISOString(), observed_at: new Date().toISOString()
      }
      const before = await balance()
      assert.equal((await apply(annual)).delta, plan.credits)
      assert.equal((await apply(annual)).delta, 0)
      await db.query("update public.gumroad_payments set paid_at = date_trunc('month', now()) - interval '2 months' where sale_id = $1", [annual.sale_id])
      await db.exec('select public.release_yearly_credits(); select public.release_yearly_credits()')
      assert.equal(await balance(), before + plan.credits * 3)
      assert.equal((await apply({ ...annual, state: 'refunded', retained_cents: 0 })).delta, -plan.credits * 3)
      assert.equal(await balance(), before)
    }
    const anchored = await Deno.readTextFile(new URL('../migrations/20261218001102_anchored_yearly_credits.sql', import.meta.url))
    for (const [paid, asOf, expected] of [
      ['2027-01-31', '2027-02-27', 1000], ['2027-01-31', '2027-02-28', 2000],
      ['2028-01-31', '2028-02-29', 2000], ['2028-01-31', '2028-03-30', 2000],
      ['2028-01-31', '2028-03-31', 3000], ['2028-01-31', '2030-01-31', 12000]
    ]) {
      await db.exec(anchored.replace('now()', "'" + asOf + "'::timestamptz"))
      const due = await db.query<{ credits: number }>("select public.gumroad_credits_due(12000, 2870, 2870, 'paid', 12, $1) credits", [paid])
      assert.equal(due.rows[0].credits, expected, String(asOf))
    }
  } finally {
    await db.close()
  }
})
