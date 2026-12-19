import { adminClient, verifiedUser } from '../_shared/billing.ts'
import { env, json, planCreditUsd, preflight } from '../_shared/util.ts'

const REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i
const REQUEST_REJECTIONS = new Set([400, 401, 402, 403, 422, 429])
const MODEL = 'exa-search/lite'

function searchCharge(cost: number, marginBps: number, credit: number): number {
  const nanoCost = BigInt(Math.round(cost * 1e9))
  const rate = BigInt(Math.round(credit * 1e9)) * 10000n
  return Number((nanoCost * BigInt(10000 + marginBps) * 1000n + rate - 1n) / rate)
}

function string(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function searchInput(body: Record<string, unknown>) {
  const requestId = string(body.request_id, 37)
  const query = string(body.query, 501)
  const domains = Array.isArray(body.allowed_domains)
    ? [...new Set(body.allowed_domains.slice(0, 15).map((domain) => string(domain, 253).toLowerCase().replace(/^www\./, '')))] : []
  const count = Math.max(1, Math.min(10, Number.isInteger(body.max_results) ? Number(body.max_results) : 10))
  if (!REQUEST_ID.test(requestId) || !query || query.length > 500 || domains.some((domain) => !DOMAIN.test(domain))) return null
  return { requestId, query, domains, count }
}

function searchHits(raw: unknown[], domains: string[], count: number) {
  const results: Array<{ title: string; url: string; snippet: string; published: string }> = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const hit = item as Record<string, unknown>
    const url = URL.parse(string(hit.url, 4000))
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || seen.has(url.href)) continue
    if (domains.length && !domains.some((domain) => url.hostname === domain || url.hostname.endsWith(`.${domain}`))) continue
    seen.add(url.href)
    const highlights = Array.isArray(hit.highlights) ? hit.highlights.map((value) => string(value, 600)).filter(Boolean).join(' ') : ''
    results.push({
      title: string(hit.title, 240) || url.hostname, url: url.href, snippet: highlights.slice(0, 700) || string(hit.text, 700),
      published: string(hit.publishedDate, 32)
    })
    if (results.length >= count) break
  }
  return results
}

Deno.serve(async (req: Request): Promise<Response> => {
  const pre = preflight(req)
  if (pre) return pre
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405)
  try {
    const user = await verifiedUser(req)
    if (!user) return json({ error: 'unauthorized' }, 401)
    const key = env('EXA_API_KEY')
    const price = Number(env('EXA_SEARCH_LITE_USD'))
    const marginBps = Number(env('EXA_SEARCH_MARGIN_BPS', '-1'))
    if (!key || env('EXA_SEARCH_ENABLED') !== 'true' || !Number.isFinite(price) || price <= 0 ||
      !Number.isInteger(marginBps) || marginBps < 0 || marginBps > 10000) {
      return json({ error: 'search_disabled' }, 503)
    }
    const body: unknown = await req.json().catch(() => null)
    if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'invalid_query' }, 400)
    const input = searchInput(body as Record<string, unknown>)
    if (!input) return json({ error: 'invalid_query' }, 400)
    const { requestId } = input
    const admin = adminClient()
    const { data: profile, error: profileError } = await admin.from('profiles').select('plans(credit_usd)').eq('user_id', user.id).single()
    const credit = planCreditUsd(profile?.plans)
    if (profileError || credit === null) return json({ error: 'search_wallet_unavailable' }, 503)
    const multiplier = (10000 + marginBps) / 10000
    const ceiling = searchCharge(price, marginBps, credit)
    const reserve = Math.ceil(ceiling / 1000)
    if (!Number.isSafeInteger(ceiling) || reserve > 2147483647) return json({ error: 'invalid_search_price' }, 503)
    const { data: claim, error: claimError } = await admin.rpc('claim_reservation', {
      p_user: user.id, p_request_id: requestId, p_model: MODEL, p_amount: reserve,
      p_apply_daily: false, p_minute_limit: 60, p_daily_limit: 0
    })
    if (claimError?.code === '23505') return json({ error: 'duplicate_request', requestId }, 409)
    if (claimError) return json({ error: 'search_wallet_unavailable', requestId }, 503)
    if (!claim?.ok) {
      const code = claim?.error ?? 'search_wallet_unavailable'
      const status = code === 'duplicate_request' ? 409 : code.startsWith('insufficient_') ? 402 : code.endsWith('limit') || code === 'rate_limited' ? 429 : 503
      return json({ error: code, requestId, required: reserve, available: claim?.available }, status)
    }

    let upstream: Response
    try {
      upstream = await fetch('https://api.exa.ai/search', {
        method: 'POST',
        redirect: 'error',
        headers: { 'x-api-key': key, 'content-type': 'application/json' },
        body: JSON.stringify({ query: input.query, type: 'lite', numResults: input.count,
          includeDomains: input.domains.length ? input.domains : undefined, contents: { highlights: true } }),
        signal: AbortSignal.timeout(15_000)
      })
    } catch {
      return json({ error: 'search_usage_pending', requestId }, 503)
    }
    if (!upstream.ok) {
      await upstream.body?.cancel()
      if (!REQUEST_REJECTIONS.has(upstream.status)) return json({ error: 'search_usage_pending', requestId }, 503)
      const { data, error } = await admin.rpc('release_credits', { p_request_id: requestId })
      if (error || data?.ok !== true) return json({ error: 'search_release_pending', requestId }, 503)
      const code = upstream.status === 402 ? 'provider_out_of_credits' : upstream.status === 429 ? 'provider_rate_limited' : 'provider_rejected_search'
      return json({ error: code, requestId }, upstream.status === 429 ? 429 : 503)
    }

    const payload = await upstream.json().catch(() => null)
    const exaId = string(payload?.requestId, 200)
    const reported = payload?.costDollars?.total
    const cost = typeof reported === 'number' && Number.isFinite(reported) && reported >= 0 ? reported : price
    if (cost > price) return json({ error: 'search_cost_above_cap', requestId, exaId }, 503)
    const billedUsd = cost * multiplier
    const milli = searchCharge(cost, marginBps, credit)
    const args = { p_request_id: requestId, p_input_tokens: 0, p_output_tokens: 0, p_millicredits: milli,
      p_model: MODEL, p_provider_cost_usd: cost, p_generation_id: exaId || null }
    let settled = false
    for (let attempt = 0; attempt < 2 && !settled; attempt++) {
      const { data, error } = await admin.rpc('settle_usage', args)
      settled = !error && data?.ok === true && (!data.already || data.already === 'settled') && data.unpaid === 0
    }
    if (!settled) return json({ error: 'search_usage_pending', requestId, exaId }, 503)
    if (!Array.isArray(payload?.results)) return json({ error: 'search_response_invalid', requestId, exaId, credits: milli / 1000 }, 502)
    return json({ results: searchHits(payload.results, input.domains, input.count), provider: 'exa', requestId, exaId, credits: milli / 1000, providerCostUsd: cost, billedUsd })
  } catch {
    return json({ error: 'search_unavailable' }, 503)
  }
})
