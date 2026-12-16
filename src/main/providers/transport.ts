import { LIMITS } from '../config'
import { abortError } from '../util/index'
import { LlmError } from './types'
import { classifyStatus, parseRetryAfter } from './retry'

const NON_SSE_SNIFF_CHARS = 8192

export async function readSome(res: Response, max = NON_SSE_SNIFF_CHARS): Promise<string> {
  if (!res.body) return ''
  const reader = res.body.getReader()
  const dec = new TextDecoder()
  let out = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      out += dec.decode(value, { stream: true })
      if (out.length >= max) return out.slice(0, max)
    }
  } catch {} finally {
    try { await reader.cancel() } catch {}
    try { reader.releaseLock() } catch {}
  }
  return out
}

function bestEffortMessage(text: string): string {
  const raw = (text ?? '').trim()
  try {
    const j = JSON.parse(raw)
    const m = j?.error?.message ?? j?.error ?? j?.message
    if (typeof m === 'string' && m.trim()) return m.slice(0, 600)
    if (m !== undefined && m !== null) return JSON.stringify(m).slice(0, 600)
  } catch {}
  return raw ? raw.slice(0, 600) : 'بلا محتوى'
}

const WALLET_ERRORS: Record<string, string> = {
  insufficient_credits: 'نفد رصيد الكريدت في حسابك. اشحن رصيدك من الإعدادات ← الاشتراك ثم اضغط «استئناف»',
  daily_limit: 'استهلكت حد الطلبات المجانية لهذا اليوم. اشترك في باقة من الإعدادات ← الاشتراك أو عُد غداً'
}

function httpError(res: Response, text: string): LlmError {
  let msg = text.slice(0, 600)
  let code: unknown
  let credit: { available?: number; charged?: number; unpaid?: number; requestId?: string } | undefined
  try {
    const j = JSON.parse(text)
    code = j?.error
    msg = j?.error?.message ?? j?.message ?? j?.error ?? msg
    if (typeof msg !== 'string') msg = JSON.stringify(msg)
    const data = j?.credit ?? j?.wallet ?? j
    credit = {
      available: typeof data?.available === 'number' ? data.available : undefined,
      charged: typeof data?.charged === 'number' ? data.charged : undefined,
      unpaid: typeof data?.unpaid === 'number' ? data.unpaid : undefined,
      requestId: typeof data?.request_id === 'string' ? data.request_id : undefined
    }
  } catch {}
  const wallet = (res.status === 402 || res.status === 429) && res.headers.has('x-nt-request-id') && typeof code === 'string' ? WALLET_ERRORS[code] : undefined
  if (wallet) {
    const error = new LlmError(wallet, res.status, false, undefined, 'billing', { ...credit, requestId: credit?.requestId ?? res.headers.get('x-nt-request-id') ?? undefined })
    if (code === 'insufficient_credits') error.code = 'credit_exhausted'
    return error
  }
  const CTX_WORDS = /context|too long|too large|maximum.*(token|length)|exceed|window|السياق|上下文|トークン/i
  const ctx = ([400, 413, 422].includes(res.status)) && CTX_WORDS.test(msg)
  const gone = res.status === 404 && /model|endpoint|unavailable|not found|no such|does not exist|slug/i.test(msg)
  const paymentRequired = res.status === 402
  const kind = res.status === 401 || res.status === 403 ? 'auth' : ctx ? 'context' : gone ? 'model' : paymentRequired ? 'billing' : 'other'
  return new LlmError(`HTTP ${res.status}: ${msg}`, res.status, classifyStatus(res.status).retryable, parseRetryAfter(res.headers), kind)
}

export async function postSse(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  signal: AbortSignal,
  onData: (data: string) => void,
  idleMs?: number,
  connectMs?: number,
  totalMs?: number,
  onJson?: (json: any) => void
): Promise<void> {
  if (signal.aborted) throw abortError()
  const ctl = new AbortController()
  let phase: 'connect' | 'stream' = 'connect'
  let idleTimer: NodeJS.Timeout | undefined
  let connectTimer: NodeJS.Timeout | undefined
  let totalTimer: NodeJS.Timeout | undefined
  let deadlineHit = false
  const effIdleMs = idleMs ?? LIMITS.llmIdleMs
  const effConnectMs = connectMs ?? LIMITS.llmConnectMs
  const effTotalMs = totalMs ?? LIMITS.llmTotalMs
  const armIdle = () => {
    clearTimeout(idleTimer)
    idleTimer = setTimeout(() => {
      phase = 'stream'
      ctl.abort()
    }, effIdleMs)
  }
  const onAbort = () => ctl.abort()
  signal.addEventListener('abort', onAbort, { once: true })
  const fail = (e: unknown): never => {
    if (signal.aborted) throw abortError()
    if (e instanceof LlmError) throw e
    const why = deadlineHit
      ? `تجاوزت مهلة البث الإجمالية (${Math.round(effTotalMs / 1000)} ثانية) — أُجهض الاتصال`
      : phase === 'connect'
        ? `لم تصل ترويسات الرد خلال ${effConnectMs / 1000} ثانية`
        : `انقطع البث: لا بيانات منذ ${effIdleMs / 1000} ثانية`
    throw new LlmError(`${why} (${(e as Error)?.message ?? e})`, undefined, true)
  }
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null
  try {
    totalTimer = setTimeout(() => {
      deadlineHit = true
      phase = 'stream'
      ctl.abort()
    }, effTotalMs)
    connectTimer = setTimeout(() => ctl.abort(), effConnectMs)
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'text/event-stream', ...headers },
      body: JSON.stringify(body),
      signal: ctl.signal
    }).catch(fail)
    clearTimeout(connectTimer)
    if (!res.ok) {
      armIdle()
      const errText = await readSome(res, 64_000).catch(() => '')
      if (signal.aborted) throw abortError()
      throw httpError(res, errText)
    }
    const ct = res.headers.get('content-type')
    if (ct && !ct.includes('text/event-stream')) {
      armIdle()
      const raw = await readSome(res, 16_000_000)
      if (signal.aborted) throw abortError()
      let parsed: any = null
      try {
        parsed = JSON.parse(raw)
      } catch {}
      if (parsed && typeof parsed === 'object' && onJson) {
        onJson(parsed)
        return
      }
      const msg = bestEffortMessage(raw)
      const transient = classifyStatus(res.status).retryable || /overload|rate|busy|timeout|temporar|unavailable|try again|bad gateway|502|503|504/i.test(msg)
      throw new LlmError(
        `المزوّد أجاب بـ ${ct.slice(0, 80)} بدل بثّ SSE: ${msg}`,
        res.status,
        transient,
        parseRetryAfter(res.headers)
      )
    }
    if (!res.body) throw new LlmError('استجابة بلا محتوى', res.status, true)
    phase = 'stream'
    armIdle()
    reader = res.body.getReader()
    const dec = new TextDecoder()
    let buf = ''
    let totalBytes = 0
    let pending = ''
    let firstLine = true
    const tryParse = (s: string): boolean => {
      try { JSON.parse(s); return true } catch { return false }
    }
    const feed = (d: string) => {
      if (!d) return
      if (!pending) {
        if (d === '[DONE]' || !(d.startsWith('{') || d.startsWith('['))) { onData(d); return }
        if ((d.endsWith('}') || d.endsWith(']')) && tryParse(d)) { onData(d); return }
        pending = d
        return
      }
      const combined = `${pending}\n${d}`
      if ((combined.endsWith('}') || combined.endsWith(']')) && tryParse(combined)) { pending = ''; onData(combined); return }
      if (d === '[DONE]' || ((d.startsWith('{') || d.startsWith('[')) && (d.endsWith('}') || d.endsWith(']')) && tryParse(d))) { pending = ''; onData(d); return }
      pending = combined.length > 8_000_000 ? '' : combined
    }
    for (;;) {
      const chunk = await reader.read().catch(fail)
      if (chunk.done) break
      armIdle()
      totalBytes += chunk.value.byteLength
      if (totalBytes > 64_000_000) throw new LlmError('تجاوزت استجابة المزود الحد الأقصى لحجم البث (64MB) — أُجهض الاتصال', undefined, false)
      buf += dec.decode(chunk.value, { stream: true })
      let pos = 0
      let nl: number
      while ((nl = buf.indexOf('\n', pos)) >= 0) {
        let line = buf.slice(pos, nl).replace(/\r$/, '')
        pos = nl + 1
        if (firstLine) {
          firstLine = false
          if (line.charCodeAt(0) === 0xfeff) line = line.slice(1)
        }
        if (!line) { pending = ''; continue }
        if (line.startsWith('data:')) feed(line.slice(5).trim())
      }
      buf = buf.slice(pos)
      if (buf.length > 8_000_000) throw new LlmError('تجاوزت استجابة المزود الحد الأقصى لحجم البث (8MB) — أُجهض الاتصال', undefined, false)
    }
    buf += dec.decode()
    const rest = buf.trim()
    if (rest.startsWith('data:')) feed(rest.slice(5).trim())
    if (pending) { const p = pending; pending = ''; onData(p) }
  } finally {
    clearTimeout(idleTimer)
    clearTimeout(connectTimer)
    clearTimeout(totalTimer)
    signal.removeEventListener('abort', onAbort)
    if (reader) {
      try { await reader.cancel() } catch {}
      try { reader.releaseLock() } catch {}
    }
  }
}

export function parseArgs(raw: string): any {
  const s = raw.trim()
  if (!s) return {}
  try {
    let v = JSON.parse(s)
    if (typeof v === 'string') v = JSON.parse(v)
    if (v && typeof v === 'object' && !Array.isArray(v)) return v
    return { __parse_error: 'يجب أن تكون المعطيات كائن JSON' }
  } catch (e) {
    return {
      __parse_error: `JSON غير صالح (${(e as Error).message}) بطول ${s.length} حرفاً. السبب المرجّح: قُطع الرد أو سقط حرف من المعطيات أثناء البث قبل إغلاق الكائن — أعد إرسال الاستدعاء كاملاً بصيغة JSON صحيحة.`,
      __raw_head: s.slice(0, 200)
    }
  }
}
