import { FileCode2, Globe, Hourglass, LoaderCircle, Plug, RefreshCw, Sparkles, SquareTerminal, Users, type LucideIcon } from 'lucide-react'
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
}

function missionOf(flow: FlowEntry[]): Mission {
  const tools: ToolItem[] = []
  for (const e of flow) if (e.type === 'row' && e.row.type === 'tool') tools.push(e.row.item)
  const files = new Set<string>()
  const connectors = new Set<IntegrationId>()
  const skills = new Set<string>()
  const m: Mission = { tools, files: 0, added: 0, removed: 0, cmdOk: 0, cmdFail: 0, web: 0, connectors: [], skills: [], agents: 0 }
  for (const t of tools) {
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
  const PhaseIcon = PHASE_ICON[phase] ?? LoaderCircle
  const phaseText = (phase === 'waiting' || phase === 'retrying') && phaseLabel ? phaseLabel : L(lang, ...PHASE_TEXT[phase])

  return (
    <div className="mission" data-phase={phase} role="status" aria-live="polite" aria-label={L(lang, 'حالة التنفيذ', 'Run status')}>
      <PhaseIcon size={13} className={PHASE_ICON[phase] ? 'mission-icon' : 'mission-icon spin'} aria-hidden />
      <span className="mission-phase">{phaseText}</span>
      <span className="mission-now" dir="auto">
        {current && CurIcon ? (
          <>
            <CurIcon size={12} style={{ color: CATS[current.cat].color }} aria-hidden />
            <span>{current.runningLabel}</span>
            {current.arg && <span className="mission-arg mono" dir="ltr">{current.arg}</span>}
          </>
        ) : (
          <span>{m.tools.length ? L(lang, 'يقرر الخطوة التالية', 'Choosing the next step') : L(lang, 'يقرأ طلبك', 'Reading your request')}</span>
        )}
      </span>
      <span className="mission-clock num" dir="ltr" aria-label={L(lang, 'الوقت المنقضي', 'Elapsed time')}>{clock(now - mountedAt)}</span>
    </div>
  )
}

export function MissionReport({ flow }: { flow: FlowEntry[] }) {
  const { lang } = useLang()
  const m = useMemo(() => missionOf(flow), [flow])
  return <MissionChips m={m} lang={lang} />
}
