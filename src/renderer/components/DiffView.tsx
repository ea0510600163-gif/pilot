import { useMemo } from 'react'
import { diffLines } from '@shared/diff'
import type { FileDiff } from '@shared/types'
import { useLang } from '@/lib/i18n'

const KIND_LABEL: Record<FileDiff['kind'], { ar: string; en: string }> = {
  create: { ar: 'أُنشئ', en: 'Created' },
  modify: { ar: 'عُدّل', en: 'Modified' },
  append: { ar: 'أُلحق', en: 'Appended' },
  delete: { ar: 'حُذف', en: 'Deleted' }
}

const MAX_DIFF_ROWS = 1500

export default function DiffView({ diff }: { diff: FileDiff }) {
  const { lang } = useLang()
  const allLines = useMemo(() => diffLines(diff.before, diff.after), [diff])
  const total = allLines.length
  const truncated = total > MAX_DIFF_ROWS
  const firstChange = truncated ? allLines.findIndex((l) => l.kind !== 'ctx') : -1
  const winStart = truncated && firstChange >= MAX_DIFF_ROWS ? Math.max(0, Math.min(firstChange - 20, total - MAX_DIFF_ROWS)) : 0
  const lines = allLines.slice(winStart, winStart + MAX_DIFF_ROWS)
  const winEnd = Math.min(total, winStart + MAX_DIFF_ROWS)
  return (
    <div className="mt-1 overflow-hidden rounded-xl border border-hair bg-bg" dir="ltr">
      <div className="flex items-center gap-2 border-b border-hair px-3 py-1.5 text-[11.5px]">
        <span className="font-medium text-mute">{KIND_LABEL[diff.kind][lang]}</span>
        <span className="mono min-w-0 flex-1 truncate text-faint" style={{ unicodeBidi: 'plaintext' }}>{diff.path}</span>
        <span className="num shrink-0 text-jade">+{diff.added}</span>
        <span className="num shrink-0 text-coral">−{diff.removed}</span>
      </div>
      <div className="max-h-96 overflow-auto">
        <table className="w-full border-collapse text-[11.5px]">
          <tbody>
            {lines.map((l, n) => (
              <tr key={n} className={l.kind === 'add' ? 'diff-add' : l.kind === 'del' ? 'diff-del' : undefined}>
                <td className="num diff-no w-10 select-none px-2 text-end align-top">{l.oldNo ?? ''}</td>
                <td className="num diff-no w-10 select-none px-2 text-end align-top">{l.newNo ?? ''}</td>
                <td className="diff-code whitespace-pre px-2 align-top">{l.text || ' '}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {truncated && (
          <p className="border-t border-hair px-3 py-1.5 text-[11px] text-faint">
            {lang === 'ar'
              ? winStart > 0 ? `عُرضت الأسطر ${winStart + 1}–${winEnd} من ${total} (تُخطّي ${winStart} سطر سياق قبل أول تغيير) — افتح الملف في الكود لرؤية الباقي.` : `عُرضت ${MAX_DIFF_ROWS} من ${total} سطراً — افتح الملف في الكود لرؤية الباقي.`
              : winStart > 0 ? `Showing lines ${winStart + 1}–${winEnd} of ${total} (skipped ${winStart} context lines before the first change) — open the file in Code to see the rest.` : `Showing ${MAX_DIFF_ROWS} of ${total} lines — open the file in Code to see the rest.`}
          </p>
        )}
      </div>
    </div>
  )
}
