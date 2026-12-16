// Mirror of SUPABASE_URL / ACCOUNT_PUBLISHABLE_KEY in src/shared/accountService.ts — this static site cannot import the TypeScript source, so keep both values identical by hand.
// The legacy anon key is the project's public API key: the modern sb_publishable_ key is currently rejected by the project gateway (401 Invalid API key).
export const SUPABASE_URL = 'https://odtsddwvillhlzrvsvqt.supabase.co'
export const PUBLISHABLE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im9kdHNkZHd2aWxsaGx6cnZzdnF0Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY2NDM2ODUsImV4cCI6MjExMjIxOTY4NX0.12ARKE2yGMI3lj-CglBjs57LKjytRvftzL7W6MWVGRs'
export const AUTH_ENABLED = true

export async function createCheckoutTicket(session, plan) {
  const response = await fetch(SUPABASE_URL + '/rest/v1/rpc/create_billing_checkout', {
    method: 'POST',
    headers: { apikey: PUBLISHABLE_KEY, authorization: 'Bearer ' + session, 'content-type': 'application/json' },
    body: JSON.stringify({ p_plan: plan }),
    signal: AbortSignal.timeout(8000)
  })
  if (response.status === 401) return null
  const ticket = await response.json()
  if (!response.ok || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(ticket ?? '')) throw new Error('missing_ticket')
  return ticket
}
