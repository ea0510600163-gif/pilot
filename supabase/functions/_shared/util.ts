export const corsHeaders: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, content-type, x-client-info, apikey',
  'access-control-allow-methods': 'POST, OPTIONS'
}

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'content-type': 'application/json; charset=utf-8', ...headers }
  })
}

export function preflight(req: Request): Response | null {
  return req.method === 'OPTIONS' ? new Response(null, { headers: corsHeaders }) : null
}

export function timingSafeEqual(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a)
  const y = new TextEncoder().encode(b)
  if (x.length !== y.length) return false
  let diff = 0
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i]
  return diff === 0
}

export function env(name: string, fallback = ''): string {
  return Deno.env.get(name) ?? fallback
}

function keyFromDictionary(name: string): string {
  const raw = env(name)
  if (!raw) return ''
  const keys: unknown = JSON.parse(raw)
  if (!keys || typeof keys !== 'object' || Array.isArray(keys)) throw new Error('supabase_keys_invalid')
  const key = (keys as Record<string, unknown>).default
  return typeof key === 'string' ? key : ''
}

export function supabaseKeys(): { publishable: string; secret: string } {
  return {
    publishable: keyFromDictionary('SUPABASE_PUBLISHABLE_KEYS') || env('SUPABASE_ANON_KEY'),
    secret: keyFromDictionary('SUPABASE_SECRET_KEYS') || env('SUPABASE_SERVICE_ROLE_KEY')
  }
}

export interface ModelRates {
  inputPerMillion: number
  outputPerMillion: number
  fundingFee: number
}

export function modelRates(): ModelRates | null {
  const values = ['INPUT_COST_PER_MTOK', 'OUTPUT_COST_PER_MTOK', 'UPSTREAM_FUNDING_FEE'].map((name) => Deno.env.get(name)?.trim() ?? '')
  if (values.some((value) => !value)) return null
  const [inputPerMillion, outputPerMillion, fundingFee] = values.map(Number)
  if (![inputPerMillion, outputPerMillion, fundingFee].every(Number.isFinite) || inputPerMillion < 0 || outputPerMillion < 0 || fundingFee < 0 || fundingFee >= 1) return null
  return { inputPerMillion, outputPerMillion, fundingFee }
}

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3)
}

export function costUsd(inputTokens: number, outputTokens: number, rates: ModelRates): number {
  if (!Number.isSafeInteger(inputTokens) || inputTokens < 0 || !Number.isSafeInteger(outputTokens) || outputTokens < 0) {
    throw new Error('invalid_token_count')
  }
  return (inputTokens / 1_000_000) * rates.inputPerMillion + (outputTokens / 1_000_000) * rates.outputPerMillion
}

export function planCreditUsd(plans: unknown): number | null {
  const plan = Array.isArray(plans) ? plans[0] : plans
  const value = plan !== null && typeof plan === 'object' ? Number((plan as Record<string, unknown>).credit_usd) : NaN
  return Number.isFinite(value) && value > 0 ? value : null
}

export function millicreditsFor(providerUsd: number, rates: ModelRates, creditUsd: number): number {
  if (!Number.isFinite(providerUsd) || providerUsd < 0 || !Number.isFinite(creditUsd) || creditUsd <= 0) throw new Error('invalid_cost')
  return Math.ceil((providerUsd * (1 + rates.fundingFee) / creditUsd) * 1000)
}

export function creditsFor(inputTokens: number, outputTokens: number, rates: ModelRates, creditUsd: number): number {
  return Math.max(1, Math.ceil(millicreditsFor(costUsd(inputTokens, outputTokens, rates), rates, creditUsd) / 1000))
}
