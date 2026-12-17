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

export async function refreshInstaller() {
  const root = 'https://github.com/ea0510600163-gif/pilot-billing/releases'
  const links = document.querySelectorAll(`a[href^="${root}/download/v"]`)
  const current = links[0]?.href.match(/\/download\/v(\d+\.\d+\.\d+)\//)?.[1]
  if (!current) return
  const response = await fetch(SUPABASE_URL + '/rest/v1/rpc/pilot_windows_version', {
    headers: { apikey: PUBLISHABLE_KEY }, cache: 'no-store', signal: AbortSignal.timeout(5000)
  })
  if (!response.ok) throw new Error(String(response.status))
  const version = await response.json()
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version) || version.localeCompare(current, 'en', { numeric: true }) <= 0) return
  for (const link of links) link.href = `${root}/download/v${version}/Pilot-Setup-${version}.exe`
  const tag = document.querySelector('[data-text="release"]')
  if (tag) tag.href = `${root}/tag/v${version}`
  const label = document.getElementById('version')
  if (label) label.textContent = 'v' + version
}
