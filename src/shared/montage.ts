export type MontageSceneKind = 'text' | 'clip' | 'image' | 'color' | 'draw' | 'character' | 'model3d'

export const MONTAGE_KINDS: MontageSceneKind[] = ['text', 'clip', 'image', 'color', 'draw', 'character', 'model3d']
export const MONTAGE_TRANSITIONS = ['none', 'fade', 'slide', 'zoom', 'wipe']
export const MONTAGE_CODECS = ['h264', 'h265', 'vp8', 'vp9']
export const MONTAGE_PRESETS: Record<string, [number, number]> = {
  youtube: [1920, 1080],
  shorts: [1080, 1920],
  square: [1080, 1080],
  uhd: [3840, 2160]
}
export const MONTAGE_FITS = ['cover', 'contain']
export const MONTAGE_MUSIC_STYLES = ['calm', 'drive', 'cinematic']
export const MONTAGE_MUSIC_MODES = ['major', 'minor', 'dorian']
export const MONTAGE_MODEL3D_FIGURES = ['cartoon']
export const MONTAGE_FIGURE_ANIMATIONS = ['idle', 'walk', 'wave', 'jump']
export const MONTAGE_MODEL3D_TARGET_HEIGHT = 1.8

export interface MontageTheme {
  skyTop: string
  skyBottom: string
  mtnFar: string
  mtnNear: string
  ground: string
  groundEdge: string
  sun: string
  accent: string
  charBody: string
  charFace: string
}

export const MONTAGE_THEMES: Record<string, MontageTheme> = {
  sunrise: {
    skyTop: '#5fb7e6', skyBottom: '#ffe3ac', mtnFar: '#9cc9d8', mtnNear: '#7fb59a',
    ground: '#6dbb78', groundEdge: '#4f9a5c', sun: '#ffd76a', accent: '#ffb35c',
    charBody: '#241f3a', charFace: '#fffaf0'
  },
  midnight: {
    skyTop: '#12111c', skyBottom: '#2b2a3a', mtnFar: '#1a1926', mtnNear: '#222030',
    ground: '#1d1c26', groundEdge: '#15141d', sun: '#ffb35c', accent: '#c15bff',
    charBody: '#e9e4f5', charFace: '#15141f'
  },
  sunset: {
    skyTop: '#2d1b4e', skyBottom: '#ff7e5f', mtnFar: '#6d3b5e', mtnNear: '#3d2b4f',
    ground: '#2a2438', groundEdge: '#1d1829', sun: '#feb47b', accent: '#feb47b',
    charBody: '#fff3e0', charFace: '#2d1b4e'
  },
  neon: {
    skyTop: '#050510', skyBottom: '#12002e', mtnFar: '#1b0b3b', mtnNear: '#0d2b3d',
    ground: '#0a0a18', groundEdge: '#00e5ff', sun: '#ff2e88', accent: '#00e5ff',
    charBody: '#eaffff', charFace: '#050510'
  },
  pastel: {
    skyTop: '#aee7ff', skyBottom: '#fff3f8', mtnFar: '#c3d9f2', mtnNear: '#b5e7c8',
    ground: '#a8e6a3', groundEdge: '#7bc47f', sun: '#ffe58a', accent: '#ff9fb2',
    charBody: '#4a3f55', charFace: '#ffffff'
  },
  mono: {
    skyTop: '#d8d8d8', skyBottom: '#f2f2f2', mtnFar: '#9a9a9a', mtnNear: '#6f6f6f',
    ground: '#8a8a8a', groundEdge: '#555555', sun: '#ffffff', accent: '#222222',
    charBody: '#1a1a1a', charFace: '#ffffff'
  }
}

export interface MontageKeyframe {
  at: number
  value: number
}

export interface MontageCharacterSpec {
  path?: MontageKeyframe[]
  mood?: MontageKeyframe[]
  slump?: MontageKeyframe[]
  scale?: number
  shirt?: string
  pants?: string
  hair?: string
  groundY?: number
  [key: string]: unknown
}

export interface MontageModel3dCamera {
  distance?: number
  height?: number
  azimuth?: number
  orbit?: number
  [key: string]: unknown
}

export interface MontageModel3dSpec {
  stock?: string
  src?: string
  figure?: string
  animation?: string
  skin?: string
  shirt?: string
  pants?: string
  hair?: string
  position?: [number, number, number]
  rotation?: [number, number, number]
  scale?: number | [number, number, number]
  spinY?: number
  bob?: number
  ground?: boolean
  camera?: MontageModel3dCamera
  [key: string]: unknown
}

export interface MontageGeneratedMusic {
  bpm?: number
  root?: string | number
  mode?: string
  seed?: number
  style?: string
  [key: string]: unknown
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
  code?: string
  theme?: string
  fit?: string
  trimStart?: number
  align?: string
  character?: MontageCharacterSpec
  model3d?: MontageModel3dSpec
  [key: string]: unknown
}

export interface MontageAudio {
  src?: string
  volume?: number
  generated?: MontageGeneratedMusic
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

export interface MontageTimeline {
  title?: string
  theme?: string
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

function vec3Of(v: unknown): [number, number, number] | null {
  if (!Array.isArray(v) || v.length !== 3) return null
  const out = v.map((x) => num(x)) as [number, number, number]
  return out.every((n) => Number.isFinite(n)) ? out : null
}

function model3dErrors(v: unknown, at: string, required: boolean): string[] {
  if (v === undefined) return required ? [`${at}: model3d مطلوب لمشهد model3d — حدّد مصدراً واحداً: {stock:"trex"} أو {src:"public/models/x.glb"} أو {figure:"cartoon"}`] : []
  if (!isObj(v)) return [`${at}: model3d يجب أن يكون كائناً`]
  const errs: string[] = []
  const m = v as Record<string, unknown>
  const sources = ['stock', 'src', 'figure'].filter((k) => m[k] !== undefined)
  if (required && sources.length === 0) errs.push(`${at}: model3d بلا مصدر — اختر واحداً فقط: stock (معرّف مجسّم مدمج) أو src (ملف .glb) أو figure:"cartoon"`)
  if (sources.length > 1) errs.push(`${at}: model3d بمصادر متعددة (${sources.join(' + ')}) — مصدر واحد فقط: إما stock أو src أو figure`)
  if (m.stock !== undefined && (typeof m.stock !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9-]{0,79}$/.test(m.stock)))
    errs.push(`${at}: model3d.stock يجب أن يكون معرّف مجسّم مدمج (أحرف وأرقام وشرطات) — اعرض المخزون بـ game_assets action=list`)
  if (m.src !== undefined && (typeof m.src !== 'string' || !m.src.trim() || !m.src.trim().toLowerCase().endsWith('.glb')))
    errs.push(`${at}: model3d.src يجب أن يكون مسار ملف .glb ذاتي الاحتواء (مثل public/models/car.glb)`)
  if (m.figure !== undefined && (typeof m.figure !== 'string' || !MONTAGE_MODEL3D_FIGURES.includes(m.figure)))
    errs.push(`${at}: model3d.figure غير معروف (${String(m.figure)}) — المسموح: ${MONTAGE_MODEL3D_FIGURES.join(' | ')}`)
  if (m.animation !== undefined && (typeof m.animation !== 'string' || m.animation.length > 80))
    errs.push(`${at}: model3d.animation يجب أن يكون اسم مقطع حركة نصياً قصيراً (بحث جزئي غير حساس لحالة الأحرف)`)
  for (const k of ['position', 'rotation'] as const) {
    if (m[k] !== undefined && !vec3Of(m[k])) errs.push(`${at}: model3d.${k} يجب أن يكون [x,y,z] أرقاماً منتهية${k === 'rotation' ? ' (راديان)' : ''}`)
  }
  if (m.scale !== undefined) {
    const sv = vec3Of(m.scale) ?? (Number.isFinite(num(m.scale)) ? [num(m.scale), num(m.scale), num(m.scale)] as [number, number, number] : null)
    if (!sv || sv.some((n) => n <= 0 || n > 20)) errs.push(`${at}: model3d.scale يجب أن يكون رقماً موجباً حتى 20 أو [x,y,z] موجبة حتى 20`)
  }
  if (m.spinY !== undefined) { const n = num(m.spinY); if (!Number.isFinite(n) || n < -20 || n > 20) errs.push(`${at}: model3d.spinY يجب أن يكون رقماً بين -20 و20 (راديان/ثانية)`) }
  if (m.bob !== undefined) { const n = num(m.bob); if (!Number.isFinite(n) || n < 0 || n > 5) errs.push(`${at}: model3d.bob يجب أن يكون رقماً بين 0 و5 (ارتفاع التمايل بوحدات المشهد)`) }
  if (m.ground !== undefined && typeof m.ground !== 'boolean') errs.push(`${at}: model3d.ground يجب أن يكون true أو false`)
  for (const k of ['skin', 'shirt', 'pants', 'hair']) if (m[k] !== undefined && !isSafeColor(m[k])) errs.push(`${at}: model3d.${k} يجب أن يكون لوناً hex أو اسم لون`)
  if (m.camera !== undefined) {
    if (!isObj(m.camera)) errs.push(`${at}: model3d.camera يجب أن يكون كائناً`)
    else {
      const c = m.camera as Record<string, unknown>
      const range = (k: string, lo: number, hi: number) => {
        if (c[k] === undefined) return
        const n = num(c[k])
        if (!Number.isFinite(n) || n < lo || n > hi) errs.push(`${at}: model3d.camera.${k} يجب أن يكون رقماً بين ${lo} و${hi}`)
      }
      range('distance', 0.2, 200)
      range('height', -10, 100)
      range('azimuth', -20, 20)
      range('orbit', -10, 10)
    }
  }
  return errs
}

const NAMED_COLORS = new Set(['black', 'white', 'red', 'green', 'blue', 'yellow', 'orange', 'purple', 'pink', 'brown', 'gray', 'grey', 'cyan', 'magenta', 'transparent', 'gold', 'silver', 'navy', 'teal', 'maroon', 'olive', 'lime', 'aqua', 'fuchsia', 'coral', 'salmon', 'khaki', 'beige', 'ivory', 'lavender'])

export const isSafeColor = (v: unknown): boolean => {
  const s = String(v ?? '').trim()
  return /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(s) || NAMED_COLORS.has(s.toLowerCase()) || /^rgba?\(\s*[\d\s.,%]+\)$/i.test(s)
}

function hasTraversalSegment(p: string): boolean {
  return p.replace(/\\/g, '/').split('/').some((seg) => {
    let d = seg
    try { d = decodeURIComponent(seg) } catch {}
    if (/[\u0000-\u001f\u007f]/.test(d) || d.includes('/') || d.includes('\\')) return true
    return d.trim() === '..'
  })
}

function keyframeErrors(v: unknown, at: string, field: string): string[] {
  if (v === undefined) return []
  if (!Array.isArray(v)) return [`${at}: ${field} يجب أن يكون قائمة نقاط {at,value}`]
  const errs: string[] = []
  v.forEach((k, i) => {
    if (!isObj(k)) { errs.push(`${at}: ${field}[${i}] يجب أن يكون كائناً`); return }
    const a = num(k.at); const val = num(k.value)
    if (!Number.isFinite(a) || a < 0) errs.push(`${at}: ${field}[${i}].at يجب أن يكون رقماً ≥ 0 (ثوانٍ داخل المشهد)`)
    if (!Number.isFinite(val)) errs.push(`${at}: ${field}[${i}].value يجب أن يكون رقماً`)
  })
  return errs
}

export function validateTimeline(value: unknown): string[] {
  const errors: string[] = []
  if (!isObj(value)) return ['الخط الزمني يجب أن يكون كائناً JSON']
  const o = value as Record<string, unknown>
  if (o.preset !== undefined && (typeof o.preset !== 'string' || (!Object.hasOwn(MONTAGE_PRESETS, o.preset) && o.preset !== 'custom')))
    errors.push(`preset غير معروف (${String(o.preset)}) — المسموح: ${[...Object.keys(MONTAGE_PRESETS), 'custom'].join(' | ')}`)
  if (o.theme !== undefined && (typeof o.theme !== 'string' || !Object.hasOwn(MONTAGE_THEMES, o.theme)))
    errors.push(`theme غير معروف (${String(o.theme)}) — المسموح: ${Object.keys(MONTAGE_THEMES).join(' | ')}`)
  if (o.title !== undefined && typeof o.title !== 'string') errors.push('title يجب أن يكون نصاً')
  for (const [key, lo, hi] of [['width', 16, 7680], ['height', 16, 7680]] as const) {
    if (o[key] !== undefined) {
      const n = num(o[key])
      if (!Number.isFinite(n) || n < lo || n > hi) errors.push(`${key} يجب أن يكون رقماً بين ${lo} و${hi}`)
      else if (!Number.isInteger(n) || n % 2 !== 0) errors.push(`${key} يجب أن يكون عدداً صحيحاً زوجياً (لا كسر ولا فردي) حتى يقبل الترميز yuv420p`)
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
    if (sc.kind !== undefined && !MONTAGE_KINDS.includes(sc.kind as MontageSceneKind))
      errors.push(`${at}: kind غير معروف (${String(sc.kind)}) — المسموح: ${MONTAGE_KINDS.join(' | ')}`)
    if (sc.duration !== undefined) {
      const n = num(sc.duration)
      if (!Number.isFinite(n) || n < 0 || n > 86400) errors.push(`${at}: duration يجب أن يكون رقماً بين 0 و86400 ثانية`)
      else totalDuration += n
    }
    if (sc.text !== undefined && typeof sc.text !== 'string') errors.push(`${at}: text يجب أن يكون نصاً`)
    if (sc.src !== undefined && typeof sc.src !== 'string') errors.push(`${at}: src يجب أن يكون نصاً`)
    if ((sc.kind === 'clip' || sc.kind === 'image') && (typeof sc.src !== 'string' || !sc.src.trim()))
      errors.push(`${at}: src مطلوب وغير فارغ لمشهد ${String(sc.kind)}`)
    if (sc.code !== undefined && (typeof sc.code !== 'string' || sc.code.length > 120000)) errors.push(`${at}: code يجب أن يكون نص JS (حتى 120000 حرف) لمشهد draw`)
    else if (typeof sc.code === 'string' && sc.code.trim()) {
      try {
        new Function('ctx', 't', 'W', 'H', 'h', 'scene', 'theme', drawFunctionBody(sc.code))
      } catch (e) {
        errors.push(`${at}: code غير صالح نحوياً: ${(e as Error).message}`)
      }
    }
    if (sc.theme !== undefined && (typeof sc.theme !== 'string' || !Object.hasOwn(MONTAGE_THEMES, sc.theme)))
      errors.push(`${at}: theme غير معروف (${String(sc.theme)}) — المسموح: ${Object.keys(MONTAGE_THEMES).join(' | ')}`)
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
    if (sc.background !== undefined && !isSafeColor(sc.background)) errors.push(`${at}: background يجب أن يكون لوناً hex أو اسم لون بسيطاً`)
    if (sc.transitionIn !== undefined && !MONTAGE_TRANSITIONS.includes(String(sc.transitionIn)))
      errors.push(`${at}: transitionIn غير معروف (${String(sc.transitionIn)}) — المسموح: ${MONTAGE_TRANSITIONS.join(' | ')}`)
    if (sc.transitionDuration !== undefined) {
      const n = num(sc.transitionDuration)
      if (!Number.isFinite(n) || n < 0) errors.push(`${at}: transitionDuration يجب أن يكون رقماً ≥ 0`)
    }
    if (sc.character !== undefined) {
      if (!isObj(sc.character)) errors.push(`${at}: character يجب أن يكون كائناً`)
      else {
        const c = sc.character as Record<string, unknown>
        errors.push(...keyframeErrors(c.path, at, 'character.path'))
        errors.push(...keyframeErrors(c.mood, at, 'character.mood'))
        errors.push(...keyframeErrors(c.slump, at, 'character.slump'))
        if (c.scale !== undefined) { const n = num(c.scale); if (!Number.isFinite(n) || n <= 0 || n > 4) errors.push(`${at}: character.scale يجب أن يكون رقماً بين 0 و4`) }
        if (c.groundY !== undefined) { const n = num(c.groundY); if (!Number.isFinite(n) || n < 0 || n > 1) errors.push(`${at}: character.groundY يجب أن يكون كسراً بين 0 و1`) }
        for (const k of ['shirt', 'pants', 'hair']) if (c[k] !== undefined && !isSafeColor(c[k])) errors.push(`${at}: character.${k} يجب أن يكون لوناً hex أو اسم لون`)
      }
    }
    errors.push(...model3dErrors(sc.model3d, at, sc.kind === 'model3d'))
  }
  if (totalDuration > 3600) errors.push(`المدة الكلية ${totalDuration.toFixed(1)}s تتجاوز الحد 3600s`)
  if (o.audio !== undefined) {
    if (!isObj(o.audio)) errors.push('audio يجب أن يكون كائناً')
    else {
      const a = o.audio as Record<string, unknown>
      if (a.src !== undefined && typeof a.src !== 'string') errors.push('audio.src يجب أن يكون نصاً')
      if (typeof a.src === 'string' && a.src.trim() && a.generated !== undefined) errors.push('audio.src و audio.generated لا يجتمعان — اختر مصدر صوت واحداً (التصدير والمعاينة يجب أن يتفقا)')
      if (a.volume !== undefined) {
        const n = num(a.volume)
        if (!Number.isFinite(n) || n < 0 || n > 2) errors.push('audio.volume يجب أن يكون رقماً بين 0 و2')
      }
      for (const k of ['fadeIn', 'fadeOut']) if (a[k] !== undefined) { const n = num(a[k]); if (!Number.isFinite(n) || n < 0) errors.push(`audio.${k} يجب أن يكون رقماً ≥ 0`) }
      if (a.generated !== undefined) {
        if (!isObj(a.generated)) errors.push('audio.generated يجب أن يكون كائناً')
        else {
          const g = a.generated as Record<string, unknown>
          if (g.bpm !== undefined) { const n = num(g.bpm); if (!Number.isFinite(n) || n < 30 || n > 300) errors.push('audio.generated.bpm يجب أن يكون بين 30 و300') }
          if (g.mode !== undefined && !MONTAGE_MUSIC_MODES.includes(String(g.mode))) errors.push(`audio.generated.mode غير معروف (${String(g.mode)}) — المسموح: ${MONTAGE_MUSIC_MODES.join(' | ')}`)
          if (g.style !== undefined && !MONTAGE_MUSIC_STYLES.includes(String(g.style))) errors.push(`audio.generated.style غير معروف (${String(g.style)}) — المسموح: ${MONTAGE_MUSIC_STYLES.join(' | ')}`)
          if (g.root !== undefined && !(typeof g.root === 'string' && /^[A-Ga-g][#b]?$/.test(g.root.trim())) && !(typeof g.root === 'number' && Number.isFinite(g.root) && g.root >= 0 && g.root <= 127)) errors.push('audio.generated.root يجب أن يكون اسم نغمة مثل A أو C# أو رقم MIDI بين 0 و127')
          if (g.seed !== undefined && !Number.isFinite(num(g.seed))) errors.push('audio.generated.seed يجب أن يكون رقماً')
        }
      }
    }
  }
  if (o.render !== undefined) {
    if (!isObj(o.render)) errors.push('render يجب أن يكون كائناً')
    else {
      const r = o.render as Record<string, unknown>
      for (const k of ['entry', 'composition', 'out', 'codec']) if (r[k] !== undefined && typeof r[k] !== 'string') errors.push(`render.${k} يجب أن يكون نصاً`)
      if (typeof r.codec === 'string' && r.codec && !MONTAGE_CODECS.includes(r.codec)) errors.push(`render.codec غير معروف (${r.codec}) — المسموح: ${MONTAGE_CODECS.join(' | ')}`)
      if (typeof r.out === 'string' && r.out && hasTraversalSegment(r.out)) errors.push('render.out يحتوي تنقّلاً نسبياً (..) — اكتب مساراً داخل المشروع أو مساراً كاملاً بلا ".."')
    }
  }
  return errors
}

function normKeyframes(v: unknown): MontageKeyframe[] | undefined {
  if (!Array.isArray(v)) return undefined
  const out: MontageKeyframe[] = []
  for (const k of v) {
    if (!isObj(k)) continue
    const at = num(k.at); const value = num(k.value)
    if (Number.isFinite(at) && Number.isFinite(value)) out.push({ at: Math.max(0, at), value })
  }
  return out.length ? out.sort((a, b) => a.at - b.at) : undefined
}

function normScale(v: unknown): number | [number, number, number] {
  const vec = vec3Of(v)
  if (vec && vec.every((n) => n > 0)) return vec
  const n = num(v)
  return Number.isFinite(n) && n > 0 ? Math.min(20, n) : 1
}

function normCamera(v: unknown): MontageModel3dCamera {
  const c = isObj(v) ? (v as Record<string, unknown>) : {}
  const keep = (k: string, fallback: number | undefined): number | undefined => {
    const n = num(c[k])
    return Number.isFinite(n) ? n : fallback
  }
  const out: MontageModel3dCamera = {
    azimuth: keep('azimuth', 0.6) as number,
    orbit: keep('orbit', 0) as number
  }
  const distance = keep('distance', undefined)
  if (distance !== undefined) out.distance = distance
  const height = keep('height', undefined)
  if (height !== undefined) out.height = height
  return out
}

function normModel3d(v: unknown, kind: MontageSceneKind): MontageModel3dSpec | undefined {
  const has = isObj(v)
  if (!has && kind !== 'model3d') return undefined
  const m = has ? (v as Record<string, unknown>) : {}
  const stock = typeof m.stock === 'string' && m.stock.trim() ? m.stock.trim() : undefined
  const src = typeof m.src === 'string' && m.src.trim() ? m.src.trim().replace(/\\/g, '/') : undefined
  const figure = typeof m.figure === 'string' && MONTAGE_MODEL3D_FIGURES.includes(m.figure) ? m.figure : undefined
  const out: MontageModel3dSpec = {
    ...m,
    stock,
    src,
    figure: stock || src ? figure : (figure ?? 'cartoon'),
    animation: typeof m.animation === 'string' && m.animation.trim() ? m.animation.trim() : undefined,
    skin: typeof m.skin === 'string' ? m.skin : undefined,
    shirt: typeof m.shirt === 'string' ? m.shirt : undefined,
    pants: typeof m.pants === 'string' ? m.pants : undefined,
    hair: typeof m.hair === 'string' ? m.hair : undefined,
    position: vec3Of(m.position) ?? [0, 0, 0],
    rotation: vec3Of(m.rotation) ?? [0, 0, 0],
    scale: normScale(m.scale),
    spinY: Number.isFinite(num(m.spinY)) ? num(m.spinY) : 0,
    bob: Number.isFinite(num(m.bob)) ? Math.max(0, num(m.bob)) : 0,
    ground: m.ground === false ? false : true,
    camera: normCamera(m.camera)
  }
  return out
}

export function model3dAssetKey(spec: MontageModel3dSpec | undefined): string | null {
  if (!spec) return null
  if (typeof spec.stock === 'string' && spec.stock.trim()) return `stock:${spec.stock.trim()}`
  if (typeof spec.src === 'string' && spec.src.trim()) return spec.src.trim()
  return null
}

export function pickModel3dClip(names: string[], wanted?: string): string | null {
  if (!names.length) return null
  const list = names.filter((n) => typeof n === 'string' && n)
  if (!list.length) return null
  const w = typeof wanted === 'string' ? wanted.trim().toLowerCase() : ''
  if (w) {
    const hit = list.find((n) => n.toLowerCase().includes(w))
    if (hit) return hit
  }
  return list.find((n) => /idle/i.test(n)) ?? list.find((n) => /walk/i.test(n)) ?? list[0]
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
    if (seen.has(id)) id = `${id}-${idx + 1}`
    seen.add(id)
    const dur = sc.duration === undefined ? 3 : Math.max(0, num(sc.duration) || 0)
    const kind = MONTAGE_KINDS.includes(sc.kind as MontageSceneKind) ? (sc.kind as MontageSceneKind) : 'text'
    let character: MontageCharacterSpec | undefined
    if (isObj(sc.character)) {
      const c = sc.character as Record<string, unknown>
      character = {
        ...c,
        path: normKeyframes(c.path) ?? [{ at: 0, value: 0.15 }, { at: dur, value: 0.85 }],
        mood: normKeyframes(c.mood) ?? [{ at: 0, value: 1 }],
        slump: normKeyframes(c.slump),
        scale: Number.isFinite(num(c.scale)) && num(c.scale) > 0 ? num(c.scale) : 1,
        groundY: Number.isFinite(num(c.groundY)) ? Math.min(1, Math.max(0, num(c.groundY))) : 0.78
      }
    } else if (kind === 'character') {
      character = {
        path: [{ at: 0, value: 0.15 }, { at: dur, value: 0.85 }],
        mood: [{ at: 0, value: 1 }],
        scale: 1,
        groundY: 0.78
      }
    }
    scenes.push({
      ...sc,
      id,
      kind,
      text: typeof sc.text === 'string' ? sc.text : undefined,
      src: typeof sc.src === 'string' ? sc.src : undefined,
      code: typeof sc.code === 'string' && sc.code ? sc.code : undefined,
      duration: dur,
      fontSize: num(sc.fontSize ?? 72) || 72,
      color: typeof sc.color === 'string' ? sc.color : undefined,
      background: typeof sc.background === 'string' ? sc.background : undefined,
      transitionIn: typeof sc.transitionIn === 'string' && MONTAGE_TRANSITIONS.includes(sc.transitionIn) ? sc.transitionIn : 'fade',
      transitionDuration: Math.max(0, num(sc.transitionDuration ?? 0.5) || 0),
      theme: typeof sc.theme === 'string' && Object.hasOwn(MONTAGE_THEMES, sc.theme) ? sc.theme : undefined,
      fit: sc.fit === 'contain' ? 'contain' : 'cover',
      trimStart: Number.isFinite(num(sc.trimStart)) ? Math.max(0, num(sc.trimStart)) : 0,
      align: typeof sc.align === 'string' && ['left', 'center', 'right'].includes(sc.align) ? sc.align : 'center',
      character,
      model3d: normModel3d(sc.model3d, kind)
    })
  }
  const audioRaw = isObj(o.audio) ? (o.audio as Record<string, unknown>) : {}
  const generatedRaw = isObj(audioRaw.generated) ? (audioRaw.generated as Record<string, unknown>) : undefined
  const renderRaw = isObj(o.render) ? (o.render as Record<string, unknown>) : {}
  const width = num(o.width)
  const height = num(o.height)
  const fps = num(o.fps)
  const presetName = typeof o.preset === 'string' && (Object.hasOwn(MONTAGE_PRESETS, o.preset) || o.preset === 'custom') ? o.preset : 'youtube'
  const [presetW, presetH] = MONTAGE_PRESETS[presetName] ?? [1920, 1080]
  const even = (v: number): number => Math.max(2, Math.round(v / 2) * 2)
  return {
    ...o,
    title: typeof o.title === 'string' ? o.title : undefined,
    theme: typeof o.theme === 'string' && Object.hasOwn(MONTAGE_THEMES, o.theme) ? o.theme : 'sunrise',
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
      fadeOut: Number.isFinite(num(audioRaw.fadeOut ?? 0.8)) ? Math.max(0, num(audioRaw.fadeOut ?? 0.8)) : 0.8,
      generated: generatedRaw
        ? {
            ...generatedRaw,
            bpm: Number.isFinite(num(generatedRaw.bpm ?? 92)) ? num(generatedRaw.bpm ?? 92) : 92,
            root: (typeof generatedRaw.root === 'string' || typeof generatedRaw.root === 'number') ? generatedRaw.root : 'A',
            mode: typeof generatedRaw.mode === 'string' && MONTAGE_MUSIC_MODES.includes(generatedRaw.mode) ? generatedRaw.mode : 'minor',
            seed: Number.isFinite(num(generatedRaw.seed ?? 7)) ? num(generatedRaw.seed ?? 7) : 7,
            style: typeof generatedRaw.style === 'string' && MONTAGE_MUSIC_STYLES.includes(generatedRaw.style) ? generatedRaw.style : 'calm'
          }
        : undefined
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
  if (content.length > MAX_TIMELINE_CHARS) return { ok: false, error: `الخط الزمني ضخم جداً (${content.length} حرف) — الحد الأقصى ${MAX_TIMELINE_CHARS} حرف` }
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

export function drawFunctionBody(code: string): string {
  return '"use strict";\nconst { clamp, S, E, L, mix, R, hex, path, glow } = h;\nreturn (function () {\n' + code + '\n}).call(undefined);'
}

export function timelineDuration(tl: Pick<MontageTimeline, 'scenes'>): number {
  return tl.scenes.reduce((a, sc) => a + Math.max(0, sc.duration || 0), 0)
}

export function sceneStartTimes(tl: Pick<MontageTimeline, 'scenes'>): number[] {
  const out: number[] = []
  let acc = 0
  for (const sc of tl.scenes) { out.push(acc); acc += Math.max(0, sc.duration || 0) }
  return out
}
