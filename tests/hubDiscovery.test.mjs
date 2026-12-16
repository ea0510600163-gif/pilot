import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { makeSession } from '../src/main/integrations/genericAuth.ts'

const FOUND = {
  needsAuth: true,
  server: {
    authorizationEndpoint: 'https://auth.example/authorize',
    tokenEndpoint: 'https://auth.example/token'
  },
  scope: 'repo read:user'
}

const originalFetch = globalThis.fetch

function installFetch() {
  const calls = []
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url)
    calls.push({ url: u, method: init.method ?? 'GET' })
    if (u === 'https://api.githubcopilot.com/mcp/') {
      return new Response('unauthorized', {
        status: 401,
        headers: { 'www-authenticate': 'Bearer resource_metadata="https://api.githubcopilot.com/.well-known/oauth-protected-resource", scope="repo read:user"' }
      })
    }
    if (u.startsWith('https://api.githubcopilot.com/.well-known/')) {
      return Response.json({ authorization_servers: ['https://auth.example'], resource: 'https://api.githubcopilot.com/mcp/' })
    }
    if (u === 'https://auth.example/.well-known/oauth-authorization-server') {
      return Response.json({ authorization_endpoint: 'https://auth.example/authorize', token_endpoint: 'https://auth.example/token' })
    }
    throw new Error('unexpected fetch: ' + u)
  }
  return calls
}

test('تمرير نتيجة الاكتشاف يمنع اكتشافاً ثانياً داخل بناء الجلسة تماماً', async () => {
  const calls = installFetch()
  try {
    const session = await makeSession('github', 'http://127.0.0.1:48200/callback', { clientId: 'manual-id', clientSecret: 'manual-secret' }, undefined, { found: FOUND })
    assert.equal(calls.length, 0, 'لا طلبات شبكة حين يُمرَّر الاكتشاف')
    assert.equal(session.clientId, 'manual-id')
    assert.equal(session.server.authorizationEndpoint, 'https://auth.example/authorize')
    assert.equal(session.scope, 'repo read:user')
  } finally { globalThis.fetch = originalFetch }
})

test('بلا نتيجة ممرَّرة يُكتشف مرة واحدة فقط قبل رفض غياب endpoint التسجيل', async () => {
  const calls = installFetch()
  try {
    await assert.rejects(
      makeSession('github', 'http://127.0.0.1:48200/callback', undefined, undefined, undefined),
      /لا يدعم تسجيل العملاء التلقائي/
    )
    const probes = calls.filter((c) => c.url === 'https://api.githubcopilot.com/mcp/')
    assert.equal(probes.length, 1, 'مسح واحد للموصّل فقط')
    assert.equal(calls.length, 3, 'مسح + مورد محمي + بيانات خادم التفويض')
  } finally { globalThis.fetch = originalFetch }
})

test('المحور يمرّر نتيجة اكتشافه الوحيد إلى بناء الجلسة في كل محاولة', () => {
  const hub = readFileSync(new URL('../src/main/integrations/hub.ts', import.meta.url), 'utf8')
  assert.equal(hub.split('await discover(id, flow.signal)').length - 1, 1)
  assert.match(hub, /makeSession\(id, r\.redirectUri, manual, flow\.signal, sessionOpts\[attempt\]\)/)
  assert.match(hub, /\{ found \}/)
  assert.equal(hub.split('makeSession(').length - 1, 1, 'موقع استدعاء وحيد لبناء الجلسة')
  assert.match(hub, /function dedupRefresh/)
  assert.match(hub, /dedupRefresh\(`cred:\$\{id\}`/)
  assert.match(hub, /dedupRefresh\('supabase-token'/)
})
