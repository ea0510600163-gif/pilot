import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { execFileSync } from 'node:child_process'
import vm from 'node:vm'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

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

const montageMod = await import(ROOT + '/src/main/tools/montage.ts')
const { montageTools, parseTimeline, writeTimelineFile, ffmpegResolution, assembleFrames, prepareTimelineExport, failExportJob } = montageMod
const { pickModel3dClip, model3dAssetKey } = await import(ROOT + '/src/shared/montage.ts')
const { DEFAULT_SKILL_FILES } = await import(ROOT + '/src/main/agent/skills.ts')
const { generateMusicWav, resolveMusicSpec } = await import(ROOT + '/src/shared/montageMusic.ts')
const blobByUrl = new Map()
let blobSeq = 0
URL.createObjectURL = (blob) => { const url = `blob:fake-${++blobSeq}`; blobByUrl.set(url, blob); return url }
URL.revokeObjectURL = () => {}
const offscreenCanvases = []
class FakeOffscreenCanvas {
  constructor(width, height) { this.width = width; this.height = height; this._ctx = fakeCtx(); offscreenCanvases.push(this) }
  getContext() { return this._ctx }
  transferToImageBitmap() { this._ctx.snapshots.push(this._ctx.calls.map((c) => [...c])); this._ctx.calls.length = 0; return { close() {} } }
}
class FakeWorker {
  constructor(url) {
    this.onmessage = null
    this.onerror = null
    this._queue = []
    this._sandbox = null
    blobByUrl.get(url).text().then((source) => {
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
  _deliver(msg) { this._sandbox?.onmessage?.({ data: msg }) }
  postMessage(msg) { if (!this._sandbox) { this._queue.push(msg); return } this._deliver(msg) }
  terminate() {}
}
globalThis.Worker = FakeWorker
const workerCtx = () => offscreenCanvases.at(-1)?._ctx

const engine = await import(ROOT + '/src/renderer/lib/montageEngine.ts')

const tool = (name) => montageTools.find((t) => t.name === name)
const ctxFor = (cwd, vision = false) => ({ signal: AbortSignal.timeout(120000), cwd: () => cwd, vision })

function fixture() {
  return mkdtempSync(join(tmpdir(), 'nt-montage-'))
}

const bundled = ffmpegResolution()
const FFMPEG_DIR = process.env.NT_TEST_FFMPEG_DIR || ''
if (FFMPEG_DIR) process.env.PATH = FFMPEG_DIR + ';' + (process.env.PATH || '')
const systemFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
})()
const ffmpegReady = !!bundled.ffmpeg || !!FFMPEG_DIR || systemFfmpeg
const mediaSkip = ffmpegReady ? false : 'لا ffmpeg مدمج ولا في PATH — اختبارات الوسائط الحقيقية تُتخطى'
const ffmpegBin = bundled.ffmpeg || 'ffmpeg'

function genClip(dir, name = 'clip.mp4', withAudio = true) {
  const out = join(dir, name)
  if (withAudio) {
    execFileSync(ffmpegBin, ['-y', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=30:duration=6', '-f', 'lavfi', '-i', 'sine=frequency=1000:duration=6', '-filter_complex', '[1:a]volume=-24dB[a]', '-map', '0:v', '-map', '[a]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', out], { stdio: 'ignore' })
  } else {
    execFileSync(ffmpegBin, ['-y', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=30:duration=6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', out], { stdio: 'ignore' })
  }
  return out
}

test('bundled ffmpeg: الثنائي المدمج مع التطبيق موجود فعلياً على القرص (صفر تنزيل وقت التشغيل)', () => {
  assert.ok(bundled.ffmpeg, 'ffmpeg غير مدمج — node_modules/@ffmpeg-installer غير مثبّت')
  assert.ok(existsSync(bundled.ffmpeg))
  assert.ok(bundled.ffprobe && existsSync(bundled.ffprobe), 'ffprobe غير مدمج')
  const v = execFileSync(bundled.ffmpeg, ['-version'], { encoding: 'utf8' })
  assert.match(v, /ffmpeg version/)
})

test('parseTimeline: حد أدنى صالح يُطبَّع مرة واحدة (1920x1080@30، ثيم sunrise، مدة 3، خط 72، fade)', () => {
  const r = parseTimeline(JSON.stringify({ scenes: [{ kind: 'text', text: 'مرحبا' }] }))
  assert.equal(r.ok, true, r.error)
  assert.equal(r.value.width, 1920)
  assert.equal(r.value.height, 1080)
  assert.equal(r.value.fps, 30)
  assert.equal(r.value.theme, 'sunrise')
  assert.equal(r.value.scenes[0].duration, 3)
  assert.equal(r.value.scenes[0].fontSize, 72)
  assert.equal(r.value.scenes[0].transitionIn, 'fade')
  assert.match(r.value.scenes[0].id, /^scene-1$/)
})

test('parseTimeline v2: draw/character/theme/music مولّدة — تطبيع افتراضات صحيحة ورفض القيم الخاطئة', () => {
  const okR = parseTimeline(JSON.stringify({
    theme: 'neon', preset: 'shorts', width: 1080, height: 1920, fps: 30,
    scenes: [
      { id: 'c1', kind: 'character', duration: 6, character: { path: [{ at: 0, value: 0.2 }, { at: 6, value: 0.8 }], mood: [{ at: 0, value: 0.2 }, { at: 5, value: 1 }] } },
      { id: 'd1', kind: 'draw', duration: 4, code: 'ctx.fillRect(0,0,W,H);' },
      { id: 'ch1', kind: 'character', duration: 3 }
    ],
    audio: { generated: { bpm: 120, root: 'C', mode: 'major', seed: 3, style: 'drive' }, volume: 0.7 }
  }))
  assert.equal(okR.ok, true, okR.error)
  assert.equal(okR.value.theme, 'neon')
  assert.equal(okR.value.scenes[2].character.path.length, 2, 'character بلا spec يحصل مساراً افتراضياً')
  assert.equal(okR.value.audio.generated.style, 'drive')
  assert.equal(resolveMusicSpec(okR.value.audio.generated).rootMidi, 60)

  const bad = [
    [JSON.stringify({ theme: 'space', scenes: [] }), /theme غير معروف/],
    [JSON.stringify({ scenes: [{ kind: 'draw', code: 42, duration: 1 }] }), /code يجب أن يكون نص/],
    [JSON.stringify({ scenes: [{ kind: 'character', duration: 1, character: { path: [{ at: -1, value: 0.5 }] } }] }), /character\.path/],
    [JSON.stringify({ scenes: [{ kind: 'character', duration: 1, character: { scale: 0 } }] }), /character\.scale/],
    [JSON.stringify({ scenes: [{ kind: 'clip', duration: 1, fit: 'stretch' }] }), /fit غير معروف/],
    [JSON.stringify({ scenes: [], audio: { generated: { bpm: 999 } } }), /bpm/],
    [JSON.stringify({ scenes: [], audio: { generated: { mode: 'weird' } } }), /mode غير معروف/],
    [JSON.stringify({ scenes: [], audio: { generated: { style: 'metal' } } }), /style غير معروف/],
    [JSON.stringify({ scenes: [], audio: { generated: { root: 'H' } } }), /root يجب أن يكون/]
  ]
  for (const [content, re] of bad) {
    const r = parseTimeline(content)
    assert.equal(r.ok, false, content)
    assert.match(r.error, re, content)
  }
})

test('parseTimeline model3d: شخصية كرتونية ومخزون وملف — تطبيع افتراضات ورفض المصادر المتعددة والقيم الخاطئة', () => {
  const fig = parseTimeline(JSON.stringify({ scenes: [{ id: 'm1', kind: 'model3d', duration: 4, model3d: { figure: 'cartoon', animation: 'wave', shirt: '#ff0000' } }] }))
  assert.equal(fig.ok, true, fig.error)
  const spec = fig.value.scenes[0].model3d
  assert.equal(spec.figure, 'cartoon')
  assert.deepEqual(spec.position, [0, 0, 0])
  assert.deepEqual(spec.rotation, [0, 0, 0])
  assert.equal(spec.scale, 1)
  assert.equal(spec.spinY, 0)
  assert.equal(spec.ground, true)
  assert.equal(spec.camera.azimuth, 0.6)
  assert.equal(spec.camera.orbit, 0)
  assert.equal('distance' in spec.camera, false, 'distance غائب = ملاءمة تلقائية للإطار')

  const stock = parseTimeline(JSON.stringify({ scenes: [{ id: 'm2', kind: 'model3d', duration: 3, model3d: { stock: 'trex', animation: 'Walk', camera: { distance: 5, orbit: 0.4 }, scale: [1, 2, 1] } }] }))
  assert.equal(stock.ok, true, stock.error)
  assert.equal(stock.value.scenes[0].model3d.camera.distance, 5)
  assert.deepEqual(stock.value.scenes[0].model3d.scale, [1, 2, 1])
  assert.equal(model3dAssetKey(stock.value.scenes[0].model3d), 'stock:trex')
  assert.equal(model3dAssetKey(fig.value.scenes[0].model3d), null, 'الشخصية المولّدة لا تحتاج أصلاً خارجياً')

  const file = parseTimeline(JSON.stringify({ scenes: [{ id: 'm3', kind: 'model3d', duration: 3, model3d: { src: 'public/models/car.glb' } }] }))
  assert.equal(file.ok, true, file.error)
  assert.equal(model3dAssetKey(file.value.scenes[0].model3d), 'public/models/car.glb')

  assert.equal(pickModel3dClip(['Idle', 'Walk', 'Death'], 'walk'), 'Walk')
  assert.equal(pickModel3dClip(['Death', 'attack'], undefined), 'Death', 'بلا idle/walk يقع الأول')
  assert.equal(pickModel3dClip(['run', 'Idle'], 'swim'), 'Idle', 'اسم غير موجود يسقط إلى idle')
  assert.equal(pickModel3dClip([], 'idle'), null)

  const bad = [
    [JSON.stringify({ scenes: [{ kind: 'model3d', duration: 1 }] }), /model3d مطلوب/],
    [JSON.stringify({ scenes: [{ kind: 'model3d', duration: 1, model3d: {} }] }), /بلا مصدر/],
    [JSON.stringify({ scenes: [{ kind: 'model3d', duration: 1, model3d: { stock: 'trex', figure: 'cartoon' } }] }), /مصادر متعددة/],
    [JSON.stringify({ scenes: [{ kind: 'model3d', duration: 1, model3d: { stock: 'bad id!' } }] }), /model3d\.stock/],
    [JSON.stringify({ scenes: [{ kind: 'model3d', duration: 1, model3d: { src: 'public/models/car.fbx' } }] }), /model3d\.src/],
    [JSON.stringify({ scenes: [{ kind: 'model3d', duration: 1, model3d: { figure: 'robot' } }] }), /model3d\.figure/],
    [JSON.stringify({ scenes: [{ kind: 'model3d', duration: 1, model3d: { figure: 'cartoon', scale: 0 } }] }), /model3d\.scale/],
    [JSON.stringify({ scenes: [{ kind: 'model3d', duration: 1, model3d: { figure: 'cartoon', spinY: 99 } }] }), /spinY/],
    [JSON.stringify({ scenes: [{ kind: 'model3d', duration: 1, model3d: { figure: 'cartoon', bob: -1 } }] }), /bob/],
    [JSON.stringify({ scenes: [{ kind: 'model3d', duration: 1, model3d: { figure: 'cartoon', ground: 'yes' } }] }), /ground/],
    [JSON.stringify({ scenes: [{ kind: 'model3d', duration: 1, model3d: { figure: 'cartoon', position: [0, 1] } }] }), /position/],
    [JSON.stringify({ scenes: [{ kind: 'model3d', duration: 1, model3d: { figure: 'cartoon', camera: { distance: 0 } } }] }), /camera\.distance/],
    [JSON.stringify({ scenes: [{ kind: 'model3d', duration: 1, model3d: { figure: 'cartoon', hair: 'not-a-color(' } }] }), /model3d\.hair/]
  ]
  for (const [content, re] of bad) {
    const r = parseTimeline(content)
    assert.equal(r.ok, false, content)
    assert.match(r.error, re, content)
  }
})

test('parseTimeline: يرفض JSON تالفاً وkind وduration سالبة ومعرّفات مكررة وأبعاد/fps صفرية وtransitions وvolume وcodec خاطئة', () => {
  const bad = [
    ['{broken', /JSON غير صالح/],
    [JSON.stringify({}), /scenes/],
    [JSON.stringify({ scenes: [{ kind: 'hologram', duration: 2 }] }), /kind غير معروف/],
    [JSON.stringify({ scenes: [{ duration: -1 }] }), /duration/],
    [JSON.stringify({ scenes: [{ id: 'a', duration: 1 }, { id: 'a', duration: 1 }] }), /id مكرر/],
    [JSON.stringify({ width: 0, scenes: [] }), /width/],
    [JSON.stringify({ fps: 0, scenes: [] }), /fps/],
    [JSON.stringify({ scenes: [{ duration: 1, transitionIn: 'spin' }] }), /transitionIn/],
    [JSON.stringify({ scenes: [{ duration: 1, text: 42 }] }), /text يجب أن يكون نصاً/],
    [JSON.stringify({ scenes: [], audio: { volume: 5 } }), /audio\.volume/],
    [JSON.stringify({ scenes: [], render: { codec: 'prores' } }), /render\.codec/],
    [JSON.stringify({ preset: 'tv', scenes: [] }), /preset/]
  ]
  for (const [content, re] of bad) {
    const r = parseTimeline(content)
    assert.equal(r.ok, false, content)
    assert.match(r.error, re, content)
  }
})

test('writeTimelineFile: يكتب الصيغة القانونية ويحفظ الحقول الزائدة، ولا يمس القرص عند الرفض', () => {
  const dir = fixture()
  try {
    const bad = writeTimelineFile(dir, JSON.stringify({ scenes: [{ duration: -2 }] }))
    assert.equal(bad.ok, false)
    assert.equal(existsSync(join(dir, '.agent', 'montage.json')), false)
    const content = JSON.stringify({
      width: 1080,
      height: 1920,
      fps: 30,
      preset: 'shorts',
      captions: { src: 'captions.srt' },
      scenes: [{ id: 's1', kind: 'clip', src: 'public/a.mp4', duration: 4, trimStart: 1.5 }]
    })
    const good = writeTimelineFile(dir, content)
    assert.equal(good.ok, true, good.message)
    assert.match(good.message, /\(1 مشاهد/)
    const saved = JSON.parse(readFileSync(join(dir, '.agent', 'montage.json'), 'utf8'))
    assert.equal(saved.captions.src, 'captions.srt')
    assert.equal(saved.scenes[0].trimStart, 1.5)
    assert.equal(saved.scenes[0].fontSize, 72)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('montage_timeline: قراءة غائبة توجيهية، كتابة وقراءة، وملف تالف خطأ صريح لا يُمحى', async () => {
  const dir = fixture()
  try {
    const missing = await tool('montage_timeline').run({ action: 'read' }, ctxFor(dir))
    assert.equal(missing.isError, undefined, missing.content)
    assert.match(missing.content, /لا يوجد خط زمني بعد/)
    const write = await tool('montage_timeline').run({ action: 'write', content: JSON.stringify({ preset: 'shorts', width: 1080, height: 1920, scenes: [{ id: 'a', kind: 'text', text: 'عنوان', duration: 2 }] }) }, ctxFor(dir))
    assert.equal(write.isError, undefined, write.content)
    const read = await tool('montage_timeline').run({ action: 'read' }, ctxFor(dir))
    assert.equal(JSON.parse(read.content).scenes[0].text, 'عنوان')
    writeFileSync(join(dir, '.agent', 'montage.json'), '{corrupt')
    const corrupt = await tool('montage_timeline').run({ action: 'read' }, ctxFor(dir))
    assert.equal(corrupt.isError, true)
    assert.match(corrupt.content, /تالف أو غير صالح/)
    assert.equal(readFileSync(join(dir, '.agent', 'montage.json'), 'utf8'), '{corrupt')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('music: توليد حتمي بالبذرة — نفس المواصفات نفس البايتات، بذرة مختلفة مختلفة، ترويسة WAV ومدة صحيحة', () => {
  const spec = { bpm: 100, root: 'A', mode: 'minor', seed: 42, style: 'drive' }
  const a = generateMusicWav(spec, 4)
  const b = generateMusicWav(spec, 4)
  assert.deepEqual(a, b, 'نفس البذرة يجب أن تنتج نفس الصوت بالبايت')
  const c = generateMusicWav({ ...spec, seed: 43 }, 4)
  assert.notDeepEqual(a, c)
  assert.equal(Buffer.from(a.subarray(0, 4)).toString(), 'RIFF')
  assert.equal(Buffer.from(a.subarray(8, 12)).toString(), 'WAVE')
  assert.equal(a.length, 44 + 4 * 44100 * 4)
  const calm = generateMusicWav({ bpm: 84, root: 'D', mode: 'dorian', seed: 5, style: 'calm' }, 3)
  assert.ok(calm.length > 100000)
  let peak = 0
  const view = new DataView(calm.buffer, calm.byteOffset, calm.byteLength)
  for (let off = 44; off + 1 < calm.length; off += 4) peak = Math.max(peak, Math.abs(view.getInt16(off, true)))
  assert.ok(peak > 3000 && peak <= 32767, `peak=${peak}`)
  assert.ok(peak < 32000, 'الصوت لا يقصّ إلى حد التكسير')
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
    setTransform: rec('setTransform'),
    beginPath: rec('beginPath'), moveTo: rec('moveTo'), lineTo: rec('lineTo'), quadraticCurveTo: rec('quadraticCurveTo'),
    arc: rec('arc'), ellipse: rec('ellipse'), closePath: rec('closePath'), fill: rec('fill'), stroke: rec('stroke'),
    translate: rec('translate'), rotate: rec('rotate'), scale: rec('scale'), rect: rec('rect'), clip: rec('clip'),
    fillText: rec('fillText'), drawImage: rec('drawImage'),
    createLinearGradient: (...a) => { calls.push(['createLinearGradient']); return grad },
    createRadialGradient: (...a) => { calls.push(['createRadialGradient']); return grad },
    measureText: (s) => ({ width: String(s).length * 10 })
  }
}

test('engine: مشهد شخصية يُرسم حتمياً (نفس t = نفس نداءات الرسم)، وكود draw يعمل بالمساعدات عبر العامل المعزول، والكود التالف خطأ صريح', async () => {
  const tl = {
    theme: 'sunrise', width: 1280, height: 720, fps: 30,
    scenes: [
      { id: 'ch', kind: 'character', duration: 6, text: 'مرحبا بالعالم', fontSize: 64, color: '#ffffff', character: { path: [{ at: 0, value: 0.15 }, { at: 6, value: 0.8 }], mood: [{ at: 0, value: 0.1 }, { at: 5, value: 1 }], scale: 1.1, groundY: 0.78, hair: '#332211' } },
      { id: 'dr', kind: 'draw', duration: 4, code: 'const k = h.E(h.S(t, 1, 3)); ctx.fillStyle = h.mix("#ff0000", "#0000ff", k); ctx.fillRect(0, 0, W * k, H); h.glow(ctx, W / 2, H / 2, 80, "#ffffff"); h.path(ctx, [0, 0], [W, H]);' }
    ]
  }
  const c1 = fakeCtx()
  engine.renderMontageFrame(c1, tl, 3, { images: {}, videos: {} })
  const c2 = fakeCtx()
  engine.renderMontageFrame(c2, tl, 3, { images: {}, videos: {} })
  assert.deepEqual(c1.calls, c2.calls, 'render(t) يجب أن يكون دالة خالصة من t')
  assert.ok(c1.calls.some((c) => c[0] === 'arc'), 'الشخصية ترسم رأساً/أجزاء دائرية')
  assert.ok(c1.calls.some((c) => c[0] === 'fillText'), 'نص الشخصية يُرسم')

  const c3 = fakeCtx()
  await engine.renderMontageFrameAsync(c3, tl, 8, { images: {}, videos: {} })
  assert.ok(c3.calls.some((c) => c[0] === 'drawImage'), 'إطار العامل يُركَّب على سياق الأب')
  assert.ok(workerCtx().snapshots.at(-1).some((c) => c[0] === 'createRadialGradient'), 'h.glow في كود draw يعمل')

  const bad = { ...tl, scenes: [{ id: 'x', kind: 'draw', duration: 2, code: 'ctx.fillRect(' }] }
  await assert.rejects(engine.renderMontageFrameAsync(fakeCtx(), bad, 0.5, { images: {}, videos: {} }), /خطأ في كود المشهد/)
})

test('engine model3d: العارض الثلاثي يُستدعى بالزمن المحلي الصحيح، وغيابه خطأ صريح', () => {
  const tl = {
    theme: 'sunrise', width: 1280, height: 720, fps: 30,
    scenes: [
      { id: 'intro', kind: 'text', text: 'hi', duration: 2 },
      { id: 'hero', kind: 'model3d', duration: 5, text: 'البطل', fontSize: 64, color: '#ffffff', model3d: { figure: 'cartoon', animation: 'wave' } }
    ]
  }
  const seen = []
  const assets = {
    images: {}, videos: {},
    renderModel3d: (ctx, req) => {
      seen.push({ id: req.scene.id, t: req.t, W: req.W, H: req.H, theme: req.theme.skyTop })
      ctx.fillStyle = '#123456'
      ctx.fillRect(0, 0, req.W, req.H)
      return true
    }
  }
  const c1 = fakeCtx()
  engine.renderMontageFrame(c1, tl, 3.5, assets)
  assert.deepEqual(seen, [{ id: 'hero', t: 1.5, W: 1280, H: 720, theme: '#5fb7e6' }], 't محلي داخل المشهد لا عالمي')
  assert.ok(c1.calls.some((c) => c[0] === 'fillText'), 'نص العنوان فوق المجسّم')
  assert.throws(() => engine.renderMontageFrame(fakeCtx(), tl, 3.5, { images: {}, videos: {} }), /عارض ثلاثي الأبعاد غير متاح/)
})

test('montage_probe: ملف مفقود خطأ، ووسائط مولّدة حقيقية تُقرأ', async () => {
  const dir = fixture()
  try {
    const missing = await tool('montage_probe').run({ path: 'nope.mp4' }, ctxFor(dir))
    assert.equal(missing.isError, true)
    assert.match(missing.content, /غير موجود/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('montage_probe: وسائط مولّدة حقيقية — أبعاد/codec/مدة مقروءة فعلاً، وملف تالف خطأ صريح', { skip: mediaSkip }, async () => {
  const dir = fixture()
  try {
    genClip(dir)
    const r = await tool('montage_probe').run({ path: 'clip.mp4' }, ctxFor(dir))
    assert.equal(r.isError, undefined, r.content)
    assert.match(r.content, /640x360/)
    assert.match(r.content, /h264/)
    assert.match(r.content, /aac/)
    assert.match(r.content, /المدة:.*6\.0/)
    writeFileSync(join(dir, 'bad.mp4'), 'this is not media at all')
    const corrupt = await tool('montage_probe').run({ path: 'bad.mp4' }, ctxFor(dir))
    assert.equal(corrupt.isError, true, corrupt.content)
    assert.match(corrupt.content, /تعذّر قراءة بيانات الوسائط/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('montage_frame: إطار حقيقي ببايتات JPEG، وقت خارج المدة مرفوض، امتداد وهروب مرفوضان، وبقايا ملف قديم لا تُباع كنجاح', { skip: mediaSkip }, async () => {
  const dir = fixture()
  try {
    genClip(dir)
    const okFrame = await tool('montage_frame').run({ path: 'clip.mp4', at: 2, out: '.agent/frames/f.jpg' }, ctxFor(dir, true))
    assert.equal(okFrame.isError, undefined, okFrame.content)
    const bytes = readFileSync(join(dir, '.agent', 'frames', 'f.jpg'))
    assert.ok(bytes.length > 1000)
    assert.equal(bytes[0], 0xff)
    assert.equal(bytes[1], 0xd8)
    assert.equal(okFrame.images?.length, 1)
    assert.equal(okFrame.images[0].mediaType, 'image/jpeg')
    const beyond = await tool('montage_frame').run({ path: 'clip.mp4', at: 999 }, ctxFor(dir))
    assert.equal(beyond.isError, true)
    assert.match(beyond.content, /يتجاوز مدة الملف/)
    const badExt = await tool('montage_frame').run({ path: 'clip.mp4', at: 1, out: 'frame.mp4' }, ctxFor(dir))
    assert.equal(badExt.isError, true)
    assert.match(badExt.content, /امتداد الإطار غير صالح/)
    const escape = await tool('montage_frame').run({ path: 'clip.mp4', at: 1, out: '../outside.jpg' }, ctxFor(dir))
    assert.equal(escape.isError, true)
    assert.match(escape.content, /خارج المشروع/)
    writeFileSync(join(dir, '.agent', 'frames', 'stale.jpg'), 'SENTINEL')
    const stale = await tool('montage_frame').run({ path: 'clip.mp4', at: 3, out: '.agent/frames/stale.jpg' }, ctxFor(dir))
    assert.equal(stale.isError, undefined, stale.content)
    assert.notEqual(readFileSync(join(dir, '.agent', 'frames', 'stale.jpg'), 'utf8'), 'SENTINEL')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('montage_loudness: نغمة مولّدة هادئة تُقاس برقم حقيقي، وملف بلا صوت خطأ صريح', { skip: mediaSkip }, async () => {
  const dir = fixture()
  try {
    genClip(dir)
    const r = await tool('montage_loudness').run({ path: 'clip.mp4' }, ctxFor(dir))
    assert.equal(r.isError, undefined, r.content)
    const m = /الجهارة المدمجة \(مقاسة\): (-?[\d.]+) LUFS/.exec(r.content)
    assert.ok(m, r.content)
    const lufs = Number(m[1])
    assert.ok(lufs >= -48 && lufs <= -42, `LUFS=${lufs}`)
    assert.match(r.content, /ذروة حقيقية \(مقاسة\):/)
    assert.match(r.content, /الحكم:/)
    genClip(dir, 'silent.mp4', false)
    const noAudio = await tool('montage_loudness').run({ path: 'silent.mp4' }, ctxFor(dir))
    assert.equal(noAudio.isError, true)
    assert.match(noAudio.content, /بلا تدفق صوتي/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('montage_normalize: من -24dB إلى هدف -14 LUFS مقاساً بعد الكتابة، ومساواة المصدر/الناتج مرفوضة', { skip: mediaSkip }, async () => {
  const dir = fixture()
  try {
    genClip(dir)
    const same = await tool('montage_normalize').run({ path: 'clip.mp4', out: 'clip.mp4' }, ctxFor(dir))
    assert.equal(same.isError, true)
    assert.match(same.content, /تختلف عن path/)
    const escape = await tool('montage_normalize').run({ path: 'clip.mp4', out: '../x.mp4' }, ctxFor(dir))
    assert.equal(escape.isError, true)
    assert.match(escape.content, /خارج المشروع/)
    const r = await tool('montage_normalize').run({ path: 'clip.mp4', out: 'out/norm.mp4', targetLufs: -14 }, ctxFor(dir))
    assert.equal(r.isError, undefined, r.content)
    assert.match(r.content, /قبل: .* LUFS/)
    const after = /بعد \(مقاس\): (-?[\d.]+) LUFS/.exec(r.content)
    assert.ok(after, r.content)
    const lufs = Number(after[1])
    assert.ok(lufs >= -15.5 && lufs <= -12.5, `after LUFS=${lufs}`)
    assert.match(r.content, /نوع التطبيع في التمرير الثاني:/)
    assert.ok(existsSync(join(dir, 'out', 'norm.mp4')))
    const probe = await tool('montage_probe').run({ path: 'out/norm.mp4' }, ctxFor(dir))
    assert.match(probe.content, /h264/)
    assert.match(probe.content, /aac/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('assembleFrames e2e: إطارات JPEG + موسيقى مولّدة → MP4 حقيقي بأبعاد/fps وصوت مقروء بالمسبار', { skip: mediaSkip }, async () => {
  const dir = fixture()
  try {
    const framesDir = join(dir, 'frames')
    mkdirSync(framesDir, { recursive: true })
    execFileSync(ffmpegBin, ['-y', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=15:duration=2', '-start_number', '0', join(framesDir, 'frame-%05d.jpg')], { stdio: 'ignore' })
    const wavPath = join(dir, 'music.wav')
    writeFileSync(wavPath, generateMusicWav({ bpm: 100, root: 'A', mode: 'minor', seed: 9, style: 'drive' }, 2))
    const outAbs = join(dir, 'out', 'assembled.mp4')
    mkdirSync(join(dir, 'out'), { recursive: true })
    const r = await assembleFrames({
      cwd: dir,
      framesDir,
      fps: 15,
      codec: 'h264',
      outAbs,
      audioAbs: wavPath,
      audioVolume: 0.8,
      fadeIn: 0.3,
      fadeOut: 0.5,
      durationSec: 2
    })
    assert.equal(r.ok, true, r.message)
    assert.ok(existsSync(outAbs) && readFileSync(outAbs).length > 10000)
    const probe = await tool('montage_probe').run({ path: 'out/assembled.mp4' }, ctxFor(dir))
    assert.equal(probe.isError, undefined, probe.content)
    assert.match(probe.content, /320x180/)
    assert.match(probe.content, /h264/)
    assert.match(probe.content, /aac/)
    const loud = await tool('montage_loudness').run({ path: 'out/assembled.mp4' }, ctxFor(dir))
    assert.equal(loud.isError, undefined, loud.content)
    assert.match(loud.content, /الجهارة المدمجة \(مقاسة\): -?\d/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('prepareTimelineExport model3d: مخزون مدمج معروف يجهّز بمفتاح stock:، ومجهول أو ملف مفقود خطأ صريح', async () => {
  const dir = fixture()
  try {
    writeTimelineFile(dir, JSON.stringify({ scenes: [{ id: 'm', kind: 'model3d', duration: 1, model3d: { figure: 'cartoon' } }] }))
    const fig = await prepareTimelineExport(dir, {})
    assert.equal(fig.ok, true, fig.ok ? '' : fig.message)
    assert.equal(Object.keys(fig.job.assets).length, 0, 'الشخصية المولّدة بلا أصول خارجية')
    failExportJob(fig.job.jobId, 'تنظيف اختبار')

    writeTimelineFile(dir, JSON.stringify({ scenes: [{ id: 'm', kind: 'model3d', duration: 1, model3d: { stock: 'trex' } }] }))
    const stock = await prepareTimelineExport(dir, {})
    assert.equal(stock.ok, true, stock.ok ? '' : stock.message)
    assert.match(stock.job.assets['stock:trex'] ?? '', /^nt-asset:\/\//)
    failExportJob(stock.job.jobId, 'تنظيف اختبار')

    writeTimelineFile(dir, JSON.stringify({ scenes: [{ id: 'm', kind: 'model3d', duration: 1, model3d: { stock: 'no-such-model-xyz' } }] }))
    const unknown = await prepareTimelineExport(dir, {})
    assert.equal(unknown.ok, false)
    assert.match(unknown.message, /مجسّم مخزون غير معروف/)

    writeTimelineFile(dir, JSON.stringify({ scenes: [{ id: 'm', kind: 'model3d', duration: 1, model3d: { src: 'public/models/nope.glb' } }] }))
    const missing = await prepareTimelineExport(dir, {})
    assert.equal(missing.ok, false)
    assert.match(missing.message, /ملف المجسّم غير موجود/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('prepareTimelineExport preflight (مسار زر التصدير اليدوي): غياب الخط الزمني ومشاهد فارغة وأصل مفقود وcodec/امتداد غير متطابق — أخطاء صريحة بلا ادعاء تصيير، ومسار مختار من المستخدم خارج المشروع مسموح', async () => {
  const dir = fixture()
  try {
    const missing = await prepareTimelineExport(dir, {})
    assert.equal(missing.ok, false)
    assert.match(missing.message, /لا يوجد خط زمني/)

    writeTimelineFile(dir, JSON.stringify({ scenes: [] }))
    const empty = await prepareTimelineExport(dir, {})
    assert.equal(empty.ok, false)
    assert.match(empty.message, /بلا مشاهد/)

    writeTimelineFile(dir, JSON.stringify({ scenes: [{ id: 'c', kind: 'clip', src: 'nope.mp4', duration: 2 }] }))
    const missingAsset = await prepareTimelineExport(dir, {})
    assert.equal(missingAsset.ok, false)
    assert.match(missingAsset.message, /أصل غير موجود/)

    writeTimelineFile(dir, JSON.stringify({ scenes: [{ id: 't', kind: 'text', text: 'x', duration: 1 }] }))
    const mismatch = await prepareTimelineExport(dir, { codec: 'vp9', out: 'out/x.mp4' })
    assert.equal(mismatch.ok, false)
    assert.match(mismatch.message, /لا يناسب codec=vp9/)
    const escape = await prepareTimelineExport(dir, { out: '../outside.mp4' })
    assert.equal(escape.ok, false)
    assert.match(escape.message, /خارج المشروع/)
    const chosen = await prepareTimelineExport(dir, { out: join(dir, '..', 'outside-chosen.mp4'), userChosen: true })
    assert.equal(chosen.ok, true, chosen.ok ? '' : chosen.message)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('أدوات المونتاج الخمس مسجلة بلا أداة تصدير للنموذج، والمهارة تصف المحرك المدمج بلا أي تثبيت', () => {
  assert.deepEqual(
    montageTools.map((t) => t.name).sort(),
    ['montage_frame', 'montage_loudness', 'montage_normalize', 'montage_probe', 'montage_timeline']
  )
  const skill = DEFAULT_SKILL_FILES['video-montage-pro']
  assert.ok(skill)
  for (const needle of ['Nothing to install', 'montage_loudness', 'Export video button', 'draw', 'character', 'generated', '-14 LUFS', 'S(t,a,b)', 'Math.random', 'model3d', 'cartoon', 'game_assets action=list', 'only when a three-dimensional subject fits'])
    assert.ok(skill.includes(needle), `skill missing: ${needle}`)
  assert.ok(!skill.includes('npm install -D') && !skill.includes('npm install remotion') && !skill.includes('@ffmpeg-installer/ffmpeg`'), 'المهارة يجب ألا تأمر بتثبيت أي شيء')
  assert.ok(!skill.includes('Remotion compositions'), 'المهارة يجب ألا ترجع إلى Remotion')
})
