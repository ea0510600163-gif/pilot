type ResponsesCall = { id: string; name: string; args: string }

import type { LlmUsage } from './types'

interface ResponsesState {
  text: string
  calls: Map<number, ResponsesCall>
  usage: LlmUsage
  done: boolean
  maxTokens: boolean
  error?: string
  retryable?: boolean
  thinking: string
}

const RETRYABLE = /overload|rate|busy|timeout|temporar|unavailable/i

export function newResponsesState(): ResponsesState {
  return { text: '', calls: new Map(), usage: { input: 0, output: 0 }, done: false, maxTokens: false, thinking: '' }
}

function setError(st: ResponsesState, msg: unknown): void {
  const s = typeof msg === 'string' ? msg : JSON.stringify(msg)
  st.error = `خطأ من المزود: ${s}`
  st.retryable = RETRYABLE.test(s)
}

export function reduceResponses(st: ResponsesState, j: any, onText: (s: string) => void, onThinking?: (s: string) => void, onToolStart?: (id: string, name: string) => void): void {
  const type = j?.type
  if (type === 'error') {
    setError(st, j.message ?? j.error?.message ?? j.error ?? 'خطأ غير معروف')
    return
  }
  if (type === 'response.output_text.delta') {
    if (typeof j.delta === 'string' && j.delta) {
      st.text += j.delta
      onText(j.delta)
    }
    return
  }
  if (type === 'response.reasoning_summary_text.delta' || type === 'response.reasoning_text.delta') {
    if (typeof j.delta === 'string' && j.delta) {
      st.thinking += j.delta
      onThinking?.(j.delta)
    }
    return
  }
  if (type === 'response.output_item.added') {
    if (j.item?.type === 'function_call') {
      const idx = j.output_index ?? st.calls.size
      const id = j.item.call_id || j.item.id || ''
      const cur = st.calls.get(idx)
      const args = typeof j.item.arguments === 'string' && j.item.arguments ? j.item.arguments : (cur?.args ?? '')
      st.calls.set(idx, { id: id || cur?.id || '', name: j.item.name || cur?.name || '', args })
      if (id && j.item.name) onToolStart?.(id, j.item.name)
    }
    return
  }
  if (type === 'response.function_call_arguments.delta') {
    const idx = j.output_index ?? 0
    const cur = st.calls.get(idx) ?? { id: '', name: '', args: '' }
    if (typeof j.delta === 'string') cur.args += j.delta
    st.calls.set(idx, cur)
    return
  }
  if (type === 'response.output_item.done') {
    if (j.item?.type === 'function_call') {
      const idx = j.output_index ?? 0
      const cur = st.calls.get(idx) ?? { id: '', name: '', args: '' }
      const args = typeof j.item.arguments === 'string' && j.item.arguments.length ? j.item.arguments : cur.args
      st.calls.set(idx, { id: j.item.call_id || j.item.id || cur.id, name: j.item.name || cur.name, args })
    }
    return
  }
  if (type === 'response.completed' || type === 'response.incomplete' || type === 'response.failed') {
    const r = j.response ?? {}
    if (r.usage) {
      const cached = r.usage.input_tokens_details?.cached_tokens
      const hasCached = typeof cached === 'number' && Number.isFinite(cached) && cached > 0
      if (typeof r.usage.input_tokens === 'number' && Number.isFinite(r.usage.input_tokens)) {
        st.usage.input = Math.max(0, r.usage.input_tokens)
        if (hasCached) st.usage.input = Math.max(0, st.usage.input - cached)
      }
      if (typeof r.usage.output_tokens === 'number' && Number.isFinite(r.usage.output_tokens)) st.usage.output = Math.max(0, r.usage.output_tokens)
      if (hasCached) st.usage.cachedRead = cached
    }
    if (type === 'response.failed') {
      setError(st, r.error?.message ?? r.error ?? 'فشل الرد')
      return
    }
    if (type === 'response.incomplete') {
      if (r.incomplete_details?.reason === 'max_output_tokens') st.maxTokens = true
      else {
        setError(st, `response incomplete: ${typeof r.incomplete_details?.reason === 'string' ? r.incomplete_details.reason : 'unknown'}`)
        return
      }
    }
    if (Array.isArray(r.output)) {
      let fullText = ''
      for (const it of r.output)
        if (it?.type === 'message' && Array.isArray(it.content))
          for (const p of it.content)
            if (p?.type === 'output_text' && typeof p.text === 'string') fullText += p.text
      if (fullText) {
        const suffix = !st.text ? fullText : fullText.startsWith(st.text) ? fullText.slice(st.text.length) : ''
        if (suffix) { st.text += suffix; onText(suffix) }
      }
      let fullThinking = ''
      for (const it of r.output)
        if (it?.type === 'reasoning' && Array.isArray(it.summary))
          for (const s of it.summary)
            if (s?.type === 'summary_text' && typeof s.text === 'string') fullThinking += s.text
      if (fullThinking) {
        const suffix = !st.thinking ? fullThinking : fullThinking.startsWith(st.thinking) ? fullThinking.slice(st.thinking.length) : ''
        if (suffix) { st.thinking += suffix; onThinking?.(suffix) }
      }
      const used = new Set<number>()
      const next = new Map<number, ResponsesCall>()
      let k = 0
      for (const it of r.output) {
        if (it?.type === 'function_call') {
          const id = it.call_id || it.id || ''
          const finalArgs = typeof it.arguments === 'string' ? it.arguments : ''
          const entries = [...st.calls.entries()].filter(([kk]) => !used.has(kk))
          const byId = id ? entries.find(([, c]) => c.id === id) : undefined
          const byNameArgs = entries.find(([, c]) => !!it.name && c.name === it.name && finalArgs.length > 0 && c.args === finalArgs)
          const byIndex = entries.find(([kk]) => kk === k)
          const hit = byId ?? byNameArgs ?? byIndex
          if (hit) used.add(hit[0])
          const cur = hit?.[1]
          next.set(k, {
            id: id || cur?.id || '',
            name: it.name || cur?.name || '',
            args: finalArgs.length ? finalArgs : (cur?.args ?? '')
          })
        }
        k++
      }
      st.calls = next
    }
    st.done = true
  }
}
