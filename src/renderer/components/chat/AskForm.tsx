import { Check, Plus, Send } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { AskQuestion, ChatItem } from '@shared/types'
import { askAnswerPayload, askAnswerSummary } from '@shared/ask'
import { useStore } from '@/lib/store'
import { L, useLang } from '@/lib/i18n'

type AskItem = Extract<ChatItem, { kind: 'ask' }>
type Draft = { choices: string[]; note: string }
const EMPTY: Draft = { choices: [], note: '' }

function countLabel(n: number, lang: string): string {
  if (lang === 'ar') return n === 1 ? 'سؤال واحد' : n === 2 ? 'سؤالان' : `${n} أسئلة`
  return n === 1 ? '1 question' : `${n} questions`
}

export default function AskForm({ item }: { item: AskItem }) {
  const { lang } = useLang()
  const answer = useStore((s) => s.answer)
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const [notes, setNotes] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState(false)

  const questions = useMemo<AskQuestion[]>(
    () => item.questions?.length ? item.questions : [{ id: 'q1', question: item.question, options: item.options?.map((label) => ({ label })) }],
    [item]
  )
  const done = item.answered != null
  const draftOf = (id: string): Draft => drafts[id] ?? EMPTY

  const pick = (q: AskQuestion, label: string) => {
    setDrafts((prev) => {
      const cur = prev[q.id] ?? EMPTY
      const on = cur.choices.includes(label)
      const choices = q.multi ? (on ? cur.choices.filter((c) => c !== label) : [...cur.choices, label]) : on ? [] : [label]
      return { ...prev, [q.id]: { ...cur, choices } }
    })
  }

  const write = (id: string, note: string) => {
    setDrafts((prev) => ({ ...prev, [id]: { ...(prev[id] ?? EMPTY), note } }))
  }

  const answeredCount = questions.filter((q) => {
    const d = drafts[q.id]
    return !!d && (d.choices.length > 0 || d.note.trim() !== '')
  }).length
  const ready = answeredCount === questions.length

  const submit = async () => {
    if (!ready || busy) return
    setBusy(true)
    const answers = questions.map((q) => ({ id: q.id, choices: draftOf(q.id).choices, note: draftOf(q.id).note }))
    try {
      await answer(item.id, askAnswerPayload(answers), askAnswerSummary(answers, questions))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="ask-card rise" data-done={done} onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void submit() }}>
      <div className="ask-head">
        <span className="ask-tag">{L(lang, 'أسئلة تحتاج قرارك', 'Decisions needed')}</span>
        <span className="ask-count num">{countLabel(questions.length, lang)}</span>
      </div>
      {item.title && <p className="ask-title">{item.title}</p>}

      {done ? (
        <p className="ask-done">{item.answered || L(lang, 'لم تصل إجابة', 'No answer arrived')}</p>
      ) : (
        <>
          {questions.map((q, idx) => {
            const d = draftOf(q.id)
            const showNote = notes[q.id] || d.note !== ''
            return (
              <section key={q.id} className="ask-q">
                <div className="ask-q-head">
                  <span className="ask-q-num num">{idx + 1}</span>
                  <div className="min-w-0 flex-1">
                    {q.header && <span className="ask-q-header">{q.header}</span>}
                    <p className="ask-q-text">{q.question}</p>
                  </div>
                </div>
                {!!q.options?.length && (
                  <div className="ask-opts" role={q.multi ? 'group' : 'radiogroup'} aria-label={q.question}>
                    {q.options.map((o) => {
                      const on = d.choices.includes(o.label)
                      return (
                        <button
                          key={o.label}
                          type="button"
                          role={q.multi ? 'checkbox' : 'radio'}
                          aria-checked={on}
                          className="ask-opt"
                          data-on={on}
                          onClick={() => pick(q, o.label)}
                        >
                          <span className="ask-mark">{on && <Check size={10} strokeWidth={3.2} />}</span>
                          <span className="min-w-0 flex-1">
                            <span className="ask-opt-label">{o.label}</span>
                            {o.description && <span className="ask-opt-desc">{o.description}</span>}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                )}
                {showNote ? (
                  <textarea
                    dir="auto"
                    rows={2}
                    className="ask-note"
                    aria-label={L(lang, 'ملاحظة على هذا السؤال', 'Note on this question')}
                    placeholder={L(lang, 'اكتب ملاحظتك أو إجابتك الحرة…', 'Write your note or a free answer…')}
                    value={d.note}
                    onChange={(e) => write(q.id, e.target.value)}
                  />
                ) : (
                  <button type="button" className="ask-note-btn" onClick={() => setNotes((prev) => ({ ...prev, [q.id]: true }))}>
                    <Plus size={11} strokeWidth={2.6} /> {L(lang, 'إضافة ملاحظة', 'Add a note')}
                  </button>
                )}
              </section>
            )
          })}
          <div className="ask-foot">
            <span className="ask-progress">
              <span className="num">{answeredCount}</span> / <span className="num">{questions.length}</span> {L(lang, 'مُجابة', 'answered')}
            </span>
            <button type="button" className="btn btn-brass" disabled={!ready || busy} onClick={() => void submit()}>
              <Send size={13} /> {questions.length > 1 ? L(lang, 'إرسال الإجابات', 'Send answers') : L(lang, 'إرسال الإجابة', 'Send answer')}
            </button>
          </div>
        </>
      )}
    </div>
  )
}
