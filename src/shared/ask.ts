import type { AskAnswer, AskQuestion } from './types'

const NO_CHOICE = '(لم يُختر شيء)'

export function askAnswerPayload(answers: AskAnswer[]): string {
  return JSON.stringify({
    answers: answers.map((a) => ({ id: a.id, choices: a.choices, note: a.note?.trim() ? a.note.trim() : undefined }))
  })
}

export function parseAskAnswers(raw: string): AskAnswer[] | null {
  const text = raw.trim()
  if (!text.startsWith('{')) return null
  try {
    const parsed = JSON.parse(text) as { answers?: unknown }
    if (!Array.isArray(parsed.answers)) return null
    const out: AskAnswer[] = []
    for (const item of parsed.answers) {
      if (!item || typeof item !== 'object') return null
      const o = item as Record<string, unknown>
      out.push({
        id: String(o.id ?? ''),
        choices: Array.isArray(o.choices) ? o.choices.filter((c): c is string => typeof c === 'string' && !!c.trim()) : [],
        note: typeof o.note === 'string' && o.note.trim() ? o.note.trim() : undefined
      })
    }
    return out
  } catch {
    return null
  }
}

export function askAnswerSummary(answers: AskAnswer[], questions: AskQuestion[]): string {
  return questions
    .map((q, idx) => {
      const a = answers.find((x) => x.id === q.id)
      const choices = a?.choices.length ? a.choices.join('، ') : NO_CHOICE
      return [
        `${idx + 1}) ${q.header ? `${q.header} — ` : ''}${q.question}`,
        `   الجواب: ${choices}`,
        a?.note ? `   ملاحظة: ${a.note}` : ''
      ]
        .filter(Boolean)
        .join('\n')
    })
    .join('\n')
}

export const NEXT_STEPS_TOOL = 'suggest_next'

export interface NextStep {
  label: string
  prompt: string
}

export function nextStepsOf(input: unknown): NextStep[] {
  const raw = input && typeof input === 'object' ? (input as { suggestions?: unknown }).suggestions : undefined
  const out: NextStep[] = []
  for (const item of Array.isArray(raw) ? raw : []) {
    if (!item || typeof item !== 'object') continue
    const o = item as Record<string, unknown>
    const label = String(o.label ?? '').replace(/\s+/g, ' ').trim().slice(0, 60)
    const prompt = String(o.prompt ?? '').trim().slice(0, 2000)
    if (label && prompt && !out.some((s) => s.label === label)) out.push({ label, prompt })
    if (out.length === 3) break
  }
  return out
}
