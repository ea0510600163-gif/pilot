import {
  MONTAGE_THEMES,
  drawFunctionBody,
  sceneStartTimes,
  timelineDuration,
  type MontageCharacterSpec,
  type MontageKeyframe,
  type MontageScene,
  type MontageTheme,
  type MontageTimeline
} from '@shared/montage'

export type MontageCanvas = CanvasRenderingContext2D

export interface Model3dFrameRequest {
  scene: MontageScene
  t: number
  W: number
  H: number
  theme: MontageTheme
}

export type Model3dRenderer = (ctx: MontageCanvas, req: Model3dFrameRequest) => boolean

export interface EngineAssets {
  images: Record<string, CanvasImageSource & { width?: number; height?: number }>
  videos: Record<string, HTMLVideoElement>
  renderModel3d?: Model3dRenderer
}

const clamp = (v: number, a = 0, b = 1): number => Math.min(b, Math.max(a, v))
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t
const prog = (t: number, a: number, b: number): number => (b > a ? clamp((t - a) / (b - a)) : t >= b ? 1 : 0)
const ease = (t: number): number => { const u = clamp(t); return u * u * (3 - 2 * u) }
const seeded = (i: number): number => { const s = Math.sin(i * 127.1) * 43758.5453; return s - Math.floor(s) }

function hexRgb(h: string): [number, number, number] {
  const s = h.replace('#', '')
  const full = s.length === 3 ? s.split('').map((c) => c + c).join('') : s
  return [parseInt(full.slice(0, 2) || '00', 16), parseInt(full.slice(2, 4) || '00', 16), parseInt(full.slice(4, 6) || '00', 16)]
}

function mixColor(a: string, b: string, t: number): string {
  const A = hexRgb(a.startsWith('#') ? a : '#888888')
  const B = hexRgb(b.startsWith('#') ? b : '#888888')
  return `rgb(${A.map((v, i) => Math.round(lerp(v, B[i], clamp(t)))).join(',')})`
}

export interface DrawHelpers {
  clamp: (v: number, a?: number, b?: number) => number
  S: (t: number, a: number, b: number) => number
  E: (t: number) => number
  L: (a: number, b: number, t: number) => number
  mix: (a: string, b: string, t: number) => string
  R: (i: number) => number
  hex: (h: string) => [number, number, number]
  path: (ctx: MontageCanvas, ...pts: [number, number][]) => void
  glow: (ctx: MontageCanvas, x: number, y: number, r: number, c: string) => void
}

export const drawHelpers: DrawHelpers = Object.freeze({
  clamp,
  S: prog,
  E: ease,
  L: lerp,
  mix: mixColor,
  R: seeded,
  hex: hexRgb,
  path: (ctx: MontageCanvas, ...pts: [number, number][]) => {
    if (!pts.length) return
    ctx.beginPath()
    ctx.moveTo(pts[0][0], pts[0][1])
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1])
    ctx.stroke()
  },
  glow: (ctx: MontageCanvas, x: number, y: number, r: number, c: string) => {
    const gr = ctx.createRadialGradient(x, y, 0, x, y, r)
    gr.addColorStop(0, c)
    gr.addColorStop(1, 'rgba(0,0,0,0)')
    ctx.fillStyle = gr
    ctx.beginPath()
    ctx.arc(x, y, r, 0, Math.PI * 2)
    ctx.fill()
  }
})

const MAX_DRAW_CODE = 120000
const DANGEROUS_CODE = /\b(?:constructor|__proto__|prototype|eval|Function|window|globalThis|document|fetch|XMLHttpRequest|WebSocket|importScripts|require|process|Reflect|Proxy|performance)\b|Math\.random|Date\.now|import\s*\(/
const DRAW_TIMEOUT_MS = 30000
const DRAW_UNAVAILABLE = 'خطأ في كود المشهد: بيئة الرسم المعزول غير متاحة في هذا السياق'

const DRAW_WORKER_SOURCE = [
  `const drawFunctionBody = ${drawFunctionBody.toString()};`,
  `const clamp = ${clamp.toString()};`,
  `const lerp = ${lerp.toString()};`,
  `const prog = ${prog.toString()};`,
  `const ease = ${ease.toString()};`,
  `const seeded = ${seeded.toString()};`,
  `const hexRgb = ${hexRgb.toString()};`,
  `const mixColor = ${mixColor.toString()};`,
  `const path = ${drawHelpers.path.toString()};`,
  `const glow = ${drawHelpers.glow.toString()};`,
  'const h = { clamp, S: prog, E: ease, L: lerp, mix: mixColor, R: seeded, hex: hexRgb, path, glow };',
  'let canvas = null;',
  'let wctx = null;',
  'self.onmessage = (e) => {',
  '  const { id, code, t, W, H, scene, theme, transform } = e.data;',
  '  const { alpha, m, clipW } = transform;',
  '  try {',
  "    if (typeof OffscreenCanvas === 'undefined') throw new Error('isolated canvas unavailable');",
  '    if (!canvas || canvas.width !== W || canvas.height !== H) { canvas = new OffscreenCanvas(W, H); wctx = canvas.getContext("2d"); }',
  "    if (!wctx) throw new Error('isolated canvas unavailable');",
  '    wctx.clearRect(0, 0, W, H);',
  '    wctx.setTransform(1, 0, 0, 1, 0, 0);',
  '    wctx.globalAlpha = 1;',
  '    if (clipW !== null && clipW !== undefined) { wctx.beginPath(); wctx.rect(0, 0, Math.max(1, clipW), H); wctx.clip(); }',
  '    wctx.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);',
  '    wctx.globalAlpha = alpha;',
  `    const fn = new Function('ctx', 't', 'W', 'H', 'h', 'scene', 'theme', 'window', 'globalThis', 'document', 'fetch', 'nt', drawFunctionBody(code));`,
  '    const frozenScene = Object.freeze({ ...scene, character: scene.character ? Object.freeze({ ...scene.character }) : scene.character });',
  '    const frozenTheme = Object.freeze({ ...theme });',
  '    fn.call(undefined, wctx, t, W, H, h, frozenScene, frozenTheme, undefined, undefined, undefined, undefined, undefined);',
  '    const bitmap = canvas.transferToImageBitmap();',
  '    self.postMessage({ id, bitmap }, [bitmap]);',
  '  } catch (err) {',
  '    self.postMessage({ id, error: err && err.message ? String(err.message) : String(err) });',
  '  }',
  '};'
].join('\n')

interface DrawTransform {
  alpha: number
  m: [number, number, number, number, number, number]
  clipW: number | null
}

interface DrawRequestPayload {
  code: string
  t: number
  W: number
  H: number
  scene: MontageScene
  theme: MontageTheme
  transform: DrawTransform
}

let drawWorker: Worker | null = null
let drawSeq = 0
let drawQueue: Promise<unknown> = Promise.resolve()
let drawPending: { id: number; resolve: (b: ImageBitmap) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> } | null = null

function killDrawWorker(): void {
  try { drawWorker?.terminate() } catch {}
  drawWorker = null
}

function failDrawPending(error: Error): void {
  const pending = drawPending
  drawPending = null
  if (pending) {
    clearTimeout(pending.timer)
    pending.reject(error)
  }
}

function ensureDrawWorker(): Worker {
  if (drawWorker) return drawWorker
  if (typeof Worker === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function' || typeof Blob === 'undefined') {
    throw new Error(DRAW_UNAVAILABLE)
  }
  let worker: Worker
  try {
    const url = URL.createObjectURL(new Blob([DRAW_WORKER_SOURCE], { type: 'text/javascript' }))
    try {
      worker = new Worker(url)
    } finally {
      URL.revokeObjectURL(url)
    }
  } catch {
    throw new Error(DRAW_UNAVAILABLE)
  }
  worker.onmessage = (e: MessageEvent) => {
    const pending = drawPending
    if (!pending || !e.data || e.data.id !== pending.id) return
    drawPending = null
    clearTimeout(pending.timer)
    if (typeof e.data.error === 'string') pending.reject(new Error(`خطأ في كود المشهد: ${e.data.error}`))
    else pending.resolve(e.data.bitmap as ImageBitmap)
  }
  worker.onerror = () => {
    killDrawWorker()
    failDrawPending(new Error(DRAW_UNAVAILABLE))
  }
  drawWorker = worker
  return worker
}

function runDrawRequest(payload: DrawRequestPayload): Promise<ImageBitmap> {
  return new Promise<ImageBitmap>((resolve, reject) => {
    let worker: Worker
    try {
      worker = ensureDrawWorker()
    } catch (e) {
      reject(e instanceof Error ? e : new Error(DRAW_UNAVAILABLE))
      return
    }
    const id = ++drawSeq
    const timer = setTimeout(() => {
      if (drawPending?.id !== id) return
      drawPending = null
      killDrawWorker()
      reject(new Error(`${DRAW_UNAVAILABLE} — انتهت مهلة رسم المشهد`))
    }, DRAW_TIMEOUT_MS)
    drawPending = { id, resolve, reject, timer }
    try {
      worker.postMessage({ id, ...payload })
    } catch (e) {
      drawPending = null
      clearTimeout(timer)
      reject(new Error(`خطأ في كود المشهد: ${(e as Error).message}`))
    }
  })
}

function requestDrawBitmap(payload: DrawRequestPayload): Promise<ImageBitmap> {
  const run = () => runDrawRequest(payload)
  const next = drawQueue.then(run, run)
  drawQueue = next.then(
    () => {},
    () => {}
  )
  return next
}

export function themeFor(tl: MontageTimeline, scene: MontageScene): MontageTheme {
  const name = scene.theme ?? tl.theme ?? 'sunrise'
  return Object.hasOwn(MONTAGE_THEMES, name) ? MONTAGE_THEMES[name] : MONTAGE_THEMES.sunrise
}

export function keyframeAt(frames: MontageKeyframe[] | undefined, t: number, fallback: number): number {
  const fs = (frames ?? []).filter((f) => Number.isFinite(f.at) && Number.isFinite(f.value) && Number.isFinite(t))
  if (!fs.length) return fallback
  if (t <= fs[0].at) return fs[0].value
  for (let i = 1; i < fs.length; i++) {
    if (t <= fs[i].at) {
      const prev = fs[i - 1]
      const span = fs[i].at - prev.at
      const u = span > 0 ? clamp((t - prev.at) / span) : 1
      return lerp(prev.value, fs[i].value, ease(u))
    }
  }
  return fs[fs.length - 1].value
}

function strokePath(ctx: MontageCanvas, ...pts: [number, number][]): void {
  ctx.beginPath()
  ctx.moveTo(pts[0][0], pts[0][1])
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1])
  ctx.stroke()
}

export function drawScenery(ctx: MontageCanvas, theme: MontageTheme, t: number, W: number, H: number, groundYFrac: number, mood: number): void {
  const GY = H * groundYFrac
  const m = clamp(mood)
  const sky = ctx.createLinearGradient(0, 0, 0, Math.max(1, GY))
  sky.addColorStop(0, mixColor(theme.skyTop, theme.skyTop, m))
  sky.addColorStop(1, mixColor(theme.skyBottom, theme.skyBottom, m))
  ctx.fillStyle = sky
  ctx.fillRect(0, 0, W, H)
  const sunX = W * 0.82
  const sunY = lerp(GY + H * 0.12, H * 0.2, ease(m))
  const glowGr = ctx.createRadialGradient(sunX, sunY, 4, sunX, sunY, H * 0.36)
  glowGr.addColorStop(0, theme.sun)
  glowGr.addColorStop(1, 'rgba(255,200,120,0)')
  ctx.save()
  ctx.globalAlpha = 0.25 + 0.75 * m
  ctx.fillStyle = glowGr
  ctx.fillRect(0, 0, W, H)
  ctx.restore()
  ctx.fillStyle = theme.sun
  ctx.beginPath()
  ctx.arc(sunX, sunY, H * 0.075, 0, Math.PI * 2)
  ctx.fill()
  ctx.fillStyle = mixColor(theme.skyBottom, '#ffffff', 0.55)
  for (let i = 0; i < 4; i++) {
    const cx = ((seeded(i + 3) * W * 1.2 + t * W * (0.008 + i * 0.003)) % (W * 1.25)) - W * 0.1
    const cy = H * (0.1 + i * 0.07)
    for (let k = 0; k < 3; k++) {
      ctx.beginPath()
      ctx.ellipse(cx + k * W * 0.036, cy - (k === 1 ? H * 0.016 : 0), W * 0.038, H * 0.03, 0, 0, Math.PI * 2)
      ctx.fill()
    }
  }
  const ridge = (offFrac: number, hFrac: number, color: string, seedBase: number) => {
    ctx.fillStyle = color
    ctx.beginPath()
    ctx.moveTo(0, GY)
    for (let x = 0; x <= W; x += Math.max(8, W * 0.03)) {
      const y = GY - H * offFrac - H * hFrac * (0.5 + 0.5 * Math.sin(x * 0.004 + seedBase) * Math.sin(x * 0.011 + seedBase * 2))
      ctx.lineTo(x, y)
    }
    ctx.lineTo(W, GY)
    ctx.closePath()
    ctx.fill()
  }
  ridge(0.05, 0.3, theme.mtnFar, 1)
  ridge(0, 0.2, theme.mtnNear, 4)
  ctx.fillStyle = theme.ground
  ctx.fillRect(0, GY, W, H - GY)
  ctx.fillStyle = theme.groundEdge
  ctx.fillRect(0, GY, W, Math.max(2, H * 0.012))
  ctx.strokeStyle = theme.groundEdge
  ctx.lineWidth = Math.max(1, H * 0.004)
  ctx.lineCap = 'round'
  for (let i = 0; i < 44; i++) {
    const x = (i / 44) * W + seeded(i) * W * 0.016
    const sway = Math.sin(t * 2 + i) * W * 0.003
    const baseY = GY + H * (0.04 + seeded(i + 5) * 0.12)
    strokePath(ctx, [x, baseY + H * 0.03], [x + sway, baseY])
  }
  if (m < 0.75) {
    ctx.strokeStyle = `rgba(157,180,255,${(0.55 * (1 - m)).toFixed(3)})`
    ctx.lineWidth = Math.max(1, H * 0.003)
    for (let i = 0; i < 70; i++) {
      const x = ((seeded(i) * W - t * W * 0.05) % W + W) % W
      const y = (seeded(i + 1) * GY + t * H * 0.6) % Math.max(1, GY)
      strokePath(ctx, [x, y], [x - W * 0.005, y + H * 0.03])
    }
  }
}

function drawCharacter(ctx: MontageCanvas, scene: MontageScene, theme: MontageTheme, localT: number, W: number, H: number): void {
  const spec: MontageCharacterSpec = scene.character ?? {}
  const groundFrac = typeof spec.groundY === 'number' ? spec.groundY : 0.78
  const mood = clamp(keyframeAt(spec.mood, localT, 1))
  drawScenery(ctx, theme, localT, W, H, groundFrac, mood)
  const GY = H * groundFrac
  const slumpV = clamp(keyframeAt(spec.slump, localT, 1 - mood))
  const xFrac = clamp(keyframeAt(spec.path, localT, 0.5), 0, 1)
  const x = xFrac * W
  const xNext = clamp(keyframeAt(spec.path, localT + 0.03, xFrac), 0, 1) * W
  const walkAmt = clamp(Math.abs(xNext - x) / Math.max(1, W * 0.002))
  const unit = (H * 0.34 * (typeof spec.scale === 'number' && spec.scale > 0 ? Math.min(4, spec.scale) : 1)) / 170
  const ph = x / Math.max(4, 20 * unit)
  const hipY = GY - 100 * unit + slumpV * 52 * unit - Math.abs(Math.sin(ph)) * 5 * unit * walkAmt
  const lean = slumpV * 0.75
  const sh: [number, number] = [x + Math.sin(lean) * 82 * unit, hipY - Math.cos(lean) * 82 * unit]
  const body = typeof spec.shirt === 'string' && spec.shirt ? spec.shirt : theme.charBody
  const pants = typeof spec.pants === 'string' && spec.pants ? spec.pants : body
  const face = theme.charFace
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  const leg = (k: number) => {
    const a = ph + k * Math.PI
    const fx = x + Math.sin(a) * 32 * unit * walkAmt
    const fy = GY - Math.max(0, Math.cos(a)) * 16 * unit * walkAmt
    ctx.strokeStyle = pants
    ctx.lineWidth = 11 * unit
    ctx.globalAlpha = k ? 0.7 : 1
    strokePath(ctx, [x, hipY], [(x + fx) / 2 + 14 * unit + slumpV * 34 * unit, (hipY + fy) / 2], [fx, fy])
    ctx.globalAlpha = 1
  }
  const arm = (k: number) => {
    const sway = (k ? 1 : -1) * Math.sin(ph) * 0.7 * walkAmt + slumpV * 0.35
    const hand: [number, number] = [sh[0] + Math.sin(sway) * 72 * unit, sh[1] + Math.cos(sway) * 72 * unit]
    ctx.strokeStyle = body
    ctx.lineWidth = 9 * unit
    ctx.globalAlpha = k ? 0.7 : 1
    strokePath(ctx, sh, [(sh[0] + hand[0]) / 2 + 8 * unit, (sh[1] + hand[1]) / 2], hand)
    ctx.globalAlpha = 1
  }
  arm(1)
  leg(1)
  ctx.strokeStyle = body
  ctx.lineWidth = 14 * unit
  strokePath(ctx, [x, hipY], sh)
  leg(0)
  const tilt = lean + slumpV * 0.5
  const hc: [number, number] = [sh[0] + Math.sin(tilt) * 36 * unit, sh[1] - Math.cos(tilt) * 36 * unit]
  const headR = 24 * unit
  ctx.fillStyle = body
  ctx.beginPath()
  ctx.arc(hc[0], hc[1], headR, 0, Math.PI * 2)
  ctx.fill()
  if (typeof spec.hair === 'string' && spec.hair) {
    ctx.fillStyle = spec.hair
    ctx.beginPath()
    ctx.arc(hc[0], hc[1] - headR * 0.18, headR * 1.02, Math.PI * 1.05, Math.PI * 1.95)
    ctx.fill()
  }
  ctx.fillStyle = face
  for (const dx of [2, 14]) {
    ctx.beginPath()
    ctx.arc(hc[0] + dx * unit, hc[1] - 3 * unit + slumpV * 4 * unit, Math.max(1.2, 3 * unit), 0, Math.PI * 2)
    ctx.fill()
  }
  const my = hc[1] + 10 * unit + slumpV * 3 * unit
  ctx.strokeStyle = face
  ctx.lineWidth = Math.max(1.2, 3 * unit)
  ctx.beginPath()
  ctx.moveTo(hc[0] + 4 * unit, my)
  ctx.quadraticCurveTo(hc[0] + 10 * unit, my + (mood * 2 - 1) * 7 * unit, hc[0] + 17 * unit, my)
  ctx.stroke()
  if (mood < 0.4) {
    ctx.fillStyle = '#8fb7ff'
    ctx.beginPath()
    ctx.arc(hc[0] + 14 * unit, hc[1] + 2 * unit + ((localT * 50) % 28) * unit, Math.max(1.2, 3 * unit), 0, Math.PI * 2)
    ctx.fill()
  }
  arm(0)
}

function wrapText(ctx: MontageCanvas, text: string, maxWidth: number): string[] {
  const words = text.split(/\s+/).filter(Boolean)
  if (!words.length) return []
  const lines: string[] = []
  let cur = words[0]
  for (let i = 1; i < words.length; i++) {
    const trial = `${cur} ${words[i]}`
    if (ctx.measureText(trial).width > maxWidth && cur) { lines.push(cur); cur = words[i] }
    else cur = trial
  }
  lines.push(cur)
  return lines
}

function drawTextBlock(
  ctx: MontageCanvas,
  scene: MontageScene,
  W: number,
  H: number,
  yFrac: number,
  align: string
): void {
  const text = scene.text ?? ''
  if (!text.trim()) return
  const fontSize = Math.min(2000, Math.max(8, Number.isFinite(scene.fontSize) ? (scene.fontSize as number) : 72))
  ctx.font = `700 ${fontSize}px "IBM Plex Sans Arabic", sans-serif`
  ctx.textAlign = align === 'left' ? 'left' : align === 'right' ? 'right' : 'center'
  ctx.textBaseline = 'middle'
  const maxW = W * 0.86
  const lines = wrapText(ctx, text, maxW)
  const lh = fontSize * 1.5
  const totalH = lines.length * lh
  const cx = align === 'left' ? W * 0.07 : align === 'right' ? W * 0.93 : W / 2
  const y0 = H * yFrac - totalH / 2 + lh / 2
  ctx.fillStyle = scene.color ?? '#ffffff'
  lines.forEach((line, i) => ctx.fillText(line, cx, y0 + i * lh))
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
}

function drawCover(ctx: MontageCanvas, img: CanvasImageSource & { width?: number; height?: number }, W: number, H: number, fit: string): void {
  const iw = (img as HTMLVideoElement).videoWidth || img.width || W
  const ih = (img as HTMLVideoElement).videoHeight || img.height || H
  if (!iw || !ih) return
  const s = fit === 'contain' ? Math.min(W / iw, H / ih) : Math.max(W / iw, H / ih)
  const dw = iw * s
  const dh = ih * s
  ctx.drawImage(img, (W - dw) / 2, (H - dh) / 2, dw, dh)
}

function transitionProgress(scene: MontageScene, localT: number): number {
  const td = Math.max(0, scene.transitionDuration ?? 0.5)
  if (!scene.transitionIn || scene.transitionIn === 'none' || td <= 0) return 1
  return clamp(localT / td)
}

interface TimelineStarts {
  scenes: MontageScene[]
  starts: number[]
  total: number
}

const startsCache = new WeakMap<MontageTimeline, TimelineStarts>()

function timelineStarts(tl: MontageTimeline): TimelineStarts {
  const hit = startsCache.get(tl)
  if (hit && hit.scenes === tl.scenes && hit.starts.length === tl.scenes.length) return hit
  const computed: TimelineStarts = { scenes: tl.scenes, starts: sceneStartTimes(tl), total: timelineDuration(tl) }
  startsCache.set(tl, computed)
  return computed
}

interface PickedScene {
  idx: number
  t: number
  localT: number
  starts: number[]
}

function pickScene(tl: MontageTimeline, tGlobal: number): PickedScene {
  const { starts, total } = timelineStarts(tl)
  const t = Number.isFinite(tGlobal) ? Math.min(Math.max(tGlobal, 0), total) : 0
  let idx = -1
  for (let i = 0; i < tl.scenes.length; i++) {
    if (t >= starts[i] && t < starts[i] + Math.max(0, tl.scenes[i].duration)) { idx = i; break }
  }
  if (idx < 0 && tl.scenes.length) idx = tl.scenes.length - 1
  const localT = idx >= 0 ? clamp(t - starts[idx], 0, Math.max(0, tl.scenes[idx].duration)) : 0
  return { idx, t, localT, starts }
}

function drawTransformFor(scene: MontageScene, tp: number, W: number, H: number): DrawTransform {
  if (scene.transitionIn === 'fade') return { alpha: tp, m: [1, 0, 0, 1, 0, 0], clipW: null }
  if (scene.transitionIn === 'slide') return { alpha: tp, m: [1, 0, 0, 1, 0, (1 - tp) * H * 0.08], clipW: null }
  if (scene.transitionIn === 'zoom') {
    const s = 0.92 + 0.08 * tp
    return { alpha: tp, m: [s, 0, 0, s, W / 2 - (s * W) / 2, H / 2 - (s * H) / 2], clipW: null }
  }
  if (scene.transitionIn === 'wipe') return { alpha: 1, m: [1, 0, 0, 1, 0, 0], clipW: Math.max(1, W * tp) }
  return { alpha: 1, m: [1, 0, 0, 1, 0, 0], clipW: null }
}

function model3dLabel(scene: MontageScene): string {
  const spec = scene.model3d
  if (spec?.stock) return spec.stock
  if (spec?.src) return spec.src.split('/').pop() ?? spec.src
  if (spec?.figure) return `cartoon · ${spec.animation ?? 'idle'}`
  return 'model3d'
}

function drawModel3dPlaceholder(ctx: MontageCanvas, scene: MontageScene, W: number, H: number): void {
  const pw = Math.min(W * 0.52, 560)
  const ph = Math.min(H * 0.34, 300)
  const x = (W - pw) / 2
  const y = (H - ph) / 2
  ctx.fillStyle = 'rgba(12,12,20,0.72)'
  ctx.fillRect(x, y, pw, ph)
  ctx.strokeStyle = 'rgba(255,255,255,0.55)'
  ctx.lineWidth = Math.max(1, H * 0.003)
  ctx.strokeRect(x, y, pw, ph)
  ctx.fillStyle = '#ffffff'
  ctx.font = `700 ${Math.max(16, H * 0.032)}px sans-serif`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(`3D · ${model3dLabel(scene)}`, W / 2, y + ph * 0.42)
  ctx.font = `500 ${Math.max(12, H * 0.02)}px sans-serif`
  ctx.fillText('…', W / 2, y + ph * 0.68)
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
}

function renderFrame(ctx: MontageCanvas, tl: MontageTimeline, tGlobal: number, assets: EngineAssets, bitmap?: ImageBitmap): void {
  const W = tl.width
  const H = tl.height
  const picked = pickScene(tl, tGlobal)
  const { idx } = picked
  ctx.save()
  ctx.clearRect(0, 0, W, H)
  if (idx < 0) {
    ctx.fillStyle = '#111111'
    ctx.fillRect(0, 0, W, H)
    ctx.restore()
    return
  }
  const scene = tl.scenes[idx]
  const localT = picked.localT
  const theme = themeFor(tl, scene)
  const tp = transitionProgress(scene, localT)
  ctx.fillStyle = scene.background ?? theme.skyTop
  ctx.fillRect(0, 0, W, H)
  ctx.save()
  if (scene.transitionIn === 'fade') ctx.globalAlpha = tp
  else if (scene.transitionIn === 'slide') { ctx.globalAlpha = tp; ctx.translate(0, (1 - tp) * H * 0.08) }
  else if (scene.transitionIn === 'zoom') { ctx.globalAlpha = tp; ctx.translate(W / 2, H / 2); ctx.scale(0.92 + 0.08 * tp, 0.92 + 0.08 * tp); ctx.translate(-W / 2, -H / 2) }
  else if (scene.transitionIn === 'wipe') {
    ctx.beginPath()
    ctx.rect(0, 0, Math.max(1, W * tp), H)
    ctx.clip()
  }
  try {
    if (scene.kind === 'draw') {
      const code = scene.code ?? ''
      if (code.trim()) {
        if (!bitmap) throw new Error('خطأ في كود المشهد: الرسم بالكود متاح عبر renderMontageFrameAsync فقط')
        ctx.save()
        ctx.setTransform(1, 0, 0, 1, 0, 0)
        ctx.globalAlpha = 1
        ctx.drawImage(bitmap, 0, 0)
        ctx.restore()
      } else {
        drawScenery(ctx, theme, localT, W, H, 0.8, 1)
      }
      if (scene.text) drawTextBlock(ctx, scene, W, H, 0.82, scene.align ?? 'center')
    } else if (scene.kind === 'model3d') {
      const grad = ctx.createLinearGradient(0, 0, 0, H)
      grad.addColorStop(0, scene.background ?? theme.skyTop)
      grad.addColorStop(1, scene.background ?? theme.skyBottom)
      ctx.fillStyle = grad
      ctx.fillRect(0, 0, W, H)
      if (!assets.renderModel3d) throw new Error('خطأ في مشهد المجسّم: عارض ثلاثي الأبعاد غير متاح في هذا السياق')
      const drawn = assets.renderModel3d(ctx, { scene, t: localT, W, H, theme })
      if (!drawn) drawModel3dPlaceholder(ctx, scene, W, H)
      if (scene.text) drawTextBlock(ctx, scene, W, H, 0.14, scene.align ?? 'center')
    } else if (scene.kind === 'character') {
      drawCharacter(ctx, scene, theme, localT, W, H)
      if (scene.text) drawTextBlock(ctx, scene, W, H, 0.16, scene.align ?? 'center')
    } else if (scene.kind === 'clip') {
      const vid = scene.src ? assets.videos[scene.src] : undefined
      if (vid && (vid.readyState >= 2)) drawCover(ctx, vid, W, H, scene.fit ?? 'cover')
      else {
        ctx.fillStyle = scene.background ?? theme.skyTop
        ctx.fillRect(0, 0, W, H)
      }
      if (scene.text) drawTextBlock(ctx, scene, W, H, 0.86, scene.align ?? 'center')
    } else if (scene.kind === 'image') {
      const img = scene.src ? assets.images[scene.src] : undefined
      if (img) drawCover(ctx, img, W, H, scene.fit ?? 'cover')
      else if (scene.text) drawTextBlock(ctx, scene, W, H, 0.5, scene.align ?? 'center')
    } else if (scene.kind === 'color') {
      if (scene.text) drawTextBlock(ctx, scene, W, H, 0.5, scene.align ?? 'center')
    } else {
      const grad = ctx.createLinearGradient(0, 0, 0, H)
      grad.addColorStop(0, scene.background ?? theme.skyTop)
      grad.addColorStop(1, scene.background ?? theme.skyBottom)
      ctx.fillStyle = grad
      ctx.fillRect(0, 0, W, H)
      if (scene.text) drawTextBlock(ctx, scene, W, H, 0.5, scene.align ?? 'center')
    }
  } finally {
    ctx.restore()
    ctx.restore()
  }
}

export function renderMontageFrame(ctx: MontageCanvas, tl: MontageTimeline, tGlobal: number, assets: EngineAssets): void {
  renderFrame(ctx, tl, tGlobal, assets)
}

export async function renderMontageFrameAsync(ctx: MontageCanvas, tl: MontageTimeline, tGlobal: number, assets: EngineAssets): Promise<void> {
  const picked = pickScene(tl, tGlobal)
  const scene = picked.idx >= 0 ? tl.scenes[picked.idx] : undefined
  const code = scene?.kind === 'draw' ? (scene.code ?? '') : ''
  if (!scene || scene.kind !== 'draw' || !code.trim()) {
    renderFrame(ctx, tl, tGlobal, assets)
    return
  }
  if (code.length > MAX_DRAW_CODE) throw new Error(`خطأ في كود المشهد: كود المشهد يتجاوز ${MAX_DRAW_CODE} حرف`)
  if (DANGEROUS_CODE.test(code)) throw new Error('خطأ في كود المشهد: رموز ممنوعة في كود المشهد')
  const theme = themeFor(tl, scene)
  const tp = transitionProgress(scene, picked.localT)
  let bitmap: ImageBitmap
  try {
    bitmap = await requestDrawBitmap({
      code,
      t: picked.localT,
      W: tl.width,
      H: tl.height,
      scene,
      theme,
      transform: drawTransformFor(scene, tp, tl.width, tl.height)
    })
  } catch (e) {
    if (e instanceof Error && e.message.startsWith('خطأ في كود المشهد')) throw e
    throw new Error(`خطأ في كود المشهد: ${(e as Error).message}`)
  }
  try {
    renderFrame(ctx, tl, tGlobal, assets, bitmap)
  } finally {
    if (typeof bitmap.close === 'function') bitmap.close()
  }
}

export function activeSceneIndex(tl: MontageTimeline, tGlobal: number): number {
  const { starts } = timelineStarts(tl)
  let idx = -1
  for (let i = 0; i < tl.scenes.length; i++) {
    if (tGlobal >= starts[i] && tGlobal < starts[i] + Math.max(0, tl.scenes[i].duration)) idx = i
  }
  return idx
}
