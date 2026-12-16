import { CircleCheck, ExternalLink, LoaderCircle, Monitor, MonitorPlay, RefreshCw, Smartphone, Tablet, TriangleAlert, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import type { DeviceKind } from '@shared/types'
import { useStore } from '@/lib/store'
import { L, useLang } from '@/lib/i18n'
import { toolMeta } from '@/lib/toolMeta'
import { useOverlayOpen } from '@/lib/overlay'
import AgentConsole from '@/components/computer/AgentConsole'

type PreviewSequenceWindow = Window & { __ntPreviewBoundsSequence?: number }

function nextPreviewBoundsSequence(): number {
  const target = window as PreviewSequenceWindow
  target.__ntPreviewBoundsSequence = (target.__ntPreviewBoundsSequence ?? 0) + 1
  return target.__ntPreviewBoundsSequence
}

function compactUrl(raw: string): string {
  if (!raw) return ''
  try {
    const u = new URL(raw)
    return u.pathname === '/' ? u.host : `${u.host}${u.pathname}`
  } catch {
    return raw
  }
}

function ClosePreviewButton() {
  const { lang } = useLang()
  const preview = useStore((s) => s.preview)
  const closePreview = useStore((s) => s.closePreview)
  if (!preview.open) return null
  return (
    <button
      className="icon-btn no-drag shrink-0"
      onClick={() => void closePreview().catch(() => useStore.getState().notify(lang === 'ar' ? 'تعذّر إغلاق المعاينة' : 'Could not close the preview', 'warn'))}
      aria-label={lang === 'ar' ? 'إغلاق المعاينة' : 'Close preview'}
      title={lang === 'ar' ? 'إغلاق المعاينة' : 'Close preview'}
    >
      <X size={16} />
    </button>
  )
}

export function PreviewToolbar() {
  const { lang } = useLang()
  const preview = useStore((s) => s.preview)
  const sessionId = useStore((s) => s.sessionId)
  const [devOpen, setDevOpen] = useState(false)
  const devWrap = useRef<HTMLDivElement>(null)
  const devBtn = useRef<HTMLButtonElement>(null)
  const devMenu = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!devOpen) return
    const onDown = (e: PointerEvent) => { if (!devWrap.current?.contains(e.target as Node)) setDevOpen(false) }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setDevOpen(false); devBtn.current?.focus() } }
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('pointerdown', onDown); document.removeEventListener('keydown', onKey) }
  }, [devOpen])

  useEffect(() => {
    if (!devOpen) return
    const items = [...(devMenu.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]') ?? [])]
    ;(items.find((i) => i.getAttribute('aria-checked') === 'true') ?? items[0])?.focus()
  }, [devOpen])

  const onDevMenuKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Tab') { setDevOpen(false); return }
    const items = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')]
    const i = items.indexOf(document.activeElement as HTMLButtonElement)
    if (i < 0) return
    const next = e.key === 'ArrowDown' ? (i + 1) % items.length
      : e.key === 'ArrowUp' ? (i - 1 + items.length) % items.length
        : e.key === 'Home' ? 0
          : e.key === 'End' ? items.length - 1
            : -1
    if (next < 0) return
    e.preventDefault()
    items[next]?.focus()
  }

  const dev: { id: DeviceKind; icon: typeof Monitor; label: string }[] = [
    { id: 'mobile', icon: Smartphone, label: lang === 'ar' ? 'جوال' : 'Mobile' },
    { id: 'tablet', icon: Tablet, label: lang === 'ar' ? 'تابلت' : 'Tablet' },
    { id: 'desktop', icon: Monitor, label: lang === 'ar' ? 'ديسكتوب' : 'Desktop' }
  ]

  const ipcFail = () => useStore.getState().notify(lang === 'ar' ? 'تعذّر تنفيذ الإجراء في المعاينة' : 'Preview action failed', 'warn')

  const onDevice = (d: DeviceKind) => {
    void window.nt.preview.setDevice(d).catch(ipcFail)
  }

  return (
    <div className="flex min-w-0 flex-1 items-center gap-1.5">
      <div ref={devWrap} className="relative flex shrink-0 items-center gap-1.5">
        <div className="flex items-center gap-1.5 @max-[560px]:hidden">
          {dev.map((d) => (
            <button key={d.id} className="icon-btn" data-active={preview.device === d.id} aria-pressed={preview.device === d.id} title={d.label} aria-label={d.label} onClick={() => onDevice(d.id)}>
              <d.icon size={16} />
            </button>
          ))}
        </div>
        <span className="@min-[561px]:hidden">
          <button ref={devBtn} className="icon-btn" aria-haspopup="menu" aria-expanded={devOpen} aria-controls="preview-device-menu" aria-label={lang === 'ar' ? 'نوع الجهاز' : 'Device type'} title={lang === 'ar' ? 'نوع الجهاز' : 'Device type'} onClick={() => setDevOpen((o) => !o)} onKeyDown={(e) => { if (e.key === 'ArrowDown') { e.preventDefault(); setDevOpen(true) } }}>
            <Monitor size={16} />
          </button>
        </span>
        {devOpen && (
          <div ref={devMenu} id="preview-device-menu" role="menu" aria-label={lang === 'ar' ? 'نوع الجهاز' : 'Device type'} className="pop absolute start-0 top-full z-30 mt-1 min-w-[9rem] p-1" onKeyDown={onDevMenuKey}>
            {dev.map((d) => (
              <button key={d.id} role="menuitemradio" aria-checked={preview.device === d.id} tabIndex={-1} className="row-hover flex w-full items-center gap-2 px-2 py-1.5 text-start t-sm" onClick={() => { onDevice(d.id); setDevOpen(false); devBtn.current?.focus() }}>
                <d.icon size={14} className="shrink-0" />
                <span className="min-w-0 flex-1">{d.label}</span>
                {preview.device === d.id && <CircleCheck size={13} className="shrink-0 text-brass-hi" />}
              </button>
            ))}
          </div>
        )}
      </div>
      <button className="icon-btn shrink-0" title={lang === 'ar' ? 'إعادة التحميل' : 'Reload'} aria-label={lang === 'ar' ? 'إعادة التحميل' : 'Reload'} disabled={!preview.open} onClick={() => void window.nt.preview.reload().catch(ipcFail)}>
        <RefreshCw size={15} className={preview.loading ? 'spin' : ''} />
      </button>
      <div className="mono mx-1 flex h-[26px] min-w-0 flex-1 items-center gap-2 rounded-lg border border-hair bg-surface px-3 t-xs text-mute @max-[560px]:px-2">
        {preview.loading && <LoaderCircle size={12} className="spin shrink-0 text-brass" />}
        <span className="truncate @max-[560px]:hidden" dir="ltr">{preview.url}</span>
        <span className="truncate @min-[561px]:hidden" dir="ltr">{compactUrl(preview.url) || preview.title}</span>
      </div>
      {preview.errors > 0 && (
        <button
          type="button"
          className="badge badge-action shrink-0"
          data-tone="coral"
          title={L(lang, `${preview.errors} أخطاء في الصفحة — اضغط ليصلحها الوكيل`, `${preview.errors} errors on the page — click to have the agent fix them`)}
          aria-label={L(lang, `إصلاح ${preview.errors} أخطاء في الصفحة`, `Fix ${preview.errors} page errors`)}
          onClick={() => void useStore.getState().send(L(lang, `ظهرت ${preview.errors} أخطاء Console/شبكة في الصفحة المعروضة في المعاينة. اقرأها وأصلح أسبابها ثم تحقق أن العدد صار صفراً.`, `The page in the preview shows ${preview.errors} console/network errors. Read them, fix their causes, then confirm the count is zero.`))}
        >
          <TriangleAlert size={12} />
          <span className="num">{preview.errors}</span>
        </button>
      )}
      {preview.ownerSessionId != null && preview.ownerSessionId !== sessionId && (
        <span className="badge shrink-0" data-tone="sky">{lang === 'ar' ? 'مملوكة لجلسة أخرى' : 'Owned by another session'}</span>
      )}
      <button className="icon-btn shrink-0" title={lang === 'ar' ? 'فتح في المتصفح' : 'Open in browser'} aria-label={lang === 'ar' ? 'فتح في المتصفح' : 'Open in browser'} disabled={!preview.open} onClick={() => void window.nt.preview.external().then((reason) => { if (reason) useStore.getState().notify(reason, 'warn') }).catch(ipcFail)}><ExternalLink size={15} /></button>
      <ClosePreviewButton />
    </div>
  )
}

function PreviewIdle() {
  const { lang } = useLang()
  const running = useStore((s) => s.running)
  const items = useStore((s) => s.items)
  const step = useMemo(() => {
    if (!running) return null
    for (let k = items.length - 1; k >= 0; k--) {
      const i = items[k]
      if (i.kind === 'user') break
      if (i.kind === 'tool') {
        const m = toolMeta(i.name, i.input, lang)
        return { label: i.status === 'running' ? m.runningLabel : m.label, arg: m.arg }
      }
    }
    return null
  }, [items, running, lang])
  return (
    <div className="preview-idle" data-live={running} role="status">
      <div className="preview-idle-frame" aria-hidden>
        <span className="preview-idle-bar" />
        <span className="preview-idle-line" />
        <span className="preview-idle-line preview-idle-line--short" />
        <span className="preview-idle-block" />
      </div>
      <div className="preview-idle-copy">
        <span className="preview-idle-icon">{running ? <LoaderCircle size={18} className="spin" /> : <MonitorPlay size={18} />}</span>
        <p className="t-base font-semibold text-ink">
          {running ? L(lang, 'يُبنى عملك الآن — ستظهر الصفحة هنا فور جاهزيتها', 'Building now — the page appears here as soon as it is ready') : L(lang, 'لا توجد صفحة معروضة بعد', 'Nothing to preview yet')}
        </p>
        <p className="t-sm text-mute">
          {step ? (
            <>
              {step.label} {step.arg && <span className="mono t-xs" dir="ltr">{step.arg}</span>}
            </>
          ) : running ? L(lang, 'يحلل الطلب ويجهّز الخطة…', 'Reading the request and preparing a plan…') : L(lang, 'اطلب موقعاً أو صفحة، أو افتح ملف HTML من مشروعك، وستعمل هنا مباشرة على مقاس الجوال والتابلت والديسكتوب.', 'Ask for a site or page, or open an HTML file from your project, and it runs here live at phone, tablet and desktop sizes.')}
        </p>
      </div>
    </div>
  )
}

export default function PreviewPane({ active }: { active: boolean }) {
  const host = useRef<HTMLDivElement>(null)
  const preview = useStore((s) => s.preview)
  const tab = useStore((s) => s.tab)
  const mode = useStore((s) => s.mode)
  const overlayOpen = useOverlayOpen()
  const webVisible = active && tab === 'preview' && !overlayOpen && mode !== 'agent'

  const sync = useCallback(() => {
    const el = host.current
    if (!el) return
    const r = el.getBoundingClientRect()
    if (r.width < 2 || r.height < 2) return
    void window.nt.preview.setBounds({ x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height), seq: nextPreviewBoundsSequence(), boundsEpoch: useStore.getState().preview.boundsEpoch })
  }, [])

  useEffect(() => {
    sync()
    window.addEventListener('resize', sync)
    return () => {
      window.removeEventListener('resize', sync)
    }
  }, [sync])
  useEffect(() => {
    const el = host.current
    if (!el) return
    sync()
    const ro = new ResizeObserver(sync)
    ro.observe(el)
    return () => {
      ro.disconnect()
    }
  }, [mode, sync])
  useEffect(() => { void window.nt.preview.setSuppressed(!webVisible); if (webVisible) sync() }, [webVisible, sync])
  useEffect(() => { sync() }, [preview.boundsEpoch, sync])

  if (mode === 'agent') {
    return <AgentConsole />
  }
  return (
    <div ref={host} className={`relative h-full ${preview.open ? 'bg-bg' : 'grid-bg'}`}>
      {!preview.open && <PreviewIdle />}
    </div>
  )
}
