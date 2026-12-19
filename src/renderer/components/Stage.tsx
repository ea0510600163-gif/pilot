import { Bot, Clapperboard, Code2, Eye, PanelLeftClose, PanelRightClose, ScrollText, TerminalSquare } from 'lucide-react'
import { useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import type { Tab, WorkbenchMode } from '@/lib/store'
import { useStore } from '@/lib/store'
import { useLang } from '@/lib/i18n'
import CodePane from '@/components/stage/CodePane'
import LogPane from '@/components/stage/LogPane'
import PreviewPane, { PreviewToolbar } from '@/components/stage/PreviewPane'
import TerminalPane from '@/components/stage/TerminalPane'
import WorkbenchPane from '@/components/stage/WorkbenchPane'

const ORDER: Tab[] = ['preview', 'workbench', 'code', 'terminal', 'log']

export default function Stage({ active = true, onClose, tour }: { active?: boolean; onClose?: () => void; tour?: { stage: Tab; workshop?: WorkbenchMode; computer?: boolean } }) {
  const { lang } = useLang()
  const project = useStore((s) => s.project)
  const preview = useStore((s) => s.preview)
  const currentTab = useStore((s) => s.tab)
  const tab = tour?.stage ?? currentTab
  const setTab = useStore((s) => s.setTab)
  const currentMode = useStore((s) => s.mode)
  const mode = tour ? (tour.computer ? 'agent' : 'studio') : currentMode
  const [runningProcs, setRunningProcs] = useState(0)
  const bar = useRef<HTMLDivElement>(null)

  const onTabKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const i = ORDER.indexOf(tab)
    if (i < 0) return
    const rtl = getComputedStyle(e.currentTarget).direction === 'rtl'
    const nextKey = rtl ? 'ArrowLeft' : 'ArrowRight'
    const prevKey = rtl ? 'ArrowRight' : 'ArrowLeft'
    const next = e.key === 'Home' ? 0
      : e.key === 'End' ? ORDER.length - 1
        : e.key === nextKey ? (i + 1) % ORDER.length
          : e.key === prevKey ? (i - 1 + ORDER.length) % ORDER.length
            : -1
    if (next < 0) return
    e.preventDefault()
    setTab(ORDER[next])
    bar.current?.querySelector<HTMLButtonElement>(`#stage-tab-${ORDER[next]}`)?.focus()
  }

  return (
    <section className="stage-workspace">
      <header className="stage-heading @container">
        <div className="flex min-w-0 items-center gap-2">
          {onClose && <button type="button" className="icon-btn stage-close" aria-label={lang === 'ar' ? 'إغلاق مساحة العمل' : 'Close workspace'} title={lang === 'ar' ? 'إغلاق مساحة العمل والتركيز على المحادثة' : 'Close the workspace and focus the chat'} onClick={onClose}>
            {lang === 'ar' ? <PanelLeftClose size={16} /> : <PanelRightClose size={16} />}
          </button>}
          <h2>{mode === 'agent' ? (lang === 'ar' ? 'التحكم بالكمبيوتر' : 'Computer control') : project?.name || (lang === 'ar' ? 'مساحة العمل' : 'Workspace')}</h2>
        </div>
        <div ref={bar} role="tablist" aria-label={lang === 'ar' ? 'ألواح المسرح' : 'Stage panels'} onKeyDown={onTabKey} className="seg min-w-0 max-w-full overflow-x-auto">
          <button id="stage-tab-preview" data-tour="stage-preview" role="tab" aria-selected={tab === 'preview'} aria-controls="stage-panel-preview" tabIndex={tab === 'preview' ? 0 : -1}
            className="seg-item shrink-0" title={mode === 'agent' ? (lang === 'ar' ? 'لوحة الإيجنت' : 'Agent panel') : (lang === 'ar' ? 'المعاينة' : 'Preview')} aria-label={mode === 'agent' ? (lang === 'ar' ? 'لوحة الإيجنت' : 'Agent panel') : (lang === 'ar' ? 'المعاينة' : 'Preview')} onClick={() => setTab('preview')}>
            {mode === 'agent' ? <Bot size={14} /> : <Eye size={14} />}
            <span className="@max-[420px]:hidden">{mode === 'agent' ? (lang === 'ar' ? 'الإيجنت' : 'Agent') : (lang === 'ar' ? 'المعاينة' : 'Preview')}</span>
            {preview.errors > 0 && <span className="size-1.5 rounded-full bg-coral" />}
          </button>
          <button id="stage-tab-workbench" data-tour="stage-workbench" role="tab" aria-selected={tab === 'workbench'} aria-controls="stage-panel-workbench" tabIndex={tab === 'workbench' ? 0 : -1}
            className="seg-item shrink-0" title={lang === 'ar' ? 'بيئة العمل' : 'Workbench'} aria-label={lang === 'ar' ? 'بيئة العمل' : 'Workbench'} onClick={() => setTab('workbench')}>
            <Clapperboard size={14} />
            <span className="@max-[420px]:hidden">{lang === 'ar' ? 'بيئة العمل' : 'Workbench'}</span>
          </button>
          <button id="stage-tab-code" data-tour="stage-code" role="tab" aria-selected={tab === 'code'} aria-controls="stage-panel-code" tabIndex={tab === 'code' ? 0 : -1}
            className="seg-item shrink-0" title={lang === 'ar' ? 'الكود' : 'Code'} aria-label={lang === 'ar' ? 'الكود' : 'Code'} onClick={() => setTab('code')}>
            <Code2 size={14} />
            <span className="@max-[420px]:hidden">{lang === 'ar' ? 'الكود' : 'Code'}</span>
          </button>
          <button id="stage-tab-terminal" data-tour="stage-terminal" role="tab" aria-selected={tab === 'terminal'} aria-controls="stage-panel-terminal" tabIndex={tab === 'terminal' ? 0 : -1}
            className="seg-item shrink-0" title={lang === 'ar' ? 'الطرفية' : 'Terminal'} aria-label={lang === 'ar' ? 'الطرفية' : 'Terminal'} onClick={() => setTab('terminal')}>
            <TerminalSquare size={14} />
            <span className="@max-[420px]:hidden">{lang === 'ar' ? 'الطرفية' : 'Terminal'}</span>
            {runningProcs > 0 && <span className="size-1.5 rounded-full bg-jade" />}
          </button>
          <button id="stage-tab-log" data-tour="stage-log" role="tab" aria-selected={tab === 'log'} aria-controls="stage-panel-log" tabIndex={tab === 'log' ? 0 : -1}
            className="seg-item shrink-0" title={lang === 'ar' ? 'سجل الوكيل' : 'Agent log'} aria-label={lang === 'ar' ? 'سجل الوكيل' : 'Agent log'} onClick={() => setTab('log')}>
            <ScrollText size={14} />
            <span className="@max-[420px]:hidden">{lang === 'ar' ? 'سجل الوكيل' : 'Agent log'}</span>
          </button>
        </div>
      </header>
      {tab === 'preview' && mode !== 'agent' && <div className="stage-toolbar @container" data-tour="preview-toolbar"><PreviewToolbar /></div>}
      <div className="stage-panel-area min-h-0 flex-1">
        <div id="stage-panel-preview" role="tabpanel" aria-labelledby="stage-tab-preview" tabIndex={0} className="h-full" hidden={tab !== 'preview'}><PreviewPane active={active} mode={mode} /></div>
        <div id="stage-panel-workbench" role="tabpanel" aria-labelledby="stage-tab-workbench" tabIndex={0} className="h-full" hidden={tab !== 'workbench'}><WorkbenchPane active={tab === 'workbench'} tourMode={tour?.workshop} /></div>
        <div id="stage-panel-code" role="tabpanel" aria-labelledby="stage-tab-code" tabIndex={0} className="h-full" hidden={tab !== 'code'}><CodePane /></div>
        <div id="stage-panel-terminal" role="tabpanel" aria-labelledby="stage-tab-terminal" tabIndex={0} className="h-full" hidden={tab !== 'terminal'}><TerminalPane onProcsChange={setRunningProcs} /></div>
        <div id="stage-panel-log" role="tabpanel" aria-labelledby="stage-tab-log" tabIndex={0} className="h-full" hidden={tab !== 'log'}><LogPane /></div>
      </div>
    </section>
  )
}
