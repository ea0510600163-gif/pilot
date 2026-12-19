import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

const state = { providers: [], keys: {}, defaultProvider: null, userId: null, token: 'token-1', refreshes: 0 }
globalThis.__dictationRoute = {
  listProviders: () => state.providers,
  getKey: (id) => state.keys[id] ?? '',
  getSettings: () => ({ defaultModel: state.defaultProvider ? { providerId: state.defaultProvider, modelId: 'm' } : null }),
  accountUserId: async () => state.userId,
  accountMadarHeaders: async () => {
    if (!state.token) throw new Error('account_required')
    return { apikey: 'publishable', authorization: `Bearer ${state.token}` }
  },
  scheduleAccountWalletRefresh: () => { state.refreshes++ }
}
const STUBS = {
  './store/providers': ['listProviders', 'getKey', 'getSettings'],
  './account': ['accountUserId', 'accountMadarHeaders', 'scheduleAccountWalletRefresh']
}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/src/main/transcribe.ts') && STUBS[specifier])
      return { url: 'data:text/javascript,' + encodeURIComponent(STUBS[specifier].map((n) => `export const ${n}=globalThis.__dictationRoute.${n};`).join('\n')), shortCircuit: true }
    return nextResolve(specifier, context)
  }
})

const { dictationAvailable, transcribeAudio } = await import('../../src/main/transcribe.ts')
const { MADAR_ENDPOINT, ACCOUNT_SERVICE_URL } = await import('../../src/shared/accountService.ts')
const { transcribeBoundSeconds, transcribeMillicredits, transcribedSeconds, transcribeMaxBytes } = await import('../../supabase/functions/_shared/transcribe.ts')

const PILOT = { id: 'pilot', name: 'Pilot', baseUrl: MADAR_ENDPOINT, apiStyle: 'openai', models: [{ id: 'pilot-1' }] }
const OPENAI = { id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', apiStyle: 'openai', models: [{ id: 'whisper-1' }] }
const webm = (size = 64) => { const b = Buffer.alloc(size, 7); b.set([0x1a, 0x45, 0xdf, 0xa3]); return b.toString('base64') }
const originalFetch = globalThis.fetch
let calls = []
function mockFetch(respond) {
  calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return respond(String(url), init)
  }
}
function reset(patch) {
  Object.assign(state, { providers: [], keys: {}, defaultProvider: null, userId: null, token: 'token-1', refreshes: 0 }, patch)
  globalThis.fetch = originalFetch
}

test('بلا مزوّد ولا حساب Pilot: الإملاء غير متاح والتفريغ يرفض قبل أي طلب', async () => {
  reset({ providers: [PILOT], defaultProvider: 'pilot' })
  mockFetch(() => { throw new Error('no network expected') })
  assert.equal(await dictationAvailable(), false)
  await assert.rejects(transcribeAudio(webm(), 'audio/webm', 'ar'), /^Error: dictation_unavailable$/)
  assert.equal(calls.length, 0)
})

test('مشترك Pilot فقط: الإملاء متاح ويُرسل الصوت إلى nt-transcribe بترويسة الحساب', async () => {
  reset({ providers: [PILOT], defaultProvider: 'pilot', userId: 'user-1' })
  mockFetch(() => Response.json({ text: '  مرحبا بالعالم ', charged: 1 }))
  assert.equal(await dictationAvailable(), true)
  assert.equal(await transcribeAudio(webm(), 'audio/webm;codecs=opus', 'ar'), 'مرحبا بالعالم')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, `${ACCOUNT_SERVICE_URL}/functions/v1/nt-transcribe`)
  assert.equal(calls[0].init.headers.authorization, 'Bearer token-1')
  assert.equal(calls[0].init.headers.apikey, 'publishable')
  const form = calls[0].init.body
  assert.equal(form.get('language'), 'ar')
  assert.equal(form.get('model'), null)
  assert.equal(form.get('file').type, 'audio/webm')
  assert.equal(form.get('file').name, 'dictation.webm')
  assert.equal(state.refreshes, 1)
})

test('مزوّد المستخدم الخاص يُقدَّم على Pilot ولا تُخصم أرصدة', async () => {
  reset({ providers: [PILOT, OPENAI], keys: { openai: 'sk-test' }, defaultProvider: 'pilot', userId: 'user-1' })
  mockFetch(() => Response.json({ text: 'hello' }))
  assert.equal(await transcribeAudio(webm(), 'audio/webm', 'en'), 'hello')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://api.openai.com/v1/audio/transcriptions')
  assert.equal(calls[0].init.body.get('model'), 'whisper-1')
  assert.equal(state.refreshes, 0)
})

test('أخطاء Pilot تصل برموز يفهمها الواجهة أو بالسبب الحقيقي', async () => {
  reset({ providers: [PILOT], userId: 'user-1' })
  mockFetch(() => Response.json({ error: 'insufficient_credits', available: 0, required: 2 }, { status: 402 }))
  await assert.rejects(transcribeAudio(webm(), 'audio/webm', 'ar'), /^Error: dictation_credits$/)
  mockFetch(() => Response.json({ error: 'unauthorized' }, { status: 401 }))
  await assert.rejects(transcribeAudio(webm(), 'audio/webm', 'ar'), /^Error: account_required$/)
  mockFetch(() => Response.json({ error: 'provider_500' }, { status: 502 }))
  await assert.rejects(transcribeAudio(webm(), 'audio/webm', 'ar'), /HTTP 502\): provider_500$/)
  mockFetch(() => Response.json({ nope: true }))
  await assert.rejects(transcribeAudio(webm(), 'audio/webm', 'ar'), /استجابة Pilot لتحويل الصوت غير صالحة/)
  state.token = null
  mockFetch(() => { throw new Error('no network expected') })
  await assert.rejects(transcribeAudio(webm(), 'audio/webm', 'ar'), /^Error: account_required$/)
  assert.equal(calls.length, 0)
})

test('تسجيل يتجاوز حد خدمة Pilot يُرفض محلياً قبل الرفع', async () => {
  reset({ providers: [PILOT], userId: 'user-1' })
  mockFetch(() => { throw new Error('no network expected') })
  await assert.rejects(transcribeAudio(webm(transcribeMaxBytes + 1), 'audio/webm', 'ar'), /كبير جداً/)
  assert.equal(calls.length, 0)
})

test('تسعير الإملاء: حجز من الحجم وتسوية بالمدة الفعلية بهامش Pilot Voice', () => {
  assert.equal(transcribeBoundSeconds(1), 1)
  assert.equal(transcribeBoundSeconds(80_000), 40)
  assert.throws(() => transcribeBoundSeconds(transcribeMaxBytes + 1), /invalid_size/)
  assert.throws(() => transcribeBoundSeconds(0), /invalid_size/)
  assert.equal(transcribeMillicredits(60, 0.4, 0.000696), 11974)
  assert.equal(transcribeMillicredits(5, 0.2, 0.000892), 390)
  assert.throws(() => transcribeMillicredits(5, 0, 0.000696), /invalid_rate/)
  assert.equal(transcribedSeconds({ audio_duration_secs: 4.8 }, 40), 4.8)
  assert.equal(transcribedSeconds({ words: [{ end: 1.2 }, { end: 4.1 }] }, 40), 4.1)
  assert.equal(transcribedSeconds({ text: '' }, 40), 40)
})
