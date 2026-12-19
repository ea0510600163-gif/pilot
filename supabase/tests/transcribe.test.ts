import assert from 'node:assert/strict'
import { PGlite } from 'npm:@electric-sql/pglite@0.3.14'
import { billedMs, transcribeDailyMs, transcribeMinuteLimit, transcribePriceBasisPoints, transcribeToleranceMs } from '../functions/_shared/transcribe.ts'

const user = '3c4f1d2a-8e7b-4a51-9a0e-0f7c2b9d6e11'
const owner = '7a1e9c40-2b3d-4f8e-8c6a-5d4b3a291f00'
const starterNano = 696000
const elevenlabs = { minMs: 0, stepMs: 1000 }
const groqLike = { minMs: 10_000, stepMs: 1000 }
const hourNano = 200_000_000

Deno.test('Pilot dictation reserves an upper bound, charges real cost x1.25 rounded up, and never double charges', async () => {
  const db = new PGlite()
  try {
    await db.exec(
      'create role anon; create role authenticated; create role service_role bypassrls;' +
        'create schema auth;' +
        'create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz, is_anonymous boolean not null default false);' +
        "create function auth.uid() returns uuid language sql stable as 'select nullif(current_setting(''request.jwt.claim.sub'', true), '''')::uuid';" +
        'grant usage on schema auth to authenticated, anon;'
    )
    const read = (file: string) => Deno.readTextFile(new URL('../migrations/' + file, import.meta.url))
    await db.exec((await read('202612070001_subscriptions_core.sql')).replace('create extension if not exists pgcrypto;', ''))
    for (const file of [
      '20261207155741_verified_gumroad_payments.sql',
      '20261208172716_settle_credit_overages.sql',
      '20261209100000_owner_lifetime_access.sql',
      '20261209130000_atomic_claim_and_capped_settle.sql',
      '20261209130100_enable_checkout.sql',
      '20261217030000_fair_usage_pricing.sql',
      '20261217040000_plan_credit_value_and_yearly.sql',
      '20261217050000_yearly_checkout_gate.sql',
      '20261218001102_anchored_yearly_credits.sql'
    ])
      await db.exec((await read(file)).split('create extension if not exists pg_cron;')[0])
    await db.exec((await read('20261219210000_pilot_transcribe.sql')).split('select cron.schedule')[0])
    await db.query('insert into auth.users(id,email,email_confirmed_at) values ($1,$2,now()), ($3,$4,now())', [user, 'u@example.test', owner, 'o@example.test'])
    await db.query("update public.profiles set plan_id='starter', credits=100, reserved=0, credit_fraction=0 where user_id=$1", [user])
    await db.query("update public.profiles set plan_id='starter', credits=0, reserved=0, lifetime_access=true where user_id=$1", [owner])

    type Row = Record<string, unknown>
    const one = async (sql: string, params: unknown[] = []) => (await db.query<{ r: Row }>(sql, params)).rows[0].r
    const profile = async (id = user) =>
      (await db.query<{ credits: number; reserved: number; credit_fraction: number }>('select credits,reserved,credit_fraction from public.profiles where user_id=$1', [id])).rows[0]
    const job = (id: string, measured: number, rule = elevenlabs, who = user, audio = 'a') => ({
      id,
      user_id: who,
      audio_hash: audio.repeat(64),
      model: 'stt:scribe_v2',
      tariff: 'elevenlabs-2026-11',
      hour_nano_usd: hourNano,
      credit_nano_usd: starterNano,
      price_basis_points: transcribePriceBasisPoints,
      measured_ms: measured,
      bound_ms: billedMs(measured + transcribeToleranceMs, rule)
    })
    const claim = (p: Row, daily = transcribeDailyMs) =>
      one('select public.transcribe_claim($1::jsonb,$2,$3) as r', [JSON.stringify(p), daily, transcribeMinuteLimit])
    const finish = (id: string, billed: number, text = 'نص') => one('select public.transcribe_finish($1,$2,$3,$4) as r', [id, billed, text, 'tr-' + id])
    const fail = (id: string, uncertain = false) => one('select public.transcribe_fail($1,$2,$3) as r', [id, 'provider_500', uncertain])
    const milli = async (ms: number) => Number((await one('select public.transcribe_millicredits($1,$2,$3,$4) as r', [ms, hourNano, starterNano, 12500])))

    const realCostCredits = (ms: number) => (ms / 3_600_000) * 0.2 / 0.000696
    assert.equal(await milli(5000), Math.ceil(realCostCredits(5000) * 1.25 * 1000))
    assert.equal(await milli(5000), 499)
    assert.equal(await milli(60_000), 5987)

    const first = await claim(job('seg-0001', 5000))
    assert.deepEqual(first, { ok: true, reserved: 1, exempt: false })
    assert.deepEqual(await profile(), { credits: 100, reserved: 1, credit_fraction: 0 })
    const settled = await finish('seg-0001', billedMs(5000, elevenlabs))
    assert.equal(settled.ok, true)
    assert.equal(settled.millicredits, 499)
    assert.equal(settled.charged, 0)
    assert.deepEqual(await profile(), { credits: 100, reserved: 0, credit_fraction: 499 })

    assert.equal((await finish('seg-0001', 5000)).already, true)
    const retry = await claim(job('seg-0001', 5000))
    assert.equal(retry.error, 'already_requested')
    assert.equal(retry.state, 'ready')
    assert.equal(retry.transcript, 'نص')
    assert.equal((await claim(job('seg-0001', 5000, elevenlabs, user, 'b'))).error, 'request_mismatch')
    assert.deepEqual(await profile(), { credits: 100, reserved: 0, credit_fraction: 499 })

    for (let i = 2; i <= 12; i++) {
      const id = 'seg-' + String(i).padStart(4, '0')
      assert.equal((await claim(job(id, 5000))).ok, true)
      assert.equal((await finish(id, 5000)).ok, true)
    }
    assert.deepEqual(await profile(), { credits: 95, reserved: 0, credit_fraction: 988 })
    const charged = (await db.query<{ n: number }>("select sum(credits_charged)::int as n from public.usage_events where model='stt:scribe_v2'")).rows[0].n
    const owed = charged * 1000 + 988
    assert.equal(owed, 12 * 499)
    assert.ok(owed / 1000 >= realCostCredits(60_000) * 1.25)

    assert.equal((await claim(job('seg-groq', 5000, groqLike))).ok, true)
    const groq = await finish('seg-groq', billedMs(5000, groqLike))
    assert.equal(groq.millicredits, await milli(10_000))
    assert.equal(groq.millicredits, 998)

    const before = await profile()
    assert.equal((await claim(job('seg-fail', 5000))).ok, true)
    assert.equal((await profile()).reserved, before.reserved + 1)
    assert.deepEqual(await fail('seg-fail'), { ok: true })
    assert.deepEqual(await profile(), before)
    assert.equal((await finish('seg-fail', 5000)).error, 'job_failed')
    assert.equal((await claim(job('seg-fail', 5000))).state, 'failed')
    assert.equal((await db.query<{ status: string }>("select status from public.usage_events where request_id='seg-fail'")).rows[0].status, 'released')

    assert.equal((await claim(job('seg-under', 5000))).ok, true)
    assert.equal((await finish('seg-under', 4000)).error, 'invalid_usage')
    assert.deepEqual(await fail('seg-under', true), { ok: true })

    await db.query('update public.profiles set credits=0, credit_fraction=0 where user_id=$1', [user])
    const broke = await claim(job('seg-broke', 5000))
    assert.equal(broke.error, 'insufficient_credits')
    assert.equal((await db.query('select 1 from public.transcribe_jobs where id=$1', ['seg-broke'])).rows.length, 0)
    await db.query('update public.profiles set credits=100 where user_id=$1', [user])

    assert.equal((await claim({ ...job('seg-quote', 5000), credit_nano_usd: 864000 })).error, 'quote_changed')
    assert.equal((await claim({ ...job('seg-price', 5000), price_basis_points: 10000 })).error, 'invalid_price')

    const used = Number((await one("select coalesce(sum(coalesce(billed_ms,bound_ms)),0) as r from public.transcribe_jobs where user_id=$1 and state<>'failed'", [user])))
    const daily = used + 6000 + 5999
    assert.equal((await claim(job('seg-day-1', 5000), daily)).ok, true)
    const capped = await claim(job('seg-day-2', 5000), daily)
    assert.equal(capped.error, 'daily_limit')
    assert.equal(capped.limit_ms, daily)
    assert.deepEqual(await fail('seg-day-1'), { ok: true })
    assert.equal((await claim(job('seg-day-3', 5000), daily)).ok, true)

    const free = await claim(job('seg-owner', 5000, elevenlabs, owner))
    assert.deepEqual(free, { ok: true, reserved: 0, exempt: true })
    const ownerSettle = await finish('seg-owner', 5000)
    assert.equal(ownerSettle.millicredits, 0)
    assert.equal(ownerSettle.charged, 0)
    assert.deepEqual(await profile(owner), { credits: 0, reserved: 0, credit_fraction: 0 })

    await db.query("update public.transcribe_jobs set created_at=now()-interval '10 minutes' where id='seg-day-3'")
    await db.query("update public.transcribe_jobs set finished_at=now()-interval '2 hours' where id='seg-0001'")
    assert.equal(Number(await one('select public.transcribe_expire() as r')), 1)
    assert.equal((await db.query<{ state: string }>("select state from public.transcribe_jobs where id='seg-day-3'")).rows[0].state, 'unknown')
    assert.equal((await db.query<{ status: string }>("select status from public.usage_events where request_id='seg-day-3'")).rows[0].status, 'released')
    assert.equal((await db.query<{ transcript: string | null }>("select transcript from public.transcribe_jobs where id='seg-0001'")).rows[0].transcript, null)
    assert.equal((await profile()).reserved, 0)
  } finally {
    await db.close()
  }
})
