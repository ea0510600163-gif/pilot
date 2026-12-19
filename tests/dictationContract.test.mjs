import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

const REACT_STUB = `
export const useState = (...a) => globalThis.__miniReact.useState(...a)
export const useRef = (...a) => globalThis.__miniReact.useRef(...a)
export const useCallback = (...a) => globalThis.__miniReact.useCallback(...a)
export const useEffect = (...a) => globalThis.__miniReact.useEffect(...a)
export default {}
`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'react')
      return { url: 'data:text/javascript,' + encodeURIComponent(REACT_STUB), format: 'module', shortCircuit: true }
    return nextResolve(specifier, context)
  }
})

let slots = []
let cursor = 0
globalThis.__miniReact = {
  useState(init) {
    const i = cursor++
    if (slots[i] === undefined) slots[i] = { value: typeof init === 'function' ? init() : init }
    const s = slots[i]
    return [s.value, (v) => { s.value = typeof v === 'function' ? v(s.value) : v }]
  },
  useRef(init) {
    const i = cursor++
    if (slots[i] === undefined) slots[i] = { ref: { current: init } }
    return slots[i].ref
  },
  useCallback(fn) {
    cursor++
    return fn
  },
  useEffect(fn) {
    const i = cursor++
    if (slots[i] === undefined) { slots[i] = {}; fn() }
  }
}

const recordings = []
const intervals = []
const transcribeCalls = []
const TRANSCRIPTS = ['أول مقطع', 'ثاني مقطع', 'ثالث مقطع']
let transcriptIdx = 0
let getUserMediaCalls = 0
let providerReady = true
let transcribeFailure = null
let clock = 1_000_000
let level = 0
let closedContexts = 0

const realNow = Date.now
Date.now = () => clock

class FakeMediaRecorder {
  constructor(stream, opts) {
    this.mimeType = opts?.mimeType || 'audio/webm'
    this.state = 'inactive'
    this.ondataavailable = null
    this.onstop = null
    recordings.push(this)
  }
  static isTypeSupported() { return true }
  start() { this.state = 'recording' }
  stop() {
    if (this.state === 'inactive') return
    this.state = 'inactive'
    this.ondataavailable?.({ data: new Blob(['x']) })
    queueMicrotask(() => this.onstop?.({}))
  }
}

class FakeAudioContext {
  constructor() { this.state = 'running' }
  createAnalyser() {
    return { fftSize: 0, getFloatTimeDomainData: (buf) => buf.fill(level) }
  }
  createMediaStreamSource() { return { connect() {} } }
  resume() { return Promise.resolve() }
  close() { this.state = 'closed'; closedContexts++; return Promise.resolve() }
}

class FakeFileReader {
  readAsDataURL(blob) {
    blob.arrayBuffer().then((buf) => {
      this.result = 'data:audio/webm;base64,' + Buffer.from(buf).toString('base64')
      this.onload?.()
    }).catch((e) => { this.error = e; this.onerror?.() })
  }
}

const fakeStream = { getTracks: () => [{ stop() {} }] }
Object.defineProperty(globalThis, 'navigator', { value: { mediaDevices: { getUserMedia: async () => { getUserMediaCalls++; return fakeStream } } }, configurable: true, writable: true })
globalThis.MediaRecorder = FakeMediaRecorder
globalThis.AudioContext = FakeAudioContext
globalThis.FileReader = FakeFileReader
globalThis.window = {
  setInterval: (cb, ms) => { intervals.push({ cb, ms }); return intervals.length },
  clearInterval: () => {},
  nt: {
    dictation: {
      available: async () => providerReady,
      transcribe: async (b64, type, lang) => {
        transcribeCalls.push({ b64, type, lang })
        if (transcribeFailure && transcribeCalls.length > 1) throw transcribeFailure
        return TRANSCRIPTS[transcriptIdx++] ?? 'زائد'
      }
    }
  }
}

const { useDictation } = await import('../src/renderer/lib/useDictation.ts')

function render(options) {
  cursor = 0
  return useDictation(options)
}

function resetHarness() {
  slots = []
  cursor = 0
  recordings.length = 0
  intervals.length = 0
  transcribeCalls.length = 0
  transcriptIdx = 0
  getUserMediaCalls = 0
  providerReady = true
  transcribeFailure = null
  clock = 1_000_000
  level = 0
  closedContexts = 0
}

const flush = async () => { for (let k = 0; k < 10; k++) await new Promise((r) => setImmediate(r)) }
const levelTick = () => intervals.find((i) => i.ms === 50)?.cb

async function advance(ms, value) {
  level = value
  for (let t = 0; t < ms; t += 50) {
    clock += 50
    levelTick()()
    await flush()
  }
}
const speak = (ms) => advance(ms, 0.1)
const hush = (ms) => advance(ms, 0.001)

test('الجملة تُرسل عند وقفة الكلام وتُكتب في الصندوق فوراً', async () => {
  resetHarness()
  const texts = []
  const errors = []
  const opts = { lang: 'ar', onText: (t) => texts.push(t), onError: (c) => errors.push(c) }
  render(opts).start()
  await flush()
  assert.equal(recordings.length, 1)
  await speak(1200)
  await hush(600)
  assert.deepEqual(texts, [])
  await hush(150)
  assert.deepEqual(texts, ['أول مقطع'])
  assert.equal(recordings.length, 2)
  assert.equal(render(opts).recording, true)
  assert.equal(transcribeCalls[0].lang, 'ar')
  assert.match(transcribeCalls[0].type, /^audio\/webm/)
  assert.ok(transcribeCalls[0].b64.length > 0)
  await speak(800)
  await hush(750)
  assert.deepEqual(texts, ['أول مقطع', 'ثاني مقطع'])
  assert.deepEqual(errors, [])
})

test('السكوت وحده لا يُرسل أبداً ولا ينخصم عليه شيء', async () => {
  resetHarness()
  const texts = []
  const opts = { lang: 'ar', onText: (t) => texts.push(t), onError: () => {} }
  render(opts).start()
  await flush()
  await hush(20_000)
  assert.equal(transcribeCalls.length, 0)
  assert.deepEqual(texts, [])
  assert.ok(recordings.length > 10)
  assert.equal(render(opts).recording, true)
})

test('نقرة أو ضجة قصيرة أقل من ربع ثانية لا تُرسل', async () => {
  resetHarness()
  const opts = { lang: 'ar', onText: () => {}, onError: () => {} }
  render(opts).start()
  await flush()
  await speak(100)
  await hush(2000)
  assert.equal(transcribeCalls.length, 0)
})

test('الكلام المتواصل يُقطع عند 25 ثانية كحد أقصى', async () => {
  resetHarness()
  const texts = []
  const opts = { lang: 'ar', onText: (t) => texts.push(t), onError: () => {} }
  render(opts).start()
  await flush()
  await speak(24_900)
  assert.equal(transcribeCalls.length, 0)
  await speak(200)
  assert.equal(transcribeCalls.length, 1)
  assert.deepEqual(texts, ['أول مقطع'])
})

test('الإيقاف يرسل آخر جملة فيها كلام ويظهر حالة الإنهاء ثم يسمح بتسجيل جديد', async () => {
  resetHarness()
  const texts = []
  const errors = []
  const opts = { lang: 'ar', onText: (t) => texts.push(t), onError: (c) => errors.push(c) }
  render(opts).start()
  await flush()
  await speak(1000)
  await hush(800)
  await speak(900)
  render(opts).stop()
  for (let k = 0; k < 5; k++) await Promise.resolve()
  assert.equal(render(opts).recording, false)
  await flush()
  assert.deepEqual(texts, ['أول مقطع', 'ثاني مقطع'])
  assert.equal(render(opts).finishing, false)
  assert.equal(closedContexts, 1)
  render(opts).start()
  await flush()
  assert.equal(getUserMediaCalls, 2)
  assert.deepEqual(errors, [])
})

test('الإيقاف على سكوت فقط لا يرسل شيئاً', async () => {
  resetHarness()
  const opts = { lang: 'ar', onText: () => {}, onError: () => {} }
  render(opts).start()
  await flush()
  await hush(500)
  render(opts).stop()
  await flush()
  assert.equal(transcribeCalls.length, 0)
  assert.equal(render(opts).finishing, false)
})

test('الإلغاء أثناء الكلام يُسقط النتيجة ولا يلوث المسودة ولا يطالب بشيء', async () => {
  resetHarness()
  const texts = []
  const errors = []
  const opts = { lang: 'ar', onText: (t) => texts.push(t), onError: (c) => errors.push(c) }
  render(opts).start()
  await flush()
  await speak(1000)
  render(opts).cancel()
  await flush()
  assert.equal(transcribeCalls.length, 0)
  assert.deepEqual(texts, [])
  assert.deepEqual(errors, [])
  assert.equal(render(opts).recording, false)
  assert.equal(render(opts).finishing, false)
  assert.equal(closedContexts, 1)
})

test('بدء مزدوج أثناء طلب الميكروفون لا يفتح مجرى ثانياً', async () => {
  resetHarness()
  const opts = { lang: 'en', onText: () => {}, onError: () => {} }
  const d = render(opts)
  d.start()
  d.start()
  await flush()
  assert.equal(getUserMediaCalls, 1)
  assert.equal(recordings.length, 1)
})

test('بلا مزوّد يحوّل الصوت لا يُفتح الميكروفون وتظهر طريقة التفعيل', async () => {
  resetHarness()
  providerReady = false
  const errors = []
  const opts = { lang: 'en', onText: () => {}, onError: (m) => errors.push(m) }
  render(opts).start()
  await flush()
  assert.equal(getUserMediaCalls, 0)
  assert.equal(render(opts).recording, false)
  assert.equal(errors.length, 1)
  assert.match(errors[0], /Settings → Providers/)
  assert.match(errors[0], /Pilot account/)
})

async function twoSentences(opts) {
  render(opts).start()
  await flush()
  await speak(1000)
  await hush(800)
  await speak(1000)
  await hush(800)
}

test('فشل التفريغ يوقف التسجيل فوراً ويحفظ المفرّغ ويعرض السبب الحقيقي', async () => {
  resetHarness()
  transcribeFailure = new Error("Error invoking remote method 'dictation:transcribe': Error: HTTP 401: bad key")
  const texts = []
  const errors = []
  const opts = { lang: 'ar', onText: (t) => texts.push(t), onError: (m) => errors.push(m) }
  await twoSentences(opts)
  assert.equal(render(opts).recording, false)
  assert.deepEqual(texts, ['أول مقطع'])
  assert.equal(errors.length, 1)
  assert.match(errors[0], /HTTP 401: bad key$/)
  assert.doesNotMatch(errors[0], /remote method/)
  const calls = transcribeCalls.length
  await speak(1000)
  await hush(800)
  assert.equal(transcribeCalls.length, calls)
})

for (const [code, lang, expected] of [
  ['dictation_credits', 'en', /top up your account/],
  ['dictation_credits', 'ar', /رصيد Pilot لا يكفي/],
  ['account_required', 'en', /sign in again/],
  ['dictation_daily_limit', 'en', /daily Pilot dictation limit \(2 h\)/],
  ['dictation_daily_limit', 'ar', /حد الإملاء اليومي في Pilot \(2 ساعة\)/],
  ['dictation_rate_limited', 'en', /Too many requests/]
]) {
  test(`رمز ${code} من مسار Pilot يظهر رسالة مفهومة (${lang})`, async () => {
    resetHarness()
    transcribeFailure = new Error(`Error invoking remote method 'dictation:transcribe': Error: ${code}`)
    const errors = []
    const opts = { lang, onText: () => {}, onError: (m) => errors.push(m) }
    await twoSentences(opts)
    assert.equal(errors.length, 1)
    assert.match(errors[0], expected)
    assert.doesNotMatch(errors[0], new RegExp(code))
  })
}

test.after(() => { Date.now = realNow })
