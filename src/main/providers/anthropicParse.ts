import { LlmError, type Block, type LlmUsage } from './types'
import { parseArgs } from './transport'
import { uid } from '../util/index'

interface AnthropicState {
  blocks: Map<number, { kind: 'text' | 'tool' | 'thinking'; text: string; id: string; name: string; json: string; signature?: string }>
  stopReason: string
  done: boolean
  usage: LlmUsage
}

export function newAnthropicState(): AnthropicState {
  return { blocks: new Map(), stopReason: '', done: false, usage: { input: 0, output: 0 } }
}

function usageNum(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0
}

export function reduceAnthropic(st: AnthropicState, j: any, onText: (s: string) => void, onThinking?: (s: string) => void, onToolStart?: (id: string, name: string) => void): void {
  if (!j || typeof j !== 'object') return
  switch (j.type) {
    case 'message_start': {
      const u = j.message?.usage ?? {}
      st.usage = { input: usageNum(u.input_tokens), output: 0, cachedRead: usageNum(u.cache_read_input_tokens), cacheWrite: usageNum(u.cache_creation_input_tokens) }
      break
    }
    case 'content_block_start': {
      const cb = j.content_block
      if (cb?.type === 'tool_use') {
        st.blocks.set(j.index, { kind: 'tool', text: '', id: cb.id, name: cb.name, json: '' })
        if (cb.id && cb.name) onToolStart?.(cb.id, cb.name)
      }
      else if (cb?.type === 'thinking') {
        const t = typeof cb.thinking === 'string' ? cb.thinking : ''
        st.blocks.set(j.index, { kind: 'thinking', text: t, id: '', name: '', json: '' })
        if (t) onThinking?.(t)
      } else if (cb?.type === 'text') {
        const t = typeof cb.text === 'string' ? cb.text : ''
        st.blocks.set(j.index, { kind: 'text', text: t, id: '', name: '', json: '' })
        if (t) onText(t)
      }
      break
    }
    case 'content_block_delta': {
      const b = st.blocks.get(j.index)
      if (!b) break
      if (j.delta?.type === 'text_delta' && typeof j.delta.text === 'string') {
        b.text += j.delta.text
        if (j.delta.text) onText(j.delta.text)
      } else if (j.delta?.type === 'thinking_delta' && typeof j.delta.thinking === 'string' && j.delta.thinking) {
        b.text += j.delta.thinking
        onThinking?.(j.delta.thinking)
      } else if (j.delta?.type === 'signature_delta' && typeof j.delta.signature === 'string') {
        b.signature = (b.signature ?? '') + j.delta.signature
      } else if (j.delta?.type === 'input_json_delta' && typeof j.delta.partial_json === 'string') b.json += j.delta.partial_json
      break
    }
    case 'message_delta':
      st.stopReason = typeof j.delta?.stop_reason === 'string' ? j.delta.stop_reason : st.stopReason
      if (typeof j.usage?.output_tokens === 'number' && Number.isFinite(j.usage.output_tokens)) st.usage.output = Math.max(0, j.usage.output_tokens)
      if (typeof j.usage?.cache_read_input_tokens === 'number' && Number.isFinite(j.usage.cache_read_input_tokens)) st.usage.cachedRead = Math.max(0, j.usage.cache_read_input_tokens)
      if (typeof j.usage?.cache_creation_input_tokens === 'number' && Number.isFinite(j.usage.cache_creation_input_tokens)) st.usage.cacheWrite = Math.max(0, j.usage.cache_creation_input_tokens)
      break
    case 'message_stop':
      st.done = true
      break
    case 'error': {
      const t = j.error?.type ?? ''
      throw new LlmError(`خطأ من المزود: ${j.error?.message ?? t}`, undefined, /overloaded|api_error|rate_limit|timeout/.test(t))
    }
  }
}

export function anthropicBlocks(st: AnthropicState): Block[] {
  const content: Block[] = []
  for (const [, b] of [...st.blocks.entries()].sort((a, b) => a[0] - b[0])) {
    if (b.kind === 'thinking' && b.text.trim()) content.push({ type: 'thinking', text: b.text, ...(b.signature ? { signature: b.signature } : {}) })
    if (b.kind === 'text' && b.text) content.push({ type: 'text', text: b.text })
    if (b.kind === 'tool') {
      if (typeof b.name === 'string' && b.name) content.push({ type: 'tool_use', id: b.id || uid('call_'), name: b.name, input: parseArgs(b.json) })
      else if (b.id || b.json) content.push({ type: 'tool_use', id: b.id || uid('call_'), name: '__invalid_call', input: { __parse_error: 'استدعاء أداة وصل بلا اسم؛ أعد إرساله كاملاً بالاسم والمعطيات.' } })
    }
  }
  return content
}
