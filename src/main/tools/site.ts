import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { send } from '../bus'
import { resolvePath, underDir } from '../util/index'
import { Tool, fail, ok, schema } from './types'

const SITE_STATE_REL = join('.agent', 'site.json')
const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i
const THEME_COLOR_OK = (c: string): boolean =>
  HEX_COLOR.test(c) || /^(?:black|silver|gray|grey|white|maroon|red|purple|fuchsia|green|lime|olive|yellow|navy|blue|teal|aqua|transparent)$/i.test(c) || /^rgba?\(\s*[\d\s.,%]+\)$/i.test(c)
const TOKEN_KEYS = new Set(['colors', 'fonts', 'mode', 'dir', 'lang', 'breakpoints', 'budgets'])
const BUDGET_KEYS = new Set(['lcpMs', 'inpMs', 'cls', 'maxImageKb', 'maxBundleKb'])
const RTL_LANGS = new Set(['ar', 'fa', 'ur', 'he', 'ps', 'sd', 'ug', 'ckb', 'dv', 'yi'])

function siteStatePath(cwd: string): string {
  return join(cwd, SITE_STATE_REL)
}

function tagAttr(tag: string, name: string): string | undefined {
  const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag)
  return m ? (m[1] ?? m[2] ?? m[3] ?? '') : undefined
}

function metaTag(html: string, attr: string, key: string): string | undefined {
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    if ((tagAttr(m[0], attr) ?? '').toLowerCase() === key.toLowerCase()) return m[0]
  }
  return undefined
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function validateTokens(obj: Record<string, unknown>): string | null {
  const unknown = Object.keys(obj).filter((k) => !TOKEN_KEYS.has(k))
  if (unknown.length) return `مفاتيح غير معروفة في رموز الموقع: ${unknown.join('، ')}. المسموح: ${[...TOKEN_KEYS].join('، ')}.`
  if (!Object.keys(obj).length) return 'رموز الموقع فارغة — حدّد لوناً أو خطاً أو وضعاً واحداً على الأقل.'
  if (obj.colors !== undefined) {
    if (!Array.isArray(obj.colors) || obj.colors.length < 1 || obj.colors.length > 24)
      return 'colors يجب أن تكون قائمة من 1 إلى 24 لوناً.'
    if (obj.colors.some((c) => typeof c !== 'string' || !HEX_COLOR.test(c)))
      return 'colors يجب أن تكون رموز ألوان سداسية صحيحة الطول مثل #1d1d1d أو #123 (3 أو 4 أو 6 أو 8 خانات).'
  }
  if (obj.fonts !== undefined) {
    if (!Array.isArray(obj.fonts) || obj.fonts.length < 1 || obj.fonts.length > 12)
      return 'fonts يجب أن تكون قائمة من 1 إلى 12 اسم خط.'
    if (obj.fonts.some((f) => typeof f !== 'string' || !f.trim() || f.trim().length > 80))
      return 'كل اسم خط في fonts يجب أن يكون نصاً غير فارغ لا يتجاوز 80 حرفاً.'
  }
  if (obj.mode !== undefined && obj.mode !== 'dark' && obj.mode !== 'light') return 'mode يجب أن يكون dark أو light.'
  if (obj.dir !== undefined && obj.dir !== 'rtl' && obj.dir !== 'ltr' && obj.dir !== 'auto') return 'dir يجب أن يكون rtl أو ltr أو auto.'
  if (obj.lang !== undefined && (typeof obj.lang !== 'string' || !/^[a-z]{2,3}(?:-[A-Za-z0-9]+)*$/.test(obj.lang)))
    return 'lang يجب أن يكون رمز لغة مثل ar أو en أو ar-EG.'
  if (obj.breakpoints !== undefined) {
    if (!isPlainObject(obj.breakpoints)) return 'breakpoints يجب أن يكون كائناً بأسماء نقاط التحول وقيمها.'
    const entries = Object.entries(obj.breakpoints)
    if (entries.length < 1 || entries.length > 8) return 'breakpoints يجب أن يحوي من 1 إلى 8 نقاط تحول.'
    for (const [k, v] of entries) {
      if (!/^[a-z][a-z0-9-]*$/i.test(k)) return `اسم نقطة التحول «${k}» غير صالح — استخدم حروفاً وأرقاماً وشرطات.`
      const okNum = typeof v === 'number' && Number.isFinite(v) && v > 0
      const okPx = typeof v === 'string' && /^\d+(\.\d+)?px$/.test(v)
      if (!okNum && !okPx) return `قيمة نقطة التحول «${k}» يجب أن تكون عدداً موجباً أو نصاً مثل 768px.`
    }
  }
  if (obj.budgets !== undefined) {
    if (!isPlainObject(obj.budgets)) return 'budgets يجب أن يكون كائناً بأرقام الميزانية.'
    const entries = Object.entries(obj.budgets)
    if (entries.length < 1) return 'budgets فارغ — حدّد ميزانية واحدة على الأقل أو احذف الحقل.'
    for (const [k, v] of entries) {
      if (!BUDGET_KEYS.has(k)) return `ميزانية غير معروفة: ${k}. المسموح: ${[...BUDGET_KEYS].join('، ')}.`
      if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return `قيمة الميزانية ${k} يجب أن تكون عدداً موجباً.`
      if (k === 'cls' && v > 1) return 'ميزانية cls يجب ألا تتجاوز 1.'
    }
  }
  return null
}

export function writeSiteTokensFile(cwd: string, content: string): { ok: boolean; message: string } {
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch (e) {
    return { ok: false, message: `JSON غير صالح: ${(e as Error).message}` }
  }
  if (!isPlainObject(parsed)) return { ok: false, message: 'رموز الموقع يجب أن تكون كائناً JSON.' }
  const target = siteStatePath(cwd)
  if (!Object.keys(parsed).length) {
    rmSync(target, { force: true })
    send('fs:changed', Date.now())
    return { ok: true, message: `حُذف ملف رموز الموقع ${target} (تفريغ كامل مقصود)` }
  }
  const invalid = validateTokens(parsed)
  if (invalid) return { ok: false, message: invalid }
  const normalized = normalizeTokens(parsed)
  const tmp = `${target}.tmp-${process.pid}`
  try {
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(tmp, `${JSON.stringify(normalized, null, 2)}\n`, 'utf8')
    renameSync(tmp, target)
  } catch (e) {
    try { rmSync(tmp, { force: true }) } catch {}
    return { ok: false, message: `تعذّر حفظ رموز الموقع في ${target}: ${(e as Error).message}` }
  }
  send('fs:changed', Date.now())
  return { ok: true, message: `حُفظت رموز الموقع في ${target}` }
}

function resolveLocalRef(pageAbs: string, ref: string, cwd: string): string {
  if (!ref.startsWith('/')) return resolvePath(dirname(pageAbs), ref)
  const rel = ref.slice(1)
  const first = join(dirname(pageAbs), rel)
  let dir = dirname(pageAbs)
  while (underDir(cwd, dir)) {
    const cand = join(dir, rel)
    if (existsSync(cand)) return cand
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return first
}

function normalizeTokens(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...obj }
  if (Array.isArray(obj.colors)) {
    const seen = new Set<string>()
    out.colors = obj.colors.filter((c) => {
      const key = String(c).toLowerCase()
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  }
  if (Array.isArray(obj.fonts)) out.fonts = [...new Set(obj.fonts.map((f) => String(f).trim()))]
  return out
}

export const siteTools: Tool[] = [
  {
    name: 'site_audit',
    parallel: true,
    description:
      'Audit a real HTML file on disk and report evidence lines: doctype/charset, non-empty title and meta description with lengths, viewport with zoom-blocking flagged (user-scalable=no or maximum-scale below 2), html lang/dir values with script-direction mismatches, valid theme-color, Open Graph fields present and missing, canonical, favicon target existence, h1 count and heading-level skips, landmarks, images missing alt or width+height, iframes/buttons/inputs without a discernible accessible name in static markup, duplicate ids, and broken local asset references. Ends with pass/fail/warn counts from this file only. Static checks never prove Core Web Vitals or WCAG conformance — measure the rendered page with Lighthouse/axe and field data after deployment.',
    schema: schema({ path: { type: 'string', description: 'HTML entry path inside the project (default index.html); audit the built output file too when a framework build emits different markup' } }),
    async run(i, ctx) {
      const cwd = ctx.cwd()
      const abs = resolvePath(cwd, String(i.path ?? '').trim() || 'index.html')
      if (!underDir(cwd, abs)) return fail(`المسار ${abs} خارج المشروع — site_audit يقرأ ملفات المشروع فقط. حدّد مساراً داخله مثل index.html أو dist/index.html.`)
      if (!existsSync(abs)) return fail(`ملف HTML غير موجود: ${abs} — أنشئ الصفحة أولاً ثم أعد site_audit.`)
      if (!statSync(abs).isFile()) return fail(`المسار ليس ملفاً: ${abs} — حدّد ملف HTML نفسه لا مجلداً.`)
      if (!/\.html?$/i.test(abs)) return fail(`المسار ليس ملف HTML: ${abs} — site_audit يفحص ملفات .html فقط.`)
      if (statSync(abs).size > 10 * 1024 * 1024) return fail(`الملف ${abs} ضخم جداً (${statSync(abs).size} بايت) — الحد 10485760 بايت للفحص الثابت؛ لم يُقرأ.`)
      const raw = readFileSync(abs, 'utf8')
      const html = raw.replace(/<!--[\s\S]*?-->/g, '')
      const head = /<head\b[^>]*>([\s\S]*?)<\/head>/i.exec(html)?.[1] ?? ''
      const lines = [`تدقيق: ${abs} (${(raw.length / 1024).toFixed(1)}KB)`]
      let pass = 0
      let bad = 0
      let warn = 0
      const push = (mark: '✅' | '❌' | '⚠️', text: string) => {
        lines.push(`${mark} ${text}`)
        if (mark === '✅') pass++
        else if (mark === '❌') bad++
        else warn++
      }
      push(/^\s*<!doctype\s+html/i.test(raw) ? '✅' : '❌', 'إعلان <!doctype html>')
      push(/<meta\b[^>]*\bcharset\s*=/i.test(head) || /http-equiv\s*=\s*["']?content-type/i.test(head) ? '✅' : '❌', 'ترميز charset في <head>')
      const title = /<title[^>]*>([^<]*)<\/title>/i.exec(head)?.[1]?.trim() ?? ''
      if (!head) push('❌', 'لا قسم <head> في الملف — فحوص الرأس التالية فاشلة كلها')
      push(title ? '✅' : '❌', title ? `عنوان الصفحة <title> (${title.length} حرفاً): ${title.slice(0, 80)}` : 'عنوان الصفحة <title> ناقص أو فارغ')
      if (title && (title.length > 70 || title.length < 10)) push('⚠️', `طول العنوان خارج النطاق المفضل (10-70 حرفاً): ${title.length}`)
      const descTag = metaTag(head, 'name', 'description')
      const desc = descTag ? (tagAttr(descTag, 'content') ?? '').trim() : ''
      push(desc ? '✅' : '❌', desc ? `وصف meta description (${desc.length} حرفاً)` : 'وصف meta description ناقص أو بلا content')
      if (desc && (desc.length > 160 || desc.length < 50)) push('⚠️', `طول الوصف خارج النطاق المفضل (50-160 حرفاً): ${desc.length}`)
      const vpTag = metaTag(head, 'name', 'viewport')
      const vp = vpTag ? (tagAttr(vpTag, 'content') ?? '') : ''
      const maxScale = Number(/maximum-scale\s*=\s*([\d.]+)/i.exec(vp)?.[1])
      const zoomBlocked = /user-scalable\s*=\s*no/i.test(vp) || (Number.isFinite(maxScale) && maxScale > 0 && maxScale < 2)
      if (!vpTag) push('❌', 'إعداد العرض viewport ناقص')
      else if (zoomBlocked) push('❌', `viewport يمنع التكبير (user-scalable=no أو maximum-scale أقل من 2): ${vp}`)
      else push('✅', 'إعداد العرض viewport موجود ولا يمنع التكبير')
      const htmlTag = /<html\b[^>]*>/i.exec(html)?.[0] ?? ''
      const lang = tagAttr(htmlTag, 'lang')?.trim() ?? ''
      const dir = (tagAttr(htmlTag, 'dir') ?? '').trim().toLowerCase()
      push(/^[a-z]{2,3}(?:-[a-z0-9]+)*$/i.test(lang) ? '✅' : '❌', lang ? `اللغة lang=${lang}` : 'اللغة lang ناقصة أو غير صالحة في وسم <html>')
      push(dir === 'rtl' || dir === 'ltr' || dir === 'auto' ? '✅' : '❌', dir ? `الاتجاه dir=${dir}` : 'الاتجاه dir ناقص أو غير صالح في وسم <html>')
      const primary = lang.split('-')[0].toLowerCase()
      if (lang && dir === 'ltr' && RTL_LANGS.has(primary)) push('⚠️', `lang=${lang} لغة يمين-ليسار مع dir=ltr — راجع الاتجاه المقصود`)
      if (lang && dir === 'rtl' && !RTL_LANGS.has(primary) && primary !== 'ar') push('⚠️', `lang=${lang} مع dir=rtl — راجع تطابق اللغة والاتجاه`)
      const themeTag = metaTag(head, 'name', 'theme-color')
      const theme = themeTag ? (tagAttr(themeTag, 'content') ?? '').trim() : ''
      push(theme && THEME_COLOR_OK(theme) ? '✅' : '❌', theme ? `theme-color=${theme}${THEME_COLOR_OK(theme) ? '' : ' (ليس لون CSS صالحاً: hex أو rgb أو اسم لون أساسي)'}` : 'theme-color ناقص')
      const ogKeys = ['og:title', 'og:description', 'og:image', 'og:type', 'og:url']
      const ogVal = (k: string): string => {
        const t = metaTag(head, 'property', k)
        return t ? (tagAttr(t, 'content') ?? '').trim() : ''
      }
      const ogMissing = ogKeys.filter((k) => !ogVal(k))
      if (ogMissing.length === 0) push('✅', 'Open Graph كاملة (5 حقول بقيم غير فارغة)')
      else if (ogMissing.length === ogKeys.length) push('❌', 'Open Graph غائبة كلها بقيم صالحة')
      else push(ogMissing.includes('og:title') || ogMissing.includes('og:image') ? '❌' : '⚠️', `Open Graph ناقصة أو فارغة المحتوى — المفقود: ${ogMissing.join('، ')}`)
      const twitterTag = metaTag(head, 'name', 'twitter:card')
      const twitterVal = twitterTag ? (tagAttr(twitterTag, 'content') ?? '').trim() : ''
      push(twitterVal ? '✅' : '⚠️', twitterVal ? 'بطاقة Twitter موجودة' : 'بطاقة Twitter (twitter:card) غائبة أو فارغة')
      const canonicalHref = [...head.matchAll(/<link\b[^>]*>/gi)].map((m) => m[0]).find((t) => /\brel\s*=\s*["'][^"']*\bcanonical\b/i.test(t) || /\brel\s*=\s*["']canonical["']/i.test(t))
      const canonicalVal = canonicalHref ? (tagAttr(canonicalHref, 'href') ?? '').trim() : ''
      push(canonicalVal ? '✅' : '⚠️', canonicalVal ? 'رابط canonical موجود' : 'رابط canonical غائب أو بلا href (يهم عند تعدد الصفحات)')
      const favTag = [...head.matchAll(/<link\b[^>]*>/gi)].map((m) => m[0]).find((t) => /rel\s*=\s*["'][^"']*\b(icon|apple-touch-icon)\b/i.test(t))
      if (!favTag) push('❌', 'أيقونة favicon غائبة من الرأس')
      else {
        const href = (tagAttr(favTag, 'href') ?? '').split(/[?#]/)[0].trim()
        if (!href) push('❌', 'أيقونة favicon مذكورة بلا href صالح')
        else if (/^(data:|https?:|\/\/)/i.test(href)) push('✅', 'أيقونة favicon موجودة (هدف خارجي أو مضمّن)')
        else {
          const target = resolveLocalRef(abs, href, cwd)
          push(existsSync(target) ? '✅' : '❌', existsSync(target) ? `أيقونة favicon موجودة على القرص: ${href}` : `أيقونة favicon مذكورة لكن ملفها مفقود: ${href}`)
        }
      }
      const h1 = (html.match(/<h1\b/gi) ?? []).length
      push(h1 === 1 ? '✅' : '⚠️', `عدد <h1>: ${h1} (المفضل: واحد بالضبط)`)
      const levels = [...html.matchAll(/<h([1-6])\b/gi)].map((m) => Number(m[1]))
      let skips = 0
      for (let n = 1; n < levels.length; n++) if (levels[n] > levels[n - 1] + 1) skips++
      push(skips ? '⚠️' : '✅', skips ? `قفزات في ترتيب العناوين تتجاوز مستوى واحداً: ${skips}` : 'ترتيب العناوين متسلسل بلا قفزات نزولية')
      const landmark = (tag: string) => (html.match(new RegExp(`<${tag}\\b`, 'gi')) ?? []).length
      const mains = landmark('main')
      push(mains === 1 ? '✅' : '❌', `معالم الصفحة: main=${mains}، header=${landmark('header')}، nav=${landmark('nav')}، footer=${landmark('footer')}`)
      const imgs = [...html.matchAll(/<img\b[^>]*>/gi)].map((m) => m[0])
      const noAlt = imgs.filter((t) => tagAttr(t, 'alt') === undefined).length
      const emptyAlt = imgs.filter((t) => tagAttr(t, 'alt') === '').length
      const noDim = imgs.filter((t) => !(/\bwidth\s*=/.test(t) && /\bheight\s*=/.test(t))).length
      const lazy = imgs.filter((t) => /loading\s*=\s*["']?lazy/i.test(t)).length
      const imgText = `صور <img>: ${imgs.length} — بلا alt: ${noAlt}، alt فارغ: ${emptyAlt}، بلا width/height معاً: ${noDim} (خطر CLS)، loading=lazy: ${lazy}`
      push(noAlt ? '❌' : noDim ? '⚠️' : '✅', imgText)
      if (imgs.length && /loading\s*=\s*["']?lazy/i.test(imgs[0])) push('⚠️', 'أول صورة بـ loading=lazy — إن كانت صورة البطل (LCP) فهذا يؤخرها؛ اجعلها فورية وبأولوية عالية عند الحاجة')
      const iframes = [...html.matchAll(/<iframe\b[^>]*>/gi)].map((m) => m[0])
      const iframeNoTitle = iframes.filter((t) => !tagAttr(t, 'title')?.trim()).length
      push(iframeNoTitle ? '❌' : '✅', `إطارات <iframe>: ${iframes.length} — بلا title: ${iframeNoTitle}`)
      const buttons = [...html.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/gi)]
      const buttonNoName = buttons.filter((m) => {
        const text = m[1].replace(/<[^>]*>/g, '').trim()
        return !text && !tagAttr(m[0], 'aria-label') && !tagAttr(m[0], 'aria-labelledby') && !tagAttr(m[0], 'title')
      }).length
      push(buttonNoName ? '❌' : '✅', `أزرار: ${buttons.length} — بلا اسم ميسّر في النص الثابت: ${buttonNoName}`)
      const labelledIds = new Set([...html.matchAll(/<label\b[^>]*>/gi)].map((m) => (tagAttr(m[0], 'for') ?? '').trim()).filter((v) => !!v))
      const fields = [...html.matchAll(/<(input|select|textarea)\b[^>]*>/gi)].filter((m) => {
        const type = (tagAttr(m[0], 'type') ?? '').toLowerCase()
        if (type === 'hidden') return false
        if (type === 'submit' || type === 'button' || type === 'reset') return !tagAttr(m[0], 'value')?.trim() && !tagAttr(m[0], 'aria-label')
        const id = tagAttr(m[0], 'id')
        return !tagAttr(m[0], 'aria-label') && !tagAttr(m[0], 'aria-labelledby') && !(id && labelledIds.has(id))
      })
      push(fields.length ? '❌' : '✅', `حقول إدخال/اختيار: ${fields.length} بلا تسمية ظاهرة في النص الثابت (label/aria-label)`)
      const ids = [...html.matchAll(/[\s]id\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)].map((m) => m[1] ?? m[2] ?? m[3] ?? '')
      const dupIds = ids.length - new Set(ids).size
      push(dupIds ? '❌' : '✅', dupIds ? `معرّفات id مكررة: ${dupIds}` : 'لا معرّفات id مكررة')
      const refs = new Set<string>()
      const addRef = (ref: string | undefined) => {
        const clean = (ref ?? '').split(/[?#]/)[0].trim()
        if (!clean || /^(data:|blob:|https?:|\/\/|mailto:|tel:|javascript:)/i.test(clean)) return
        refs.add(clean)
      }
      for (const m of html.matchAll(/<(?:img|script|source|video|audio)\b[^>]*>/gi)) {
        addRef(tagAttr(m[0], 'src'))
        addRef(tagAttr(m[0], 'poster'))
        const srcset = tagAttr(m[0], 'srcset')
        if (srcset && !srcset.includes('data:')) for (const cand of srcset.split(',')) addRef(cand.trim().split(/\s+/)[0])
      }
      for (const m of html.matchAll(/<link\b[^>]*>/gi)) addRef(tagAttr(m[0], 'href'))
      const broken: string[] = []
      for (const ref of refs) {
        const target = resolveLocalRef(abs, ref, cwd)
        if (!existsSync(target)) broken.push(ref)
      }
      push(broken.length ? '❌' : '✅', broken.length ? `مراجع محلية مكسورة (${broken.length}): ${broken.slice(0, 5).join('، ')}${broken.length > 5 ? ` … و${broken.length - 5} أخرى` : ''}` : `كل المراجع المحلية المفحوصة (${refs.size}) موجودة على القرص`)
      lines.push(`النتيجة من هذا الملف فقط: ✅ ${pass} ناجح، ❌ ${bad} فاشل، ⚠️ ${warn} تنبيه. فحص ثابت من النص — لا يثبت Core Web Vitals ولا مطابقة WCAG؛ قِس الصفحة المُصيّرة بـ Lighthouse/axe، والميزانيات الميدانية بعد النشر.`)
      return ok(lines.join('\n'))
    }
  },
  {
    name: 'site_tokens',
    description:
      'Read or write the shared site tokens at .agent/site.json: colors[] (valid hex lengths 3/4/6/8), fonts[], mode dark|light, dir rtl|ltr|auto, lang, breakpoints{}, budgets{} with numeric lcpMs/inpMs/cls/maxImageKb/maxBundleKb. The Stage Workbench Website view renders colors as palette swatches plus fonts, mode, and recorded budget targets from this file. Write validates every field, rejects unknown keys, dedupes colors/fonts, and saves atomically. Read fails on corrupt or invalid JSON instead of returning it as valid.',
    schema: schema(
      {
        action: { type: 'string', enum: ['read', 'write'], description: 'read returns the validated tokens JSON; write saves content' },
        content: { type: 'string', maxLength: 100000, description: 'Full tokens JSON text (required for write)' }
      },
      ['action']
    ),
    async run(i, ctx) {
      const action = String(i.action ?? '')
      const target = siteStatePath(ctx.cwd())
      if (action === 'read') {
        if (!existsSync(target)) return ok(`لا يوجد ملف رموز موقع بعد في ${target}. أنشئه بـ site_tokens action=write بعد الاتفاق على الألوان والخطوط والاتجاه والميزانيات.`)
        if (statSync(target).size > 1_000_000) return fail(`ملف رموز الموقع في ${target} ضخم جداً (${statSync(target).size} بايت) — الحد 1000000 بايت؛ لم يُقرأ.`)
        let parsed: unknown
        try {
          parsed = JSON.parse(readFileSync(target, 'utf8'))
        } catch (e) {
          return fail(`ملف رموز الموقع في ${target} تالف (JSON غير صالح: ${(e as Error).message}). أصلحه بـ site_tokens action=write بنص صالح — لم يُكتب فوقه شيء.`)
        }
        if (!isPlainObject(parsed)) return fail(`ملف رموز الموقع في ${target} ليس كائناً JSON. أصلحه بـ site_tokens action=write بنص صالح.`)
        const invalid = validateTokens(parsed)
        if (invalid) return fail(`ملف رموز الموقع في ${target} غير صالح: ${invalid} أصلحه بـ site_tokens action=write.`)
        return ok(JSON.stringify(normalizeTokens(parsed), null, 2))
      }
      if (action !== 'write') return fail('action يجب أن يكون read أو write.')
      const content = String(i.content ?? '')
      if (!content.trim()) return fail('حدّد content: نص JSON الكامل لرموز الموقع.')
      let parsed: unknown
      try {
        parsed = JSON.parse(content)
      } catch (e) {
        return fail(`JSON غير صالح: ${(e as Error).message}`)
      }
      if (!isPlainObject(parsed)) return fail('رموز الموقع يجب أن تكون كائناً JSON.')
      const invalid = validateTokens(parsed)
      if (invalid) return fail(invalid)
      const normalized = normalizeTokens(parsed)
      const wr = writeSiteTokensFile(ctx.cwd(), content)
      if (!wr.ok) return fail(wr.message)
      send('ui:focus', 'workbench:site')
      const colors = Array.isArray(normalized.colors) ? normalized.colors.length : 0
      const fonts = Array.isArray(normalized.fonts) ? normalized.fonts.length : 0
      return ok(`حُفظت رموز الموقع في ${target} (ألوان: ${colors}، خطوط: ${fonts}${typeof normalized.mode === 'string' ? `، وضع: ${normalized.mode}` : ''}${typeof normalized.dir === 'string' ? `، اتجاه: ${normalized.dir}` : ''})`)
    }
  }
]
