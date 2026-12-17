import { errMsg, uid } from '../util/index'
import { catalogFor } from '../../shared/catalogs'
import { authHeaders, endpointUrl, isAzureOpenAi, isMadarEndpoint } from '../../shared/endpoint'
import { enrichModel, metaFromItem, modelId } from '../../shared/modelMeta'
import type { ApiStyle, ModelInfo } from '../../shared/types'
import { anthropicBlocks, newAnthropicState, reduceAnthropic } from './anthropicParse'
import { devPatches } from './modelDev'
import { opencodeHeaders } from './opencode/headers'
import { assignHeadersLast, CREDENTIAL_HEADERS, responses, stripHeaders } from './responses'
import { parseArgs, postSse, readSome } from './transport'
import { truncationVerdict } from './truncation'
import {
  type Block,
  type ImageData,
  LlmError,
  type LlmHandlers,
  type LlmRequest,
  type LlmResult,
  type LlmUsage,
  type Msg,
  opaqueReasoning
} from './types'
import { encodeMessagesXml, parseXmlCalls, xmlToolsPrompt } from './xmlTools'

const completionTokenProviders = new Set<string>()

async function finishCall(req: LlmRequest, call: Promise<LlmResult>): Promise<LlmResult> {
  const result = await call
  if (isMadarEndpoint(req.target.provider.baseUrl)) {
    const { scheduleAccountWalletRefresh } = await import('../account')
    scheduleAccountWalletRefresh()
  }
  return result
}

export async function callLlm(req: LlmRequest, h: LlmHandlers): Promise<LlmResult> {
  req.target.checkAccess?.()
  const native = req.target.model.tools && req.tools.length > 0
  const onThinking = h.onThinking ?? (() => {})
  const onToolStart = h.onToolStart ?? (() => {})
  const vision = req.target.model.vision
  if (!native) {
    if (!req.tools.length) return finishCall(req, dispatchStyle(req, h.onText, onThinking, onToolStart, vision, false))
    return finishCall(req, runXml(req, h))
  }
  try {
    return await finishCall(req, dispatchStyle(req, h.onText, onThinking, onToolStart, vision, true))
  } catch (e) {
    if (!isNativeToolRejection400(e)) throw e
    return await finishCall(req, runXml(req, h))
  }
}

const NATIVE_TOOL_400_RE =
  /unknown function|no such function|function[^.]{0,60}not (found|supported|available)|does? not support[^.]{0,80}tool|tools?[^.]{0,60}not supported|unsupported[^.]{0,60}tool|invalid[^.]{0,60}tool|schema|additional ?propert|function call/i

function isNativeToolRejection400(e: unknown): boolean {
  return e instanceof LlmError && e.status === 400 && NATIVE_TOOL_400_RE.test(e.message ?? '')
}

function dispatchStyle(
  req: LlmRequest,
  onText: (s: string) => void,
  onThinking: (s: string) => void,
  onToolStart: (id: string, name: string) => void,
  vision: boolean,
  native: boolean
): Promise<LlmResult> {
  const style = isMadarEndpoint(req.target.provider.baseUrl) ? 'openai' : req.target.model.apiStyle ?? req.target.provider.apiStyle
  return style === 'anthropic'
    ? anthropic(req, onText, onThinking, onToolStart, vision, native)
    : style === 'responses'
      ? responses(req, onText, onThinking, onToolStart, vision, native)
      : openai(req, onText, onThinking, onToolStart, vision, native)
}

async function runXml(req: LlmRequest, h: LlmHandlers): Promise<LlmResult> {
  const r: LlmRequest = { ...req }
  r.system = req.system + xmlToolsPrompt(req.tools)
  r.messages = encodeMessagesXml(req.messages)
  const filter = xmlStreamFilter(h.onText)
  const res = await dispatchStyle(r, filter.push, h.onThinking ?? (() => {}), () => {}, req.target.model.vision, false)
  filter.end()
  const text = res.content.map((b) => (b.type === 'text' ? b.text : '')).join('')
  const p = parseXmlCalls(text)
  const content: Block[] = []
  const thinking = res.content.find((b) => b.type === 'thinking')
  if (thinking && thinking.type === 'thinking' && thinking.text.trim()) content.push(thinking)
  if (p.text) content.push({ type: 'text', text: p.text })
  for (const c of p.calls) content.push({ type: 'tool_use', id: uid('call_'), name: c.name, input: c.input })
  for (const e of p.errors) content.push({ type: 'tool_use', id: uid('call_'), name: '__invalid_call', input: { __parse_error: e } })
  const hasCalls = content.some((b) => b.type === 'tool_use')
  return {
    content,
    stop: res.truncated ? 'max_tokens' : hasCalls ? 'tool_use' : res.stop === 'tool_use' ? 'end' : res.stop,
    truncated: res.truncated,
    usage: res.usage
  }
}

function xmlStreamFilter(out: (s: string) => void) {
  const TAG = '<tool_call>'
  let buf = ''
  let seenCall = false
  return {
    push(d: string) {
      buf += d
      if (seenCall) return
      const i = buf.indexOf('<tool_call')
      if (i >= 0) {
        seenCall = true
        if (i > 0) out(buf.slice(0, i))
        buf = buf.slice(i)
        return
      }
      let hold = 0
      for (let k = Math.min(TAG.length - 1, buf.length); k > 0; k--) {
        if (TAG.startsWith(buf.slice(-k))) {
          hold = k
          break
        }
      }
      const emitEnd = buf.length - hold
      if (emitEnd > 0) {
        out(buf.slice(0, emitEnd))
        buf = buf.slice(emitEnd)
      }
    },
    end() {
      if (!seenCall) {
        if (buf) out(buf)
      } else {
        const trailing = parseXmlCalls(buf).text
        if (trailing) out(trailing)
      }
      buf = ''
    }
  }
}

function imagePart(im: ImageData) {
  return { type: 'image_url', image_url: { url: `data:${im.mediaType};base64,${im.data}` } }
}

function validImage(im: ImageData): boolean {
  return typeof im?.data === 'string' && im.data.length > 0 && typeof im?.mediaType === 'string' && /^image\/[\w.+-]+$/i.test(im.mediaType)
}

export function toOpenAi(system: string, msgs: Msg[], vision: boolean): any[] {
  const out: any[] = [{ role: 'system', content: system }]
  for (const m of msgs) {
    if (m.role === 'assistant') {
      const text = m.content.map((b) => (b.type === 'text' ? b.text : '')).join('')
      const reasoning = m.content.map((b) => (b.type === 'thinking' ? b.text || b.opaque || '' : '')).join('')
      const calls = m.content.filter((b): b is Extract<Block, { type: 'tool_use' }> => b.type === 'tool_use')
      if (!text && !calls.length) continue
      const msg: any = { role: 'assistant', content: text || (calls.length ? null : '') }
      if (calls.length) {
        msg.tool_calls = calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.input ?? {}) } }))
        if (reasoning) msg.reasoning_content = reasoning
      }
      out.push(msg)
      continue
    }
    const parts: any[] = []
    const imgs: any[] = []
    let droppedImage = false
    for (const b of m.content) {
      if (b.type === 'tool_result') {
        out.push({ role: 'tool', tool_call_id: b.tool_use_id, content: b.content || '(لا مخرجات)' })
        for (const im of b.images ?? []) {
          if (vision && validImage(im)) imgs.push(imagePart(im))
          else droppedImage = true
        }
      } else if (b.type === 'text') parts.push({ type: 'text', text: b.text })
      else if (b.type === 'image') {
        if (vision && validImage(b)) imgs.push(imagePart(b))
        else droppedImage = true
      }
    }
    if (droppedImage) parts.push({ type: 'text', text: '(صورة مرفقة لا يمكن إرسالها لهذا النموذج)' })
    if (imgs.length && !parts.length) parts.push({ type: 'text', text: '(صورة مرفقة من نتيجة الأداة)' })
    const all = [...parts, ...imgs]
    if (all.length) out.push({ role: 'user', content: all.length === 1 && all[0].type === 'text' ? all[0].text : all })
  }
  return out
}

async function openai(req: LlmRequest, onText: (s: string) => void, onThinking: (s: string) => void, onToolStart: (id: string, name: string) => void, vision: boolean, native: boolean): Promise<LlmResult> {
  const { provider, model } = req.target
  const url = endpointUrl(provider.baseUrl, 'openai', 'chat', provider.barePath)
  const credentials = isMadarEndpoint(provider.baseUrl)
    ? await import('../account').then(({ accountMadarHeaders }) => accountMadarHeaders())
    : authHeaders('openai', provider.baseUrl, provider.apiKey)
  const headers: Record<string, string> = { ...provider.headers }
  stripHeaders(headers, CREDENTIAL_HEADERS)
  assignHeadersLast(headers, opencodeHeaders(provider.opencode, req.sessionId))
  assignHeadersLast(headers, credentials)
  let budget = req.maxTokens
  const build = (useCompletion: boolean, includeUsage: boolean) => {
    const body: any = { model: model.id, messages: toOpenAi(req.system, req.messages, vision), stream: true }
    body[useCompletion ? 'max_completion_tokens' : 'max_tokens'] = budget
    if (includeUsage) body.stream_options = { include_usage: true }
    if (model.effort) body.reasoning_effort = model.effort
    if (native)
      body.tools = req.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } }))
    return body
  }
  const completionKey = `${provider.id}::${provider.baseUrl}`
  let useCompletion = completionTokenProviders.has(completionKey)
  let includeUsage = true
  for (let pass = 0; ; pass++) {
    try {
      return await runOpenai(url, headers, build(useCompletion, includeUsage), req.signal, onText, onThinking, onToolStart, req.idleMs, req.connectMs)
    } catch (e) {
      if (pass === 0 && e instanceof LlmError && e.status === 400 && /max_completion_tokens/.test(e.message)) {
        useCompletion = !useCompletion
        if (useCompletion) completionTokenProviders.add(completionKey)
        else completionTokenProviders.delete(completionKey)
        continue
      }
      if (includeUsage && e instanceof LlmError && e.status === 400 && /stream_options|include_usage/.test(e.message)) {
        includeUsage = false
        continue
      }
      const affordable = affordableTokens(e)
      if (affordable !== null && affordable < budget) {
        budget = affordable
        continue
      }
      throw e
    }
  }
}

const MIN_AFFORDABLE_TOKENS = 2048

function affordableTokens(e: unknown): number | null {
  if (!(e instanceof LlmError) || e.status !== 402) return null
  const m = /can only afford (\d+)/i.exec(e.message)
  if (!m) return null
  const n = Math.floor(Number(m[1]) * 0.95)
  return n >= MIN_AFFORDABLE_TOKENS ? n : null
}

async function runOpenai(url: string, headers: Record<string, string>, body: unknown, signal: AbortSignal, onText: (s: string) => void, onThinking: (s: string) => void, onToolStart: (id: string, name: string) => void, idleMs?: number, connectMs?: number): Promise<LlmResult> {
  let text = ''
  let reasoning = ''
  let reasoningShown = 0
  let reasoningOpaque: boolean | null = null
  const calls = new Map<number, { id: string; name: string; args: string }>()
  let finish = ''
  let completed = false
  const usage: LlmUsage = { input: 0, output: 0 }
  const handleData = (data: string) => {
    if (data === '[DONE]') {
      completed = true
      return
    }
    let j: any
    try { j = JSON.parse(data) } catch { return }
    if (!j || typeof j !== 'object') return
    if (j.error) {
      const msg = typeof j.error === 'string' ? j.error : (j.error.message ?? JSON.stringify(j.error))
      throw new LlmError(`خطأ من المزود: ${msg}`, undefined, /overload|rate|busy|timeout|temporar|unavailable/i.test(msg))
    }
    if (j.usage) {
      if (typeof j.usage.prompt_tokens === 'number' && Number.isFinite(j.usage.prompt_tokens)) usage.input = Math.max(0, j.usage.prompt_tokens)
      if (typeof j.usage.completion_tokens === 'number' && Number.isFinite(j.usage.completion_tokens)) usage.output = Math.max(0, j.usage.completion_tokens)
      const cached = j.usage.prompt_tokens_details?.cached_tokens
      if (typeof cached === 'number' && Number.isFinite(cached) && cached > 0) usage.cachedRead = Math.max(usage.cachedRead ?? 0, cached)
    }
    const ch = j.choices?.[0]
    if (!ch) return
    const d = ch.delta ?? {}
    if (typeof d.content === 'string' && d.content) {
      text += d.content
      onText(d.content)
    }
    const think = d.reasoning ?? d.reasoning_content
    if (typeof think === 'string' && think) {
      reasoning += think
      if (reasoningOpaque === null) reasoningOpaque = opaqueReasoning(reasoning)
      if (reasoningOpaque === false) {
        onThinking(reasoning.slice(reasoningShown))
        reasoningShown = reasoning.length
      }
    }
    for (const tc of Array.isArray(d.tool_calls) ? d.tool_calls : []) {
      if (!tc || typeof tc !== 'object') continue
      const idx = typeof tc.index === 'number' && Number.isFinite(tc.index) ? tc.index : 0
      const cur = calls.get(idx) ?? { id: '', name: '', args: '' }
      const wasNamed = !!cur.name
      if (typeof tc.id === 'string' && tc.id) cur.id = tc.id
      const fn = tc.function && typeof tc.function === 'object' ? tc.function : {}
      const fnName = typeof fn.name === 'string' ? fn.name : ''
      if (fnName) {
        if (!cur.name) cur.name = fnName
        else if (fnName.startsWith(cur.name)) cur.name = fnName
        else if (!cur.name.startsWith(fnName)) cur.name += fnName
      }
      if (typeof fn.arguments === 'string') cur.args += fn.arguments
      else if (fn.arguments && typeof fn.arguments === 'object') cur.args += JSON.stringify(fn.arguments)
      calls.set(idx, cur)
      if (!wasNamed && cur.name && cur.id) onToolStart(cur.id, cur.name)
    }
    if (ch.finish_reason) {
      finish = ch.finish_reason
      completed = true
    }
  }
  const synthFromJson = (j: any) => {
    const ch = j?.choices?.[0]
    if (!ch) return
    const msg = ch.message ?? {}
    const content = typeof msg.content === 'string' ? msg.content : Array.isArray(msg.content) ? msg.content.map((p: any) => (typeof p?.text === 'string' ? p.text : '')).join('') : ''
    const delta: any = { content, reasoning_content: typeof msg.reasoning_content === 'string' ? msg.reasoning_content : typeof msg.reasoning === 'string' ? msg.reasoning : '' }
    if (Array.isArray(msg.tool_calls))
      delta.tool_calls = msg.tool_calls.map((tc: any, k: number) => ({
        index: k,
        id: typeof tc.id === 'string' ? tc.id : '',
        function: {
          name: typeof tc.function?.name === 'string' ? tc.function.name : typeof tc.name === 'string' ? tc.name : '',
          arguments: typeof tc.function?.arguments === 'string' ? tc.function.arguments : JSON.stringify(tc.function?.arguments ?? tc.arguments ?? {})
        }
      }))
    handleData(JSON.stringify({ choices: [{ delta, finish_reason: typeof ch.finish_reason === 'string' ? ch.finish_reason : 'stop' }], usage: j.usage }))
  }
  await postSse(url, headers, body, signal, handleData, idleMs, connectMs, undefined, synthFromJson)
  if (!completed) throw new LlmError('انقطع البث قبل اكتمال الرد', undefined, true)
  if (usage.cachedRead) usage.input = Math.max(0, usage.input - usage.cachedRead)
  const content: Block[] = []
  if (reasoningOpaque) content.push({ type: 'thinking', text: '', opaque: reasoning })
  else if (reasoning.trim()) content.push({ type: 'thinking', text: reasoning })
  if (text) content.push({ type: 'text', text })
  for (const [, c] of [...calls.entries()].sort((a, b) => a[0] - b[0])) {
    if (!c.name) {
      if (c.args || c.id) content.push({ type: 'tool_use', id: c.id || uid('call_'), name: '__invalid_call', input: { __parse_error: 'استدعاء أداة وصل بلا اسم؛ أعد إرساله كاملاً بالاسم والمعطيات.' } })
      continue
    }
    const input = parseArgs(c.args)
    content.push({ type: 'tool_use', id: c.id || uid('call_'), name: c.name, input })
  }
  const hasCalls = content.some((b) => b.type === 'tool_use')
  const brokenArgs = content.some((b) => b.type === 'tool_use' && b.input?.__parse_error)
  const bodyBudget = body as { max_completion_tokens?: number; max_tokens?: number } | undefined
  const truncated = truncationVerdict({
    finish,
    usageOutput: usage.output,
    estimatedChars: text.length + reasoning.length + [...calls.values()].reduce((n, c) => n + c.args.length, 0),
    maxTokens: bodyBudget?.max_completion_tokens ?? bodyBudget?.max_tokens ?? 0,
    toolArgs: brokenArgs
  })
  return { content, stop: truncated ? 'max_tokens' : hasCalls ? 'tool_use' : 'end', truncated, usage }
}

function anthropicSystemWithCache(system: string): any {
  const splitIdx = system.indexOf('\n\n# ENVIRONMENT')
  if (splitIdx <= 0) return system
  return [
    { type: 'text', text: system.slice(0, splitIdx), cache_control: { type: 'ephemeral' } },
    { type: 'text', text: system.slice(splitIdx) }
  ]
}

export function toAnthropic(msgs: Msg[], vision: boolean): any[] {
  const mapped = msgs.map((m) => {
    const blocks = m.content
      .map((b) => {
        if (b.type === 'text') return b.text.trim() ? { type: 'text', text: b.text } : null
        if (b.type === 'tool_use') return { type: 'tool_use', id: b.id, name: b.name, input: b.input ?? {} }
        if (b.type === 'tool_result') {
          const allImgs = b.images ?? []
          const imgs = vision ? allImgs.filter(validImage).map((im) => ({ type: 'image', source: { type: 'base64', media_type: im.mediaType, data: im.data } })) : []
          const txt = (b.content || '(لا مخرجات)') + (allImgs.length > imgs.length ? '\n(صورة مرفقة لا يمكن إرسالها لهذا النموذج)' : '')
          return { type: 'tool_result', tool_use_id: b.tool_use_id, content: imgs.length ? [{ type: 'text', text: txt }, ...imgs] : txt, is_error: !!b.is_error }
        }
        if (b.type === 'thinking') return b.signature ? { type: 'thinking', thinking: b.text, signature: b.signature } : null
        if (b.type === 'image') return vision && validImage(b) ? { type: 'image', source: { type: 'base64', media_type: b.mediaType, data: b.data } } : { type: 'text', text: '(صورة مرفقة لا يمكن إرسالها لهذا النموذج)' }
        return null
      })
      .filter(Boolean) as any[]
    blocks.sort((a, b) => (a.type === 'tool_result' ? 0 : 1) - (b.type === 'tool_result' ? 0 : 1))
    return { role: m.role, content: blocks.length ? blocks : [{ type: 'text', text: '(فارغ)' }] }
  })
  const merged: any[] = []
  for (const m of mapped) {
    const prev = merged[merged.length - 1]
    if (prev && prev.role === m.role) {
      prev.content = [...prev.content, ...m.content]
      prev.content.sort((a: any, b: any) => (a.type === 'tool_result' ? 0 : 1) - (b.type === 'tool_result' ? 0 : 1))
    } else {
      merged.push(m)
    }
  }
  return merged
}

async function anthropic(req: LlmRequest, onText: (s: string) => void, onThinking: (s: string) => void, onToolStart: (id: string, name: string) => void, vision: boolean, native: boolean): Promise<LlmResult> {
  const { provider, model } = req.target
  const url = endpointUrl(provider.baseUrl, 'anthropic', 'messages', provider.barePath)
  const headers: Record<string, string> = { 'anthropic-version': '2023-06-01', ...provider.headers }
  stripHeaders(headers, CREDENTIAL_HEADERS)
  assignHeadersLast(headers, opencodeHeaders(provider.opencode, req.sessionId))
  assignHeadersLast(headers, authHeaders('anthropic', provider.baseUrl, provider.apiKey))
  const body: any = { model: model.id, system: anthropicSystemWithCache(req.system), messages: toAnthropic(req.messages, vision), max_tokens: req.maxTokens, stream: true }
  if (native) body.tools = req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema }))

  const st = newAnthropicState()
  const handleData = (data: string) => {
    let j: any
    try { j = JSON.parse(data) } catch { return }
    reduceAnthropic(st, j, onText, onThinking, onToolStart)
  }
  const synthFromJson = (j: any) => {
    if (!j || !Array.isArray(j.content)) return
    reduceAnthropic(st, { type: 'message_start', message: { usage: j.usage ?? {} } }, onText, onThinking, onToolStart)
    j.content.forEach((b: any, k: number) => {
      if (b?.type === 'tool_use') {
        reduceAnthropic(st, { type: 'content_block_start', index: k, content_block: { type: 'tool_use', id: b.id ?? '', name: b.name ?? '' } }, onText, onThinking, onToolStart)
        reduceAnthropic(st, { type: 'content_block_delta', index: k, delta: { type: 'input_json_delta', partial_json: JSON.stringify(b.input ?? {}) } }, onText, onThinking, onToolStart)
      } else if (b?.type === 'thinking') {
        reduceAnthropic(st, { type: 'content_block_start', index: k, content_block: { type: 'thinking', thinking: typeof b.thinking === 'string' ? b.thinking : '' } }, onText, onThinking, onToolStart)
        if (typeof b.signature === 'string' && b.signature)
          reduceAnthropic(st, { type: 'content_block_delta', index: k, delta: { type: 'signature_delta', signature: b.signature } }, onText, onThinking, onToolStart)
      } else if (b?.type === 'text') {
        reduceAnthropic(st, { type: 'content_block_start', index: k, content_block: { type: 'text', text: '' } }, onText, onThinking, onToolStart)
        if (typeof b.text === 'string' && b.text)
          reduceAnthropic(st, { type: 'content_block_delta', index: k, delta: { type: 'text_delta', text: b.text } }, onText, onThinking, onToolStart)
      }
    })
    reduceAnthropic(st, { type: 'message_delta', delta: { stop_reason: typeof j.stop_reason === 'string' ? j.stop_reason : 'end_turn' }, usage: j.usage ?? {} }, onText, onThinking, onToolStart)
    reduceAnthropic(st, { type: 'message_stop' }, onText, onThinking, onToolStart)
  }
  await postSse(url, headers, body, req.signal, handleData, req.idleMs, req.connectMs, undefined, synthFromJson)
  if (!st.done) throw new LlmError('انقطع البث قبل اكتمال الرد', undefined, true)
  const content = anthropicBlocks(st)
  const hasCalls = content.some((b) => b.type === 'tool_use')
  const brokenArgs = content.some((b) => b.type === 'tool_use' && b.input?.__parse_error)
  const textLen = content.reduce((n, b) => {
    if (b.type === 'text' || b.type === 'thinking') return n + b.text.length
    if (b.type === 'tool_use') return n + JSON.stringify(b.input ?? {}).length
    return n
  }, 0)
  const truncated = truncationVerdict({ finish: st.stopReason ?? '', usageOutput: st.usage.output ?? 0, estimatedChars: textLen, maxTokens: req.maxTokens, toolArgs: brokenArgs })
  return { content, stop: truncated ? 'max_tokens' : hasCalls ? 'tool_use' : 'end', truncated, usage: st.usage }
}

export async function fetchModelList(baseUrl: string, apiKey: string, style: ApiStyle, extraHeaders?: Record<string, string>, bare = false): Promise<ModelInfo[]> {
  if (isAzureOpenAi(baseUrl))
    throw new Error('Azure OpenAI لا يعرض /models عبر واجهة الاستدلال؛ أضف أسماء النشر (deployment) يدويًا في حقل النموذج.')
  const rawUrl = endpointUrl(baseUrl, style, 'models', bare)
  if (!rawUrl) throw new Error('عنوان المزوّد فارغ')
  const u = new URL(rawUrl)
  if (style === 'anthropic') u.searchParams.set('limit', '100')
  const url = u.toString()
  const headers: Record<string, string> = {
    'user-agent': 'NT-Studio/1.0',
    ...(style === 'anthropic' ? { 'anthropic-version': '2023-06-01' } : {}),
    ...extraHeaders
  }
  stripHeaders(headers, CREDENTIAL_HEADERS)
  assignHeadersLast(headers, authHeaders(style, baseUrl, apiKey))
  let res: Response
  try {
    res = await fetch(url, { headers, signal: AbortSignal.timeout(15000) })
  } catch (e) {
    let host = url
    try { host = new URL(url).host } catch {}
    throw new Error(`تعذّر جلب قائمة النماذج من ${host} خلال 15 ثانية: ${errMsg(e)}`)
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const listText = await readSome(res, 8_000_000)
  let j: any
  try { j = JSON.parse(listText) } catch { throw new Error('تعذّر قراءة قائمة النماذج (JSON غير صالح)') }
  const items: unknown[] = Array.isArray(j?.data) ? j.data : Array.isArray(j?.models) ? j.models : []
  const catalog = catalogFor(baseUrl)
  const patches = await devPatches(baseUrl)
  return items
    .map((item) => {
      const id = modelId(item)
      return enrichModel(id, {
        provider: style === 'openai' ? undefined : { apiStyle: style },
        catalog: catalog?.models.find((m) => m.id === id),
        dev: patches.get(id),
        live: metaFromItem(item)
      })
    })
    .filter((m) => m.id)
}
