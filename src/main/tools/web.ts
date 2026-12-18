import { lookup } from 'dns/promises'
import { clip } from '../util/index'
import { isAppPort } from '../ports'
import { preview } from '../preview/index'
import { isLocalHost } from '../../shared/trusted'
import { normalizeWebTarget } from '../util/webUrl'
import { Tool, fail, ok, schema } from './types'

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36'

const ENT: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ', '&#x27;': "'" }
const decode = (s: string) =>
  s
    .replace(/&(?:amp|lt|gt|quot|nbsp|#39|#x27);/g, (m) => ENT[m] ?? m)
    .replace(/&#(?:x([0-9a-fA-F]+)|(\d+));/g, (_m, hex, dec) => {
      const c = hex ? parseInt(hex, 16) : Number(dec)
      return c >= 1 && c <= 0x10ffff ? String.fromCodePoint(c) : ''
    })
const strip = (s: string) => decode(s.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim()

function htmlToText(html: string, baseUrl = ''): string {
  const pres: string[] = []
  let s = html
    .replace(/<(script|style|noscript|svg|nav|footer|iframe)[\s\S]*?<\/\1>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style)[\s\S]*$/i, '')
  s = s.replace(/<pre[^>]*>([\s\S]*?)<\/pre>/gi, (_m, inner: string) => {
    pres.push(decode(String(inner).replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')))
    return `\n\n@@NT_PRE_${pres.length - 1}@@\n\n`
  })
  s = s.replace(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, inner: string) => {
    const text = decode(String(inner).replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim()
    const h = decode(String(href)).trim()
    if (!text || !h || h.startsWith('#') || /^javascript:/i.test(h)) return text
    let abs = h
    try {
      abs = baseUrl ? new URL(h, baseUrl).href : h
    } catch {}
    return `[${text}](${abs})`
  })
  s = decode(s)
    .replace(/<h([1-3])[^>]*>/gi, (_m, n: string) => '\n\n' + '#'.repeat(+n) + ' ')
    .replace(/<(br|\/p|\/div|\/li|\/tr|\/h[1-6]|\/pre)[^>]*>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<\/(td|th)>/gi, ' | ')
    .replace(/<[^>]+>/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/ +\|(?=\n)/g, '')
    .replace(/\n\s*\n\s*\n+/g, '\n\n')
  pres.forEach((p, k) => {
    s = s.replace(`@@NT_PRE_${k}@@`, '```\n' + p.replace(/^\n+/, '').replace(/\s+$/, '') + '\n```')
  })
  return s.trim()
}

interface Hit { title: string; url: string; snippet: string }

async function readCapped(res: Response, max: number, charset = 'utf-8'): Promise<{ text: string; hitCap: boolean }> {
  if (!res.body) return { text: '', hitCap: false }
  const reader = res.body.getReader()
  const dec = (() => {
    try {
      return new TextDecoder(charset)
    } catch {
      return new TextDecoder()
    }
  })()
  let out = ''
  let hitCap = false
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      out += dec.decode(value, { stream: true })
      if (out.length > max) {
        hitCap = true
        break
      }
    }
    if (!hitCap) out += dec.decode()
  } finally {
    try { await reader.cancel() } catch {}
  }
  return { text: out.slice(0, max), hitCap }
}

const SEARCH_HTML_MAX = 1_500_000
const FETCH_HOPS = 5

async function assertPublicUrl(raw: string): Promise<URL> {
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    throw new Error(`رابط غير صالح: ${raw}`)
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error(`بروتوكول مرفوض (${u.protocol}) — يقرأ web_fetch رابطي http/https العامة فقط`)
  if (u.username || u.password) throw new Error('رابط ببيانات اعتماد مضمّنة مرفوض — أزل اسم المستخدم وكلمة السر من الرابط')
  if (isLocalHost(u.hostname)) throw new Error(`عنوان محلي أو خاص بالشبكة (${u.hostname}) — القراءة مرفوضة لحماية خدمات هذا الجهاز`)
  const host = u.hostname.replace(/^\[|\]$/g, '')
  let addrs: { address: string }[]
  try {
    addrs = await lookup(host, { all: true, verbatim: true })
  } catch {
    throw new Error(`تعذّر التحقق من عنوان ${host} (فشل DNS) — رُفض الجلب احتياطياً`)
  }
  if (!addrs.length || addrs.some((a) => isLocalHost(a.address)))
    throw new Error(`العنوان ${host} يُحلّ إلى عنوان محلي أو خاص بالشبكة (${addrs.map((a) => a.address).join(', ')}) — القراءة مرفوضة لحماية خدمات هذا الجهاز`)
  return u
}

async function fetchPublic(rawUrl: string, headers: Record<string, string>, signal: AbortSignal): Promise<Response> {
  let current = rawUrl
  for (let hop = 0; hop < FETCH_HOPS; hop++) {
    const u = await assertPublicUrl(current)
    const res = await fetch(u.href, { headers, redirect: 'manual', signal })
    if (res.status < 300 || res.status >= 400) return res
    const loc = res.headers.get('location')
    try { await res.body?.cancel() } catch {}
    if (!loc) return res
    current = new URL(loc, u.href).href
  }
  throw new Error(`تجاوز الرابط الحد الأقصى لسلسلة التحويلات (${FETCH_HOPS})`)
}

async function ddg(q: string, signal: AbortSignal): Promise<Hit[]> {
  const res = await fetch('https://html.duckduckgo.com/html/', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': UA },
    body: new URLSearchParams({ q }).toString(),
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)])
  })
  if (!res.ok) throw new Error(`DuckDuckGo HTTP ${res.status}`)
  const { text: html } = await readCapped(res, SEARCH_HTML_MAX)
  const hits: Hit[] = []
  const re = /<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:<a[^>]+class="result__snippet"[^>]*>([\s\S]*?)<\/a>)?/g
  let m: RegExpExecArray | null
  while ((m = re.exec(html)) && hits.length < 25) {
    let url = decode(m[1])
    const u = /uddg=([^&]+)/.exec(url)
    if (u) {
      try {
        url = decodeURIComponent(u[1])
      } catch {}
    } else if (url.startsWith('//')) url = 'https:' + url
    hits.push({ title: strip(m[2]), url, snippet: strip(m[3] ?? '') })
  }
  return hits
}

async function bing(q: string, signal: AbortSignal): Promise<Hit[]> {
  const res = await fetch('https://www.bing.com/search?q=' + encodeURIComponent(q), { headers: { 'user-agent': UA }, signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) })
  if (!res.ok) throw new Error(`Bing HTTP ${res.status}`)
  const { text: html } = await readCapped(res, SEARCH_HTML_MAX)
  const hits: Hit[] = []
  const re = /<li class="b_algo"[\s\S]*?<h2[^>]*><a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:<p[^>]*>([\s\S]*?)<\/p>)?[\s\S]*?<\/li>/g
  let m: RegExpExecArray | null
  while ((m = re.exec(html)) && hits.length < 25) hits.push({ title: strip(m[2]), url: decode(m[1]), snippet: strip(m[3] ?? '') })
  return hits
}

export const webTools: Tool[] = [
  {
    name: 'web_search',
    parallel: true,
    description: 'Search the public web and return ranked hits, each with title, URL and snippet. DuckDuckGo and Bing are queried in parallel and merged. A query built from distinctive keywords (entity + topic + version or year) matches more precisely than a full sentence, and every hit is a reference only — the page body itself arrives from web_fetch on that URL.',
    schema: schema(
      {
        query: { type: 'string', description: 'Search query — distinctive keywords (entity + topic + version or year) match more precisely than a full sentence' },
        max_results: { type: 'number', description: 'Maximum hits to return (default 10, max 25)' },
        allowed_domains: { type: 'array', items: { type: 'string' }, description: 'Optional domain suffixes to keep (e.g. ["github.com", "docs.rs"])' }
      },
      ['query']
    ),
    async run(i, ctx) {
      const q = String(i.query)
      const settled = await Promise.allSettled([ddg(q, ctx.signal), bing(q, ctx.signal)])
      let hits: Hit[] = []
      const errs: string[] = []
      const seen = new Set<string>()
      for (const r of settled) {
        if (r.status === 'fulfilled') {
          for (const h of r.value) {
            if (seen.has(h.url)) continue
            seen.add(h.url)
            hits.push(h)
          }
        } else errs.push((r.reason as Error).message)
      }
      const domains: string[] = Array.isArray(i.allowed_domains) ? i.allowed_domains.map((d: unknown) => String(d)).filter(Boolean) : []
      if (domains.length)
        hits = hits.filter((h) => {
          try {
            const host = new URL(h.url).hostname.toLowerCase()
            return domains.some((d) => host === d.toLowerCase().replace(/^www\./, '') || host.endsWith(`.${d.toLowerCase().replace(/^www\./, '')}`))
          } catch {
            return false
          }
        })
      const beforeFilter = hits.length
      hits = hits.slice(0, Math.min(Math.max(Number(i.max_results) || 10, 1), 25))
      if (!hits.length)
        return fail(
          beforeFilter
            ? `أرجعت محركات البحث ${beforeFilter} نتيجة لكن مرشّح allowed_domains (${domains.join(', ')}) استبعدها كلها. وسّع المرشّح أو احذفه ثم أعد البحث.`
            : `لم تُرجع محركات البحث نتائج${errs.length ? ` (${errs.join('؛ ')})` : ''}. جرّب صياغة أخرى أو web_fetch لصفحة التوثيق مباشرة.`
        )
      return ok(hits.map((h, k) => `${k + 1}. ${h.title}\n   ${h.url}\n   ${h.snippet}`).join('\n') + (errs.length ? `\n(ملاحظة: تعذّر أحد محركي البحث: ${errs.join('؛ ')} — النتائج أعلاه من المحرك الآخر فقط.)` : ''))
    }
  },
  {
    name: 'web_fetch',
    parallel: true,
    description: 'Fetch a URL and return its readable text/markdown or JSON content.',
    schema: schema({ url: { type: 'string', description: 'HTTP/HTTPS URL to fetch' }, max_chars: { type: 'number', description: 'Max characters to return (default 40000, max 80000)' } }, ['url']),
    async run(i, ctx) {
      const rawUrl = String(i.url).trim()
      let parsed: URL
      try {
        parsed = new URL(rawUrl)
      } catch {
        return fail(`رابط غير صالح: ${rawUrl}. أعطِ رابط http(s) كاملاً، أو ابحث عبر web_search ثم web_fetch بنتيجته.`)
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
        return fail(`بروتوكول مرفوض (${parsed.protocol}) — web_fetch يقرأ http/https العامة فقط. لملف محلي استخدم read_file، ولصفحة محلية preview_open ثم browser_snapshot.`)
      if (isLocalHost(parsed.hostname))
        return fail(`هذا الرابط محلي (${rawUrl}) — web_fetch يقرأ الويب العام فقط. لصفحة تعمل على هذا الجهاز استخدم preview_open ثم browser_snapshot، ولمحتوى ملف محلي استخدم read_file.`)
      try {
        const res = await fetchPublic(rawUrl, { 'user-agent': UA, accept: 'text/html,application/json,text/plain,*/*' }, AbortSignal.any([ctx.signal, AbortSignal.timeout(25000)]))
        const ct = res.headers.get('content-type') ?? ''
        if (!res.ok) return fail(`فشل الجلب: الخادم رد HTTP ${res.status} (${res.statusText}) للرابط ${i.url}. تحقق من الرابط، أو جرّب web_search للوصول لصفحة بديلة.`)
        if (/image|video|audio|zip|octet/.test(ct)) return fail(`نوع محتوى غير نصي: ${ct}`)
        if (/pdf/.test(ct)) return fail(`هذا ملف PDF (${res.url || rawUrl}) — web_fetch يقرأ النصوص والصفحات. افتحه عبر preview_open لعرضه في المعاينة، أو استخدم run_command بأداة استخراج نصوص إن توفرت.`)
        const maxChars = Math.min(Math.max(Number(i.max_chars) || 40000, 1000), 80000)
        const charset = /charset=([^\s;]+)/i.exec(ct)?.[1] ?? 'utf-8'
        const read = await readCapped(res, Math.min(maxChars * 6, 480_000), charset)
        const text = /html/.test(ct) ? htmlToText(read.text, res.url || rawUrl) : read.text
        const header = `url: ${res.url || rawUrl} | HTTP ${res.status} | content-type: ${ct.split(';')[0] || 'unknown'}${read.hitCap ? ' | source read stopped at cap' : ''}\n`
        const note = read.hitCap ? '\n[ملاحظة: توقّف الجلب عند حد القراءة من المصدر — الصفحة أطول مما قُرئ؛ أعد بـ max_chars أكبر أو حدّد قسماً معيناً من الصفحة]' : ''
        return ok(header + clip(text, maxChars, 0.8) + note)
      } catch (e) {
        return fail(`تعذّر جلب ${i.url} (${(e as Error).message}). تحقق من الاتصال والإملاء ثم أعد المحاولة، أو استخدم web_search.`)
      }
    }
  },
  {
    name: 'web_open',
    description: 'Open any website or search words in the live preview browser (general web: Google, X, YouTube…). Local projects are served by preview_open (port/path). Accepts a full URL, a bare domain (example.com), or plain search words in any language.',
    schema: schema({ target: { type: 'string', description: 'URL, bare domain, or search words (Arabic supported)' } }, ['target']),
    async run(i, ctx) {
      let target: string
      try {
        target = normalizeWebTarget(String(i.target))
      } catch (e) {
        return fail((e as Error).message)
      }
      try {
        const u = new URL(target)
        if (isAppPort(Number(u.port || 0)))
          return fail(`المنفذ ${u.port} هو منفذ Pilot نفسه. للمشاريع المحلية استخدم preview_open، وللويب العام رابطاً خارجياً.`)
        if (isLocalHost(u.hostname))
          return fail(`الوجهة ${target} محلية أو على الشبكة الخاصة — web_open للويب العام. لصفحة على هذا الجهاز استخدم preview_open (port أو path).`)
      } catch {
        return fail(`تعذّر فهم الوجهة "${i.target}". أعطِ رابط http(s) كاملاً أو عبارة بحث واضحة.`)
      }
      const conflict = preview.claim(ctx.sessionId)
      if (conflict) return fail(conflict)
      const r = await preview.load(target, 25000, ctx.signal)
      if (!r.ok) return fail(`فشل فتح ${target} (${r.message}). تحقق من الإملاء والاتصال، أو جرّب web_open بكلمات بحث بدل الرابط، ثم أعد المحاولة.`)
      const logs = preview.getLogs()
      const errs = logs.console.filter((c) => c.level === 'error')
      return ok(`فُتح: ${preview.state.url} — «${preview.state.title || 'بلا عنوان'}»${r.partial ? `\n${r.message}` : ''}${errs.length ? `\n⚠ أخطاء Console (${errs.length}):\n${errs.slice(0, 5).map((e) => '  ' + e.text).join('\n')}` : '\n✓ لا أخطاء Console'}`)
    }
  },
  {
    name: 'browser_nav',
    description: 'Go back or forward in the preview browser history (like browser back/forward buttons).',
    schema: schema({ dir: { type: 'string', enum: ['back', 'forward'], description: 'Navigation direction' } }, ['dir']),
    async run(i, ctx) {
      const conflict = preview.conflictFor(ctx.sessionId)
      if (conflict) return fail(conflict)
      const wc = preview.wc
      if (!wc || wc.isDestroyed() || !preview.isOpen()) return fail('المعاينة غير مفتوحة. افتح صفحة عبر web_open أولاً.')
      const h = wc.navigationHistory
      if (!h) return fail('سجل التنقل غير متاح هنا. افتح الرابط المقصود مباشرة عبر web_open بدل back/forward.')
      try {
        if (i.dir === 'back') {
          if (!h.canGoBack()) return fail('لا صفحة سابقة في السجل — أنت في أول الصفحات. افتح الوجهة المطلوبة عبر web_open.')
          h.goBack()
        } else if (i.dir === 'forward') {
          if (!h.canGoForward()) return fail('لا صفحة تالية في السجل. افتح الوجهة المطلوبة عبر web_open.')
          h.goForward()
        } else return fail(`الاتجاه dir يجب أن يكون back أو forward (استلمت ${JSON.stringify(i.dir)}).`)
      } catch (e) {
        return fail(`تعذّر التنقل: ${(e as Error).message}`)
      }
      await preview.settle(ctx.signal, 1500)
      return ok(`الآن: ${preview.state.url} — «${preview.state.title || 'بلا عنوان'}»`)
    }
  }
]
