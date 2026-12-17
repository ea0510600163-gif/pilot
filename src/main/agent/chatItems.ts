import type { ChatItem } from '@shared/types'
import { type Block, type Msg, opaqueReasoning } from '../providers/types'
import { originOf } from './context'
import { normalizeTodoStatus } from '@shared/types'

const MAX_ITEM_CHARS = 6000

export function promoteReasoningAnswer(content: Block[]): Block[] {
  if (content.some((b) => b.type === 'tool_use')) return content
  if (content.some((b) => b.type === 'text' && b.text.trim())) return content
  const joined = content
    .filter((b): b is Extract<Block, { type: 'thinking' }> => b.type === 'thinking')
    .map((b) => b.text)
    .filter((t) => t.trim() && opaqueReasoning(t) !== true)
    .join('\n\n')
    .trim()
  return joined ? [{ type: 'text', text: joined }] : content
}

export function toChatItems(msgs: Msg[]): ChatItem[] {
  const results = new Map<string, { content: string; is_error?: boolean }>()
  for (const m of msgs) for (const b of m.content) if (b.type === 'tool_result') results.set(b.tool_use_id, b)
  const items: ChatItem[] = []
  let n = 0
  let curTask: string | undefined
  let curTaskText = ''
  const applyPlan = (rawItems: unknown) => {
    const raw = Array.isArray(rawItems) ? (rawItems as { text: string; status: string }[]) : []
    const list = raw.map((x) => ({ text: x.text, status: normalizeTodoStatus(x.status) }))
    const doingIdx = list.findIndex((x) => x.status === 'doing')
    if (doingIdx < 0) {
      if (curTask) items.push({ kind: 'task', id: `k${n++}`, text: curTaskText, status: 'done' })
      curTask = undefined
      curTaskText = ''
      return
    }
    const nextKey = `t${doingIdx}`
    const nextText = list[doingIdx].text
    if (curTask && nextKey !== curTask) {
      items.push({ kind: 'task', id: `k${n++}`, text: curTaskText, status: 'done' })
      items.push({ kind: 'task', id: `k${n++}`, text: nextText, status: 'start' })
    } else if (!curTask) {
      items.push({ kind: 'task', id: `k${n++}`, text: nextText, status: 'start' })
    }
    curTask = nextKey
    curTaskText = nextText
  }
  for (let mi = 0; mi < msgs.length; mi++) {
    const m = msgs[mi]
    if (m.role === 'user') {
      const origin = originOf(m)
      if (origin === 'compaction') {
        items.push({ kind: 'notice', id: `n${n++}`, level: 'info', text: 'جرى تلخيص الجزء القديم من المحادثة لتوفير السياق.', task: curTask, taskText: curTaskText })
        continue
      }
      if (origin !== 'human') continue
      const own = m.content.filter((b) => !(b.type === 'text' || b.type === 'image') || !b.context)
      const text = own.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text).join('\n').trim()
      const images = own.flatMap((b) => (b.type === 'image' ? [`data:${b.mediaType};base64,${b.data}`] : []))
      if (!text && !images.length) continue
      const steer = /^\[توجيه من المستخدم[^\]]*\]/.test(text)
      items.push({ kind: 'user', id: `u${n++}`, text: text.replace(/^\[توجيه من المستخدم[^\]]*\]\s*/gm, ''), images: images.length ? images : undefined, at: m.at, msg: mi, ...(steer ? { steer } : {}) })
    } else {
      const hasThinking = m.content.some((b) => b.type === 'thinking' && b.text.trim() && opaqueReasoning(b.text) !== true)
      const hasText = m.content.some((b) => b.type === 'text' && b.text.trim())
      const hasToolUse = m.content.some((b) => b.type === 'tool_use')
      const promoteThinking = hasThinking && !hasText && !hasToolUse
      for (const b of m.content) {
        if (b.type === 'thinking' && b.text.trim() && opaqueReasoning(b.text) !== true) {
          const text = b.text.length > MAX_ITEM_CHARS ? `${b.text.slice(0, MAX_ITEM_CHARS)}…` : b.text
          if (promoteThinking) items.push({ kind: 'assistant', id: `a${n++}`, text, task: curTask, taskText: curTaskText })
          else items.push({ kind: 'thinking', id: `h${n++}`, text, task: curTask, taskText: curTaskText })
        } else if (b.type === 'text' && b.text.trim()) items.push({ kind: 'assistant', id: `a${n++}`, text: b.text, task: curTask, taskText: curTaskText })
        else if (b.type === 'tool_use') {
          const r = results.get(b.id)
          items.push({ kind: 'tool', id: b.id, name: b.name, input: b.input, status: r ? (r.is_error ? 'error' : 'ok') : 'error', output: r?.content.slice(0, 6000) ?? 'لم تكتمل', task: curTask, taskText: curTaskText })
          if (b.name === 'todo_write') applyPlan((b.input as { items?: unknown } | undefined)?.items)
          else if (b.name === 'progress') {
            const inp = (b.input ?? {}) as { plan?: unknown; done?: unknown }
            const plan = Array.isArray(inp.plan) ? inp.plan.map(String) : []
            const doneSet = new Set(Array.isArray(inp.done) ? inp.done.map(Number) : [])
            let doingAssigned = false
            applyPlan(plan.map((text, idx) => ({ text, status: doneSet.has(idx) ? 'done' : !doingAssigned ? ((doingAssigned = true), 'doing') : 'pending' })))
          }
        }
      }
    }
  }
  if (curTask) items.push({ kind: 'task', id: `k${n++}`, text: curTaskText, status: 'done' })
  return items
}
