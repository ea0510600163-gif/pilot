import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import '../helpers/electronHooks.mjs'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '../_shared/billing.ts' && context.parentURL?.endsWith('/nt-search/index.ts')) {
      return nextResolve('data:text/javascript,export const adminClient = () => globalThis.exaAdmin; export const verifiedUser = async (req) => req.headers.get("authorization") === "Bearer pilot-test" ? { id: "customer" } : null', context)
    }
    if (specifier === '../account' && context.parentURL?.endsWith('/tools/web.ts')) {
      return nextResolve('data:text/javascript,export const accountAccessToken = async () => "pilot-test"', context)
    }
    return nextResolve(specifier, context)
  }
})

test('Exa Lite uses the Pilot wallet, applies margin to observed cost and never retries an upstream search', async (t) => {
  const config = new Map([['EXA_API_KEY', 'exa-test-private'], ['EXA_SEARCH_LITE_USD', '0.004'],
    ['EXA_SEARCH_ENABLED', 'false'], ['EXA_SEARCH_MARGIN_BPS', '500']])
  const calls = []
  const claimed = new Set()
  let claimError = 'insufficient_credits'
  let upstreamStatus = 200
  let handler
  globalThis.Deno = { env: { get: (name) => config.get(name) }, serve: (fn) => { handler = fn } }
  globalThis.exaAdmin = {
    from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: { plans: { credit_usd: 0.001 } } }) }) }) }),
    async rpc(name, fields) {
      calls.push({ name, fields })
      if (name === 'claim_reservation') {
        if (claimError) return { data: { ok: false, error: claimError, available: 0 } }
        if (claimed.has(fields.p_request_id)) return { error: { code: '23505' } }
        claimed.add(fields.p_request_id)
      }
      return { data: { ok: true, unpaid: 0 } }
    }
  }
  t.after(() => {
    delete globalThis.Deno
    delete globalThis.exaAdmin
  })
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    const url = new URL(target)
    if (url.pathname === '/functions/v1/nt-search') {
      assert.equal(new Headers(init.headers).has('x-api-key'), false)
      return handler(new Request(url, init))
    }
    assert.equal(url.href, 'https://api.exa.ai/search')
    assert.equal(new Headers(init.headers).get('x-api-key'), 'exa-test-private')
    calls.push({ name: 'provider', body: JSON.parse(init.body) })
    if (upstreamStatus !== 200) return new Response(null, { status: upstreamStatus })
    return Response.json({ requestId: 'exa-result', costDollars: { total: 0.003 }, results: [
      { title: 'مرجع رسمي', url: 'https://source.gov.sa/news', publishedDate: '2026-12-01', highlights: ['تفاصيل البحث'] },
      { title: 'Outside filter', url: 'https://unrelated.example/news' }
    ] })
  })

  await import('../../supabase/functions/nt-search/index.ts')
  const { webTools } = await import('../../src/main/tools/web.ts')
  const tool = webTools.find((value) => value.name === 'web_search')
  const run = (callId) => tool.run({ query: 'الأخبار التقنية السعودية', allowed_domains: ['gov.sa'] },
    { sessionId: 'exa-test', callId, signal: AbortSignal.timeout(10000) })

  assert.match((await run('disabled')).content, /غير مفعّل/)
  assert.deepEqual(calls, [])
  config.set('EXA_SEARCH_ENABLED', 'true')
  assert.match((await run('paid-denied')).content, /رصيد البحث/)
  assert.deepEqual(calls.map(({ name }) => name), ['claim_reservation'])
  assert.equal(calls[0].fields.p_amount, 5)

  calls.length = 0
  claimError = null
  const found = await run('paid-success')
  assert.match(found.content, /الاستخدام: 3.15 نقطة/)
  assert.match(found.content, /مرجع رسمي.*2026-12-01/)
  assert.doesNotMatch(found.content, /unrelated/)
  assert.deepEqual(calls.map(({ name }) => name), ['claim_reservation', 'provider', 'settle_usage'])
  assert.deepEqual(calls[1].body, { type: 'lite', query: 'الأخبار التقنية السعودية', numResults: 10,
    includeDomains: ['gov.sa'], contents: { highlights: true } })
  assert.equal(calls[2].fields.p_millicredits, 3150)
  assert.equal(calls[2].fields.p_provider_cost_usd, 0.003)
  assert.equal((await run('paid-success')).isError, true)
  assert.equal(calls.filter(({ name }) => name === 'provider').length, 1)

  calls.length = 0
  upstreamStatus = 402
  assert.match((await run('provider-empty')).content, /رصيد البحث لدى Exa/)
  assert.deepEqual(calls.map(({ name }) => name), ['claim_reservation', 'provider', 'release_credits'])
})
