import AccountGate from './components/AccountGate'
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { Check, LoaderCircle, RotateCcw, TriangleAlert, X } from 'lucide-react'
import type { ApprovalRequest, Lang, RobotVoiceCue } from '@shared/types'
import { speak, stopVoice, warmVoice } from '@/lib/robotVoice'
import Chat from './components/Chat'
import CommandPalette from './components/CommandPalette'
import { ConfirmDialogHost, confirmApproval } from './components/ConfirmDialog'
import { IntegrationApprovalHost, requestIntegrationApproval } from './components/integrations/IntegrationApproval'
import ProjectsDrawer from './components/overlays/ProjectsDrawer'
import SettingsModal from './components/overlays/SettingsModal'
import ProviderForm from './components/ProviderForm'
import Stage from './components/Stage'
import { MontageExportHost } from './components/stage/MontagePane'

import TopBar, { WindowControls } from './components/TopBar'
import WorkspaceRail, { type WorkspaceLayout } from './components/WorkspaceRail'
import WelcomeTour from './components/WelcomeTour'
import { ThemeProvider } from './lib/theme'
import { LangProvider } from './lib/i18n'
import { useLang, L } from './lib/i18n'
import { toolMeta } from './lib/toolMeta'
import { useStore } from './lib/store'
import { isEnglish } from './lib/lang'
import { tourGuide, type TourGuideId } from './lib/welcomeTour'

const W_MIN = 340
const W_MAX = 680
const W_STEP = 16
const clampW = (v: number) => Math.min(W_MAX, Math.max(W_MIN, v))
const BOOT_GRACE = 8000

const storedChatW = (): number => {
  try { return Number(localStorage.getItem('nt.chatW')) } catch { return 0 }
}

const persistChatW = (value: number): void => {
  try { localStorage.setItem('nt.chatW', String(value)) } catch {}
}

function BootGate() {
  const ready = useStore((s) => s.ready)
  const { lang } = useLang()
  const [attempt, setAttempt] = useState(0)
  const [waiting, setWaiting] = useState(true)

  useEffect(() => {
    if (ready) return
    setWaiting(true)
    const t = setTimeout(() => setWaiting(false), BOOT_GRACE)
    void useStore.getState().bootstrap().catch(() => setWaiting(false))
    return () => clearTimeout(t)
  }, [ready, attempt])

  if (waiting) return <div role="status" className="grid h-full place-items-center t-md text-mute">{L(lang, 'جارٍ التحميل…', 'Loading…')}</div>

  return (
    <div className="grid h-full place-items-center p-6">
      <div className="pop rise w-full max-w-[440px] r-4 p-6">
        <div className="mx-auto grid size-10 place-items-center r-full" style={{ background: 'color-mix(in srgb, var(--color-coral) 16%, transparent)', color: 'var(--color-coral)' }}>
          <TriangleAlert size={18} />
        </div>
        <h1 className="mt-4 text-center font-display t-xl font-bold">{L(lang, 'تعذّر إكمال الإقلاع', 'Boot failed')}</h1>
        <p className="mt-2 text-center t-sm text-mute">{L(lang, 'لم تصل بيانات المشروع والجلسات في الوقت المتوقّع. أعد المحاولة، وإن تكرّر فراجع سجلّ التطبيق (app.log داخل مجلد logs في بيانات المستخدم) لمزيد من التفصيل.', 'Project and session data did not arrive in time. Retry, and if it persists check the app log (app.log inside the logs folder in user data) for details.')}</p>
        <button
          className="btn btn-brass mx-auto mt-5"
          onClick={() => setAttempt((a) => a + 1)}
        >
          <RotateCcw size={15} /> {L(lang, 'إعادة المحاولة', 'Retry')}
        </button>
      </div>
    </div>
  )
}

const APP_LANGUAGES = [{ id: 'ar', label: 'العربية' }, { id: 'en', label: 'English' }] as const

function LanguageSetup() {
  const { lang } = useLang()
  const [selected, setSelected] = useState(lang)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)

  const save = async () => {
    if (saving) return
    setSaving(true)
    setFailed(false)
    try {
      await useStore.getState().setSettings({ language: selected, languageOnboardingComplete: true, welcomeTourPending: true })
    } catch {
      setFailed(true)
      setSaving(false)
    }
  }

  return (
    <div className="gate-screen flex h-full flex-col">
      <header className="drag flex h-[46px] shrink-0 justify-end px-2"><WindowControls /></header>
      <main className="flex flex-1 flex-col items-center justify-center p-6">
        <form className="card language-setup" lang={selected} dir={selected === 'ar' ? 'rtl' : 'ltr'} onSubmit={(event) => {
          event.preventDefault()
          void save()
        }}>
          <img src="./favicon.png" width={48} height={48} alt="" draggable={false} className="gate-mark mx-auto" />
          <h1 id="language-setup-title" className="mt-4 text-center font-display t-2xl font-bold">{L(selected, 'اختر لغة التطبيق', 'Choose your app language')}</h1>
          <fieldset className="mt-6 grid gap-2" aria-labelledby="language-setup-title" disabled={saving}>
            {APP_LANGUAGES.map(({ id, label }) => (
              <label key={id} className="language-option" data-selected={selected === id}>
                <input className="sr-only" type="radio" name="app-language" value={id} checked={selected === id} onChange={() => setSelected(id)} />
                <span lang={id} dir={id === 'ar' ? 'rtl' : 'ltr'}>{label}</span>
                {selected === id && <Check size={16} aria-hidden="true" />}
              </label>
            ))}
          </fieldset>
          {failed && <p role="alert" className="mt-3 t-sm text-coral">{L(selected, 'تعذّر حفظ اللغة. حاول مرة أخرى.', 'Could not save your language. Try again.')}</p>}
          <button type="submit" className="btn btn-brass mt-6 w-full justify-center" disabled={saving}>
            {saving && <LoaderCircle size={15} className="spin" aria-hidden="true" />}
            {L(selected, 'متابعة', 'Continue')}
          </button>
        </form>
      </main>
    </div>
  )
}

function FirstRun({ onSaved }: { onSaved: () => void }) {
  const { lang } = useLang()
  return (
    <div className="grid h-full items-start overflow-auto p-8" style={{ paddingTop: 'var(--sp-16)' }}>
      <div className="my-auto grid w-full max-w-[980px] items-start gap-12 md:grid-cols-[1fr_1.25fr]">
        <div className="md:sticky md:top-8">
          <div className="mb-6 grid size-14 place-items-center r-5 bg-brass font-display t-3xl font-bold text-[var(--color-accent-ink)]">{L(lang, 'ن', 'N')}</div>
          <h1 className="font-display t-5xl font-bold leading-[1.45]">{L(lang, 'مرحباً في Pilot', 'Welcome to Pilot')}</h1>
          <p className="mt-3 max-w-[36ch] t-lg text-mute">{L(lang, 'وكيل ذكي يعمل بصلاحيات كاملة على جهازك. تصف له ما تريد، فيبني المشروع ويشغّله ويفحصه أو يتحكم بسطح المكتب مباشرة.', 'An AI agent with full access to your machine. Describe what you want and it builds, runs, and inspects the project or controls the desktop directly.')}</p>
          <p className="mt-6 t-md text-faint">{L(lang, 'الخطوة الأولى: أضف مزود النموذج الذي سيفكّر ويقرّر. يمكنك إضافة أكثر من مزود لاحقاً.', 'First step: add the model provider that will think and decide. You can add more providers later.')}</p>
        </div>
        <div className="card p-6">
          <ProviderForm onDone={onSaved} />
        </div>
      </div>
    </div>
  )
}

function AppContent() {
  const ready = useStore((s) => s.ready)
  const languageOnboardingComplete = useStore((s) => s.settings?.languageOnboardingComplete)
  const welcomeTourPending = useStore((s) => s.settings?.welcomeTourPending)
  const providers = useStore((s) => s.providers)
  const overlay = useStore((s) => s.overlay)
  const toast = useStore((s) => s.toast)
  const chatW = useStore((s) => s.chatW)
  const stageRev = useStore((s) => s.stageRev)
  const mode = useStore((s) => s.mode)
  const running = useStore((s) => s.running)
  const { lang } = useLang()
  const [palette, setPalette] = useState(false)
  const [tourRequested, setTourRequested] = useState<TourGuideId | null>(null)
  const [tourDismissed, setTourDismissed] = useState(false)
  const [layout, setLayout] = useState<WorkspaceLayout>('chat')
  const [railOpen, setRailOpen] = useState(true)
  const [compact, setCompact] = useState(() => window.matchMedia('(max-width: 720px)').matches)
  const workspace = useRef<HTMLDivElement>(null)
  const drag = useRef(false)
  const wRef = useRef(chatW)

  const introPending = !overlay && welcomeTourPending === true && !tourDismissed
  const guideId = ready && languageOnboardingComplete !== false && providers.length > 0 && !running
    ? tourRequested ?? (introPending ? 'welcome' : null)
    : null
  const guide = guideId ? tourGuide(guideId) : null
  const route = guide?.route
  const stageRoute = route && 'stage' in route ? route : undefined
  const settingsRoute = route && 'settings' in route ? route.settings : undefined
  const visibleOverlay = guide ? (settingsRoute ? 'settings' : route && 'projects' in route ? 'projects' : null) : overlay
  const tourActive = guide !== null

  useEffect(() => useStore.getState().bind(), [])
  useEffect(() => {
    const update = (active: boolean) => {
      void window.nt.window.setTourActive(active).catch((error: unknown) => console.warn('could not update tour visibility', error))
    }
    update(tourActive)
    return () => { if (tourActive) update(false) }
  }, [tourActive])
  useEffect(() => window.nt.on<RobotVoiceCue>('computer:voice', async (cue) => {
    const playing = !tourActive && useStore.getState().settings?.robotVoice !== false && await speak(cue.event, cue.lang)
    if (cue.playbackId !== undefined) await window.nt.computer.voiceStarted(cue.playbackId, playing)
  }), [tourActive])
  const voiceEnabled = useStore(s => s.settings?.robotVoice !== false)
  useEffect(() => {
    if (voiceEnabled) warmVoice(lang)
    return stopVoice
  }, [lang, voiceEnabled])
  useEffect(() => { void useStore.getState().bootstrap().catch(() => {}) }, [])

  useEffect(
    () =>
      window.nt.on<ApprovalRequest>('permission:request', (req) => {
        void (async () => {
          let answer = { ok: false } as { ok: boolean; scope?: 'session'; feedback?: string }
          try {
            const freshLang: Lang = useStore.getState().settings?.language ?? (isEnglish() ? 'en' : 'ar')
            const command = req.tool === 'run_command' ? req.target : ''
            answer = req.integration
              ? { ok: await requestIntegrationApproval(req) }
              : await confirmApproval({
                  title: `${L(freshLang, 'موافقة مطلوبة', 'Approval required')}: ${toolMeta(req.tool, {}, freshLang).label}`,
                  message: `${req.reason}${!command && req.target ? `\n${L(freshLang, 'الهدف', 'Target')}: ${req.target}` : ''}`,
                  code: command || undefined,
                  codeLabel: L(freshLang, 'الأمر', 'Command'),
                  confirmLabel: L(freshLang, 'تنفيذ', 'Execute'),
                  tone: req.danger ? 'coral' : 'brass',
                  scopeLabel: req.canScope ? L(freshLang, 'موافقة لهذه الجلسة', 'Allow for this session') : undefined,
                  feedbackLabel: L(freshLang, 'سبب الرفض اختياري — يصل إلى النموذج…', 'Optional reason for refusal — sent to the model…')
                })
          } catch {
            answer = { ok: false }
          }
          try { await window.nt.permission.answer(req.requestId, answer) } catch {}
        })()
      }),
    []
  )

  useEffect(() => {
    const query = window.matchMedia('(max-width: 720px)')
    const update = () => setCompact(query.matches)
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])

  useEffect(() => {
    const v = storedChatW()
    if (v) useStore.getState().setChatWidth(clampW(v))
  }, [])
  useEffect(() => { wRef.current = chatW }, [chatW])

  useEffect(() => {
    if (!stageRev) return
    setLayout((prev) => (prev === 'chat' ? 'split' : prev))
  }, [stageRev])

  const moveDrag = useCallback((clientX: number) => {
    if (!drag.current) return
    const rect = workspace.current?.getBoundingClientRect()
    const w =
      document.documentElement.dir === 'ltr'
        ? clampW(clientX - (rect?.left ?? 0))
        : clampW((rect?.right ?? window.innerWidth) - clientX)
    wRef.current = w
    useStore.getState().setChatWidth(w)
  }, [])

  const endDrag = useCallback(() => {
    if (!drag.current) return
    drag.current = false
    document.body.style.cursor = ''
    persistChatW(wRef.current)
    void window.nt.preview.setSuppressed(false)
  }, [])

  const startDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault()
    drag.current = true
    document.body.style.cursor = 'col-resize'
    try { e.currentTarget.setPointerCapture(e.pointerId) } catch {}
    void window.nt.preview.setSuppressed(true)
  }

  useEffect(() => {
    const mv = (e: PointerEvent) => moveDrag(e.clientX)
    window.addEventListener('pointermove', mv)
    window.addEventListener('pointerup', endDrag)
    window.addEventListener('pointercancel', endDrag)
    window.addEventListener('blur', endDrag)
    return () => {
      window.removeEventListener('pointermove', mv)
      window.removeEventListener('pointerup', endDrag)
      window.removeEventListener('pointercancel', endDrag)
      window.removeEventListener('blur', endDrag)
    }
  }, [moveDrag, endDrag])

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const el = e.target instanceof HTMLElement ? e.target : null
      const editable = !!el?.closest('input, textarea, select, [contenteditable="true"]')
      if (e.key === 'Escape') { setPalette(false); return }
      if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K' || e.key === 'p' || e.key === 'P')) {
        if (!useStore.getState().ready || tourActive) return
        e.preventDefault()
        setPalette(true)
        return
      }
      if (e.repeat || editable) return
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [tourActive])

  const setWidth = (v: number) => {
    const w = clampW(v)
    useStore.getState().setChatWidth(w)
    persistChatW(w)
  }

  if (!ready) return <BootGate />
  if (languageOnboardingComplete === false) return <LanguageSetup />
  const visibleLayout = stageRoute ? 'stage' : tourActive ? 'chat' : layout
  const stageHidden = visibleLayout === 'chat' || (compact && visibleLayout === 'split')
  const replayTour = (id: TourGuideId) => {
    setPalette(false)
    setTourRequested(id)
  }
  const closeTour = () => {
    setTourRequested(null)
    if (guideId !== 'welcome') return
    setTourDismissed(true)
    if (welcomeTourPending) {
      const store = useStore.getState()
      void store.setSettings({ welcomeTourPending: false }).catch(() => store.notify(L(lang, 'تعذّر حفظ حالة الجولة.', 'Could not save the tour progress.'), 'error'))
    }
  }
  const switchMode = (m: typeof mode) => {
    void useStore.getState().setMode(m).then(() => {
      if (mode !== m && m === 'agent' && useStore.getState().mode === m) setLayout('chat')
    }).catch(() => {})
  }
  return (
    <div className="studio-app">
      <TopBar layout={visibleLayout} onLayout={setLayout} mode={mode} onMode={switchMode} agentRunning={mode === 'agent' && running} />
      {providers.length === 0 ? (
        <FirstRun onSaved={() => useStore.getState().openSettingsTab('providers')} />
      ) : (
        <main className="studio-main">
          {(railOpen || tourActive) && <WorkspaceRail onLayout={setLayout} onCollapse={() => setRailOpen(false)} />}
          <div ref={workspace} className="workspace-panels" data-mode={mode} data-layout={visibleLayout}>
            <div style={{ width: chatW }} className="chat-column" hidden={visibleLayout === 'stage'}><Chat railOpen={railOpen || tourActive} onRail={() => setRailOpen(true)} layout={visibleLayout} onLayout={setLayout} onOpenStage={stageHidden ? () => setLayout(compact ? 'stage' : 'split') : undefined} /></div>
            <div
              hidden={visibleLayout !== 'split' || compact}
              role="separator"
              aria-orientation="vertical"
              aria-label={L(lang, 'تغيير عرض لوحة المحادثة', 'Resize chat panel')}
              aria-valuenow={chatW}
              aria-valuemin={W_MIN}
              aria-valuemax={W_MAX}
              tabIndex={0}
              draggable={false}
              onPointerDown={startDrag}
              onPointerMove={(e) => moveDrag(e.clientX)}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              onLostPointerCapture={endDrag}
              onKeyDown={(e) => {
                const sign = document.documentElement.dir === 'ltr' ? -1 : 1
                if (e.key === 'ArrowLeft') { e.preventDefault(); setWidth(chatW + sign * W_STEP) }
                else if (e.key === 'ArrowRight') { e.preventDefault(); setWidth(chatW - sign * W_STEP) }
                else if (e.key === 'Home') { e.preventDefault(); setWidth(W_MIN) }
                else if (e.key === 'End') { e.preventDefault(); setWidth(W_MAX) }
              }}
              className="workspace-divider"
            />
            <div className="stage-column" hidden={stageHidden}><Stage active={!stageHidden && !tourActive} tour={stageRoute} onClose={() => setLayout('chat')} /></div>
          </div>
        </main>
      )}
      {visibleOverlay === 'projects' && <ProjectsDrawer />}
      {visibleOverlay === 'settings' && <SettingsModal key={settingsRoute ?? 'settings'} onReplayTour={replayTour} tourTab={settingsRoute} />}
      {guide && <WelcomeTour key={guideId} guide={guide} onClose={closeTour} voiceEnabled={voiceEnabled} />}
      <ConfirmDialogHost />
      <MontageExportHost />
      <IntegrationApprovalHost />
      {toast && (
        <div className="pointer-events-none fixed inset-x-0 bottom-5 z-[60] flex justify-center px-4">
          <div role={toast.level === 'error' ? 'alert' : 'status'} data-level={toast.level} className="toast rise pointer-events-auto flex items-center gap-2">
            <span>{toast.text}</span>
            <button type="button" className="icon-btn shrink-0" aria-label={L(lang, 'تجاهل التنبيه', 'Dismiss notification')} title={L(lang, 'تجاهل التنبيه', 'Dismiss notification')} onClick={() => useStore.setState({ toast: null })}><X size={13} /></button>
          </div>
        </div>
      )}
      {palette && <CommandPalette onClose={() => setPalette(false)} onNavigate={() => setLayout('stage')} />}
    </div>
  )
}

export default function App() {
  return (
    <ThemeProvider>
      <LangProvider>
        <AccountGate><AppContent /></AccountGate>
      </LangProvider>
    </ThemeProvider>
  )
}
