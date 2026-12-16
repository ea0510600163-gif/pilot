import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

const docs = new Map()
const msgs = new Map()
const cloud = new Map()
const calls = []

const fakeDb = {
  get: (c, id) => docs.get(`${c}:${id}`) ?? undefined,
  put: (c, id, v) => { docs.set(`${c}:${id}`, v) },
  all: (c) => [...docs.entries()].filter(([k]) => k.startsWith(`${c}:`)).map(([, v]) => v),
  msgs: (id) => msgs.get(id) ?? [],
  msgReplace: (id, items) => { msgs.set(id, items) }
}

globalThis.__syncTest = {
  db: fakeDb,
  accountAccessToken: async () => 'test-token',
  accountUserId: async () => 'user-1'
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/src/main/accountSync.ts')) {
      if (specifier === './account')
        return { url: 'data:text/javascript,' + encodeURIComponent('export const accountAccessToken = globalThis.__syncTest.accountAccessToken; export const accountUserId = globalThis.__syncTest.accountUserId;'), shortCircuit: true }
      if (specifier === './logger')
        return { url: 'data:text/javascript,' + encodeURIComponent('export const log = { warn() {}, info() {}, error() {} };'), shortCircuit: true }
      if (specifier === './store/db')
        return { url: 'data:text/javascript,' + encodeURIComponent('export const db = () => globalThis.__syncTest.db;'), shortCircuit: true }
    }
    return nextResolve(specifier, context)
  }
})

const sync = await import('../src/main/accountSync.ts')
const originalFetch = globalThis.fetch
const HOUR = 3600_000
const DAY = 24 * HOUR

function installFetch() {
  globalThis.fetch = async (url, options = {}) => {
    const u = String(url)
    calls.push({ url: u, method: options.method ?? 'GET', body: options.body ?? null })
    if (u.includes('/rest/v1/user_chats') && (options.method ?? 'GET') === 'POST') {
      const row = JSON.parse(options.body)
      cloud.set(`${row.user_id}|${row.chat_id}`, row)
      return new Response(null, { status: 201 })
    }
    if (u.includes('/rest/v1/user_chats') && (options.method ?? 'GET') === 'DELETE') {
      const ids = /in\.\(([^)]*)\)/.exec(u)?.[1]?.split(',') ?? []
      for (const id of ids) cloud.delete(`user-1|${id}`)
      return new Response(null, { status: 204 })
    }
    if (u.includes('/rest/v1/user_chats')) {
      const params = new URL(u).searchParams
      const limit = Number(params.get('limit') ?? 200)
      const offset = Number(params.get('offset') ?? 0)
      const rows = [...cloud.values()].sort((a, b) => a.chat_id.localeCompare(b.chat_id)).slice(offset, offset + limit)
      return Response.json(rows)
    }
    throw new Error('unexpected fetch: ' + u)
  }
}

function reset() {
  docs.clear()
  msgs.clear()
  cloud.clear()
  calls.length = 0
}

function cloudRow(id, title, at, text) {
  return {
    user_id: 'user-1', chat_id: id, title,
    updated_at: new Date(at).toISOString(),
    data: { meta: { id, title, updatedAt: at }, messages: [{ role: 'user', content: [{ type: 'text', text }] }] }
  }
}

function seedLocal(id, title, updatedAt) {
  fakeDb.put('sessions', id, { id, title, updatedAt, projectId: null })
  msgs.set(id, [{ role: 'user', content: [{ type: 'text', text: 'محلية' }] }])
}

test('صف سحابي بتاريخ بعيد مستقبلي يُطبَّق حين لا توجد نسخة محلية تستبدلها', async () => {
  installFetch()
  try {
    reset()
    const at = Date.now() + 30 * DAY
    cloud.set('user-1|ses_absent', cloudRow('ses_absent', 'من جهاز آخر', at, 'سحابية'))
    const result = await sync.pullAccountChats()
    assert.equal(result.applied, 1)
    assert.equal(fakeDb.get('sessions', 'ses_absent').title, 'من جهاز آخر')
    assert.equal(msgs.get('ses_absent')[0].content[0].text, 'سحابية')
  } finally { globalThis.fetch = originalFetch }
})

test('صف سحابي بتاريخ بعيد مستقبلي لا يطغى على نسخة محلية موجودة ولا يُرفع فوقها', async () => {
  installFetch()
  try {
    reset()
    const cloudAt = Date.now() + 30 * DAY
    seedLocal('ses_skew', 'محلية أحدث فعلياً', cloudAt - 1000)
    cloud.set('user-1|ses_skew', cloudRow('ses_skew', 'سحابية منحرفة الساعة', cloudAt, 'منحرفة'))
    const result = await sync.pullAccountChats()
    assert.equal(result.applied, 0)
    assert.equal(fakeDb.get('sessions', 'ses_skew').title, 'محلية أحدث فعلياً')
    assert.equal(msgs.get('ses_skew')[0].content[0].text, 'محلية')
    const posts = calls.filter((c) => c.method === 'POST').map((c) => JSON.parse(c.body).chat_id)
    assert.equal(posts.includes('ses_skew'), false, 'لا يُرفع المحلي فوق السحابي المنحرف خلال نفس السحب')
    assert.equal(cloud.get('user-1|ses_skew').data.meta.title, 'سحابية منحرفة الساعة')
  } finally { globalThis.fetch = originalFetch }
})

test('صف سحابي مستقبلي ضمن مهلة أربع وعشرين ساعة يُطبَّق كالمعتاد', async () => {
  installFetch()
  try {
    reset()
    const now = Date.now()
    seedLocal('ses_soon', 'محلية قديمة', now - 60_000)
    cloud.set('user-1|ses_soon', cloudRow('ses_soon', 'سحابية قريبة المستقبل', now + 23 * HOUR, 'قريبة'))
    const result = await sync.pullAccountChats()
    assert.equal(result.applied, 1)
    assert.equal(fakeDb.get('sessions', 'ses_soon').title, 'سحابية قريبة المستقبل')
  } finally { globalThis.fetch = originalFetch }
})
