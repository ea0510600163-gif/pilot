import { AtSign, Check, ChevronLeft, ExternalLink, FilePlus2, FolderPlus, ImagePlus, ListChecks, LoaderCircle, Plug, Plus, Search, Settings2, Slash, Sparkles, Target, TerminalSquare, Upload, WandSparkles, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from 'react'
import type { IntegrationId, Lang, SkillInfo } from '@shared/types'
import { CONNECTORS, PLATFORMS, isConnectorEnabled } from '@shared/integrations'
import { applyPermissionMode } from '@/components/PermissionPicker'
import { useStore } from '@/lib/store'
import { skillDesc, skillLabel } from '@/lib/skillDisplay'
import { skillInitial, skillTone } from '@/lib/skillTone'
import { PlatformIcon, platformAccent } from '@/lib/platforms'
import { L, useLang } from '@/lib/i18n'
import type { WorkspaceLayout } from '@/components/WorkspaceRail'

interface SlashCommand {
  id: string
  label: string
  hint: string
  run: () => void
}

interface Trigger {
  kind: '/' | '@'
  query: string
  start: number
  end: number
}

type PaletteItem =
  | { key: string; kind: 'command'; command: SlashCommand }
  | { key: string; kind: 'skill'; skill: SkillInfo }
  | { key: string; kind: 'connector'; id: IntegrationId; connected: boolean }

const TRIGGER_AT_CARET = /(^|\s)([/@])([^\s/@]*)$/

const findTrigger = (text: string, caret: number): Trigger | null => {
  const m = TRIGGER_AT_CARET.exec(text.slice(0, caret))
  if (!m) return null
  const start = m.index + m[1].length
  return { kind: m[2] as '/' | '@', query: m[3], start, end: caret }
}

const matches = (q: string, ...fields: (string | undefined)[]): boolean => {
  const needle = q.trim().toLowerCase()
  return !needle || fields.some((f) => !!f && f.toLowerCase().includes(needle))
}

const skillMatches = (s: SkillInfo, q: string): boolean => matches(q, s.id, s.label, s.labelAr, s.description, s.descriptionAr)

const connectorName = (id: IntegrationId, lang: Lang): string => PLATFORMS[id]?.name[lang] ?? String(id).replace(/^custom_/, '')

const awaitingConnect = new Set<IntegrationId>()

function pickConnector(id: IntegrationId, lang: Lang) {
  const st = useStore.getState()
  const picked = st.pickedConnectors.includes(id)
  st.togglePickedConnector(id)
  if (picked || !st.sessionConnectors || isConnectorEnabled(st.sessionConnectors, id)) return
  void st.setSessionConnectors([...st.sessionConnectors, id]).catch((e) =>
    st.notify(`${L(lang, 'تعذّر تفعيل الموصل للمحادثة', 'Could not enable the connector for this chat')}: ${(e as Error).message}`, 'error')
  )
}

async function connectFromComposer(id: IntegrationId, lang: Lang) {
  const st = useStore.getState()
  awaitingConnect.add(id)
  st.notify(L(lang, `يُفتح المتصفح لتسجيل الدخول في ${connectorName(id, 'ar')}…`, `Opening your browser to sign in to ${connectorName(id, 'en')}…`), 'info')
  try {
    await st.connectIntegration(id)
    const state = useStore.getState().integrations.find((x) => x.id === id)
    if (state?.needsToken || state?.needsClient) {
      st.setOverlay('integrations')
      st.notify(L(lang, `${connectorName(id, 'ar')} يحتاج مفتاح وصول — الصقه في نافذة الموصلات`, `${connectorName(id, 'en')} needs an access key — paste it in the connectors window`), 'info')
    }
  } catch (e) {
    awaitingConnect.delete(id)
    st.notify(`${L(lang, 'تعذّر بدء الربط', 'Could not start connecting')}: ${(e as Error).message}`, 'error')
  }
}

function useConnectAutoPick(lang: Lang) {
  const integrations = useStore((s) => s.integrations)
  useEffect(() => {
    for (const state of integrations) {
      if (!awaitingConnect.has(state.id)) continue
      if (state.status === 'connected') {
        awaitingConnect.delete(state.id)
        if (!useStore.getState().pickedConnectors.includes(state.id)) pickConnector(state.id, lang)
        useStore.getState().notify(L(lang, `تم ربط ${connectorName(state.id, 'ar')} وأُضيف لطلبك`, `${connectorName(state.id, 'en')} connected and added to your request`), 'info')
      } else if (state.status === 'error' || state.status === 'disconnected') {
        awaitingConnect.delete(state.id)
      }
    }
  }, [integrations, lang])
}

export function skillsPlaceholder(lang: Lang, skills: SkillInfo[]): string | null {
  if (skills.some((s) => s.id === 'skill-creator')) return L(lang, 'صف المهارة الاحترافية التي تريد من الوكيل صناعتها وحفظها في التطبيق…', 'Describe the professional skill you want the agent to craft and save in the app…')
  if (skills.length === 1) return L(lang, `اكتب طلبك لتنفيذه بمهارة «${skillLabel(skills[0], lang)}»…`, `Write your request to run with skill “${skillLabel(skills[0], lang)}”…`)
  if (skills.length > 1) return L(lang, `اكتب طلبك لتنفيذه بالمهارات المحددة (${skills.length})…`, `Write your request to run with the ${skills.length} selected skills…`)
  return null
}

export function useComposerKit({ text, updateText, ta, onLayout }: { text: string; updateText: (v: string) => void; ta: RefObject<HTMLTextAreaElement | null>; onLayout?: (l: WorkspaceLayout) => void }) {
  const { lang } = useLang()
  const skills = useStore((s) => s.skills)
  const activeSkills = useStore((s) => s.activeSkills)
  const pickedConnectors = useStore((s) => s.pickedConnectors)
  const integrations = useStore((s) => s.integrations)
  const openSettingsTab = useStore((s) => s.openSettingsTab)
  const [trigger, setTrigger] = useState<Trigger | null>(null)
  const [active, setActive] = useState(0)
  useConnectAutoPick(lang)

  const commands = useMemo<SlashCommand[]>(() => {
    const stage = (tab: 'preview' | 'code' | 'terminal' | 'log' | 'workbench') => () => { onLayout?.('stage'); useStore.getState().focusTab(tab) }
    return [
      { id: 'skills', label: L(lang, 'إدارة المهارات', 'Manage skills'), hint: L(lang, 'مكتبة المهارات وإنشاء مهارة جديدة', 'Skill library and creating a new skill'), run: () => openSettingsTab('skills') },
      { id: 'connectors', label: L(lang, 'الموصلات', 'Connectors'), hint: L(lang, 'ربط المنصات وإدارتها', 'Connect and manage platforms'), run: () => useStore.getState().setOverlay('integrations') },
      { id: 'prompt', label: L(lang, 'تخصيص برومنت الوكلاء', 'Customize agent prompts'), hint: L(lang, 'برومنت الوكيل الباني والمتحكّم بالكمبيوتر', 'Builder and computer-control agent prompts'), run: () => openSettingsTab('prompts') },
      { id: 'settings', label: L(lang, 'الإعدادات', 'Settings'), hint: L(lang, 'المزوّدون والنماذج والحدود', 'Providers, models, and limits'), run: () => openSettingsTab('providers') },
      { id: 'projects', label: L(lang, 'المشاريع', 'Projects'), hint: L(lang, 'فتح درج المشاريع', 'Open the projects drawer'), run: () => useStore.getState().setOverlay('projects') },
      { id: 'new', label: L(lang, 'محادثة جديدة', 'New chat'), hint: L(lang, 'بدء شات فارغ', 'Start an empty chat'), run: () => void useStore.getState().newSession() },
      { id: 'plan', label: L(lang, 'وضع الخطة', 'Plan mode'), hint: L(lang, 'فحص وعرض خطة دون تنفيذ', 'Inspect and present a plan without executing'), run: () => void applyPermissionMode('plan') },
      { id: 'preview', label: L(lang, 'المعاينة', 'Preview'), hint: L(lang, 'فتح لوحة المعاينة الحيّة', 'Open the live preview panel'), run: stage('preview') },
      { id: 'code', label: L(lang, 'الكود', 'Code'), hint: L(lang, 'فتح شجرة الملفات', 'Open the file tree'), run: stage('code') },
      { id: 'terminal', label: L(lang, 'الطرفية', 'Terminal'), hint: L(lang, 'فتح طرفية العمليات', 'Open the process terminal'), run: stage('terminal') },
      { id: 'log', label: L(lang, 'سجل الوكيل', 'Agent log'), hint: L(lang, 'فتح سجل الأدوات والتنبيهات', 'Open the tools and alerts log'), run: stage('log') },
      { id: 'workbench', label: L(lang, 'بيئة العمل', 'Workbench'), hint: L(lang, 'خط الإنتاج والمونتاج والتدقيق', 'Pipeline, montage, and audits'), run: stage('workbench') }
    ]
  }, [lang, onLayout, openSettingsTab])

  const items = useMemo<PaletteItem[]>(() => {
    if (!trigger) return []
    const q = trigger.query
    if (trigger.kind === '/') {
      const cmds = trigger.start === 0 ? commands.filter((c) => c.id.startsWith(q.toLowerCase()) || matches(q, c.label)) : []
      return [
        ...skills.filter((s) => skillMatches(s, q)).map((skill): PaletteItem => ({ key: `s:${skill.id}`, kind: 'skill', skill })),
        ...cmds.map((command): PaletteItem => ({ key: `c:${command.id}`, kind: 'command', command }))
      ]
    }
    const status = new Map(integrations.map((x) => [x.id, x.status]))
    const connected = integrations.filter((x) => x.status === 'connected' && matches(q, x.id, connectorName(x.id, 'ar'), connectorName(x.id, 'en')))
    const connectable = CONNECTORS.filter((c) => status.get(c.id) !== 'connected' && matches(q, c.id, c.name.ar, c.name.en, c.category.ar, c.category.en)).slice(0, q ? 12 : 6)
    return [
      ...connected.map((x): PaletteItem => ({ key: `k:${x.id}`, kind: 'connector', id: x.id, connected: true })),
      ...connectable.map((c): PaletteItem => ({ key: `n:${c.id}`, kind: 'connector', id: c.id, connected: false }))
    ]
  }, [trigger, commands, skills, integrations])

  const index = Math.max(0, Math.min(active, items.length - 1))

  const sync = (value: string, caret: number | null) => {
    const next = caret == null ? null : findTrigger(value, caret)
    setTrigger(next)
    if (next?.kind !== trigger?.kind || next?.start !== trigger?.start) setActive(0)
  }

  const removeToken = () => {
    if (!trigger) return
    const next = `${text.slice(0, trigger.start)}${text.slice(trigger.end)}`
    updateText(next)
    setTrigger(null)
    requestAnimationFrame(() => {
      const el = ta.current
      if (!el) return
      el.focus()
      el.setSelectionRange(trigger.start, trigger.start)
    })
  }

  const choose = (item: PaletteItem) => {
    removeToken()
    if (item.kind === 'command') item.command.run()
    else if (item.kind === 'skill') useStore.getState().toggleSkill(item.skill)
    else if (item.connected) pickConnector(item.id, lang)
    else void connectFromComposer(item.id, lang)
  }

  const insertTrigger = (kind: '/' | '@') => {
    const el = ta.current
    const caret = el?.selectionStart ?? text.length
    const before = text.slice(0, caret)
    const pad = before && !/\s$/.test(before) ? ' ' : ''
    const next = `${before}${pad}${kind}${text.slice(caret)}`
    const pos = caret + pad.length + 1
    updateText(next)
    setTrigger({ kind, query: '', start: pos - 1, end: pos })
    setActive(0)
    requestAnimationFrame(() => {
      el?.focus()
      el?.setSelectionRange(pos, pos)
    })
  }

  const onKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (trigger) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (!items.length) return false
        e.preventDefault()
        const step = e.key === 'ArrowDown' ? 1 : -1
        setActive((a) => (Math.max(0, Math.min(a, items.length - 1)) + step + items.length) % items.length)
        return true
      }
      if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey && !e.nativeEvent.isComposing && items[index]) {
        e.preventDefault()
        choose(items[index])
        return true
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setTrigger(null)
        return true
      }
    }
    if (e.key === 'Backspace' && !text && (e.currentTarget.selectionStart ?? 0) === 0) {
      const st = useStore.getState()
      const lastConnector = st.pickedConnectors.at(-1)
      const lastSkill = st.activeSkills.at(-1)
      if (lastConnector) { e.preventDefault(); st.togglePickedConnector(lastConnector); return true }
      if (lastSkill) { e.preventDefault(); st.toggleSkill(lastSkill); return true }
    }
    return false
  }

  return { lang, trigger, items, index, setActive, choose, sync, onKeyDown, insertTrigger, close: () => setTrigger(null), activeSkills, pickedConnectors }
}

export type ComposerKit = ReturnType<typeof useComposerKit>

export function ComposerPalette({ kit }: { kit: ComposerKit }) {
  const { lang, trigger, items, index } = kit
  const activeSkills = useStore((s) => s.activeSkills)
  const picked = useStore((s) => s.pickedConnectors)
  const integrations = useStore((s) => s.integrations)
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>('[data-active="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [index, trigger?.kind])

  if (!trigger) return null
  const isSlash = trigger.kind === '/'
  let lastSection = ''

  return (
    <div ref={listRef} className="slash-menu palette rise" role="listbox" aria-label={isSlash ? L(lang, 'مهارات وأوامر سريعة', 'Quick skills and commands') : L(lang, 'الموصلات', 'Connectors')}>
      <div className="palette-head">
        <span className="palette-key" aria-hidden>{isSlash ? <Slash size={11} /> : <AtSign size={11} />}</span>
        <span className="min-w-0 flex-1 truncate">
          {isSlash ? L(lang, 'أضف مهارة أو نفّذ أمرًا', 'Add a skill or run a command') : L(lang, 'أشِر إلى منصة أو اربط حسابًا جديدًا', 'Point to a platform or connect a new account')}
        </span>
        {trigger.query && <span className="palette-query mono" dir="auto">{trigger.query}</span>}
      </div>
      {items.map((item, i) => {
        const section = item.kind === 'command' ? 'cmd' : item.kind === 'skill' ? 'skill' : item.connected ? 'on' : 'new'
        const header = section !== lastSection
        lastSection = section
        const title =
          section === 'cmd' ? L(lang, 'أوامر', 'Commands')
            : section === 'skill' ? L(lang, 'مهارات — اختر أكثر من واحدة', 'Skills — pick as many as you like')
              : section === 'on' ? L(lang, 'موصلات متصلة', 'Connected')
                : L(lang, 'اربط بتسجيل دخول في المتصفح', 'Connect with a browser sign-in')
        const selected = item.kind === 'skill' ? activeSkills.some((s) => s.id === item.skill.id) : item.kind === 'connector' ? picked.includes(item.id) : false
        const connecting = item.kind === 'connector' && integrations.find((x) => x.id === item.id)?.status === 'connecting'
        return (
          <div key={item.key}>
            {header && <p className="palette-section">{title}</p>}
            <button
              type="button"
              role="option"
              aria-selected={i === index}
              data-active={i === index}
              data-picked={selected || undefined}
              className="slash-item"
              onMouseEnter={() => kit.setActive(i)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => kit.choose(item)}
            >
              {item.kind === 'command' ? (
                <span className="slash-icon"><TerminalSquare size={13} /></span>
              ) : item.kind === 'skill' ? (
                item.skill.id === 'skill-creator'
                  ? <span className="slash-icon text-brass-hi"><WandSparkles size={13} /></span>
                  : <span className="skill-avatar palette-avatar" data-tone={skillTone(item.skill.id)}>{skillInitial(skillLabel(item.skill, lang), item.skill.id)}</span>
              ) : (
                <span className="int-icon palette-brand" style={{ color: platformAccent(item.id) }}><PlatformIcon id={item.id} size={14} /></span>
              )}
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold text-ink">
                  {item.kind === 'command' ? item.command.label : item.kind === 'skill' ? skillLabel(item.skill, lang) : connectorName(item.id, lang)}
                </span>
                <span className="block truncate t-2xs text-mute">
                  {item.kind === 'command' ? item.command.hint : item.kind === 'skill' ? skillDesc(item.skill, lang) : PLATFORMS[item.id]?.description[lang] ?? ''}
                </span>
              </span>
              {item.kind === 'command' && <span className="mono shrink-0 t-2xs text-faint">/{item.command.id}</span>}
              {selected && <Check size={13} strokeWidth={3} className="shrink-0 text-brass-hi" />}
              {item.kind === 'connector' && !item.connected && (
                connecting ? <LoaderCircle size={12} className="spin shrink-0 text-brass-hi" /> : <span className="palette-connect"><ExternalLink size={10} />{L(lang, 'ربط', 'Connect')}</span>
              )}
            </button>
          </div>
        )
      })}
      {items.length === 0 && <p className="px-2 py-3 text-center t-xs text-mute">{L(lang, 'لا نتيجة مطابقة', 'No matching results')}</p>}
      <div className="palette-foot" aria-hidden>
        <span><kbd>↑</kbd><kbd>↓</kbd> {L(lang, 'تنقّل', 'Move')}</span>
        <span><kbd>Enter</kbd> {L(lang, 'اختيار', 'Pick')}</span>
        <span><kbd>Esc</kbd> {L(lang, 'إغلاق', 'Close')}</span>
      </div>
    </div>
  )
}

export function RefChip({ kind, id, label, tone, onRemove }: { kind: 'skill' | 'connector'; id: string; label: string; tone?: string; onRemove?: () => void }) {
  const { lang } = useLang()
  return (
    <span className="ref-chip" data-kind={kind} data-tone={tone} title={label} style={kind === 'connector' ? { ['--chip-accent' as string]: platformAccent(id as IntegrationId) } : undefined}>
      {kind === 'skill'
        ? <span className="ref-chip-mark" data-tone={tone}><Sparkles size={10} strokeWidth={2.4} /></span>
        : <span className="ref-chip-mark ref-chip-brand"><PlatformIcon id={id as IntegrationId} size={11} /></span>}
      <span className="ref-chip-label">{label}</span>
      {onRemove && (
        <button type="button" className="ref-chip-x" aria-label={L(lang, `إزالة ${label}`, `Remove ${label}`)} onClick={onRemove}>
          <X size={10} strokeWidth={3} />
        </button>
      )}
    </span>
  )
}

export function ComposerRefChips() {
  const { lang } = useLang()
  const activeSkills = useStore((s) => s.activeSkills)
  const picked = useStore((s) => s.pickedConnectors)
  const toggleSkill = useStore((s) => s.toggleSkill)
  const toggleConnector = useStore((s) => s.togglePickedConnector)
  return (
    <>
      {activeSkills.map((s) => (
        <RefChip key={s.id} kind="skill" id={s.id} tone={skillTone(s.id)} label={skillLabel(s, lang)} onRemove={() => toggleSkill(s)} />
      ))}
      {picked.map((id) => (
        <RefChip key={id} kind="connector" id={id} label={connectorName(id, lang)} onRemove={() => toggleConnector(id)} />
      ))}
    </>
  )
}

export function MessageRefChips({ skills, connectors }: { skills: string[]; connectors: string[] }) {
  const { lang } = useLang()
  const library = useStore((s) => s.skills)
  if (!skills.length && !connectors.length) return null
  return (
    <div className="message-refs" aria-label={L(lang, 'المهارات والموصلات المحددة', 'Selected skills and connectors')}>
      {skills.map((id) => {
        const s = library.find((x) => x.id === id)
        return <RefChip key={`s:${id}`} kind="skill" id={id} tone={skillTone(id)} label={s ? skillLabel(s, lang) : id} />
      })}
      {connectors.map((id) => (
        <RefChip key={`c:${id}`} kind="connector" id={id} label={connectorName(id as IntegrationId, lang)} />
      ))}
    </div>
  )
}

export function ComposerHints({ kit }: { kit: ComposerKit }) {
  const { lang } = kit
  return (
    <div className="composer-hints" aria-label={L(lang, 'اختصارات صندوق الكتابة', 'Composer shortcuts')}>
      <button type="button" className="composer-hint" onClick={() => kit.insertTrigger('/')}>
        <kbd>/</kbd>{L(lang, 'مهارات وأوامر', 'Skills & commands')}
      </button>
      <button type="button" className="composer-hint" onClick={() => kit.insertTrigger('@')}>
        <kbd>@</kbd>{L(lang, 'موصلات', 'Connectors')}
      </button>
      <span className="composer-hint" aria-hidden><kbd dir="ltr">Ctrl V</kbd>{L(lang, 'صورة', 'Image')}</span>
      <span className="composer-hint" aria-hidden><kbd dir="ltr">Shift ↵</kbd>{L(lang, 'سطر جديد', 'New line')}</span>
    </div>
  )
}

export function AddMenu({ sessionId, disabled, withGoalPlan, onImage, onFiles, onFolder, onGoal }: { sessionId: string | null; disabled: boolean; withGoalPlan: boolean; onImage: () => void; onFiles: () => void; onFolder: () => void; onGoal: () => void }) {
  const { lang } = useLang()
  const skills = useStore((s) => s.skills)
  const activeSkills = useStore((s) => s.activeSkills)
  const toggleSkill = useStore((s) => s.toggleSkill)
  const importSkills = useStore((s) => s.importSkills)
  const openSettingsTab = useStore((s) => s.openSettingsTab)
  const integrations = useStore((s) => s.integrations)
  const picked = useStore((s) => s.pickedConnectors)
  const sessionConnectors = useStore((s) => s.sessionConnectors)
  const setSessionConnectors = useStore((s) => s.setSessionConnectors)
  const notify = useStore((s) => s.notify)
  const [open, setOpen] = useState(false)
  const [view, setView] = useState<'main' | 'skills' | 'connectors'>('main')
  const [query, setQuery] = useState('')
  const [importing, setImporting] = useState(false)
  const wrap = useRef<HTMLDivElement>(null)

  const close = () => {
    setOpen(false)
    setView('main')
    setQuery('')
  }

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) close()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  const go = (v: 'main' | 'skills' | 'connectors') => {
    setView(v)
    setQuery('')
  }

  const connected = integrations.filter((x) => x.status === 'connected')
  const statusOf = new Map(integrations.map((x) => [x.id, x.status]))
  const skillList = skills.filter((s) => skillMatches(s, query))
  const connectedList = connected.filter((x) => matches(query, x.id, connectorName(x.id, 'ar'), connectorName(x.id, 'en')))
  const connectable = CONNECTORS.filter((c) => statusOf.get(c.id) !== 'connected' && matches(query, c.id, c.name.ar, c.name.en, c.category.ar, c.category.en))

  const toggleSession = (id: IntegrationId) => {
    const base = (sessionConnectors ?? connected.map((c) => c.id)).filter((x) => connected.some((c) => c.id === x))
    const next = base.includes(id) ? base.filter((x) => x !== id) : [...base, id]
    void setSessionConnectors(next).catch((e) =>
      notify(L(lang, `تعذّر حفظ اختيار الموصلات: ${(e as Error).message}`, `Could not save the connector selection: ${(e as Error).message}`), 'error')
    )
  }

  const runImport = async () => {
    setImporting(true)
    try {
      const { imported, failed } = await importSkills()
      if (imported.length) notify(L(lang, `أُضيفت ${imported.length} مهارة إلى مكتبتك`, `Added ${imported.length} skill${imported.length > 1 ? 's' : ''} to your library`), 'info')
      if (failed.length) notify(L(lang, `تعذّر استيراد: ${failed.join('، ')}`, `Could not import: ${failed.join(', ')}`), 'error')
    } catch (e) {
      notify(L(lang, `تعذّر استيراد المهارة: ${(e as Error).message}`, `Could not import skill: ${(e as Error).message}`), 'error')
    } finally {
      setImporting(false)
    }
  }

  const header = (icon: ReactNode, placeholder: string, count: string) => (
    <div className="composer-menu-search">
      <button type="button" onClick={() => go('main')} className="composer-menu-back" aria-label={L(lang, 'رجوع', 'Back')} title={L(lang, 'رجوع', 'Back')}>
        <ChevronLeft size={13} className="rotate-180" />
      </button>
      {icon}
      <input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); go('main') }
        }}
        placeholder={placeholder}
        aria-label={placeholder}
        autoFocus
        spellCheck={false}
      />
      <span className="t-2xs num shrink-0">{count}</span>
    </div>
  )

  const item = (icon: ReactNode, label: string, onClick: () => void, extra?: ReactNode, itemDisabled?: boolean) => (
    <button type="button" role="menuitem" className="composer-menu-item" disabled={itemDisabled} onClick={onClick}>
      <span className="composer-menu-icon">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {extra}
    </button>
  )

  return (
    <div ref={wrap} className="relative">
      <button
        type="button"
        className="composer-plus-btn disabled:cursor-not-allowed disabled:opacity-45"
        data-open={open}
        title={L(lang, 'إضافة صورة، ملف، مجلد، مهارات، أو موصلات', 'Add an image, file, folder, skills, or connectors')}
        aria-label={L(lang, 'قائمة الإضافات والمهارات والموصلات', 'Attachments, skills, and connectors menu')}
        aria-expanded={open}
        disabled={disabled}
        onClick={() => {
          if (open) return close()
          setOpen(true)
          go('main')
          void useStore.getState().refreshSkills().catch(() => {})
        }}
      >
        <Plus size={16} strokeWidth={2.4} />
      </button>

      {open && (
        <div className="composer-menu rise" data-view={view} role="menu" aria-label={L(lang, 'إضافات المحادثة', 'Conversation attachments')}>
          {view === 'main' ? (
            <div className="space-y-0.5">
              {item(<ImagePlus size={12} />, L(lang, 'إضافة صورة', 'Add image'), () => { close(); onImage() }, <kbd className="composer-menu-kbd" dir="ltr">Ctrl+V</kbd>)}
              {item(<FilePlus2 size={12} />, L(lang, 'إضافة ملف', 'Add file'), () => { close(); onFiles() })}
              {item(<FolderPlus size={12} />, L(lang, 'إضافة مجلد', 'Add folder'), () => { close(); onFolder() })}
              <div className="composer-menu-sep" />
              {item(<Sparkles size={12} />, L(lang, 'المهارات', 'Skills'), () => go('skills'), (
                <>
                  {activeSkills.length > 0 && <span className="badge !h-4 !px-1.5 !text-[9.5px]" data-tone="brass">{activeSkills.length}</span>}
                  <kbd className="composer-menu-kbd">/</kbd>
                  <ChevronLeft size={13} className="shrink-0 text-faint" />
                </>
              ))}
              {item(<Plug size={12} />, L(lang, 'الموصلات', 'Connectors'), () => go('connectors'), (
                <>
                  {picked.length > 0 && <span className="badge !h-4 !px-1.5 !text-[9.5px]" data-tone="brass">{picked.length}</span>}
                  <kbd className="composer-menu-kbd">@</kbd>
                  <ChevronLeft size={13} className="shrink-0 text-faint" />
                </>
              ), !sessionId)}
              {withGoalPlan && (
                <>
                  <div className="composer-menu-sep" />
                  {item(<Target size={12} />, L(lang, 'هدف', 'Goal'), () => { close(); onGoal() })}
                  {item(<ListChecks size={12} />, L(lang, 'خطة', 'Plan'), () => {
                    close()
                    void applyPermissionMode('plan').then((ok) => {
                      if (ok) notify(L(lang, 'فُعّل وضع الخطة: فحص وعرض خطة دون تنفيذ', 'Plan mode on: inspect and present a plan without executing'), 'info')
                    })
                  })}
                </>
              )}
            </div>
          ) : view === 'skills' ? (
            <div className="space-y-1">
              {header(<Search size={12} className="shrink-0" />, L(lang, 'ابحث عن مهارة', 'Search skills'), `${activeSkills.length}/${skills.length}`)}
              <p className="palette-section">{L(lang, 'اختر مهارة أو أكثر — يقرؤها الوكيل قبل البدء', 'Pick one or more — the agent reads them before starting')}</p>
              <div className="composer-menu-scroll">
                {skillList.map((s) => {
                  const on = activeSkills.some((x) => x.id === s.id)
                  return (
                    <button key={s.id} type="button" role="menuitemcheckbox" aria-checked={on} data-picked={on || undefined} onClick={() => toggleSkill(s)} className="composer-menu-item pick-row" title={skillDesc(s, lang) || skillLabel(s, lang)}>
                      <span className="skill-avatar" data-tone={skillTone(s.id)}>{skillInitial(skillLabel(s, lang), s.id)}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-semibold text-ink">{skillLabel(s, lang)}</span>
                        <span className="block truncate t-2xs text-mute">{skillDesc(s, lang)}</span>
                      </span>
                      <span className="pick-check" data-on={on} aria-hidden>{on && <Check size={10} strokeWidth={3.4} />}</span>
                    </button>
                  )
                })}
                {skillList.length === 0 && <p className="px-2 py-3 text-center t-xs text-mute">{L(lang, 'لا مهارة مطابقة', 'No matching skill')}</p>}
              </div>
              <div className="composer-menu-sep" />
              {item(importing ? <LoaderCircle size={12} className="spin" /> : <Upload size={12} />, L(lang, 'إضافة مهارة من جهازك', 'Add skill from local'), () => void runImport(), undefined, importing)}
              {item(<Settings2 size={12} />, L(lang, 'إدارة المهارات', 'Manage skills'), () => { close(); openSettingsTab('skills') })}
              {activeSkills.length > 0 && (
                <button type="button" className="btn btn-brass pick-done" onClick={close}>
                  {L(lang, `تم — ${activeSkills.length} مهارة`, `Done — ${activeSkills.length} skill${activeSkills.length > 1 ? 's' : ''}`)}
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-1">
              {header(<Plug size={12} className="shrink-0" />, L(lang, 'ابحث عن منصة', 'Search platforms'), `${picked.length}/${connected.length}`)}
              <div className="composer-menu-scroll">
                {connectedList.length > 0 && <p className="palette-section">{L(lang, 'متصلة — أشِر إليها لهذا الطلب', 'Connected — point to them for this request')}</p>}
                {connectedList.map((c) => {
                  const on = picked.includes(c.id)
                  const enabled = isConnectorEnabled(sessionConnectors, c.id)
                  return (
                    <div key={c.id} className="composer-menu-item int-pick-row pick-row" data-picked={on || undefined}>
                      <button type="button" role="menuitemcheckbox" aria-checked={on} className="flex min-w-0 flex-1 items-center gap-2 text-start" onClick={() => pickConnector(c.id, lang)}>
                        <span className="int-icon" style={{ color: platformAccent(c.id) }}><PlatformIcon id={c.id} size={13} /></span>
                        <span className="min-w-0 flex-1 truncate font-semibold text-ink">{connectorName(c.id, lang)}</span>
                        <span className="pick-check" data-on={on} aria-hidden>{on && <Check size={10} strokeWidth={3.4} />}</span>
                      </button>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={enabled}
                        className="int-switch-btn"
                        title={enabled ? L(lang, 'متاح للوكيل في هذه المحادثة — اضغط للإيقاف', 'Available to the agent in this chat — click to turn off') : L(lang, 'موقوف في هذه المحادثة — اضغط للتفعيل', 'Off for this chat — click to turn on')}
                        aria-label={L(lang, `إتاحة ${connectorName(c.id, 'ar')} في هذه المحادثة`, `Make ${connectorName(c.id, 'en')} available in this chat`)}
                        onClick={() => toggleSession(c.id)}
                      >
                        <span className="int-switch" data-on={enabled} aria-hidden><span /></span>
                      </button>
                    </div>
                  )
                })}
                {connectable.length > 0 && <p className="palette-section">{L(lang, 'اربط حسابًا — يفتح المتصفح لتسجيل الدخول مباشرة', 'Connect an account — opens your browser to sign in')}</p>}
                {connectable.map((c) => {
                  const connecting = statusOf.get(c.id) === 'connecting'
                  return (
                    <button key={c.id} type="button" role="menuitem" className="composer-menu-item int-pick-row" disabled={connecting} onClick={() => void connectFromComposer(c.id, lang)} title={c.description[lang]}>
                      <span className="int-icon" style={{ color: platformAccent(c.id) }}><PlatformIcon id={c.id} size={13} /></span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-semibold text-ink">{c.name[lang]}</span>
                        <span className="block truncate t-2xs text-mute">{c.category[lang]}</span>
                      </span>
                      {connecting ? <LoaderCircle size={12} className="spin shrink-0 text-brass-hi" /> : <span className="palette-connect"><ExternalLink size={10} />{L(lang, 'ربط', 'Connect')}</span>}
                    </button>
                  )
                })}
                {connectedList.length === 0 && connectable.length === 0 && <p className="int-pick-empty">{L(lang, 'لا منصة مطابقة.', 'No matching platform.')}</p>}
              </div>
              <div className="composer-menu-sep" />
              {item(<Settings2 size={12} />, L(lang, 'إدارة الموصلات', 'Manage connectors'), () => { close(); useStore.getState().setOverlay('integrations') })}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
