import { createHash, randomUUID } from 'crypto'
import { lookup } from 'dns/promises'
import { ACCOUNT_PUBLISHABLE_KEY, ACCOUNT_SERVICE_URL } from '../../shared/accountService'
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

interface Hit { title: string; url: string; snippet: string; published: string }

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

export const webTools: Tool[] = [
  {
    name: 'web_search',
    parallel: true,
    description: 'Searches Exa Lite and returns ranked public source URLs, titles, excerpts and publication dates when available. Uses Pilot credits and reports the charge. Optional domain filters narrow results. web_fetch reads a selected page.',
    schema: schema({
      query: { type: 'string', minLength: 1, maxLength: 500, description: 'Description of the information to find on the public web' },
      max_results: { type: 'integer', minimum: 1, maximum: 10, description: 'Maximum number of results (default 10)' },
      allowed_domains: { type: 'array', maxItems: 15, items: { type: 'string' }, description: 'Optional domain filters, such as github.com or gov.sa' }
    }, ['query']),
    async run(i, ctx) {
      const { accountAccessToken } = await import('../account')
      const token = await accountAccessToken()
      if (!token) return fail('البحث عبر Exa يحتاج تسجيل الدخول بحساب Pilot.')
      const requestId = ctx.callId
        ? createHash('sha256').update(JSON.stringify(['web_search', ctx.sessionId, ctx.callId])).digest('hex').slice(0, 32)
          .replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5')
        : randomUUID()
      const response = await fetch(`${ACCOUNT_SERVICE_URL}/functions/v1/nt-search`, {
        method: 'POST',
        headers: { apikey: ACCOUNT_PUBLISHABLE_KEY, authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify({ ...i, request_id: requestId }),
        signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(35_000)])
      })
      const data = await response.json().catch(() => null) as { results?: Hit[]; credits?: number; error?: string; required?: number; available?: number } | null
      if (!response.ok || !Array.isArray(data?.results)) {
        if (response.status === 404 || data?.error === 'search_disabled') return fail('البحث عبر Exa غير مفعّل على خادم Pilot.')
        if (response.status === 402) return fail(`رصيد البحث غير كافٍ. المطلوب ${data?.required ?? '—'} والمتاح ${data?.available ?? '—'} نقطة.`)
        if (data?.error === 'provider_out_of_credits') return fail('رصيد البحث لدى Exa غير متاح حاليًا.')
        if (data?.error === 'search_usage_pending') return fail(`نتيجة البحث بانتظار تسوية الاستهلاك. مرجع الطلب ${requestId}.`)
        return fail(`تعذّر البحث عبر Exa (${data?.error ?? response.status}). مرجع الطلب ${requestId}.`)
      }
      const lines = data.results.map((hit, index) =>
        [`${index + 1}. ${hit.title}${hit.published ? ` (${hit.published})` : ''}`, hit.url, hit.snippet].filter(Boolean).join('\n'))
      if (!lines.length) lines.push('لم يرجع Exa نتائج مطابقة.')
      lines.push(`Exa Lite · الاستخدام: ${data.credits} نقطة.`)
      return ok(lines.join('\n'))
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
