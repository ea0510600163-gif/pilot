import { Bot, FileCode2, Globe, Hourglass, LoaderCircle, Plug, RefreshCw, Sparkles, SquareTerminal, Users, type LucideIcon } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import type { IntegrationId, Phase } from '@shared/types'
import { parseIntegrationTool, PLATFORMS } from '@shared/integrations'
import type { FlowEntry, ToolItem } from '@/lib/groups'
import { useStore } from '@/lib/store'
import { L, useLang } from '@/lib/i18n'
import { CATS, toolMeta, toolPassed, type Lang } from '@/lib/toolMeta'

const COMMAND_TOOLS = new Set(['run_command'])
const WEB_TOOLS = new Set(['web_search', 'web_fetch', 'web_open'])

interface Mission {
  tools: ToolItem[]
  files: number
  added: number
  removed: number
  cmdOk: number
  cmdFail: number
  web: number
  connectors: IntegrationId[]
  skills: string[]
  agents: number
  firstAt: number | null
}

function missionOf(flow: FlowEntry[]): Mission {
  const tools: ToolItem[] = []
  for (const e of flow) if (e.type === 'row' && e.row.type === 'tool') tools.push(e.row.item)
  const files = new Set<string>()
  const connectors = new Set<IntegrationId>()
  const skills = new Set<string>()
  const m: Mission = { tools, files: 0, added: 0, removed: 0, cmdOk: 0, cmdFail: 0, web: 0, connectors: [], skills: [], agents: 0, firstAt: null }
  for (const t of tools) {
    if (t.startedAt) m.firstAt = Math.min(m.firstAt ?? t.startedAt, t.startedAt)
    if (t.diff) {
      files.add(t.diff.path)
      m.added += t.diff.added
      m.removed += t.diff.removed
    }
    if (COMMAND_TOOLS.has(t.name)) {
      const passed = toolPassed(t.status, t.output)
      if (passed === true) m.cmdOk++
      else if (passed === false) m.cmdFail++
    }
    if (WEB_TOOLS.has(t.name) && t.status === 'ok') m.web++
    if (t.name === 'spawn_agent') m.agents++
    if (t.name === 'skill_read' && t.input && typeof t.input === 'object') {
      const id = (t.input as { id?: unknown }).id
      if (typeof id === 'string' && id.trim()) skills.add(id.trim())
    }
    const platform = parseIntegrationTool(t.name)?.platform
    if (platform) connectors.add(platform)
  }
  m.files = files.size
  m.connectors = [...connectors]
  m.skills = [...skills]
  return m
}

const PHASE_TEXT: Record<Phase, [string, string]> = {
  idle: ['يعمل الآن', 'Working now'],
  thinking: ['يحلّل ويخطّط', 'Analyzing and planning'],
  acting: ['ينفّذ', 'Executing'],
  testing: ['يتحقق من النتيجة', 'Verifying the result'],
  compacting: ['يرتّب سياق العمل', 'Condensing context'],
  waiting: ['بانتظارك', 'Waiting for you'],
  retrying: ['يعيد الاتصال', 'Reconnecting'],
  stopping: ['يتوقف', 'Stopping']
}

const PHASE_ICON: Partial<Record<Phase, LucideIcon>> = { waiting: Hourglass, retrying: RefreshCw }

const clock = (ms: number): string => {
  const s = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

function Chip({ icon: Icon, tone, children }: { icon: LucideIcon; tone?: 'ok' | 'bad'; children: React.ReactNode }) {
  return (
    <span className="mission-chip" data-tone={tone}>
      <Icon size={12} strokeWidth={2} aria-hidden />
      {children}
    </span>
  )
}

function MissionChips({ m, lang }: { m: Mission; lang: Lang }) {
  const cmds = m.cmdOk + m.cmdFail
  const chips = [
    m.files > 0 && (
      <Chip key="files" icon={FileCode2}>
        <span className="num">{m.files}</span> {m.files === 1 ? L(lang, 'ملف', 'file') : L(lang, 'ملفات', 'files')}
        {(m.added > 0 || m.removed > 0) && (
          <span className="num mission-diff" dir="ltr">
            {m.added > 0 && <span className="text-jade">+{m.added}</span>}
            {m.removed > 0 && <span className="text-coral">−{m.removed}</span>}
          </span>
        )}
      </Chip>
    ),
    cmds > 0 && (
      <Chip key="cmds" icon={SquareTerminal} tone={m.cmdFail > 0 ? 'bad' : 'ok'}>
        <span className="num">{m.cmdOk}/{cmds}</span> {L(lang, 'أوامر نجحت', 'commands passed')}
      </Chip>
    ),
    m.web > 0 && (
      <Chip key="web" icon={Globe}>
        <span className="num">{m.web}</span> {m.web === 1 ? L(lang, 'مصدر ويب', 'web source') : L(lang, 'مصادر ويب', 'web sources')}
      </Chip>
    ),
    m.connectors.length > 0 && (
      <Chip key="conn" icon={Plug}>
        {m.connectors.map((id) => PLATFORMS[id]?.name[lang] ?? id).join(' · ')}
      </Chip>
    ),
    m.skills.length > 0 && (
      <Chip key="skills" icon={Sparkles}>
        <span dir="auto">{m.skills.join(' · ')}</span>
      </Chip>
    ),
    m.agents > 0 && (
      <Chip key="agents" icon={Users}>
        <span className="num">{m.agents}</span> {m.agents === 1 ? L(lang, 'وكيل مساعد', 'sub-agent') : L(lang, 'وكلاء مساعدون', 'sub-agents')}
      </Chip>
    )
  ].filter(Boolean)
  if (!chips.length) return null
  return <div className="mission-chips">{chips}</div>
}

export function MissionLive({ flow }: { flow: FlowEntry[] }) {
  const { lang } = useLang()
  const phase = useStore((s) => s.phase)
  const phaseLabel = useStore((s) => s.phaseLabel)
  const plan = useStore((s) => s.plan)
  const m = useMemo(() => missionOf(flow), [flow])
  const [mountedAt] = useState(() => Date.now())
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])

  const running = [...m.tools].reverse().find((t) => t.status === 'running')
  const current = running ? toolMeta(running.name, running.input, lang) : null
  const CurIcon = current?.icon
  const PhaseIcon = PHASE_ICON[phase]
  const phaseText = (phase === 'waiting' || phase === 'retrying') && phaseLabel ? phaseLabel : L(lang, ...PHASE_TEXT[phase])
  const done = plan.filter((p) => p.status === 'done').length
  const step = plan.find((p) => p.status === 'doing') ?? plan.find((p) => p.status === 'pending' || p.status === 'blocked')

  return (
    <section className="mission ai-ring rise" data-phase={phase} aria-label={L(lang, 'لوحة المهمة', 'Mission console')}>
      <div className="mission-top">
        <span className="mission-orb" aria-hidden>
          {PhaseIcon ? <PhaseIcon size={15} /> : <Bot size={15} strokeWidth={1.9} />}
        </span>
        <div className="mission-main">
          <span className="mission-phase" role="status" aria-live="polite">{phaseText}</span>
          <span className="mission-now" dir="auto">
            {current && CurIcon ? (
              <>
                <CurIcon size={12} style={{ color: CATS[current.cat].color }} aria-hidden />
                <span className="stage-wave">{current.runningLabel}</span>
                {current.arg && <span className="mission-arg mono" dir="ltr">{current.arg}</span>}
              </>
            ) : (
              <>
                <LoaderCircle size={12} className="spin" aria-hidden />
                <span>{m.tools.length ? L(lang, 'يدرس النتيجة ويقرر الخطوة التالية', 'Reading the result and choosing the next step') : L(lang, 'يقرأ طلبك ويجهّز الخطة', 'Reading your request and preparing the plan')}</span>
              </>
            )}
          </span>
        </div>
        <span className="mission-clock num" dir="ltr" aria-label={L(lang, 'الوقت المنقضي', 'Elapsed time')}>{clock(now - (m.firstAt ?? mountedAt))}</span>
      </div>
      {plan.length > 0 && (
        <div className="mission-plan">
          <div className="mission-track" role="progressbar" aria-valuemin={0} aria-valuemax={plan.length} aria-valuenow={done} aria-label={L(lang, 'تقدّم الخطة', 'Plan progress')}>
            {plan.map((p) => <i key={p.id} data-status={p.status} />)}
          </div>
          <span className="mission-step" dir="auto">
            <span className="num">{Math.min(done + 1, plan.length)}/{plan.length}</span>
            {step ? <span className="truncate">{step.text}</span> : <span>{L(lang, 'اكتملت بنود الخطة', 'All plan items complete')}</span>}
          </span>
        </div>
      )}
      <MissionChips m={m} lang={lang} />
    </section>
  )
}

export function MissionReport({ flow }: { flow: FlowEntry[] }) {
  const { lang } = useLang()
  const m = useMemo(() => missionOf(flow), [flow])
  return <MissionChips m={m} lang={lang} />
}
