import { useState } from 'react'
import { Activity, Bot, CheckCircle2, Circle, Crosshair, Hand, ListChecks, LoaderCircle, Minimize2, Pause, Play, ShieldAlert, Square } from 'lucide-react'
import { ROBOT_POSE_IMAGES, robotPose } from '@/lib/robotPoses'
import { useLang } from '@/lib/i18n'
import { useStore } from '@/lib/store'
import { formatElapsed, statusMeta } from '@/lib/computerUi'
import { confirmAction } from '../ConfirmDialog'

type Tone = 'jade' | 'coral' | 'brass' | 'sky' | 'mute'

export default function AgentConsole() {
  const { lang } = useLang()
  const computer = useStore((s) => s.computer)
  const computerLoaded = useStore((s) => s.computerLoaded)
  const running = useStore((s) => s.running)
  const sessionId = useStore((s) => s.sessionId)
  const computerControl = useStore((s) => s.computerControl)
  const ar = lang === 'ar'
  const L = (a: string, e: string) => (ar ? a : e)
  const st = statusMeta(computer.status, lang)
  const ownedElsewhere = computer.ownerSessionId != null && computer.ownerSessionId !== sessionId
  const paused = computer.status === 'paused'
  const takeover = computer.status === 'takeover'
  const busy = computer.status === 'thinking' || computer.status === 'acting' || computer.status === 'waiting'
  const active = busy || paused || takeover || (running && computer.status !== 'done' && computer.status !== 'error' && computer.status !== 'idle')
  const pose = robotPose({ status: computer.status, actionKind: computer.lastAction?.kind, actionPose: computer.lastAction?.pose })
  const hasRun = active || computer.status === 'done' || computer.status === 'error' || computer.plan.length > 0 || computer.lastActions.length > 0
  const tone = (st.tone === 'brass' || st.tone === 'jade' || st.tone === 'coral' || st.tone === 'sky') ? st.tone : 'mute' as Tone
  const dotColor = tone === 'jade' ? 'var(--color-jade)' : tone === 'coral' ? 'var(--color-coral)' : tone === 'brass' ? 'var(--color-brass)' : tone === 'sky' ? 'var(--color-sky)' : 'var(--color-faint)'
  const [pending, setPending] = useState<string | null>(null)
  const finiteOrCenter = (v: number | undefined) => (typeof v === 'number' && Number.isFinite(v) ? v : 0.5)
  const nx = Math.max(0.03, Math.min(0.97, finiteOrCenter(computer.hand?.nx ?? computer.cursor.nx)))
  const ny = Math.max(0.05, Math.min(0.95, finiteOrCenter(computer.hand?.ny ?? computer.cursor.ny)))
  const cnx = Math.max(0.03, Math.min(0.97, finiteOrCenter(computer.cursor.nx)))
  const cny = Math.max(0.05, Math.min(0.95, finiteOrCenter(computer.cursor.ny)))
  const metrics: [string, string][] = [
    [L('النقرات', 'Clicks'), String(computer.stats.clicks)],
    [L('الأحرف', 'Chars'), String(computer.stats.chars)],
    [L('اللقطات', 'Shots'), String(computer.stats.screenshots)],
    [L('الخطوات', 'Steps'), String(computer.stats.steps)],
    [L('الزمن', 'Time'), formatElapsed(computer.stats.elapsedMs)]
  ]

  const handleStop = async () => {
    if (!active) return
    const ok = await confirmAction({
      title: L('إيقاف إيجنت الكمبيوتر', 'Stop computer agent'),
      message: L('سيتم إيقاف جلسة التحكم فوراً، وإلغاء أي إجراء قيد التنفيذ، ومسح سجل هذه المهمة من الصفحة.', 'The control session will stop immediately, cancel any running action, and clear this task from the page.'),
      confirmLabel: L('إيقاف فوراً', 'Stop now'),
      tone: 'coral'
    })
    if (!ok) return
    if (pending) return
    setPending('stop')
    try { await computerControl('stop') } finally { setPending(null) }
  }

  const runControl = (action: 'pause' | 'resume' | 'takeover' | 'return' | 'minimize_studio') => {
    if (pending) return
    setPending(action)
    void computerControl(action).finally(() => setPending(null))
  }

  return (
    <div dir={ar ? 'rtl' : 'ltr'} className="flex h-full min-h-0 flex-col overflow-auto bg-bg">
      <div className="mx-auto flex w-full max-w-[680px] flex-1 flex-col justify-center gap-3 p-4">
        <section data-tour="computer-control" className="overflow-hidden rounded-xl border border-hair bg-surface/45">
          <div className="flex items-center justify-between gap-3 px-4 py-3">
            <div className="flex min-w-0 items-center gap-3">
              <span className="grid size-10 shrink-0 place-items-center rounded-lg border border-hair bg-bg/70">
                <img className="size-8 object-contain" src={ROBOT_POSE_IMAGES[pose]} alt="" draggable={false} />
              </span>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <strong className="t-sm font-bold text-ink">{L('تحكم الكمبيوتر', 'Computer control')}</strong>
                  {ownedElsewhere && <span className="badge px-2 py-0.5" data-tone="sky">{L('جلسة أخرى', 'Another session')}</span>}
                </div>
                <p className="mt-0.5 truncate t-2xs text-faint" title={computer.activeWindowTitle}>
                  {computerLoaded ? `${computer.logicalWidth}×${computer.logicalHeight}` : '—'}{computer.activeWindowTitle ? ` · ${computer.activeWindowTitle}` : ''}
                </p>
              </div>
            </div>
            <span className="badge shrink-0 px-2.5 py-1" data-tone={tone === 'mute' ? undefined : tone}>
              <span className={`size-1.5 rounded-full ${busy ? 'animate-pulse' : ''}`} style={{ background: dotColor }} />
              <span>{st.label}</span>
            </span>
          </div>

          {computer.thought && hasRun && (
            <div className="border-t border-hair/70 px-4 py-3">
              <p className="t-xs leading-relaxed text-mute" style={{ unicodeBidi: 'plaintext' }}>{computer.thought}</p>
            </div>
          )}

          {hasRun && (
            <div className="border-t border-hair/70 px-4 py-3">
              <div className="flex flex-wrap items-center gap-2">
                {paused ? (
                  <button className="btn t-xs" disabled={!active || pending !== null || ownedElsewhere} onClick={() => runControl('resume')}><Play size={13} /><span>{L('استئناف', 'Resume')}</span></button>
                ) : (
                  <button className="btn t-xs" disabled={!active || takeover || pending !== null || ownedElsewhere} onClick={() => runControl('pause')}><Pause size={13} /><span>{L('إيقاف مؤقت', 'Pause')}</span></button>
                )}
                {takeover ? (
                  <button className="btn t-xs" disabled={!active || pending !== null || ownedElsewhere} onClick={() => runControl('return')}><Bot size={14} /><span>{L('أعد الإيجنت', 'Return agent')}</span></button>
                ) : (
                  <button className="btn t-xs" disabled={!active || pending !== null || ownedElsewhere} onClick={() => runControl('takeover')}><Hand size={13} /><span>{L('استلم أنا', 'Take over')}</span></button>
                )}
                <button className="btn t-xs" disabled={!active || pending !== null || ownedElsewhere} onClick={() => runControl('minimize_studio')}><Minimize2 size={13} /><span>{L('تصغير', 'Minimize')}</span></button>
                <span className="flex-1" />
                <button className="btn btn-danger t-xs font-bold" disabled={!active || pending !== null || ownedElsewhere} onClick={() => void handleStop()}><Square size={12} /><span>{L('إيقاف', 'Stop')}</span></button>
              </div>
            </div>
          )}
        </section>

        {!hasRun && (
          <section className="rounded-xl border border-dashed border-hair bg-surface/25 px-4 py-8 text-center">
            <Bot className="mx-auto mb-2 text-faint" size={22} />
            <p className="t-sm font-semibold text-mute">{L('لا توجد مهمة نشطة', 'No active task')}</p>
            <p className="mx-auto mt-1 max-w-[420px] t-xs leading-relaxed text-faint">{L('عندما تبدأ مهمة تحكم، ستظهر حالتها الحالية هنا فقط. عند الإيقاف تُمسح من الصفحة.', 'When a control task starts, its current status appears here. Stopping clears it from the page.')}</p>
          </section>
        )}

        {hasRun && (
          <>
            <section className="grid gap-3 md:grid-cols-[240px_1fr]">
              <div className="rounded-xl border border-hair bg-surface/45 p-3">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 t-2xs font-semibold text-mute"><Crosshair size={12} />{L('الموضع', 'Position')}</span>
                  <span className="mono text-[10px] text-faint" dir="ltr">{computer.cursor.x}, {computer.cursor.y}</span>
                </div>
                <div className="radar-screen relative aspect-[16/9] w-full overflow-hidden rounded-lg border border-hair/70">
                  <svg viewBox="0 0 320 180" className="h-full w-full" aria-hidden="true">
                    <defs>
                      <pattern id="ntRadarGrid" width="32" height="30" patternUnits="userSpaceOnUse"><path d="M 32 0 L 0 0 0 30" className="radar-grid" fill="none" strokeWidth="0.7" /></pattern>
                    </defs>
                    <rect width="320" height="180" fill="url(#ntRadarGrid)" />
                    <line x1={nx * 320} y1={0} x2={nx * 320} y2={180} className="radar-beam" strokeWidth="0.9" strokeDasharray="2 2" />
                    <line x1={0} y1={ny * 180} x2={320} y2={ny * 180} className="radar-beam" strokeWidth="0.9" strokeDasharray="2 2" />
                    <circle cx={nx * 320} cy={ny * 180} r="6" fill="none" stroke="var(--ai-c1)" strokeWidth="1.2" />
                    <circle cx={cnx * 320} cy={cny * 180} r="3" fill="none" stroke="var(--color-coral)" strokeWidth="1.1" />
                  </svg>
                  <img className="radar-robot" src={ROBOT_POSE_IMAGES[pose]} alt="" draggable={false} style={{ left: `${nx * 100}%`, top: `${ny * 100}%` }} />
                  <div className="mono pointer-events-none absolute inset-x-2 bottom-1.5 flex justify-between text-[9px] text-faint"><span>UIA + PIXEL</span><span dir="ltr">{computer.screenWidth}×{computer.screenHeight}</span></div>
                </div>
              </div>

              <div className="rounded-xl border border-hair bg-surface/45 p-4">
                <dl className="grid grid-cols-5 gap-2 text-center">
                  {metrics.map(([label, value]) => (
                    <div key={label}><dt className="t-2xs text-faint">{label}</dt><dd className="mono mt-1 t-base font-bold text-ink" dir="ltr">{value}</dd></div>
                  ))}
                </dl>
                <p className="mt-4 border-t border-hair/60 pt-3 t-2xs leading-relaxed text-faint">{L('أرقام هذه المهمة فقط، وتُصفَّر عند الإيقاف أو بدء مهمة جديدة.', 'Counts for this task only, reset on stop or a new task.')}</p>
              </div>
            </section>

            {computer.stuck && (
              <section className="flex items-start gap-2.5 rounded-xl border border-coral/35 bg-coral/10 px-3.5 py-2.5 t-xs font-semibold leading-relaxed text-coral">
                <ShieldAlert size={16} className="mt-0.5 shrink-0" />
                <p>{ar ? `${computer.stuck.kind} بلا تغيير في الشاشة (×${computer.stuck.repeats}).` : `${computer.stuck.kind} with no screen change (×${computer.stuck.repeats}).`}</p>
              </section>
            )}

            {computer.plan.length > 0 && (
              <section className="rounded-xl border border-hair bg-surface/45 p-3">
                <div className="mb-2 flex items-center justify-between t-2xs text-faint">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-mute"><ListChecks size={13} />{L('خطة المهمة', 'Task plan')}</span>
                  <span className="mono">{computer.plan.filter((p) => p.state === 'done').length}/{computer.plan.length}</span>
                </div>
                <div className="grid max-h-32 gap-1.5 overflow-auto sm:grid-cols-2">
                  {computer.plan.map((step, idx) => (
                    <div key={idx} className="flex items-center gap-2 rounded-lg border border-hair/50 bg-bg/55 px-2.5 py-1.5 t-xs text-mute">
                      {step.state === 'done' ? <CheckCircle2 size={13} className="shrink-0 text-jade" /> : step.state === 'active' ? <span className="size-2 shrink-0 animate-pulse rounded-full bg-[var(--ai-c1)]" /> : <Circle size={12} className="shrink-0 text-faint" />}
                      <span className={`truncate ${step.state === 'done' ? 'line-through opacity-75' : ''}`}>{step.title}</span>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {computer.lastActions.length > 0 && (
              <section className="rounded-xl border border-hair bg-surface/45 p-3">
                <div className="mb-2 flex items-center justify-between t-2xs text-faint">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-mute"><Activity size={13} />{L('آخر العمليات', 'Recent actions')}</span>
                  <span className="mono text-[10px]">{computer.lastActions.length}</span>
                </div>
                <div className="space-y-1.5">
                  {computer.lastActions.slice(0, 8).map((act) => {
                    const direct = !act.usesSystemCursor && (act.method === 'uia-invoke' || act.method === 'uia-set-value')
                    return (
                      <div key={act.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-hair/45 bg-bg/55 px-3 py-1.5 t-2xs">
                        <span className="flex min-w-0 items-center gap-2">
                          <span className="mono rounded bg-surface px-1.5 py-0.5 text-[10px] font-semibold text-ink/85">{act.kind}</span>
                          <span className="truncate text-mute">{act.detail || act.text || act.kind}</span>
                          {act.usesSystemCursor && <span className="mono rounded bg-coral/10 px-1.5 py-0.5 text-[10px] font-semibold text-coral">{L('مؤشر النظام', 'System cursor')}</span>}
                          {direct && <span className="mono rounded bg-jade/10 px-1.5 py-0.5 text-[10px] font-semibold text-jade">{L('مباشر', 'Direct')}</span>}
                        </span>
                        <span className="mono flex shrink-0 items-center gap-2 text-[10px] text-faint">
                          {act.x != null && act.y != null && <span dir="ltr">({act.x},{act.y})</span>}
                          {act.ms != null && <span dir="ltr">{act.ms}ms</span>}
                          {act.changedScreen !== undefined && <span className={act.changedScreen ? 'text-jade' : 'text-faint'}>{act.changedScreen ? L('تغيّرت', 'Changed') : L('ثابتة', 'Same')}</span>}
                        </span>
                      </div>
                    )
                  })}
                </div>
              </section>
            )}
          </>
        )}

        {!computerLoaded && (
          <p className="flex items-center justify-center gap-2 t-2xs text-faint"><LoaderCircle className="animate-spin" size={12} />{L('جارٍ الاتصال بحالة الكمبيوتر…', 'Connecting to computer state…')}</p>
        )}
      </div>
    </div>
  )
}
