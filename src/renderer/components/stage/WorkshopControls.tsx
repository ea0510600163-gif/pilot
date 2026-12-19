import { useEffect, useState, useSyncExternalStore } from 'react'
import { Check, Redo2, Save, Undo2 } from 'lucide-react'
import { workshopDraft } from '@/lib/workshopDraft'
import { L, useLang } from '@/lib/i18n'
import { useStore } from '@/lib/store'

export function useWorkshop<T>(initial: T, write: (sid: string, text: string) => Promise<{ ok: boolean; message: string }>, encode: (value: T) => string | null = value => JSON.stringify(value, null, 2)) {
  const { lang } = useLang()
  const sid = useStore(s => s.sessionId)
  const [draft] = useState(() => workshopDraft(initial, encode, text => {
    if (!sid) throw new Error(L(lang, 'لا توجد جلسة', 'No session'))
    return write(sid, text)
  }, message => useStore.getState().notify(message, 'error')))
  const { value, status, canUndo, canRedo } = useSyncExternalStore(draft.subscribe, draft.snapshot)
  useEffect(() => () => { void draft.flush() }, [draft])
  const edit = (update: Parameters<typeof draft.edit>[0]) => {
    const el = document.activeElement
    draft.edit(update, el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el : undefined)
  }
  const labels = {
    idle: L(lang, 'بلا تغييرات', 'Unchanged'),
    saved: L(lang, 'تم الحفظ', 'Saved'),
    saving: L(lang, 'جارٍ الحفظ', 'Saving'),
    changed: L(lang, 'حفظ الآن', 'Save now'),
    invalid: L(lang, 'راجع الحقول', 'Check fields'),
    failed: L(lang, 'إعادة الحفظ', 'Retry save')
  }
  const controls = (
    <div className="wb-history" data-status={status}>
      <button type="button" className="icon-btn" disabled={!canUndo} title={L(lang, 'تراجع', 'Undo')} onClick={draft.undo}><Undo2 size={15} /></button>
      <button type="button" className="icon-btn" disabled={!canRedo} title={L(lang, 'إعادة', 'Redo')} onClick={draft.redo}><Redo2 size={15} /></button>
      <button type="button" className="wb-save" data-tour="workshop-save" disabled={status !== 'changed' && status !== 'failed'} onClick={() => void draft.flush()}>
        {status === 'saved' ? <Check size={14} /> : <Save size={14} />}
        <span aria-live="polite">{labels[status]}</span>
      </button>
    </div>
  )
  return { draft, value, edit, controls }
}
