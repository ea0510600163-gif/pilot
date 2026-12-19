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
const { billedMs, opusDurationMs, transcribeTariff, transcribeMaxBytes, transcribePriceBasisPoints } = await import('../../supabase/functions/_shared/transcribe.ts')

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
  assert.match(form.get('request_id'), /^[0-9a-f-]{36}$/)
  assert.equal(state.refreshes, 1)
})

test('انقطاع الشبكة يعيد المحاولة مرة واحدة بنفس معرّف المقطع فلا يُخصم مرتين', async () => {
  reset({ providers: [PILOT], userId: 'user-1' })
  let n = 0
  mockFetch(() => { if (n++ === 0) throw new TypeError('fetch failed'); return Response.json({ text: 'نص', charged: 0, cached: true }) })
  assert.equal(await transcribeAudio(webm(), 'audio/webm', 'ar'), 'نص')
  assert.equal(calls.length, 2)
  assert.equal(calls[0].init.body.get('request_id'), calls[1].init.body.get('request_id'))
  assert.equal(state.refreshes, 0)
  mockFetch(() => Response.json({ text: 'أ', charged: 1 }))
  await transcribeAudio(webm(), 'audio/webm', 'ar')
  const first = calls[0].init.body.get('request_id')
  await transcribeAudio(webm(), 'audio/webm', 'ar')
  assert.notEqual(calls[1].init.body.get('request_id'), first)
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
  await assert.rejects(transcribeAudio(webm(), 'audio/webm', 'ar'), /^Error: dictation_service$/)
  mockFetch(() => Response.json({ error: 'daily_limit', limit_ms: 7200000 }, { status: 429 }))
  await assert.rejects(transcribeAudio(webm(), 'audio/webm', 'ar'), /^Error: dictation_daily_limit$/)
  mockFetch(() => Response.json({ error: 'rate_limited' }, { status: 429 }))
  await assert.rejects(transcribeAudio(webm(), 'audio/webm', 'ar'), /^Error: dictation_rate_limited$/)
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

const vsize = (n) => (n < 127 ? [0x80 | n] : [0x40 | (n >> 8), n & 0xff])
const el = (id, body) => [...id, ...vsize(body.length), ...body]
const unknownSize = [0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]
const opus20ms = [0xf8, 1, 2, 3]
function webmOpus(blocks, { clusterMs = 0, codec = 'A_OPUS', laced = false } = {}) {
  const tracks = el([0x16, 0x54, 0xae, 0x6b], el([0xae], el([0x86], [...Buffer.from(codec)])))
  const timecode = el([0xe7], [(clusterMs >> 16) & 0xff, (clusterMs >> 8) & 0xff, clusterMs & 0xff])
  const simple = Array.from({ length: blocks }, (_, i) => el([0xa3], [0x81, ((i * 20) >> 8) & 0xff, (i * 20) & 0xff, laced ? 0x82 : 0x80, ...opus20ms])).flat()
  return Uint8Array.from([...el([0x1a, 0x45, 0xdf, 0xa3], [0x42, 0x86, 0x81, 0x01]), 0x18, 0x53, 0x80, 0x67, ...unknownSize, ...tracks, 0x1f, 0x43, 0xb6, 0x75, ...unknownSize, ...timecode, ...simple])
}
function oggPage(packets, granule, seq) {
  const lacing = packets.flatMap((p) => [...Array(Math.floor(p.length / 255)).fill(255), p.length % 255])
  const head = Buffer.alloc(27)
  head.write('OggS', 0, 'latin1')
  head.writeBigUInt64LE(BigInt(granule), 6)
  head.writeUInt32LE(7, 14)
  head.writeUInt32LE(seq, 18)
  head[26] = lacing.length
  return [...head, ...lacing, ...packets.flat()]
}
function oggOpus(packets, granule = packets * 960) {
  const opusHead = [...Buffer.from('OpusHead'), 1, 1, 0x38, 0x01, 0x80, 0xbb, 0, 0, 0, 0, 0]
  const opusTags = [...Buffer.from('OpusTags'), 0, 0, 0, 0, 0, 0, 0, 0]
  return Uint8Array.from([...oggPage([opusHead], 0, 0), ...oggPage([opusTags], 0, 1), ...oggPage(Array.from({ length: packets }, () => opus20ms), granule, 2)])
}

test('الخادم يقيس مدة Opus الحقيقية من الإطارات قبل أي طلب للمزوّد', () => {
  assert.equal(opusDurationMs(webmOpus(250)), 5000)
  assert.equal(opusDurationMs(oggOpus(250)), 5000)
  assert.equal(opusDurationMs(oggOpus(250, 48000 * 60)), 60000)
  assert.equal(opusDurationMs(webmOpus(250, { clusterMs: 3_600_000 })), 3_600_000 + 5000)
  assert.equal(opusDurationMs(webmOpus(3, { codec: 'A_VORBIS' })), null)
  assert.equal(opusDurationMs(webmOpus(3, { laced: true })), null)
  assert.equal(opusDurationMs(webmOpus(3).subarray(0, 40)), null)
  assert.equal(opusDurationMs(Buffer.from(webm())), null)
  assert.equal(opusDurationMs(Uint8Array.from([0xff, 0xfb, 0x90, 0x00])), null)
})

test('تعرفة المزوّد تُرفض ما لم تطابق التعرفة الموثّقة حرفياً', () => {
  const env = { TRANSCRIBE_TARIFF: 'elevenlabs-2026-11', TRANSCRIBE_HOUR_NANO_USD: '200000000', TRANSCRIBE_MIN_MS: '0', TRANSCRIBE_STEP_MS: '1000', TRANSCRIBE_VERIFIED_TARIFF: 'elevenlabs-2026-11:scribe_v2:200000000:0:1000' }
  assert.deepEqual(transcribeTariff((n) => env[n]), { tariff: 'elevenlabs-2026-11', model: 'scribe_v2', hourNanoUsd: 200000000, minMs: 0, stepMs: 1000 })
  assert.equal(transcribeTariff((n) => ({ ...env, TRANSCRIBE_HOUR_NANO_USD: '220000000' })[n]), null)
  assert.equal(transcribeTariff((n) => ({ ...env, TRANSCRIBE_MODEL: 'scribe_v3' })[n]), null)
  assert.equal(transcribeTariff((n) => ({ ...env, TRANSCRIBE_VERIFIED_TARIFF: undefined })[n]), null)
  assert.equal(transcribeTariff((n) => ({ ...env, TRANSCRIBE_STEP_MS: '0', TRANSCRIBE_VERIFIED_TARIFF: 'elevenlabs-2026-11:scribe_v2:200000000:0:0' })[n]), null)
  assert.equal(transcribePriceBasisPoints, 12500)
})

test('قاعدة فوترة المزوّد: تقريب للثانية وحد أدنى لكل طلب', () => {
  const elevenlabs = { minMs: 0, stepMs: 1000 }
  const groqLike = { minMs: 10_000, stepMs: 1000 }
  assert.equal(billedMs(5000, elevenlabs), 5000)
  assert.equal(billedMs(5001, elevenlabs), 6000)
  assert.equal(billedMs(5000, groqLike), 10_000)
  assert.equal(billedMs(12_400, groqLike), 13_000)
  assert.throws(() => billedMs(0, elevenlabs), /invalid_duration/)
})
