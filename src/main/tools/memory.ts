import { NOTE_KINDS, type NoteKind } from '../agent/agentMemory'
import { forgetNote, notesLoadFailed, recallNotes, rememberNote } from '../agent/agentNotes'
import { Tool, fail, ok, schema } from './types'

const KIND_LABEL: Record<NoteKind, string> = { user: 'المستخدم', machine: 'الجهاز', lesson: 'درس' }
const LOAD_FAILED_TEXT = 'تعذّرت قراءة الذاكرة الدائمة من قاعدة البيانات (فشل تحميل) — ما يظهر الآن من نسخة فارغة مؤقتة لا يعكس المحفوظ فعلياً؛ أعد المحاولة بعد قليل.'

function noteKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export const memoryTools: Tool[] = [
  {
    name: 'memory',
    description:
      'Your permanent long-term memory (survives restarts and new sessions; the saved notes are shown to you in the LONG-TERM MEMORY section of the system prompt). ' +
      'action="remember": save one short, concrete fact (kind: "user" = user preferences/facts, "machine" = where things are on this PC and how apps behave, "lesson" = a trick that worked or a mistake to avoid). ' +
      'pinned=true only for what must never be forgotten. action="recall": search notes by keywords (empty query = most recent). action="forget": delete a note by id (e.g. "n3") or by a distinctive part of its text. action="list": show recent notes. ' +
      'This is the cross-session notebook, a different store from the memory_read/memory_write tools, which access the current project\'s .agent files (PROJECT.md, TODO.md, memory.json key-value facts) or global key-value preferences.',
    schema: schema(
      {
        action: { type: 'string', enum: ['remember', 'recall', 'forget', 'list'], description: 'Memory operation' },
        text: { type: 'string', description: 'For remember: the note text (one fact, keep it short — storage clips notes at 500 chars, in the user language)' },
        kind: { type: 'string', enum: ['user', 'machine', 'lesson'], description: 'For remember: note category (default "lesson")' },
        pinned: { type: 'boolean', description: 'For remember: keep this note permanently visible and never auto-delete it' },
        query: { type: 'string', description: 'For recall: keywords. For forget: note id or distinctive text' }
      },
      ['action']
    ),
    async run(i) {
      const act = String(i.action)
      if (act === 'remember') {
        const text = String(i.text ?? '').trim()
        if (!text) return fail('حدّد text: الملاحظة التي تريد حفظها.')
        const kind = NOTE_KINDS.includes(i.kind) ? (i.kind as NoteKind) : 'lesson'
        const r = rememberNote(kind, text, !!i.pinned)
        if (!r) return fail(notesLoadFailed() ? `${LOAD_FAILED_TEXT} لم تُحفظ الملاحظة.` : 'تعذّر حفظ الملاحظة (نص فارغ).')
        return ok(`${r.status === 'added' ? 'حُفظت' : 'حُدّثت'} الملاحظة [${r.note.id}|${KIND_LABEL[r.note.kind]}]${r.note.pinned ? ' (مثبّتة)' : ''}.`)
      }
      if (act === 'recall' || act === 'list') {
        const notes = recallNotes(act === 'list' ? '' : String(i.query ?? ''), act === 'list' ? 25 : 15)
        if (notesLoadFailed()) return fail(LOAD_FAILED_TEXT)
        if (!notes.length) return ok('لا توجد ملاحظات مطابقة.')
        return ok(notes.map((n) => `[${n.id}|${KIND_LABEL[n.kind]}${n.pinned ? '|مثبّتة' : ''}] ${n.text}`).join('\n'))
      }
      if (act === 'forget') {
        const q = String(i.query ?? '').trim()
        if (!q) return fail('حدّد query: معرّف الملاحظة أو جزء مميّز من نصها.')
        const n = forgetNote(q)
        if (n) return ok(`حُذفت ${n} ملاحظة.`)
        if (notesLoadFailed()) return fail(`${LOAD_FAILED_TEXT} لم يُحذف شيء.`)
        const k = noteKey(q)
        if (k.length >= 2) {
          const candidates = recallNotes(q, 300)
          const hits = candidates.filter((note) => noteKey(note.text).includes(k))
          const exact = candidates.some((note) => noteKey(note.text) === k)
          if (!exact && hits.length > 5)
            return fail(`رفضت الذاكرة الحذف الجماعي: المطابقة النصية لـ «${q}» تشمل ${hits.length} ملاحظات (أكثر من 5) فلم يُحذف شيء — الحذف النصي محدود عمداً بخمس ملاحظات كحد أقصى. احذف بالمعرّف الدقيق عبر action="list" ثم forget بالمعرّف، أو ضيّق query لجزء أميز يطابق أقل.`)
        }
        return fail('لم تُطابق أي ملاحظة — استخدم action="list" لرؤية المعرّفات ثم احذف بالمعرّف الدقيق (مثل n3).')
      }
      return fail(`إجراء غير معروف: ${act}`)
    }
  }
]
