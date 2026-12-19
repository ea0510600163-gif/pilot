import { SUPABASE_URL, PUBLISHABLE_KEY } from './config.js?v=121'

export const planDescriptions = {
  starter: ['للمهام الخفيفة والتجربة المنتظمة.', 'For light tasks and trying things out.'],
  plus: ['للعمل اليومي على مشروع أو اثنين.', 'For everyday work on a project or two.'],
  pro: ['للمشاريع الكبيرة والجلسات الطويلة.', 'For big projects and long sessions.']
}

export async function fetchPlans() {
  const response = await fetch(SUPABASE_URL + '/rest/v1/rpc/get_billing_catalog', {
    method: 'POST',
    headers: { apikey: PUBLISHABLE_KEY, 'content-type': 'application/json' },
    body: '{}',
    signal: AbortSignal.timeout(8000)
  })
  if (!response.ok) throw new Error('catalog')
  const data = await response.json()
  if (!Array.isArray(data)) throw new Error('catalog')
  const plans = data.filter((plan) => plan && plan.interval === 'month' && typeof plan.id === 'string' &&
    typeof plan.name === 'string' && Number.isSafeInteger(plan.price_usd_cents) && plan.price_usd_cents > 0 &&
    Number.isSafeInteger(plan.credits) && plan.credits > 0)
  if (!plans.length) throw new Error('catalog')
  return plans
}
