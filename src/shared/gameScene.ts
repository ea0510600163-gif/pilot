export interface GameObject {
  id: string
  model: string
  name?: string
  position: [number, number, number]
  rotation: [number, number, number]
  scale: number | [number, number, number]
  [key: string]: unknown
}

export interface GameScene {
  title?: string
  entry?: string
  objects: GameObject[]
  [key: string]: unknown
}

export interface GameStockItem {
  id: string
  name: string
  category: string
  file: string
  rigged: boolean
  animations: string[]
  license: string
  source: string
  description?: string
  tags?: string[]
}

const num = (v: unknown): number => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN)
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

function vec3(v: unknown): [number, number, number] | null {
  if (!Array.isArray(v) || v.length !== 3) return null
  const out = v.map((x) => num(x)) as [number, number, number]
  return out.every((n) => Number.isFinite(n)) ? out : null
}

function isSafeModelPath(v: unknown): boolean {
  if (typeof v !== 'string' || !v.trim() || v.trim() !== v) return false
  const s = v.replace(/\\/g, '/')
  if (s.startsWith('/') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s)) return false
  return s.split('/').every((seg) => {
    let d = seg
    try { d = decodeURIComponent(seg) } catch {}
    if (/[\u0000-\u001f\u007f]/.test(d) || d.includes('/') || d.includes('\\')) return false
    const t = d.trim()
    if (t === '..') return false
    if (/^\.+$/.test(t) && t.length > 2) return false
    return true
  })
}

export function validateScene(value: unknown): string[] {
  const errors: string[] = []
  if (!isObj(value)) return ['مشهد اللعبة يجب أن يكون كائناً JSON']
  const o = value as Record<string, unknown>
  if (o.title !== undefined && typeof o.title !== 'string') errors.push('title يجب أن يكون نصاً')
  if (o.entry !== undefined && (typeof o.entry !== 'string' || (o.entry !== '' && !isSafeModelPath(o.entry)))) errors.push('entry يجب أن يكون مساراً نسبياً داخل المشروع (مثل src/main.ts) أو فارغاً')
  if (!Array.isArray(o.objects)) {
    errors.push('الخاصية objects مفقودة أو ليست قائمة')
    return errors
  }
  if (o.objects.length > 2000) errors.push(`عدد العناصر ${o.objects.length} يتجاوز الحد 2000`)
  const ids = new Set<string>()
  ;(o.objects as unknown[]).forEach((raw, idx) => {
    const at = `العنصر ${idx + 1}`
    if (!isObj(raw)) { errors.push(`${at}: يجب أن يكون كائناً`); return }
    const ob = raw as Record<string, unknown>
    if (typeof ob.id !== 'string' || !ob.id.trim()) errors.push(`${at}: id يجب أن يكون نصاً غير فارغ`)
    else if (ids.has(ob.id)) errors.push(`${at}: id مكرر (${ob.id})`)
    else ids.add(ob.id)
    if (!isSafeModelPath(ob.model)) errors.push(`${at}: model يجب أن يكون مساراً نسبياً داخل المشروع بلا ".." (مثل public/models/car.glb)`)
    else if (!String(ob.model).toLowerCase().endsWith('.glb')) errors.push(`${at}: model يجب أن ينتهي بـ .glb (ملفات glTF خارجية الروابط لا تُحمّل عبر موارد التطبيق)`)
    if (ob.name !== undefined && typeof ob.name !== 'string') errors.push(`${at}: name يجب أن يكون نصاً`)
    if (ob.position !== undefined && !vec3(ob.position)) errors.push(`${at}: position يجب أن يكون [x,y,z] أرقاماً`)
    if (ob.rotation !== undefined && !vec3(ob.rotation)) errors.push(`${at}: rotation يجب أن يكون [x,y,z] أرقاماً (راديان)`)
    if (ob.scale !== undefined) {
      const s = ob.scale
      const okNum = typeof s === 'number' && Number.isFinite(s) && s > 0
      const okVec = vec3(s)?.every((n) => n > 0)
      if (!okNum && !okVec) errors.push(`${at}: scale يجب أن يكون رقماً موجباً أو [x,y,z] موجبة`)
    }
  })
  return errors
}

export function normalizeScene(value: unknown): GameScene | null {
  if (!isObj(value)) return null
  const o = value as Record<string, unknown>
  const rawObjects = Array.isArray(o.objects) ? o.objects : []
  const seen = new Set<string>()
  const objects: GameObject[] = []
  for (const [idx, item] of rawObjects.entries()) {
    if (!isObj(item)) continue
    const ob = item as Record<string, unknown>
    let id = typeof ob.id === 'string' && ob.id.trim() ? ob.id : `obj-${idx + 1}`
    if (seen.has(id)) id = `${id}-${idx + 1}`
    seen.add(id)
    const scaleRaw = ob.scale
    const scaleVec = vec3(scaleRaw)
    objects.push({
      ...ob,
      id,
      model: typeof ob.model === 'string' ? ob.model.replace(/\\/g, '/') : '',
      name: typeof ob.name === 'string' ? ob.name : undefined,
      position: vec3(ob.position) ?? [0, 0, 0],
      rotation: vec3(ob.rotation) ?? [0, 0, 0],
      scale: typeof scaleRaw === 'number' && Number.isFinite(scaleRaw) && scaleRaw > 0 ? scaleRaw : scaleVec ?? 1
    })
  }
  return {
    title: typeof o.title === 'string' ? o.title : undefined,
    entry: typeof o.entry === 'string' && o.entry.trim() ? o.entry.replace(/\\/g, '/').trim() : undefined,
    objects
  }
}

const MAX_SCENE_CHARS = 4_000_000

export function parseSceneText(content: string): { ok: true; value: GameScene } | { ok: false; error: string } {
  if (typeof content !== 'string') return { ok: false, error: 'مشهد اللعبة يجب أن يكون نصاً' }
  if (content.length > MAX_SCENE_CHARS) return { ok: false, error: `مشهد اللعبة ضخم جداً (${content.length} حرف) — الحد الأقصى ${MAX_SCENE_CHARS} حرف` }
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch (e) {
    return { ok: false, error: `JSON غير صالح: ${(e as Error).message}` }
  }
  const errors = validateScene(parsed)
  if (errors.length) return { ok: false, error: errors.join('؛ ') }
  const value = normalizeScene(parsed)
  if (!value) return { ok: false, error: 'مشهد اللعبة يجب أن يكون كائناً JSON' }
  return { ok: true, value }
}
