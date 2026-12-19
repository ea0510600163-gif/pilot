import { useEffect, useMemo, useRef, useState } from 'react'
import type { FileNode } from '@shared/types'
import { Check, Circle, Eye, Globe, Plus, Trash2 } from 'lucide-react'
import { useStore } from '@/lib/store'
import { L, useLang } from '@/lib/i18n'

interface SiteTokens {
  colors: string[]
  fonts: string[]
  mode?: 'dark' | 'light'
  dir?: 'rtl' | 'ltr' | 'auto'
  lang?: string
  breakpoints?: Record<string, unknown>
  budgets: Record<string, number>
}

const EMPTY: SiteTokens = { colors: [], fonts: [], budgets: {} }
const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i
const LANG_RE = /^[a-z]{2,3}(?:-[A-Za-z0-9]+)*$/
const BUDGET_KEYS = ['lcpMs', 'inpMs', 'cls', 'maxImageKb', 'maxBundleKb']
const BUDGET_FIELDS: Array<{ key: string; labelAr: string; en: string; step: number; max?: number }> = [
  { key: 'lcpMs', labelAr: 'LCP (ms)', en: 'LCP (ms)', step: 50 },
  { key: 'inpMs', labelAr: 'INP (ms)', en: 'INP (ms)', step: 10 },
  { key: 'cls', labelAr: 'CLS', en: 'CLS', step: 0.01, max: 1 },
  { key: 'maxImageKb', labelAr: 'أكبر صورة (KB)', en: 'Largest image (KB)', step: 10 },
  { key: 'maxBundleKb', labelAr: 'الحزمة (KB)', en: 'Bundle (KB)', step: 10 }
]

function flatten(nodes: FileNode[], out: string[] = []): string[] {
  for (const n of nodes) {
    out.push(n.path)
    if (n.children) flatten(n.children, out)
  }
  return out
}

function parseTokens(raw: string | null): { tokens: SiteTokens; invalid: boolean; sanitized: boolean } {
  if (raw == null) return { tokens: EMPTY, invalid: false, sanitized: false }
  let v: unknown
  try {
    v = JSON.parse(raw)
  } catch {
    return { tokens: EMPTY, invalid: true, sanitized: false }
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { tokens: EMPTY, invalid: true, sanitized: false }
  const o = v as Record<string, unknown>
  let sanitized = false
  const budgets: Record<string, number> = {}
  if (o.budgets && typeof o.budgets === 'object' && !Array.isArray(o.budgets)) {
    for (const [k, val] of Object.entries(o.budgets as Record<string, unknown>)) {
      const n = Number(val)
      if (!BUDGET_KEYS.includes(k) || !Number.isFinite(n) || n <= 0 || (k === 'cls' && n > 1)) { sanitized = true; continue }
      budgets[k] = n
    }
  } else if (o.budgets !== undefined) sanitized = true
  if (Object.keys(o).some((k) => !['colors', 'fonts', 'mode', 'dir', 'lang', 'breakpoints', 'budgets'].includes(k))) sanitized = true
  let breakpoints: Record<string, unknown> | undefined
  if (o.breakpoints && typeof o.breakpoints === 'object' && !Array.isArray(o.breakpoints)) {
    const clean: Record<string, unknown> = {}
    for (const [k, val] of Object.entries(o.breakpoints as Record<string, unknown>)) {
      const okNum = typeof val === 'number' && Number.isFinite(val) && val > 0
      const okPx = typeof val === 'string' && /^\d+(\.\d+)?px$/.test(val)
      if (/^[a-z][a-z0-9-]*$/i.test(k) && (okNum || okPx)) clean[k] = val
      else sanitized = true
    }
    const bpEntries = Object.entries(clean)
    if (bpEntries.length > 8) sanitized = true
    const capped = Object.fromEntries(bpEntries.slice(0, 8))
    breakpoints = Object.keys(capped).length ? capped : undefined
  } else if (o.breakpoints !== undefined) sanitized = true
  const fontsRaw = Array.isArray(o.fonts) ? o.fonts.filter((f): f is string => typeof f === 'string') : []
  const fonts = fontsRaw.filter((f) => f.trim().length > 0 && f.trim().length <= 80).slice(0, 12)
  if (fonts.length !== fontsRaw.length) sanitized = true
  const colorsRaw = Array.isArray(o.colors) ? o.colors.filter((c): c is string => typeof c === 'string') : []
  const colors = colorsRaw.filter((c) => HEX.test(c)).slice(0, 24)
  if (colors.length !== colorsRaw.length) sanitized = true
  return {
    tokens: {
      colors,
      fonts,
      mode: o.mode === 'dark' || o.mode === 'light' ? o.mode : undefined,
      dir: o.dir === 'rtl' || o.dir === 'ltr' || o.dir === 'auto' ? o.dir : undefined,
      lang: typeof o.lang === 'string' ? o.lang : undefined,
      breakpoints,
      budgets
    },
    invalid: false,
    sanitized
  }
}

function toFileObject(t: SiteTokens): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const colors: string[] = []
  const seenC = new Set<string>()
  for (const c of t.colors) {
    if (colors.length >= 24) break
    const s = c.trim()
    if (!HEX.test(s)) continue
    const key = s.toLowerCase()
    if (seenC.has(key)) continue
    seenC.add(key)
    colors.push(s)
  }
  if (colors.length) out.colors = colors
  const fonts = [...new Set(t.fonts.map((f) => f.trim()).filter((f) => f.length > 0 && f.length <= 80))].slice(0, 12)
  if (fonts.length) out.fonts = fonts
  if (t.mode) out.mode = t.mode
  if (t.dir) out.dir = t.dir
  if (t.lang?.trim() && LANG_RE.test(t.lang.trim())) out.lang = t.lang.trim()
  const bp = t.breakpoints ? Object.fromEntries(Object.entries(t.breakpoints).filter(([k, val]) => /^[a-z][a-z0-9-]*$/i.test(k) && ((typeof val === 'number' && Number.isFinite(val) && val > 0) || (typeof val === 'string' && /^\d+(\.\d+)?px$/.test(val)))).slice(0, 8)) : {}
  if (Object.keys(bp).length) out.breakpoints = bp
  const budgets = Object.fromEntries(Object.entries(t.budgets).filter(([k, v]) => BUDGET_KEYS.includes(k) && Number.isFinite(v) && v > 0 && !(k === 'cls' && v > 1)))
  if (Object.keys(budgets).length) out.budgets = budgets
  return out
}

export default function SitePane({ active = true }: { active?: boolean }) {
  const { lang } = useLang()
  const sessionId = useStore((s) => s.sessionId)
  const treeRev = useStore((s) => s.treeRev)
  const notify = useStore((s) => s.notify)
  const [tokens, setTokens] = useState<SiteTokens>(EMPTY)
  const [loaded, setLoaded] = useState(false)
  const [invalid, setInvalid] = useState(false)
  const [sanitized, setSanitized] = useState(false)
  const [htmlText, setHtmlText] = useState<string | null>(null)
  const [paths, setPaths] = useState<string[]>([])
  const savedRef = useRef<{ sid: string; serialized: string } | null>(null)
  const pendingRef = useRef<{ sid: string; value: SiteTokens } | null>(null)
  const tokensRef = useRef(tokens)
  tokensRef.current = tokens

  const flush = async (sid: string): Promise<boolean> => {
    const p = pendingRef.current
    if (!p || p.sid !== sid) return true
    const obj = toFileObject(p.value)
    const serialized = JSON.stringify(obj)
    if (savedRef.current?.sid === sid && savedRef.current.serialized === serialized) return true
    try {
      const r = await window.nt.site.writeTokens(sid, JSON.stringify(obj, null, 2))
      if (r.ok) savedRef.current = { sid, serialized }
      else notify(r.message, 'error')
      return r.ok
    } catch (e) {
      notify(String((e as { message?: unknown })?.message ?? e), 'error')
      return false
    }
  }

  useEffect(() => {
    const prevSid = pendingRef.current?.sid
    if (prevSid && prevSid !== sessionId) void flush(prevSid)
    setTokens(EMPTY)
    setLoaded(false)
    setInvalid(false)
    setSanitized(false)
    setHtmlText(null)
    setPaths([])
    if (!sessionId || !active) return
    let alive = true
    void window.nt.fs
      .read(sessionId, '.agent/site.json')
      .then((t) => {
        if (!alive) return
        const pend = pendingRef.current
        const dirty =
          !!pend &&
          pend.sid === sessionId &&
          savedRef.current?.sid === sessionId &&
          JSON.stringify(toFileObject(pend.value)) !== savedRef.current.serialized
        if (dirty && pend) {
          setTokens(pend.value)
          setInvalid(false)
          setSanitized(false)
          setLoaded(true)
          return
        }
        const parsed = parseTokens(t)
        setTokens(parsed.tokens)
        setInvalid(parsed.invalid)
        setSanitized(parsed.sanitized)
        savedRef.current = { sid: sessionId, serialized: JSON.stringify(toFileObject(parsed.tokens)) }
      })
      .catch(() => {
        if (!alive) return
        const pend = pendingRef.current
        const dirty =
          !!pend &&
          pend.sid === sessionId &&
          savedRef.current?.sid === sessionId &&
          JSON.stringify(toFileObject(pend.value)) !== savedRef.current.serialized
        if (dirty && pend) {
          setTokens(pend.value)
          setInvalid(false)
          setSanitized(false)
          return
        }
        setTokens(EMPTY)
        savedRef.current = { sid: sessionId, serialized: '{}' }
      })
      .finally(() => { if (alive) setLoaded(true) })
    void window.nt.fs
      .read(sessionId, 'index.html')
      .then((t) => { if (alive) setHtmlText(t) })
      .catch(() => { if (alive) setHtmlText(null) })
    void window.nt.fs
      .tree(sessionId)
      .then((nodes) => { if (alive) setPaths(flatten(nodes)) })
      .catch(() => { if (alive) setPaths([]) })
    return () => { alive = false }
  }, [sessionId, treeRev, active])

  useEffect(() => {
    if (loaded && sessionId) pendingRef.current = { sid: sessionId, value: tokens }
  }, [tokens, loaded, sessionId])

  useEffect(() => {
    if (!loaded || !sessionId) return
    const serialized = JSON.stringify(toFileObject(tokens))
    if (savedRef.current?.sid === sessionId && savedRef.current.serialized === serialized) return
    const t = window.setTimeout(() => { void flush(sessionId) }, 500)
    return () => window.clearTimeout(t)
  }, [tokens, loaded, sessionId])

  useEffect(() => () => {
    const p = pendingRef.current
    if (p) void flush(p.sid)
  }, [])

  const audit = useMemo(() => {
    const doc = (htmlText ?? '').replace(/<!--[\s\S]*?-->/g, '')
    const head = /<head\b[^>]*>([\s\S]*?)<\/head>/i.exec(doc)?.[1] ?? ''
    const meta = (attr: string, key: string): string => {
      const tag = [...head.matchAll(/<meta\b[^>]*>/gi)].map((m) => m[0]).find((t) => new RegExp(`\\b${attr}\\s*=\\s*["']${key}["']`, 'i').test(t))
      if (!tag) return ''
      const m = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag)
      return (m?.[1] ?? m?.[2] ?? m?.[3] ?? '').trim()
    }
    const metaTag = (attr: string, key: string): string => {
      const tag = [...head.matchAll(/<meta\b[^>]*>/gi)].map((m) => m[0]).find((t) => new RegExp(`\\b${attr}\\s*=\\s*["']${key}["']`, 'i').test(t))
      return tag ?? ''
    }
    const htmlTag = /<html\b[^>]*>/i.exec(doc)?.[0] ?? ''
    const attrVal = (tag: string, name: string): string => {
      const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag)
      return (m?.[1] ?? m?.[2] ?? m?.[3] ?? '').trim()
    }
    const langVal = attrVal(htmlTag, 'lang')
    const dirVal = attrVal(htmlTag, 'dir').toLowerCase()
    const vp = meta('name', 'viewport')
    const maxScale = Number(/maximum-scale\s*=\s*([\d.]+)/i.exec(vp)?.[1])
    const zoomBlocked = /user-scalable\s*=\s*no/i.test(vp) || (Number.isFinite(maxScale) && maxScale > 0 && maxScale < 2)
    const ogKeys = ['og:title', 'og:description', 'og:image', 'og:type', 'og:url']
    const ogMissing = ogKeys.filter((k) => !metaTag('property', k))
    const h1Count = (doc.match(/<h1\b/gi) ?? []).length
    const mains = (doc.match(/<main\b/gi) ?? []).length
    const imgs = [...doc.matchAll(/<img\b[^>]*>/gi)].map((m) => m[0])
    const noAlt = imgs.filter((t) => !/\balt\s*=/i.test(t)).length
    const noDim = imgs.filter((t) => !(/\bwidth\s*=/i.test(t) && /\bheight\s*=/i.test(t))).length
    const titleText = (/<title[^>]*>([^<]*)<\/title>/i.exec(head)?.[1] ?? '').trim()
    const favTag = ([...head.matchAll(/<link\b[^>]*>/gi)].map((m) => m[0]).find((t) => /rel\s*=\s*["'][^"']*\b(icon|apple-touch-icon)\b/i.test(t)) ?? '')
    const favHref = attrVal(favTag, 'href').split(/[?#]/)[0].trim()
    const favLocal = favHref && !/^(data:|https?:|\/\/)/i.test(favHref)
    const favOk = !favTag ? false : !favLocal ? true : paths.includes(favHref.replace(/^\.\//, ''))
    const levels = [...doc.matchAll(/<h([1-6])\b/gi)].map((m) => Number(m[1]))
    let skips = 0
    for (let n = 1; n < levels.length; n++) if (levels[n] > levels[n - 1] + 1) skips++
    const ids = [...doc.matchAll(/\bid\s*=\s*(?:"([^"]+)"|'([^']+)')/gi)].map((m) => m[1] ?? m[2] ?? '')
    const dupIds = ids.length - new Set(ids).size
    const rows: Array<{ ar: string; en: string; ok: boolean | null }> = [
      { ar: 'إعلان <!doctype html>', en: 'doctype declaration', ok: /^\s*<!doctype\s+html/i.test(htmlText ?? '') },
      { ar: 'ترميز charset في <head>', en: 'charset in <head>', ok: /<meta\b[^>]*\bcharset\s*=/i.test(head) || /http-equiv\s*=\s*["']?content-type/i.test(head) },
      { ar: 'العنوان title (غير فارغ)', en: 'Title tag (non-empty)', ok: titleText.length > 0 },
      { ar: 'وصف meta description', en: 'Meta description', ok: meta('name', 'description').length > 0 },
      { ar: 'viewport لا يمنع التكبير', en: 'Viewport allows zoom', ok: vp.length > 0 && !zoomBlocked },
      { ar: 'اللغة lang على <html>', en: 'lang on <html>', ok: LANG_RE.test(langVal) },
      { ar: 'الاتجاه dir على <html>', en: 'dir on <html>', ok: ['rtl', 'ltr', 'auto'].includes(dirVal) },
      { ar: 'theme-color صالح', en: 'Valid theme-color', ok: HEX.test(meta('name', 'theme-color')) },
      { ar: ogMissing.length ? `Open Graph ناقصة: ${ogMissing.join('، ')}` : 'Open Graph كاملة (5 حقول)', en: ogMissing.length ? `Open Graph missing: ${ogMissing.join(', ')}` : 'Open Graph complete (5 fields)', ok: !ogMissing.includes('og:title') && !ogMissing.includes('og:image') ? ogMissing.length === 0 : false },
      { ar: 'أيقونة favicon موجودة وهدفها على القرص', en: 'Favicon present with on-disk target', ok: favOk },
      { ar: `عنوان رئيسي h1 (${h1Count})`, en: `h1 count (${h1Count})`, ok: h1Count === 1 ? true : null },
      { ar: skips ? `قفزات في ترتيب العناوين: ${skips}` : 'ترتيب العناوين متسلسل', en: skips ? `Heading level skips: ${skips}` : 'Heading order sequential', ok: skips === 0 },
      { ar: `معلم main واحد (${mains})`, en: `Exactly one main landmark (${mains})`, ok: mains === 1 },
      { ar: dupIds ? `معرّفات id مكررة: ${dupIds}` : 'لا معرّفات id مكررة', en: dupIds ? `Duplicate ids: ${dupIds}` : 'No duplicate ids', ok: dupIds === 0 },
      { ar: imgs.length ? `صور بلا alt (${noAlt}) أو بلا أبعاد (${noDim})` : 'لا صور في الصفحة', en: imgs.length ? `Images missing alt (${noAlt}) or dimensions (${noDim})` : 'No images on the page', ok: imgs.length ? noAlt === 0 && noDim === 0 : null }
    ]
    return rows
  }, [htmlText, paths])

  const patch = (p: Partial<SiteTokens>) => {
    setTokens((prev) => {
      const next = { ...prev, ...p }
      if (invalid && Object.keys(toFileObject(next)).length > 0) setInvalid(false)
      return next
    })
  }
  const openPreview = () => useStore.getState().focusTab('preview')

  return (
    <div className="montage-root">
      <div className="montage-head">
        <span className="montage-title"><Globe size={16} />{L(lang, 'بيئة الموقع', 'Website studio')}</span>
        <span className="flex-1" />
        <button type="button" className="btn btn-ghost" data-tour="site-preview" onClick={openPreview}>
          <Eye size={14} /> {L(lang, 'فتح المعاينة', 'Open preview')}
        </button>
      </div>

      {invalid && (
        <div className="ed-section">
          <p className="t-xs text-coral">{L(lang, 'ملف .agent/site.json تالف — القيم أدناه افتراضية مؤقتة ولن تُحفظ فوق الملف حتى تعدّل حقلاً صالحاً أو تحفظ الإصلاح.', 'The .agent/site.json file is corrupt — values below are temporary defaults and will not overwrite it until you edit a valid field or save the repair.')}</p>
          <button type="button" className="btn btn-ghost" onClick={() => { setInvalid(false); if (sessionId) void flush(sessionId) }}>{L(lang, 'حفظ القيم الحالية كإصلاح', 'Save current values as repair')}</button>
        </div>
      )}
      {sanitized && !invalid && (
        <p className="t-xs text-mute">{L(lang, 'حُذفت حقول غير صالحة من الملف عند التحميل (ألوان/خطوط/ميزانيات/نقاط تحول) — الحفظ التالي سيكتب النسخة النظيفة فقط.', 'Invalid fields were dropped on load (colors/fonts/budgets/breakpoints) — the next save writes only the clean version.')}</p>
      )}

      <div className="ed-section" data-tour="site-design">
        <span className="ed-label">{L(lang, 'الألوان', 'Colors')}</span>
        <div className="ed-rows">
          {tokens.colors.map((c, i) => (
            <span key={i} className="ed-row">
              <input type="color" className="montage-color" value={HEX.test(c) ? c : '#1d1d1d'} onChange={(e) => patch({ colors: tokens.colors.map((x, xi) => (xi === i ? e.target.value : x)) })} />
              <input className="montage-input mono ed-hex" dir="ltr" maxLength={9} value={c} onChange={(e) => patch({ colors: tokens.colors.map((x, xi) => (xi === i ? e.target.value : x)) })} />
              <button type="button" className="icon-btn montage-delete" aria-label={L(lang, 'حذف اللون', 'Delete color')} onClick={() => patch({ colors: tokens.colors.filter((_, xi) => xi !== i) })}><Trash2 size={13} /></button>
            </span>
          ))}
          <button type="button" className="btn btn-ghost" disabled={tokens.colors.length >= 24} onClick={() => patch({ colors: [...tokens.colors, '#1d1d1d'] })}><Plus size={13} /> {L(lang, 'لون', 'Color')}</button>
        </div>
        {tokens.colors.some((c) => !HEX.test(c)) && <p className="t-xs text-coral">{L(lang, 'ألوان غير صالحة لن تُحفظ — أكملها بصيغة hex مثل ‎#1d1d1d‎ أو احذفها.', 'Invalid colors will not be saved — complete them as hex like #1d1d1d or delete them.')}</p>}
      </div>

      <div className="ed-section">
        <span className="ed-label">{L(lang, 'الخطوط', 'Fonts')}</span>
        <div className="ed-rows">
          {tokens.fonts.map((f, i) => (
            <span key={i} className="ed-row">
              <input className="montage-input" dir="auto" maxLength={80} value={f} onChange={(e) => patch({ fonts: tokens.fonts.map((x, xi) => (xi === i ? e.target.value : x)) })} />
              <button type="button" className="icon-btn montage-delete" aria-label={L(lang, 'حذف الخط', 'Delete font')} onClick={() => patch({ fonts: tokens.fonts.filter((_, xi) => xi !== i) })}><Trash2 size={13} /></button>
            </span>
          ))}
          <button type="button" className="btn btn-ghost" disabled={tokens.fonts.length >= 12} onClick={() => patch({ fonts: [...tokens.fonts, ''] })}><Plus size={13} /> {L(lang, 'خط', 'Font')}</button>
        </div>
      </div>

      <div className="ed-section">
        <span className="ed-label">{L(lang, 'الوضع والاتجاه واللغة', 'Mode, direction, language')}</span>
        <div className="montage-fields">
          <span className="montage-segment" role="group" aria-label="mode">
            {(['dark', 'light'] as const).map((m) => (
              <button key={m} type="button" data-active={tokens.mode === m} onClick={() => patch({ mode: tokens.mode === m ? undefined : m })}>{m}</button>
            ))}
          </span>
          <span className="montage-segment" role="group" aria-label="dir">
            {(['rtl', 'ltr', 'auto'] as const).map((d) => (
              <button key={d} type="button" data-active={tokens.dir === d} onClick={() => patch({ dir: tokens.dir === d ? undefined : d })}>{d}</button>
            ))}
          </span>
          <label className="montage-field">
            <span>lang</span>
            <input className="montage-input mono ed-hex" dir="ltr" maxLength={12} value={tokens.lang ?? ''} placeholder="ar" title="ar | en | ar-EG" onChange={(e) => patch({ lang: e.target.value })} />
          </label>
        </div>
        {!!tokens.lang?.trim() && !LANG_RE.test(tokens.lang.trim()) && <p className="t-xs text-coral">{L(lang, 'قيمة lang غير صالحة لن تُحفظ — استخدم رمزاً مثل ar أو en أو ar-EG.', 'Invalid lang value will not be saved — use a code like ar, en or ar-EG.')}</p>}
      </div>

      <div className="ed-section">
        <span className="ed-label">{L(lang, 'ميزانيات الأداء المستهدفة', 'Performance budget targets')}</span>
        <div className="montage-fields">
          {BUDGET_FIELDS.map((f) => (
            <label key={f.key} className="montage-field">
              <span>{L(lang, f.labelAr, f.en)}</span>
              <input
                className="montage-input mono montage-num"
                type="number"
                dir="ltr"
                min={0}
                max={f.max}
                step={f.step}
                value={tokens.budgets[f.key] ?? ''}
                placeholder="—"
                onChange={(e) => {
                  const v = Number(e.target.value)
                  const next = { ...tokens.budgets }
                  if (Number.isFinite(v) && v > 0 && !(f.max !== undefined && v > f.max)) next[f.key] = v
                  else delete next[f.key]
                  patch({ budgets: next })
                }}
              />
            </label>
          ))}
        </div>
        <p className="t-xs text-faint">{L(lang, 'أهداف تُحفظ في .agent/site.json — ليست نتائج مقيسة. القياس الحقيقي على الصفحة المُصيّرة بأدوات Lighthouse/axe.', 'Targets stored in .agent/site.json — not measurements. Real measurement runs on the rendered page.')}</p>
      </div>

      <div className="ed-section">
        <span className="ed-label">{L(lang, 'تدقيق index.html', 'index.html audit')}</span>
        {htmlText == null ? (
          <p className="t-xs text-mute">{L(lang, 'لا يوجد index.html بعد.', 'No index.html yet.')}</p>
        ) : (
          <ul className="ed-audit">
            {audit.map((row) => (
              <li key={row.en}>
                {row.ok == null ? <Circle size={14} className="text-faint shrink-0" /> : row.ok ? <Check size={15} className="text-jade shrink-0" /> : <Circle size={14} className="text-coral shrink-0" />}
                <span dir="auto">{lang === 'ar' ? row.ar : row.en}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
