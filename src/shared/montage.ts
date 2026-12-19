const kinds = ['text', 'clip', 'image', 'audio'] as const
type MontageSceneKind = (typeof kinds)[number]
export const MONTAGE_TRANSITIONS = ['none', 'fade', 'slide', 'zoom', 'wipe', 'iris', 'lift', 'blur', 'curtain', 'spin', 'flash']
export const EASINGS = ['smooth', 'linear', 'easeIn', 'easeOut', 'spring'] as const
export const MASKS = ['none', 'circle', 'round', 'diamond', 'portrait'] as const
const MONTAGE_CODECS = ['h264', 'h265', 'vp8', 'vp9']
export const MONTAGE_PRESETS: Record<string, [number, number]> = {
  youtube: [1920, 1080],
  shorts: [1080, 1920],
  square: [1080, 1080],
  uhd: [3840, 2160]
}
const MONTAGE_FITS = ['cover', 'contain']
export interface MotionPoint {
  at: number
  x: number
  y: number
  scale: number
  rotation: number
  opacity: number
}

export interface MontageScene {
  id: string
  kind: MontageSceneKind
  text?: string
  src?: string
  duration: number
  fontSize?: number
  color?: string
  background?: string
  transitionIn?: string
  transitionDuration?: number
  start?: number
  speed?: number
  volume?: number
  fadeIn?: number
  fadeOut?: number
  motion?: MotionPoint[]
  motionOffset?: number
  easing?: (typeof EASINGS)[number]
  mask?: (typeof MASKS)[number]
  sepia?: number
  blur?: number
  shadow?: number
  stroke?: number
  anchorX?: number
  anchorY?: number
  duck?: boolean
  voice?: string
  reveal?: 'words' | 'type' | 'all'
  highlight?: string
  brightness?: number
  contrast?: number
  saturation?: number
  fit?: string
  trimStart?: number
  align?: string
  [key: string]: unknown
}

export interface MontageAudio {
  src?: string
  volume?: number
  trimStart?: number
  fadeIn?: number
  fadeOut?: number
  [key: string]: unknown
}

export interface MontageRender {
  out?: string
  codec?: string
  entry?: string
  composition?: string
  [key: string]: unknown
}

export type MontageFrameEncoding = 'jpeg' | 'h264'

export interface MontageTimeline {
  title?: string
  preset?: string
  width: number
  height: number
  fps: number
  scenes: MontageScene[]
  audio?: MontageAudio
  render?: MontageRender
  [key: string]: unknown
}

const num = (v: unknown): number => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN)
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

const NAMED_COLORS = new Set([
  'black',
  'white',
  'red',
  'green',
  'blue',
  'yellow',
  'orange',
  'purple',
  'pink',
  'brown',
  'gray',
  'grey',
  'cyan',
  'magenta',
  'transparent',
  'gold',
  'silver',
  'navy',
  'teal',
  'maroon',
  'olive',
  'lime',
  'aqua',
  'fuchsia',
  'coral',
  'salmon',
  'khaki',
  'beige',
  'ivory',
  'lavender'
])

const isSafeColor = (v: unknown): boolean => {
  const s = String(v ?? '').trim()
  return (
    /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(s) ||
    NAMED_COLORS.has(s.toLowerCase()) ||
    /^rgba?\(\s*[\d\s.,%]+\)$/i.test(s)
  )
}

function hasTraversalSegment(p: string): boolean {
  return p
    .replace(/\\/g, '/')
    .split('/')
    .some((seg) => {
      let d = seg
      try {
        d = decodeURIComponent(seg)
      } catch {}
      if (/[\u0000-\u001f\u007f]/.test(d) || d.includes('/') || d.includes('\\')) return true
      return d.trim() === '..'
    })
}

function validateTimeline(value: unknown): string[] {
  const errors: string[] = []
  if (!isObj(value)) return ['الخط الزمني يجب أن يكون كائناً JSON']
  const o = value as Record<string, unknown>
  if (
    o.preset !== undefined &&
    (typeof o.preset !== 'string' || (!Object.hasOwn(MONTAGE_PRESETS, o.preset) && o.preset !== 'custom'))
  )
    errors.push(`preset غير معروف (${String(o.preset)}) — المسموح: ${[...Object.keys(MONTAGE_PRESETS), 'custom'].join(' | ')}`)
  if (o.title !== undefined && typeof o.title !== 'string') errors.push('title يجب أن يكون نصاً')
  for (const [key, lo, hi] of [
    ['width', 16, 7680],
    ['height', 16, 7680]
  ] as const) {
    if (o[key] !== undefined) {
      const n = num(o[key])
      if (!Number.isFinite(n) || n < lo || n > hi) errors.push(`${key} يجب أن يكون رقماً بين ${lo} و${hi}`)
      else if (!Number.isInteger(n) || n % 2 !== 0)
        errors.push(`${key} يجب أن يكون عدداً صحيحاً زوجياً (لا كسر ولا فردي) حتى يقبل الترميز yuv420p`)
    }
  }
  if (o.fps !== undefined) {
    const n = num(o.fps)
    if (!Number.isFinite(n) || n < 1 || n > 240) errors.push('fps يجب أن يكون رقماً بين 1 و240')
  }
  if (!Array.isArray(o.scenes)) {
    errors.push('الخاصية scenes مفقودة أو ليست قائمة')
    return errors
  }
  if (o.scenes.length > 5000) errors.push(`عدد المشاهد ${o.scenes.length} يتجاوز الحد 5000`)
  let totalDuration = 0
  let lastEnd = 0
  const ids = new Set<string>()
  for (const [idx, raw] of (o.scenes as unknown[]).entries()) {
    const at = `المشهد ${idx + 1}`
    if (!isObj(raw)) {
      errors.push(`${at}: يجب أن يكون كائناً`)
      continue
    }
    const sc = raw as Record<string, unknown>
    if (sc.id !== undefined) {
      if (typeof sc.id !== 'string' || !sc.id.trim()) errors.push(`${at}: id يجب أن يكون نصاً غير فارغ`)
      else if (ids.has(sc.id)) errors.push(`${at}: id مكرر (${sc.id}) — المعرّفات يجب أن تكون فريدة وإلا عُدّلت المشاهد معاً`)
      else ids.add(sc.id)
    }
    if (sc.kind !== undefined && !kinds.includes(sc.kind as MontageSceneKind))
      errors.push(`${at}: kind غير معروف (${String(sc.kind)}) — المسموح: ${kinds.join(' | ')}`)
    if (sc.duration !== undefined) {
      const n = num(sc.duration)
      if (!Number.isFinite(n) || n <= 0 || n > 86400) errors.push(`${at}: duration يجب أن يكون رقماً بين 0 و86400 ثانية`)
    }
    if (sc.text !== undefined && typeof sc.text !== 'string') errors.push(`${at}: text يجب أن يكون نصاً`)
    if (sc.src !== undefined && typeof sc.src !== 'string') errors.push(`${at}: src يجب أن يكون نصاً`)
    if ((sc.kind === 'clip' || sc.kind === 'image' || sc.kind === 'audio') && (typeof sc.src !== 'string' || !sc.src.trim()))
      errors.push(`${at}: src مطلوب وغير فارغ لمشهد ${String(sc.kind)}`)
    if (sc.code !== undefined || sc.character !== undefined || sc.model3d !== undefined)
      errors.push(at + ': unsupported generated scene')
    const duration = num(sc.duration ?? 3)
    if (sc.start === undefined && sc.kind !== 'audio') totalDuration += duration
    else lastEnd = Math.max(lastEnd, num(sc.start ?? 0) + duration)
    for (const [k, min, max] of [
      ['start', 0, 3600],
      ['speed', 0.25, 4],
      ['volume', 0, 1],
      ['sepia', 0, 1],
      ['blur', 0, 100],
      ['shadow', 0, 100],
      ['stroke', 0, 50],
      ['anchorX', -1, 1],
      ['anchorY', -1, 1],
      ['fadeIn', 0, 3600],
      ['fadeOut', 0, 3600],
      ['motionOffset', 0, 86400],
      ['brightness', 0, 3],
      ['contrast', 0, 3],
      ['saturation', 0, 3]
    ] as const) {
      const v = sc[k]
      if (v !== undefined && (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max)) errors.push(at + ': ' + k)
    }
    if (sc.easing !== undefined && !EASINGS.some((v) => v === sc.easing)) errors.push(at + ': easing')
    if (sc.mask !== undefined && !MASKS.some((v) => v === sc.mask)) errors.push(at + ': mask')
    if (sc.voice !== undefined && typeof sc.voice !== 'string') errors.push(at + ': voice')
    if (sc.duck !== undefined && typeof sc.duck !== 'boolean') errors.push(at + ': duck')
    if (sc.reveal !== undefined && !['words', 'type', 'all'].includes(String(sc.reveal))) errors.push(at + ': reveal')
    if (sc.highlight !== undefined && !isSafeColor(sc.highlight)) errors.push(at + ': highlight')
    if (sc.motion !== undefined) {
      let prev = -1
      if (
        !Array.isArray(sc.motion) ||
        sc.motion.some((p) => {
          if (!isObj(p) || !['x', 'y', 'scale', 'rotation', 'opacity', 'at'].every((k) => Number.isFinite(p[k]))) return true
          const t = Number(p.at)
          if (
            t < 0 ||
            t <= prev ||
            Number(p.scale) <= 0 ||
            Number(p.scale) > 20 ||
            Number(p.opacity) < 0 ||
            Number(p.opacity) > 1
          )
            return true
          prev = t
          return false
        })
      )
        errors.push(at + ': motion requires ordered {at,x,y,scale,rotation,opacity}')
    }
    if (sc.fit !== undefined && !MONTAGE_FITS.includes(String(sc.fit)))
      errors.push(`${at}: fit غير معروف (${String(sc.fit)}) — المسموح: ${MONTAGE_FITS.join(' | ')}`)
    if (sc.trimStart !== undefined) {
      const n = num(sc.trimStart)
      if (!Number.isFinite(n) || n < 0) errors.push(`${at}: trimStart يجب أن يكون رقماً ≥ 0`)
    }
    if (sc.align !== undefined && !['left', 'center', 'right'].includes(String(sc.align)))
      errors.push(`${at}: align يجب أن يكون left أو center أو right`)
    if (sc.fontSize !== undefined) {
      const n = num(sc.fontSize)
      if (!Number.isFinite(n) || n < 1 || n > 2000) errors.push(`${at}: fontSize يجب أن يكون رقماً بين 1 و2000`)
    }
    if (sc.color !== undefined && !isSafeColor(sc.color)) errors.push(`${at}: color يجب أن يكون لوناً hex أو اسم لون بسيطاً`)
    if (sc.background !== undefined && !isSafeColor(sc.background))
      errors.push(`${at}: background يجب أن يكون لوناً hex أو اسم لون بسيطاً`)
    if (sc.transitionIn !== undefined && !MONTAGE_TRANSITIONS.includes(String(sc.transitionIn)))
      errors.push(`${at}: transitionIn غير معروف (${String(sc.transitionIn)}) — المسموح: ${MONTAGE_TRANSITIONS.join(' | ')}`)
    if (sc.transitionDuration !== undefined) {
      const n = num(sc.transitionDuration)
      if (!Number.isFinite(n) || n < 0) errors.push(`${at}: transitionDuration يجب أن يكون رقماً ≥ 0`)
    }
  }
  if (Math.max(totalDuration, lastEnd) > 3600) errors.push('duration > 3600s')
  if (o.audio !== undefined) {
    if (!isObj(o.audio)) errors.push('audio يجب أن يكون كائناً')
    else {
      const a = o.audio as Record<string, unknown>
      if (a.src !== undefined && typeof a.src !== 'string') errors.push('audio.src يجب أن يكون نصاً')
      if (a.trimStart !== undefined && (typeof a.trimStart !== 'number' || a.trimStart < 0)) errors.push('audio.trimStart')
      if (a.volume !== undefined) {
        const n = num(a.volume)
        if (!Number.isFinite(n) || n < 0 || n > 2) errors.push('audio.volume يجب أن يكون رقماً بين 0 و2')
      }
      for (const k of ['fadeIn', 'fadeOut'])
        if (a[k] !== undefined) {
          const n = num(a[k])
          if (!Number.isFinite(n) || n < 0) errors.push(`audio.${k} يجب أن يكون رقماً ≥ 0`)
        }
      if (a.generated !== undefined) errors.push('audio.generated unsupported')
    }
  }
  if (o.render !== undefined) {
    if (!isObj(o.render)) errors.push('render يجب أن يكون كائناً')
    else {
      const r = o.render as Record<string, unknown>
      for (const k of ['entry', 'composition', 'out', 'codec'])
        if (r[k] !== undefined && typeof r[k] !== 'string') errors.push(`render.${k} يجب أن يكون نصاً`)
      if (typeof r.codec === 'string' && r.codec && !MONTAGE_CODECS.includes(r.codec))
        errors.push(`render.codec غير معروف (${r.codec}) — المسموح: ${MONTAGE_CODECS.join(' | ')}`)
      if (typeof r.out === 'string' && r.out && hasTraversalSegment(r.out))
        errors.push('render.out يحتوي تنقّلاً نسبياً (..) — اكتب مساراً داخل المشروع أو مساراً كاملاً بلا ".."')
    }
  }
  return errors
}

export function normalizeTimeline(value: unknown): MontageTimeline | null {
  if (!isObj(value)) return null
  const o = value as Record<string, unknown>
  const scenesRaw = Array.isArray(o.scenes) ? o.scenes : []
  const seen = new Set<string>()
  const scenes: MontageScene[] = []
  for (const [idx, item] of scenesRaw.entries()) {
    if (!isObj(item)) continue
    const sc = item as Record<string, unknown>
    let id = typeof sc.id === 'string' && sc.id.trim() ? sc.id : `scene-${idx + 1}`
    while (seen.has(id)) id = `${id}-${idx + 1}`
    seen.add(id)
    const dur = sc.duration === undefined ? 3 : Math.max(0, num(sc.duration) || 0)
    const kind = kinds.includes(sc.kind as MontageSceneKind) ? (sc.kind as MontageSceneKind) : 'text'
    scenes.push({
      ...sc,
      id,
      kind,
      text: typeof sc.text === 'string' ? sc.text : undefined,
      src: typeof sc.src === 'string' ? sc.src : undefined,
      start: kind === 'audio' ? Number(sc.start ?? 0) : (sc.start as number | undefined),
      duration: dur,
      fontSize: num(sc.fontSize ?? 72) || 72,
      color: typeof sc.color === 'string' ? sc.color : undefined,
      background: typeof sc.background === 'string' ? sc.background : undefined,
      transitionIn:
        typeof sc.transitionIn === 'string' && MONTAGE_TRANSITIONS.includes(sc.transitionIn) ? sc.transitionIn : 'none',
      transitionDuration: Math.max(0, num(sc.transitionDuration ?? 0.5) || 0),
      fit: sc.fit === 'contain' ? 'contain' : 'cover',
      trimStart: Number.isFinite(num(sc.trimStart)) ? Math.max(0, num(sc.trimStart)) : 0,
      align: typeof sc.align === 'string' && ['left', 'center', 'right'].includes(sc.align) ? sc.align : 'center'
    })
  }
  const audioRaw = isObj(o.audio) ? (o.audio as Record<string, unknown>) : {}
  const renderRaw = isObj(o.render) ? (o.render as Record<string, unknown>) : {}
  const width = num(o.width)
  const height = num(o.height)
  const fps = num(o.fps)
  const presetName =
    typeof o.preset === 'string' && (Object.hasOwn(MONTAGE_PRESETS, o.preset) || o.preset === 'custom') ? o.preset : 'youtube'
  const [presetW, presetH] = MONTAGE_PRESETS[presetName] ?? [1920, 1080]
  const even = (v: number): number => Math.max(2, Math.round(v / 2) * 2)
  return {
    ...o,
    title: typeof o.title === 'string' ? o.title : undefined,
    preset: presetName,
    width: Number.isFinite(width) && width > 0 ? even(width) : presetW,
    height: Number.isFinite(height) && height > 0 ? even(height) : presetH,
    fps: Number.isFinite(fps) && fps > 0 ? fps : 30,
    scenes,
    audio: {
      ...audioRaw,
      src: typeof audioRaw.src === 'string' ? audioRaw.src : undefined,
      volume: Number.isFinite(num(audioRaw.volume ?? 0.8)) ? num(audioRaw.volume ?? 0.8) : 0.8,
      fadeIn: Number.isFinite(num(audioRaw.fadeIn ?? 0.4)) ? Math.max(0, num(audioRaw.fadeIn ?? 0.4)) : 0.4,
      fadeOut: Number.isFinite(num(audioRaw.fadeOut ?? 0.8)) ? Math.max(0, num(audioRaw.fadeOut ?? 0.8)) : 0.8
    },
    render: {
      ...renderRaw,
      entry: typeof renderRaw.entry === 'string' ? renderRaw.entry : undefined,
      composition: typeof renderRaw.composition === 'string' ? renderRaw.composition : undefined,
      out: typeof renderRaw.out === 'string' ? renderRaw.out : undefined,
      codec: typeof renderRaw.codec === 'string' ? renderRaw.codec : undefined
    }
  }
}

const MAX_TIMELINE_CHARS = 10_000_000

export function parseTimelineText(content: string): { ok: true; value: MontageTimeline } | { ok: false; error: string } {
  if (typeof content !== 'string') return { ok: false, error: 'الخط الزمني يجب أن يكون نصاً' }
  if (content.length > MAX_TIMELINE_CHARS)
    return { ok: false, error: `الخط الزمني ضخم جداً (${content.length} حرف) — الحد الأقصى ${MAX_TIMELINE_CHARS} حرف` }
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch (e) {
    return { ok: false, error: `JSON غير صالح: ${(e as Error).message}` }
  }
  const errors = validateTimeline(parsed)
  if (errors.length) return { ok: false, error: errors.join('؛ ') }
  const value = normalizeTimeline(parsed)
  if (!value) return { ok: false, error: 'الخط الزمني يجب أن يكون كائناً JSON' }
  return { ok: true, value }
}

export function sceneStartTimes(tl: Pick<MontageTimeline, 'scenes'>): number[] {
  let cursor = 0
  return tl.scenes.map((sc) => {
    if (sc.start !== undefined) return sc.start
    const start = cursor
    cursor += sc.duration
    return start
  })
}

export function timelineDuration(tl: Pick<MontageTimeline, 'scenes'>): number {
  const starts = sceneStartTimes(tl)
  return tl.scenes.reduce((end, sc, i) => Math.max(end, starts[i] + sc.duration), 0)
}

export function sourceTime(sc: MontageScene, local: number) {
  return (sc.trimStart ?? 0) + local * (sc.speed ?? 1)
}

export function splitScene(sc: MontageScene, at: number, id: string): MontageScene[] {
  if (!(at > 0 && at < sc.duration)) throw new Error('Split outside clip')
  return [
    { ...sc, duration: at, fadeOut: 0 },
    {
      ...sc,
      id,
      duration: sc.duration - at,
      start: sc.start === undefined ? undefined : sc.start + at,
      trimStart: sourceTime(sc, at),
      motionOffset: (sc.motionOffset ?? 0) + at,
      transitionIn: 'none',
      fadeIn: 0
    }
  ]
}

export function layers(tl: MontageTimeline): MontageScene[] {
  const starts = sceneStartTimes(tl)
  const list = tl.scenes.map((sc, i): MontageScene => ({ ...sc, start: starts[i] }))
  const result = [
    ...list.filter((_, i) => tl.scenes[i].start === undefined),
    ...list.filter((_, i) => tl.scenes[i].start !== undefined)
  ]
  if (tl.audio?.src) result.push({ ...tl.audio, kind: 'audio', id: '', duration: timelineDuration(tl), start: 0 })
  return result
}
