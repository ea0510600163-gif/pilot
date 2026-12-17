import type { Block, LlmUsage, Msg, MsgOrigin } from '../providers/types'

const COMPACTION_HEADER = '[ملخص تلقائي لما سبق — ضُغط السياق]'

export function contextTokensOf(usage: LlmUsage): number {
  return Math.max(0, usage.input || 0) + Math.max(0, usage.cachedRead || 0) + Math.max(0, usage.cacheWrite || 0)
}

function weightedChars(text: string): number {
  let wide = 0
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) > 127) wide++
  return (text.length - wide) / 3.2 + wide / 2
}

export function estimateTokens(system: string, msgs: Msg[], toolsChars = 0): number {
  let total = weightedChars(system) + toolsChars / 3.2
  let images = 0
  for (const m of msgs)
    for (const b of m.content) {
      if (b.type === 'text') total += weightedChars(b.text)
      else if (b.type === 'thinking') total += weightedChars(b.text)
      else if (b.type === 'tool_use') total += weightedChars(b.name + JSON.stringify(b.input ?? {}))
      else if (b.type === 'tool_result') {
        total += weightedChars(b.content)
        images += b.images?.length ?? 0
      } else images++
    }
  return Math.ceil(total) + images * 1500
}

function clipToolInput(v: unknown, max: number, depth = 0): { value: unknown; changed: boolean } {
  if (typeof v === 'string') {
    if (v.length <= max) return { value: v, changed: false }
    const head = Math.floor(max * 0.6)
    const tail = Math.floor(max * 0.3)
    return { value: `${v.slice(0, head)}\n[… اقتُطع من سياق قديم — ${v.length} حرفاً …]\n${v.slice(-tail)}`, changed: true }
  }
  if (depth > 5 || !v || typeof v !== 'object') return { value: v, changed: false }
  let changed = false
  if (Array.isArray(v)) {
    const out = v.map((x) => {
      const r = clipToolInput(x, max, depth + 1)
      changed = changed || r.changed
      return r.value
    })
    return { value: changed ? out : v, changed }
  }
  const out: Record<string, unknown> = {}
  for (const [k, x] of Object.entries(v)) {
    const r = clipToolInput(x, max, depth + 1)
    changed = changed || r.changed
    out[k] = r.value
  }
  return { value: changed ? out : v, changed }
}

const CUT_SLACK = 160
const ERROR_RESULT_LIMIT = 4000
const ERROR_RESULT_LIMIT_HARD = 1200
const MAX_PRESERVED_ERROR_CHARS = 12000
const SUMMARY_MIN_CHARS = 300
const SUMMARY_MIN_PATHS = 2

const PATH_RE = /[A-Za-z0-9_~.\\/:-][A-Za-z0-9_~.\\/:-]*\.[A-Za-z0-9]{1,5}\b/g

function extractPaths(text: string): string[] {
  return [...new Set(text.match(PATH_RE) ?? [])]
}

export function shrinkOld(msgs: Msg[], keepRecent = 8, hard = false): boolean {
  const limit = hard ? 1200 : 2500
  const errorLimit = hard ? ERROR_RESULT_LIMIT_HARD : ERROR_RESULT_LIMIT
  let errorBudget = MAX_PRESERVED_ERROR_CHARS
  const toolName = new Map<string, string>()
  for (const m of msgs)
    for (const b of m.content)
      if (b.type === 'tool_use') toolName.set(b.id, b.name)
  const cut = msgs.length - keepRecent
  let changed = false
  const cutNote = (i: number, id: string, n: number, kind: string): string =>
    `[... ${kind} (أداة ${toolName.get(id) ?? '؟'}، خطوة ${i}، ${n} حرفاً) ...]`
  const middleCut = (b: Extract<Block, { type: 'tool_result' }>, i: number, window: number, kind: string): void => {
    const orig = b.content
    if (/\[\.\.\. [^\]]*حرفاً\) \.\.\.\]/.test(orig)) return
    const head = Math.floor(window * 0.6)
    const tail = Math.floor(window * 0.3)
    b.content = `${orig.slice(0, head)}\n${cutNote(i, b.tool_use_id, orig.length, kind)}\n${orig.slice(-tail)}`
    changed = true
  }
  for (let i = 0; i < cut; i++) {
    const effectiveLimit = hard
      ? Math.round(limit * (0.5 + 0.5 * (i / cut)))
      : limit
    for (const b of msgs[i].content) {
      if (b.type === 'tool_use') {
        const clipped = clipToolInput(b.input, effectiveLimit)
        if (clipped.changed) {
          b.input = clipped.value
          changed = true
        }
        continue
      }
      if (b.type !== 'tool_result') continue
      if (b.images?.length) {
        b.images = undefined
        b.content += '\n[لقطة شاشة قديمة حُذفت من السياق]'
        changed = true
      }
      if (!b.is_error && b.content.length > effectiveLimit + CUT_SLACK) {
        middleCut(b, i, effectiveLimit, 'نتيجة قديمة مقتطعة')
      }
    }
  }
  for (let i = 0; i < cut; i++) {
    for (const b of msgs[i].content) {
      if (b.type !== 'tool_result' || !b.is_error) continue
      if (b.content.length <= errorLimit + CUT_SLACK && b.content.length <= errorBudget) {
        errorBudget -= b.content.length
        continue
      }
      middleCut(b, i, errorLimit, 'نتيجة خطأ قديمة مقتطعة — راجع السجل الكامل')
    }
  }
  let keepThinking = true
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i]
    if (m.role !== 'assistant' || !m.content.some((b) => b.type === 'thinking')) continue
    if (keepThinking) {
      keepThinking = false
      continue
    }
    for (const b of m.content) {
      if (b.type === 'thinking' && !b.signature && b.text.length > 700) {
        b.text = `${b.text.slice(0, 700)}\n[… مقتطف تفكير قديم …]`
        changed = true
      }
    }
  }
  return changed
}

export function dropStaleImages(msgs: Msg[]): boolean {
  let kept = 0
  let changed = false
  for (let i = msgs.length - 1; i >= 0; i--) {
    const content = msgs[i].content
    for (let j = content.length - 1; j >= 0; j--) {
      const b = content[j]
      if (b.type === 'tool_result' && b.images?.length) {
        if (kept < 2) kept++
        else {
          b.images = undefined
          b.content += '\n[لقطة قديمة حُذفت]'
          changed = true
        }
      } else if (b.type === 'image' && b.context) {
        if (kept < 2) kept++
        else {
          content[j] = { type: 'text', text: '[لقطة قديمة حُذفت من السياق]', context: true }
          changed = true
        }
      }
    }
  }
  return changed
}

export function persistable(m: Msg): Msg {
  return { role: m.role, at: m.at, origin: m.origin, content: m.content.map((b): Block => (b.type === 'tool_result' && b.images ? { ...b, images: undefined, content: b.images.length ? b.content + '\n[لقطة شاشة]' : b.content } : b)) }
}

export const USER_IMAGE_PERSIST_CAP = 12
const STRIPPED_USER_IMAGE = '[صورة مرفقة أقدم حُذفت من التخزين — أحدث الصور محفوظة]'

export function persistableAll(msgs: Msg[]): Msg[] {
  const out = msgs.map(persistable)
  let kept = 0
  for (let i = out.length - 1; i >= 0; i--) {
    const m = out[i]
    for (let j = m.content.length - 1; j >= 0; j--) {
      if (m.content[j].type !== 'image') continue
      if (kept < USER_IMAGE_PERSIST_CAP) kept++
      else m.content[j] = { type: 'text', text: STRIPPED_USER_IMAGE }
    }
  }
  return out
}

const LEGACY_SYSTEM_PREFIXES = ['The human has taken over', 'قُطع ردك عند حد الإخراج', 'ردّك السابق كان فارغاً']

export function originOf(m: Msg): MsgOrigin {
  if (m.origin) return m.origin
  if (m.content.some((b) => b.type === 'tool_result')) return 'tool'
  const first = m.content[0]
  if (first?.type !== 'text') return 'human'
  if (first.text.startsWith(COMPACTION_HEADER)) return 'compaction'
  return LEGACY_SYSTEM_PREFIXES.some((p) => first.text.startsWith(p)) ? 'system' : 'human'
}

interface UserRequest {
  index: number
  text: string
  images: { mediaType: string; data: string }[]
}

export function lastUserRequest(msgs: Msg[]): UserRequest | null {
  for (let k = msgs.length - 1; k >= 0; k--) {
    const m = msgs[k]
    if (m.role !== 'user' || originOf(m) !== 'human') continue
    return {
      index: k,
      text: m.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim(),
      images: m.content.flatMap((b) => (b.type === 'image' ? [{ mediaType: b.mediaType, data: b.data }] : []))
    }
  }
  return null
}

function transcript(msgs: Msg[], maxChars = 100000): string {
  const lines: string[] = []
  for (const m of msgs) {
    for (const b of m.content) {
      if (b.type === 'text') lines.push(`${m.role === 'assistant' ? 'الوكيل' : originOf(m) === 'human' ? 'المستخدم' : 'النظام'}: ${b.text.slice(0, 1500)}`)
      else if (b.type === 'thinking') lines.push(`تفكير الوكيل: ${b.text.slice(0, 300).replace(/\n+/g, ' ')}`)
      else if (b.type === 'tool_use') lines.push(`→ ${b.name}(${JSON.stringify(b.input).slice(0, 220)})`)
      else if (b.type === 'tool_result') {
        const c = b.content
        const excerpt = c.length > 420 ? `${c.slice(0, 260)} … ${c.slice(-160)}` : c
        lines.push(`← ${b.is_error ? '[خطأ] ' : ''}${excerpt.replace(/\n+/g, ' ⏎ ')}`)
      }
    }
  }
  const all = lines.join('\n')
  return all.length <= maxChars ? all : all.slice(0, maxChars * 0.35) + '\n[... جزء أوسط محذوف ...]\n' + all.slice(-maxChars * 0.65)
}

const SUMMARY_PROMPT = `The text below is the working history of an autonomous coding agent that needs to continue seamlessly. A useful compressed record is a dense summary (max ~900 words) in the same language as the user's messages, as bullet sections:
1. الهدف: what the user asked plus any later changes or preferences.
2. القرارات: stack, design identity, architecture decisions and their reasons.
3. المنجز: files created or changed (exact paths), features done, commands that worked (exact).
4. الأخطاء: problems hit, root causes, what fixed them.
5. الحالة الحالية: what is running (processes, ports), what is verified and what is not.
6. الخطوة التالية: the concrete next actions.
7. حالة الشاشة والجلسة (عند وجودها): the active window/app, the last click/type/key result, cursor and robot-hand positions, element refs or state ids that are still valid, any pending dialog, and the latest outcome codes (effect_evidence / actionSent / retry markers) verbatim.
Exact file paths, commands, ports and relevant error messages are preserved.`

function splitForCompaction(msgs: Msg[], keep = 10): { old: Msg[]; recent: Msg[] } | null {
  if (msgs.length <= keep + 2) return null
  for (let i = msgs.length - keep; i >= 2; i--) {
    if (msgs[i].role === 'assistant') return { old: msgs.slice(0, i), recent: msgs.slice(i) }
  }
  return null
}

function originalRequestOf(msgs: Msg[]): string {
  const first = msgs[0]
  const block = first?.content.find((b) => b.type === 'text') as { text: string } | undefined
  const text = block?.text ?? ''
  if (first && originOf(first) === 'compaction') {
    const marker = 'الطلب الأصلي: '
    const at = text.indexOf(marker)
    if (at >= 0) {
      const rest = text.slice(at + marker.length)
      const end = rest.indexOf('\n\n')
      return (end >= 0 ? rest.slice(0, end) : rest).trim()
    }
  }
  return text
}

export async function buildCompacted(msgs: Msg[], summarize: (prompt: string, text: string) => Promise<string>, keep = 10): Promise<Msg[] | null> {
  const parts = splitForCompaction(msgs, keep)
  if (!parts) return null
  const firstText = originalRequestOf(msgs)
  const oldText = transcript(parts.old)
  const summary = await summarize(SUMMARY_PROMPT, oldText)
  const s = summary.trim()
  if (!s || s === '(ملخص فارغ)') return null
  const paths = extractPaths(oldText)
  if (paths.length >= SUMMARY_MIN_PATHS) {
    if (s.length < SUMMARY_MIN_CHARS) return null
    if (paths.filter((p) => s.includes(p)).length < 1) return null
  }
  const text = `${COMPACTION_HEADER}\nالطلب الأصلي: ${firstText.slice(0, 3000)}\n\n${summary}\n\n(الحالة الحالية محفوظة؛ التفاصيل الكاملة في .agent/PROJECT.md وTODO.md.)`
  const recent = parts.recent.map((m) => {
    if (!m.content.some((b) => b.type === 'thinking' && b.signature)) return m
    return {
      ...m,
      content: m.content.map((b) => {
        if (b.type !== 'thinking' || !b.signature) return b
        const copy = { ...b }
        delete copy.signature
        return copy
      })
    }
  })
  return [{ role: 'user', origin: 'compaction', content: [{ type: 'text', text }] }, ...recent]
}
