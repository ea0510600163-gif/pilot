import type { AppUpdate } from '@shared/ipc'
import { confirmAction } from './ConfirmDialog'
import { useStore } from '@/lib/store'
import { Download, RefreshCw, Bot, Code2, LayoutPanelLeft, MessageSquare, Minus, PanelLeft, Square, X } from 'lucide-react'
import type { WorkspaceLayout } from './WorkspaceRail'
import type { SessionMode } from '@shared/types'
import { useEffect, useState } from 'react'
import { L, useLang } from '@/lib/i18n'
import logoUrl from '@/assets/logo.png'

function UpdateButton() {
  const { lang } = useLang()
  const notify = useStore(s => s.notify)
  const [update, setUpdate] = useState<AppUpdate>(null)
  useEffect(() => {
    let current = true
    const off = window.nt.on<AppUpdate>('app:update', value => {
      current = false
      setUpdate(value)
    })
    void window.nt.app.updateState().then(value => { if (current) setUpdate(value) }).catch(console.error)
    return () => { current = false; off() }
  }, [])
  if (!update) return null
  const loading = update.phase === 'downloading'
  const ready = update.phase === 'ready'
  const label = loading ? L(lang, `تنزيل التحديث ${update.percent}%`, `Updating ${update.percent}%`)
    : ready ? L(lang, 'تحديث الآن', 'Update now') : L(lang, 'إعادة تنزيل التحديث', 'Retry update')
  const apply = async () => {
    if (ready && !await confirmAction({
      title: L(lang, `تحديث Pilot إلى ${update.version}`, `Update Pilot to ${update.version}`),
      message: L(lang, 'سيُغلق التطبيق ويُعاد تشغيله. احفظ عملك قبل المتابعة.', 'Pilot will close and restart. Save your work before continuing.'),
      confirmLabel: L(lang, 'تثبيت وإعادة تشغيل', 'Install and restart'),
      tone: 'brass'
    })) return
    const result = await window.nt.app.applyUpdate()
    if (result === 'busy') notify(L(lang, 'انتظر انتهاء المهام الجارية قبل التحديث.', 'Wait for running tasks to finish before updating.'), 'info')
    if (result === 'unavailable') setUpdate(await window.nt.app.updateState())
  }
  return <button type="button" className="btn btn-brass no-drag" title={`Pilot ${update.version}`} disabled={loading}
    onClick={() => void apply().catch(() => notify(L(lang, 'تعذّر بدء التحديث', 'Could not start the update'), 'error'))}>
    {loading ? <Download size={15} /> : <RefreshCw size={15} />} {label}
  </button>
}

function WindowControls() {
  const { lang } = useLang()
  const [max, setMax] = useState(false)
  useEffect(() => {
    void window.nt.window.isMaximized().then(setMax).catch(() => {})
    return window.nt.on<{ maximized: boolean }>('window:state', (s) => setMax(s.maximized))
  }, [])
  const minimizeLabel = L(lang, 'تصغير', 'Minimize')
  const maximizeLabel = max ? L(lang, 'استعادة', 'Restore') : L(lang, 'تكبير', 'Maximize')
  const closeLabel = L(lang, 'إغلاق إلى روبوت سطح المكتب', 'Close to desktop robot')
  return (
    <div className="no-drag flex h-full items-stretch">
      <button className="win-btn" title={minimizeLabel} aria-label={minimizeLabel} onClick={() => void window.nt.window.minimize()}><Minus size={15} /></button>
      <button className="win-btn" title={maximizeLabel} aria-label={maximizeLabel} onClick={() => { void window.nt.window.toggleMaximize().then(() => window.nt.window.isMaximized()).then(setMax).catch(() => {}) }}>
        <Square size={11} strokeWidth={2.4} />
      </button>
      <button className="win-btn" data-act="close" title={closeLabel} aria-label={closeLabel} onClick={() => void window.nt.window.close()}><X size={15} /></button>
    </div>
  )
}

export default function TopBar({ layout, onLayout, mode, onMode, agentRunning = false }: { layout: WorkspaceLayout; onLayout: (value: WorkspaceLayout) => void; mode: SessionMode; onMode: (m: SessionMode) => void; agentRunning?: boolean }) {
  const { lang } = useLang()
  return (
    <header
      className="studio-topbar drag"
      onDoubleClick={(e) => {
        if ((e.target as HTMLElement).closest('button, [role=button], input, select')) return
        void window.nt.window.toggleMaximize()
      }}
    >
      <div className="studio-brand no-drag">
        <span className="brand-symbol"><img src={logoUrl} width={31} height={31} className="brand-img" alt="" draggable={false} /></span>
        <span className="brand-wordmark" dir="ltr">Pilot</span>
      </div>

      <div className="layout-switch no-drag" role="group" aria-label={L(lang, 'وضع العمل', 'Work mode')}>
        {([['studio', Code2, L(lang, 'وضع Studio — برمجة ومشاريع', 'Studio mode — coding & projects')], ['agent', Bot, L(lang, 'إيجنت — تحكم كامل بالكمبيوتر', 'Agent — full computer control')] ] as const).map(([m, Icon, label]) => (
          <button key={m} className="icon-btn" data-active={mode === m} aria-pressed={mode === m} aria-label={label} title={label} disabled={m !== 'agent' && agentRunning} onClick={() => onMode(m)}>
            <Icon size={15} />
          </button>
        ))}
      </div>

      <div className="layout-switch no-drag" role="group" aria-label={L(lang, 'تخطيط مساحة العمل', 'Workspace layout')}>
        {([['split', LayoutPanelLeft, L(lang, 'مساحة متكاملة', 'Split view')], ['chat', MessageSquare, L(lang, 'تركيز المحادثة', 'Chat focus')], ['stage', PanelLeft, L(lang, 'تركيز مساحة العمل', 'Workspace focus')] ] as const).map(([m, Icon, label]) => {
          const chatBlocked = m === 'chat' && mode === 'agent'
          const fullLabel = chatBlocked ? `${label} — ${L(lang, 'غير متاح في وضع التحكم', 'unavailable in Agent mode')}` : label
          return (
            <button key={m} className="icon-btn" data-active={layout === m} aria-pressed={layout === m} aria-label={fullLabel} title={fullLabel} disabled={chatBlocked} onClick={() => onLayout(m)}>
              <Icon size={15} />
            </button>
          )
        })}
      </div>
      <span className="flex-1" />
      <UpdateButton />
      <WindowControls />
    </header>
  )
}
