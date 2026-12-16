import { uid } from '../util/index'
import { authHeaders, endpointUrl } from '../../shared/endpoint'
import { opencodeHeaders } from './opencode/headers'
import { parseArgs, postSse } from './transport'
import { type Block, type ImageData, LlmError, type LlmResult, type LlmRequest, type Msg } from './types'
import { newResponsesState, reduceResponses } from './responsesParse'
import { truncationVerdict } from './truncation'

export const CREDENTIAL_HEADERS = new Set(['authorization', 'x-api-key', 'api-key', 'x-opencode-session'])

export function stripHeaders(headers: Record<string, string>, names: ReadonlySet<string>): void {
  for (const k of Object.keys(headers)) if (names.has(k.toLowerCase())) delete headers[k]
}

export function assignHeadersLast(headers: Record<string, string>, src: Record<string, string> | undefined): void {
  if (!src) return
  stripHeaders(headers, new Set(Object.keys(src).map((k) => k.toLowerCase())))
  for (const [k, v] of Object.entries(src)) headers[k] = v
}

function imageUrl(im: ImageData): string {
  return `data:${im.mediaType};base64,${im.data}`
}

function validImage(im: ImageData): boolean {
  return typeof im?.data === 'string' && im.data.length > 0 && typeof im?.mediaType === 'string' && /^image\/[\w.+-]+$/i.test(im.mediaType)
}

function toResponsesInput(msgs: Msg[], vision: boolean): any[] {
  const out: any[] = []
  for (const m of msgs) {
    if (m.role === 'assistant') {
      for (const b of m.content) {
        if (b.type === 'text' && b.text.trim()) out.push({ role: 'assistant', content: [{ type: 'output_text', text: b.text }] })
        else if (b.type === 'tool_use') out.push({ type: 'function_call', call_id: b.id, name: b.name, arguments: JSON.stringify(b.input ?? {}) })
      }
      continue
    }
    for (const b of m.content) {
      if (b.type === 'tool_result') {
        const sent = vision ? (b.images ?? []).filter(validImage) : []
        const dropped = (b.images?.length ?? 0) > sent.length
        out.push({ type: 'function_call_output', call_id: b.tool_use_id, output: (b.content || '(لا مخرجات)') + (dropped ? '\n(صورة مرفقة لا يمكن إرسالها لهذا النموذج)' : '') })
        if (sent.length) out.push({ role: 'user', content: sent.map((im) => ({ type: 'input_image', image_url: imageUrl(im) })) })
      } else if (b.type === 'text' && b.text.trim()) {
        out.push({ role: 'user', content: [{ type: 'input_text', text: b.text }] })
      } else if (b.type === 'image') {
        if (vision && validImage(b)) out.push({ role: 'user', content: [{ type: 'input_image', image_url: imageUrl(b) }] })
        else out.push({ role: 'user', content: [{ type: 'input_text', text: '(صورة مرفقة لا يمكن إرسالها لهذا النموذج)' }] })
      }
    }
  }
  return out
}

export async function responses(req: LlmRequest, onText: (s: string) => void, onThinking: (s: string) => void, onToolStart: (id: string, name: string) => void, vision: boolean, native: boolean): Promise<LlmResult> {
  const { provider, model } = req.target
  const url = endpointUrl(provider.baseUrl, 'responses', 'responses', provider.barePath)
  const headers: Record<string, string> = { ...provider.headers }
  stripHeaders(headers, CREDENTIAL_HEADERS)
  assignHeadersLast(headers, opencodeHeaders(provider.opencode, req.sessionId))
  assignHeadersLast(headers, authHeaders('responses', provider.baseUrl, provider.apiKey))
  const body: any = {
    model: model.id,
    instructions: req.system,
    input: toResponsesInput(req.messages, vision),
    stream: true,
    max_output_tokens: req.maxTokens
  }
  if (native) body.tools = req.tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.input_schema }))

  const st = newResponsesState()
  const handleData = (data: string) => {
    let j: any
    try { j = JSON.parse(data) } catch { return }
    reduceResponses(st, j, onText, onThinking, onToolStart)
    if (st.error) throw new LlmError(st.error, undefined, !!st.retryable)
  }
  const synthFromJson = (j: any) => {
    if (!j || typeof j !== 'object') return
    reduceResponses(st, { type: 'response.completed', response: j }, onText, onThinking, onToolStart)
    if (st.error) throw new LlmError(st.error, undefined, !!st.retryable)
  }
  await postSse(url, headers, body, req.signal, handleData, req.idleMs, req.connectMs, undefined, synthFromJson)

  if (!st.done) throw new LlmError('انقطع البث قبل اكتمال الرد', undefined, true)
  const content: Block[] = []
  if (st.thinking.trim()) content.push({ type: 'thinking', text: st.thinking })
  if (st.text) content.push({ type: 'text', text: st.text })
  for (const [, c] of [...st.calls.entries()].sort((a, b) => a[0] - b[0])) {
    if (!c.name) {
      if (c.args || c.id) content.push({ type: 'tool_use', id: c.id || uid('call_'), name: '__invalid_call', input: { __parse_error: 'استدعاء أداة وصل بلا اسم؛ أعد إرساله كاملاً بالاسم والمعطيات.' } })
      continue
    }
    content.push({ type: 'tool_use', id: c.id || uid('call_'), name: c.name, input: parseArgs(c.args) })
  }
  const hasCalls = content.some((b) => b.type === 'tool_use')
  const brokenArgs = content.some((b) => b.type === 'tool_use' && b.input?.__parse_error)
  const truncated = truncationVerdict({ finish: st.maxTokens ? 'max_tokens' : '', usageOutput: st.usage.output ?? 0, estimatedChars: st.text.length + st.thinking.length + [...st.calls.values()].reduce((n, c) => n + c.args.length, 0), maxTokens: req.maxTokens, toolArgs: brokenArgs })
  return { content, stop: truncated ? 'max_tokens' : hasCalls ? 'tool_use' : 'end', truncated, usage: st.usage }
}
