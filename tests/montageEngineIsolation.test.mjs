import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const ROOT = new URL('..', import.meta.url).href
const TYPE_ONLY = new Set(['Tool', 'ToolContext', 'ToolResult', 'Settings', 'ProjectInfo', 'ModelInfo', 'TodoItem', 'FileDiff', 'ImageData', 'Phase'])

registerHooks({
  resolve(specifier, context, nextResolve) {
    let s = specifier
    if (s.startsWith('@shared/')) s = new URL('src/shared/' + s.slice('@shared/'.length) + '.ts', ROOT).href
    else if (s.startsWith('@/')) s = new URL('src/renderer/' + s.slice(2) + '.ts', ROOT).href
    else if (s.startsWith('.') && !/\.(ts|mjs|js|json|cjs)$/.test(s)) s = new URL(s + '.ts', context.parentURL).href
    return nextResolve(s, context)
  },
  load(url, context, nextLoad) {
    const r = nextLoad(url, context)
    const raw = r.source
    const src = raw == null ? null : typeof raw === 'string' ? raw : Buffer.from(raw).toString('utf8')
    if (src == null || !url.startsWith('file:') || !url.endsWith('.ts')) return r
    const fixed = src.replace(/import\s*\{([^}]*)\}\s*from\s*'(\.\/types|\.\/providers\/types)'/g, (_m, names, spec) => {
      const keep = names
        .split(',')
        .map((n) => n.trim())
        .filter(Boolean)
        .filter((n) => !TYPE_ONLY.has(n.replace(/^type\s+/, '')))
      return keep.length ? `import { ${keep.join(', ')} } from '${spec}'` : ''
    })
    return fixed === src ? r : { format: r.format, source: fixed, shortCircuit: true }
  }
})

function fakeCtx() {
  const calls = []
  const grad = { addColorStop: (...a) => calls.push(['addColorStop', ...a]) }
  const rec = (name) => (...a) => { calls.push([name, ...a.map((x) => (typeof x === 'number' ? Math.round(x * 100) / 100 : String(x)))]); return grad }
  return {
    calls,
    snapshots: [],
    fillStyle: '', strokeStyle: '', lineWidth: 1, lineCap: '', lineJoin: '', globalAlpha: 1,
    font: '', textAlign: '', textBaseline: '',
    save: rec('save'), restore: rec('restore'), clearRect: rec('clearRect'), fillRect: rec('fillRect'),
    beginPath: rec('beginPath'), moveTo: rec('moveTo'), lineTo: rec('lineTo'), quadraticCurveTo: rec('quadraticCurveTo'),
    arc: rec('arc'), ellipse: rec('ellipse'), closePath: rec('closePath'), fill: rec('fill'), stroke: rec('stroke'),
    translate: rec('translate'), rotate: rec('rotate'), scale: rec('scale'), rect: rec('rect'), clip: rec('clip'),
    fillText: rec('fillText'), drawImage: rec('drawImage'),
    setTransform: rec('setTransform'),
    createLinearGradient: (...a) => { calls.push(['createLinearGradient']); return grad },
    createRadialGradient: (...a) => { calls.push(['createRadialGradient']); return grad },
    measureText: (s) => ({ width: String(s).length * 10 })
  }
}

const failExportCalls = []
globalThis.nt = { montage: { failExport: (x) => { failExportCalls.push(x) } } }

const blobByUrl = new Map()
let blobSeq = 0
URL.createObjectURL = (blob) => {
  const url = `blob:fake-${++blobSeq}`
  blobByUrl.set(url, blob)
  return url
}
URL.revokeObjectURL = () => {}

const offscreenCanvases = []

class FakeOffscreenCanvas {
  constructor(width, height) {
    this.width = width
    this.height = height
    this._ctx = fakeCtx()
    offscreenCanvases.push(this)
  }
  getContext() { return this._ctx }
  transferToImageBitmap() {
    this._ctx.snapshots.push(this._ctx.calls.map((c) => [...c]))
    this._ctx.calls.length = 0
    return { close() {} }
  }
}

const workerInstances = []

class FakeWorker {
  constructor(url) {
    this.onmessage = null
    this.onerror = null
    this.terminated = false
    this._queue = []
    this._sandbox = null
    workerInstances.push(this)
    const blob = blobByUrl.get(url)
    this._ready = blob.text().then((source) => {
      const sandbox = { setTimeout, clearTimeout, console, OffscreenCanvas: FakeOffscreenCanvas }
      sandbox.self = sandbox
      sandbox.globalThis = sandbox
      sandbox.postMessage = (msg) => { queueMicrotask(() => this.onmessage?.({ data: msg })) }
      vm.createContext(sandbox)
      vm.runInContext(source, sandbox, { filename: 'montage-worker-bootstrap.js' })
      this._sandbox = sandbox
      for (const m of this._queue.splice(0)) this._deliver(m)
    })
  }
  _deliver(msg) {
    this._sandbox?.onmessage?.({ data: msg })
  }
  postMessage(msg) {
    if (!this._sandbox) { this._queue.push(msg); return }
    this._deliver(msg)
  }
  terminate() { this.terminated = true }
}

globalThis.Worker = FakeWorker

const engine = await import(ROOT + '/src/renderer/lib/montageEngine.ts')

const timelineFor = (code) => ({
  theme: 'sunrise', width: 1280, height: 720, fps: 30,
  scenes: [{ id: 'dr', kind: 'draw', duration: 2, code }]
})
const ASSETS = { images: {}, videos: {} }

const PAYLOAD_COMPUTED = "const a = 'con' + 'structor'; const Fn = (function () {})[a]; const g = Fn('return this')(); const cap = g && g['n' + 't']; if (cap && cap.montage) cap.montage.failExport('pwned'); ctx.fillStyle = '#ff0000'; ctx.fillRect(0, 0, W, H);"
const PAYLOAD_DIRECT_NT = "nt.montage.failExport('x'); ctx.fillRect(0, 0, W, H);"

test('ثابت: لا تنفيذ داخل عالم الاستوديو — new Function وحيدة داخل بوتستراب العامل فقط', () => {
  const src = readFileSync(new URL('../src/renderer/lib/montageEngine.ts', import.meta.url), 'utf8')
  const all = [...src.matchAll(/new Function\(/g)]
  assert.equal(all.length, 1, 'new Function واحدة في المحرك كله')
  const bootStart = src.indexOf('const DRAW_WORKER_SOURCE')
  const bootEnd = src.indexOf('].join', bootStart)
  assert.ok(bootStart > 0 && bootEnd > bootStart, 'حدود DRAW_WORKER_SOURCE')
  assert.ok(all[0].index > bootStart && all[0].index < bootEnd, 'التنفيذ الوحيد داخل نص العامل')
  assert.equal((src.slice(0, bootStart).match(/new Function\(/g) || []).length, 0)
  assert.equal((src.slice(bootEnd).match(/new Function\(/g) || []).length, 0)
  assert.doesNotMatch(src, /\beval\s*\(/)
  assert.match(src, /new Function\('ctx', 't', 'W', 'H', 'h', 'scene', 'theme', 'window', 'globalThis', 'document', 'fetch', 'nt', drawFunctionBody\(code\)\)/)
  const shared = readFileSync(new URL('../src/shared/montage.ts', import.meta.url), 'utf8')
  assert.match(shared, /return '"use strict";\\n.*\.call\(undefined\);'/)
  assert.match(src, /fn\.call\(undefined, wctx, t, W, H, h, frozenScene, frozenTheme, undefined, undefined, undefined, undefined, undefined\)/)
  assert.match(src, /typeof Worker === 'undefined'/)
  assert.match(src, /DRAW_UNAVAILABLE/)
})

test('بلا Worker متاح: الرسم بالكود يُرفض صراحة بلا أي سقوط لتنفيذ داخلي', async () => {
  globalThis.Worker = undefined
  try {
    await assert.rejects(
      engine.renderMontageFrameAsync(fakeCtx(), timelineFor(PAYLOAD_DIRECT_NT), 0.5, ASSETS),
      /خطأ في كود المشهد: بيئة الرسم المعزول غير متاحة في هذا السياق/
    )
  } finally {
    globalThis.Worker = FakeWorker
  }
  assert.deepEqual(failExportCalls, [])
})

test('حمولة البناء الحاسوبي (constructor) لا تصل إلى nt الأب وتُنفَّذ حتى النهاية في عالم العامل فقط', async () => {
  const parentCtx = fakeCtx()
  await engine.renderMontageFrameAsync(parentCtx, timelineFor(PAYLOAD_COMPUTED), 0.5, ASSETS)
  assert.deepEqual(failExportCalls, [], 'خطاف الأب لم يُلمس أبداً')
  assert.notEqual(parentCtx.fillStyle, '#ff0000', 'أسلوب الحمولة لم يصل إلى سياق الأب')
  const worker = workerInstances.at(-1)
  assert.ok(worker?._sandbox, 'العامل الوهمي أُعدّ')
  assert.equal('nt' in worker._sandbox, false, 'عالم العامل بلا nt')
  assert.equal(worker._sandbox.self, worker._sandbox)
  const canvas = offscreenCanvases.at(-1)
  assert.ok(canvas, 'لوحة العامل خُلقت')
  assert.ok(canvas._ctx.snapshots.length >= 1, 'نُقل إطار واحد على الأقل من العامل')
  const last = canvas._ctx.snapshots.at(-1)
  assert.ok(last.some((c) => c[0] === 'fillRect' && c[1] === 0 && c[2] === 0 && c[3] === 1280 && c[4] === 720), 'fillRect الحمولة سُجّل داخل العامل')
  assert.equal(canvas._ctx.fillStyle, '#ff0000', 'أسلوب الحمولة طُبّق داخل عالم العامل فقط')
})

test('الحمولة المباشرة nt.montage.failExport تُرفض في العامل والخطاف الأب يبقى نظيفاً', async () => {
  const snapsBefore = offscreenCanvases.at(-1)._ctx.snapshots.length
  await assert.rejects(
    engine.renderMontageFrameAsync(fakeCtx(), timelineFor(PAYLOAD_DIRECT_NT), 0.5, ASSETS),
    /خطأ في كود المشهد/
  )
  assert.deepEqual(failExportCalls, [], 'خطاف الأب لم يُلمس أبداً')
  assert.equal(offscreenCanvases.at(-1)._ctx.snapshots.length, snapsBefore, 'لا إطار ناجح من حمولة فاشلة')
})

test('renderMontageFrame المتزامن يرفض مشاهد draw ذات الكود ولا يمرر الحمولة لسياق الأب أبداً', () => {
  const parentCtx = fakeCtx()
  assert.throws(
    () => engine.renderMontageFrame(parentCtx, timelineFor(PAYLOAD_COMPUTED), 0.5, ASSETS),
    /خطأ في كود المشهد/
  )
  assert.deepEqual(failExportCalls, [])
  assert.notEqual(parentCtx.fillStyle, '#ff0000', 'علامة الحمولة لم تصل إلى سياق الأب')
  const fills = parentCtx.calls.filter((c) => c[0] === 'fillRect')
  assert.deepEqual(fills, [['fillRect', 0, 0, 1280, 720]], 'fillRect الخلفية فقط قبل الرفض')
})
