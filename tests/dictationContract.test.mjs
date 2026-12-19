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
}

const flush = async () => { for (let k = 0; k < 10; k++) await new Promise((r) => setImmediate(r)) }
const segmentCallback = () => intervals.find((i) => i.ms === 5000)?.cb

test('المقاطع المكتملة تظهر interim حياً وpeekFinalText تسرقها مطالبةً مسجلة', async () => {
  resetHarness()
  const texts = []
  const errors = []
  const opts = { lang: 'ar', onText: (t) => texts.push(t), onError: (c) => errors.push(c) }
  const d = render(opts)
  d.start()
  await flush()
  assert.equal(recordings.length, 1)
  const segCb = segmentCallback()
  assert.equal(typeof segCb, 'function')
  await segCb()
  await flush()
  assert.equal(render(opts).interim, 'أول مقطع')
  assert.equal(transcribeCalls[0].lang, 'ar')
  assert.match(transcribeCalls[0].type, /^audio\/webm/)
  assert.ok(transcribeCalls[0].b64.length > 0)
  assert.equal(render(opts).peekFinalText(), 'أول مقطع')
  assert.equal(render(opts).interim, '')
  await segCb()
  await flush()
  render(opts).stop()
  await flush()
  assert.deepEqual(texts, [], 'الإيقاف بعد المطالبة لا يكرر التسليم إلى المسودة')
  assert.deepEqual(errors, [])
})

test('الإيقاف بلا مطالبة يسلّم النص الكامل مرة واحدة عبر onText', async () => {
  resetHarness()
  const texts = []
  const errors = []
  const opts = { lang: 'ar', onText: (t) => texts.push(t), onError: (c) => errors.push(c) }
  const d = render(opts)
  d.start()
  await flush()
  await segmentCallback()()
  await flush()
  assert.equal(render(opts).interim, 'أول مقطع')
  render(opts).stop()
  await flush()
  assert.deepEqual(texts, ['أول مقطع ثاني مقطع'])
  assert.deepEqual(errors, [])
})

test('الإلغاء أثناء التفريغ يُسقط النتيجة ولا يلوث المسودة ولا يطالب بشيء', async () => {
  resetHarness()
  const texts = []
  const errors = []
  const opts = { lang: 'ar', onText: (t) => texts.push(t), onError: (c) => errors.push(c) }
  const d = render(opts)
  d.start()
  await flush()
  const pending = segmentCallback()()
  render(opts).cancel()
  await pending
  await flush()
  assert.equal(transcribeCalls.length, 0)
  assert.deepEqual(texts, [])
  assert.deepEqual(errors, [])
  assert.equal(render(opts).peekFinalText(), '')
  assert.equal(render(opts).recording, false)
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

test('فشل التفريغ يوقف التسجيل فوراً ويحفظ المفرّغ ويعرض السبب الحقيقي', async () => {
  resetHarness()
  transcribeFailure = new Error("Error invoking remote method 'dictation:transcribe': Error: HTTP 401: bad key")
  const texts = []
  const errors = []
  const opts = { lang: 'ar', onText: (t) => texts.push(t), onError: (m) => errors.push(m) }
  render(opts).start()
  await flush()
  const segCb = segmentCallback()
  await segCb()
  await flush()
  await segCb()
  await flush()
  assert.equal(render(opts).recording, false)
  assert.deepEqual(texts, ['أول مقطع'])
  assert.equal(errors.length, 1)
  assert.match(errors[0], /HTTP 401: bad key$/)
  assert.doesNotMatch(errors[0], /remote method/)
  const calls = transcribeCalls.length
  await segCb()
  await flush()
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
    render(opts).start()
    await flush()
    const segCb = segmentCallback()
    await segCb()
    await flush()
    await segCb()
    await flush()
    assert.equal(errors.length, 1)
    assert.match(errors[0], expected)
    assert.doesNotMatch(errors[0], new RegExp(code))
  })
}
