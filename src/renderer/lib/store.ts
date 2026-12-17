import { create } from 'zustand'
import type {
  AgentEvent, ChatItem, ComputerControlAction, ComputerState, IntegrationId, IntegrationState, LoadedSession, ModelRef, Phase, PreviewState, ProjectInfo, ProviderPublic, SessionInfo, SessionMode, SessionSearchHit, Settings, SkillInfo, TodoItem
} from '@shared/types'
import { validateImages } from '@shared/images'
import { clearedComputerState } from '@shared/types'
import { isEnglish } from './lang'
import { maskSecrets } from './redact'

export type Tab = 'preview' | 'workbench' | 'code' | 'terminal' | 'log'
export type WorkbenchMode = 'game' | 'site' | 'app' | 'montage' | 'image'

const TAB_VALUES: Tab[] = ['preview', 'workbench', 'code', 'terminal', 'log']

function storedTab(): Tab {
  try {
    const v = localStorage.getItem('nt.stageTab')
    return TAB_VALUES.includes(v as Tab) ? (v as Tab) : 'preview'
  } catch {
    return 'preview'
  }
}

function persistTab(tab: Tab): void {
  try { localStorage.setItem('nt.stageTab', tab) } catch {}
}
type Overlay = null | 'projects' | 'settings' | 'provider' | 'sessions' | 'integrations'
export type SettingsTab = 'providers' | 'prompts' | 'skills' | 'subscription' | 'system'

export interface LogEntry {
  id: number
  ts: number
  kind: 'tool' | 'notice'
  text: string
  arg?: string
  ok?: boolean
  ms?: number
  level?: 'info' | 'warn' | 'error'
}

type ProjectRow = ProjectInfo & { sessionId: string | null }

interface State {
  ready: boolean
  canManageProviders: boolean
  providers: ProviderPublic[]
  settings: Settings | null
  defaultPrompts: { studioPrompt: string; agentPrompt: string; workspaceRoot: string }
  skills: SkillInfo[]
  activeSkills: SkillInfo[]
  pickedConnectors: IntegrationId[]
  settingsTab: SettingsTab
  projects: ProjectRow[]
  integrations: IntegrationState[]
  sessionId: string | null
  sessionConnectors: IntegrationId[] | null
  project: ProjectInfo | null
  items: ChatItem[]
  plan: TodoItem[]
  phase: Phase
  phaseLabel: string
  running: boolean
  needsResume: boolean
  usage: { tokens: number; window: number; step: number; cost?: number } | null
  preview: PreviewState
  computer: ComputerState
  computerLoaded: boolean
  tab: Tab
  workbench: WorkbenchMode | null
  stageRev: number
  overlay: Overlay
  log: LogEntry[]
  toast: { text: string; level: 'info' | 'warn' | 'error' } | null
  treeRev: number
  selectedFile: string | null
  chatW: number
  sessions: SessionInfo[]
  workflows: Record<string, Extract<AgentEvent, { t: 'workflow' }>['run']>
  unreadSessions: string[]
  mode: SessionMode
  studioSessionId: string | null
  agentSessionId: string | null
  setMode(m: SessionMode): Promise<void>
  setSessionConnectors(ids: IntegrationId[]): Promise<void>
  bind(): () => void
  bootstrap(): Promise<void>
  refreshProviders(): Promise<void>
  refreshProjects(): Promise<void>
  refreshIntegrations(): Promise<void>
  connectIntegration(id: IntegrationId): Promise<void>
  submitIntegrationToken(id: IntegrationId, token: string): Promise<void>
  submitIntegrationClient(id: IntegrationId, clientId: string, clientSecret: string): Promise<void>
  cancelIntegration(id: IntegrationId): Promise<void>
  disconnectIntegration(id: IntegrationId): Promise<void>
  refreshIntegration(id: IntegrationId): Promise<void>
  refreshSessions(): Promise<void>
  refreshSkills(): Promise<void>
  saveSkill(input: { id: string; label: string; labelAr?: string; description: string; descriptionAr?: string; content: string }): Promise<SkillInfo>
  removeSkill(id: string): Promise<void>
  importSkills(): Promise<{ imported: SkillInfo[]; failed: string[] }>
  toggleSkill(s: SkillInfo): void
  addSkill(s: SkillInfo): void
  switchSkill(next: SkillInfo, family: string[]): void
  togglePickedConnector(id: IntegrationId): void
  clearComposerPicks(): void
  openWorkbench(mode: WorkbenchMode): void
  openSettingsTab(tab: SettingsTab): void
  setSettings(p: Partial<Settings>): Promise<void>
  applyLoaded(l: LoadedSession): void
  newSession(): Promise<void>
  openNewChatFor(projectId: string): Promise<void>
  openProject(id: string): Promise<void>
  loadSession(id: string): Promise<void>
  renameSession(id: string, title: string): Promise<void>
  setSessionPinned(id: string, pinned: boolean): Promise<void>
  setSessionArchived(id: string, archived: boolean): Promise<void>
  deleteSessionPermanent(id: string): Promise<void>
  forkSession(id: string): Promise<void>
  rewindTo(msgIndex: number, restoreFiles: boolean): Promise<void>
  searchSessions(query: string): Promise<SessionSearchHit[]>
  cycleSession(dir: 1 | -1): Promise<void>
  deleteAllChats(): Promise<number>
  send(text: string, images?: { mediaType: string; data: string }[]): Promise<boolean>
  regenerate(): Promise<void>
  stop(): Promise<void>
  resume(): Promise<void>
  answer(askId: string, value: string, display?: string): Promise<void>
  setTab(t: Tab): void
  focusTab(tab: Tab): void
  openFileInStage(path: string): void
  setChatWidth(w: number): void
  setOverlay(o: Overlay): void
  notify(text: string, level?: 'info' | 'warn' | 'error'): void
  bumpTreeRev(): void
  handle(e: AgentEvent): void
  currentModel(): ModelRef | null
  newChatForProject: () => Promise<void>
  closePreview: () => Promise<void>
  computerControl: (action: ComputerControlAction) => Promise<void>
}

let logId = 0
const entry = (e: Omit<LogEntry, 'id' | 'ts'>): LogEntry => ({ id: ++logId, ts: Date.now(), ...e })
const uid = () => Math.random().toString(36).slice(2, 9)
let bootPromise: Promise<void> | null = null
let toastTimer: ReturnType<typeof setTimeout> | null = null
let navSeq = 0
let integrationsGen = 0
const lastSeqBySession = new Map<string, number>()
const en = (): boolean => {
  const s = useStore.getState().settings?.language
  if (s === 'ar' || s === 'en') return s === 'en'
  return isEnglish()
}

function agentBusy(): boolean {
  const st = useStore.getState()
  return (st.mode === 'agent' && st.running) || st.sessions.some((x) => x.running && x.mode === 'agent')
}

function shouldApply(e: Pick<AgentEvent, '__seq'>, lastSeqForSession: number | undefined): boolean {
  if (typeof e.__seq !== 'number') return true
  return e.__seq > (lastSeqForSession ?? -Infinity)
}

let curTask: string | undefined
let curTaskText = ''

const ITEMS_CAP = 1500
const ITEMS_KEEP = 1200
const WINDOW_MARKER_ID = '__window_marker__'
let windowHiddenTotal = 0

function isPreservedItem(it: ChatItem): boolean {
  if ((it.kind === 'assistant' || it.kind === 'thinking') && it.streaming) return true
  if (it.kind === 'tool' && (it.status === 'running' || it.pending)) return true
  if (it.kind === 'ask' && it.answered === undefined) return true
  return false
}

function windowItems(items: ChatItem[]): ChatItem[] {
  const base = items.length > 0 && items[0].id === WINDOW_MARKER_ID ? items.slice(1) : items
  if (base.length <= ITEMS_KEEP) return items
  const tailStart = base.length - ITEMS_KEEP
  let lastUserIdx = -1
  for (let k = base.length - 1; k >= 0; k--) {
    if (base[k].kind === 'user') { lastUserIdx = k; break }
  }
  const preserved: ChatItem[] = []
  for (let k = 0; k < tailStart; k++) {
    const it = base[k]
    if (k === lastUserIdx || isPreservedItem(it)) preserved.push(it)
  }
  windowHiddenTotal += tailStart - preserved.length
  const marker: ChatItem = {
    kind: 'notice',
    id: WINDOW_MARKER_ID,
    level: 'info',
    text: en()
      ? `… ${windowHiddenTotal} earlier items hidden (full history kept in this session) …`
      : `… أُخفي ${windowHiddenTotal} عنصراً سابقاً (السجل الكامل محفوظ في الجلسة) …`
  }
  return [marker, ...preserved, ...base.slice(tailStart)]
}

function finalizeStreaming(items: ChatItem[]): ChatItem[] {
  let hit = false
  const out: ChatItem[] = []
  for (const it of items) {
    if ((it.kind === 'thinking' || it.kind === 'assistant') && it.streaming) {
      hit = true
      if (it.text.trim()) out.push({ ...it, streaming: false })
      continue
    }
    out.push(it)
  }
  return hit ? out : items
}

export const useStore = create<State>((set, get) => ({
  ready: false,
  canManageProviders: false,
  providers: [],
  settings: null,
  defaultPrompts: { studioPrompt: '', agentPrompt: '', workspaceRoot: '' },
  skills: [],
  activeSkills: [],
  pickedConnectors: [],
  settingsTab: 'providers',
  projects: [],
  integrations: [],
  sessionId: null,
  sessionConnectors: null,
  project: null,
  items: [],
  plan: [],
  phase: 'idle',
  phaseLabel: '',
  running: false,
  needsResume: false,
  usage: null,
  preview: { url: '', title: '', loading: false, device: 'desktop', open: false, errors: 0, boundsEpoch: 0 },
  computer: {
    status: 'idle',
    thought: '',
    stats: { clicks: 0, chars: 0, screenshots: 0, steps: 0, elapsedMs: 0 },
    plan: [],
    lastAction: null,
    lastActions: [],
    cursor: { x: 640, y: 360, nx: 0.5, ny: 0.5 },
    hand: { x: 640, y: 360, nx: 0.5, ny: 0.5, source: 'idle', usesSystemCursor: false, updatedAt: 0 },
    screenWidth: 1280,
    screenHeight: 720,
    logicalWidth: 1280,
    logicalHeight: 720,
    activeWindowTitle: '',
    activeWindowProcess: '',
    stuck: null
  },
  computerLoaded: false,
  tab: storedTab(),
  workbench: null,
  stageRev: 0,
  overlay: null,
  log: [],
  toast: null,
  treeRev: 0,
  selectedFile: null,
  chatW: 500,
  sessions: [],
  workflows: {},
  unreadSessions: [],
  mode: 'studio',
  studioSessionId: null,
  agentSessionId: null,

  bind() {
    const nt = window.nt
    const offs = [
      nt.on<AgentEvent>('agent:event', (e) => get().handle(e)),
      nt.on<PreviewState>('preview:state', (p) => set({ preview: p })),
      nt.on<ComputerState>('computer:state', (c) =>
        set((prev) => ({
          computerLoaded: true,
          computer: {
            ...prev.computer,
            ...c
          }
        }))
      ),
      nt.on<string>('ui:focus', (t) => {
        if (t === 'preview') { set({ tab: 'preview' }); return }
        const mode = t.startsWith('workbench:') ? t.slice('workbench:'.length) : ''
        if (mode === 'game' || mode === 'site' || mode === 'app' || mode === 'montage' || mode === 'image') get().openWorkbench(mode)
      }),
      nt.on('providers:changed', () => void get().refreshProviders().catch(() => get().notify(en() ? 'Failed to refresh providers' : 'تعذّر تحديث المزوّدين', 'error'))),
      nt.on('skills:changed', () => void get().refreshSkills().catch(() => get().notify(en() ? 'Failed to refresh skills' : 'تعذّر تحديث المهارات', 'error'))),
      nt.on<IntegrationState[]>('integrations:changed', (list) => { integrationsGen++; set({ integrations: list }) }),
      nt.on('fs:changed', () => get().bumpTreeRev())
    ]
    void get().refreshSessions().catch(() => get().notify(en() ? 'Failed to load chat history' : 'تعذّر تحميل سجل المحادثات', 'error'))
    let off = false
    return () => {
      if (off) return
      off = true
      for (const f of offs) f()
    }
  },

  async bootstrap() {
    if (bootPromise) return bootPromise
    bootPromise = (async () => {
      const nt = window.nt
      const [providers, settings, defaultPrompts, skills] = await Promise.all([
        nt.providers.list(),
        nt.settings.get(),
        nt.settings.defaults().catch(() => ({ studioPrompt: '', agentPrompt: '', workspaceRoot: '' })),
        nt.skills.list().catch(() => [])
      ])
      set({ ...providers, settings, defaultPrompts, skills })
      set({ integrations: await nt.integrations.list().catch(() => []) })
      set({ preview: await nt.preview.state().catch(() => get().preview) })
      if (nt.computer) {
        try { set({ computer: await nt.computer.state(), computerLoaded: true }) } catch {}
      }
      await get().refreshProjects()
      await get().refreshSessions()
      await get().newSession()
      set({ ready: true })
    })()
    try { await bootPromise }
    catch (e) { bootPromise = null; throw e }
  },

  async refreshProviders() {
    set({ ...await window.nt.providers.list(), settings: await window.nt.settings.get() })
  },
  async refreshProjects() {
    set({ projects: await window.nt.projects.list() })
  },
  async refreshIntegrations() {
    const gen = ++integrationsGen
    const list = await window.nt.integrations.list()
    if (gen === integrationsGen) set({ integrations: list })
  },
  async connectIntegration(id) {
    const gen = ++integrationsGen
    const list = await window.nt.integrations.connect(id)
    if (gen === integrationsGen) set({ integrations: list })
  },
  async submitIntegrationToken(id, token) {
    const gen = ++integrationsGen
    const list = await window.nt.integrations.submitToken(id, token)
    if (gen === integrationsGen) set({ integrations: list })
  },
  async submitIntegrationClient(id, clientId, clientSecret) {
    const gen = ++integrationsGen
    const list = await window.nt.integrations.submitClient(id, clientId, clientSecret)
    if (gen === integrationsGen) set({ integrations: list })
  },
  async cancelIntegration(id) {
    const gen = ++integrationsGen
    const list = await window.nt.integrations.cancel(id)
    if (gen === integrationsGen) set({ integrations: list })
  },
  async disconnectIntegration(id) {
    const gen = ++integrationsGen
    const list = await window.nt.integrations.disconnect(id)
    if (gen === integrationsGen) set({ integrations: list })
  },
  async refreshIntegration(id) {
    const gen = ++integrationsGen
    const list = await window.nt.integrations.refresh(id)
    if (gen === integrationsGen) set({ integrations: list })
  },
  async refreshSessions() {
    set({ sessions: await window.nt.sessions.list() })
  },
  async refreshSkills() {
    const skills = await window.nt.skills.list()
    set({
      skills,
      activeSkills: get().activeSkills.flatMap((cur) => skills.find((s) => s.id === cur.id) ?? [])
    })
  },
  async saveSkill(input) {
    const saved = await window.nt.skills.save(input)
    await get().refreshSkills()
    return saved
  },
  async removeSkill(id) {
    await window.nt.skills.remove(id)
    await get().refreshSkills()
  },
  async importSkills() {
    const res = await window.nt.skills.import()
    if (res.imported.length) await get().refreshSkills()
    return res
  },
  toggleSkill(s) {
    const cur = get().activeSkills
    set({ activeSkills: cur.some((x) => x.id === s.id) ? cur.filter((x) => x.id !== s.id) : [...cur, s] })
  },
  addSkill(s) {
    const cur = get().activeSkills
    if (!cur.some((x) => x.id === s.id)) set({ activeSkills: [...cur, s] })
  },
  switchSkill(next, family) {
    set({ activeSkills: [...get().activeSkills.filter((x) => x.id !== next.id && !family.includes(x.id)), next] })
  },
  togglePickedConnector(id) {
    const cur = get().pickedConnectors
    set({ pickedConnectors: cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id] })
  },
  clearComposerPicks() {
    set({ activeSkills: [], pickedConnectors: [] })
  },
  openWorkbench(mode) {
    set((prev) => ({ workbench: mode, tab: 'workbench', stageRev: prev.stageRev + 1 }))
  },
  openSettingsTab(tab) {
    set({ settingsTab: tab, overlay: 'settings' })
  },
  async setSettings(p) {
    set({ settings: await window.nt.settings.set(p) })
  },

  applyLoaded(l) {
    const doingIdx = (l.plan ?? []).findIndex((x) => x.status === 'doing')
    curTask = doingIdx >= 0 ? `t${doingIdx}` : undefined
    curTaskText = doingIdx >= 0 ? l.plan[doingIdx].text : ''
    const mode = l.session.mode === 'agent' ? 'agent' : 'studio'
    const tab = get().tab
    const existing = get().sessions.find((x) => x.id === l.session.id)
    const mergedSession: SessionInfo = existing
      ? { ...existing, ...l.session, permissionMode: l.session.permissionMode === undefined ? existing.permissionMode : l.session.permissionMode }
      : l.session
    const sessions = existing ? get().sessions.map((x) => (x.id === l.session.id ? mergedSession : x)) : [mergedSession, ...get().sessions]
    windowHiddenTotal = 0
    set({
      sessionId: l.session.id,
      sessions,
      unreadSessions: get().unreadSessions.filter((x) => x !== l.session.id),
      sessionConnectors: l.session.integrations ?? null,
      project: l.project,
      items: windowItems(l.items),
      plan: l.plan,
      running: l.session.running,
      needsResume: l.needsResume,
      phase: 'idle',
      phaseLabel: '',
      usage: null,
      selectedFile: null,
      log: [],
      mode,
      tab,
      activeSkills: mode === get().mode ? get().activeSkills : [],
      pickedConnectors: mode === get().mode ? get().pickedConnectors : [],
      [`${mode}SessionId`]: l.session.id
    })
  },

  async setSessionConnectors(ids) {
    const { sessionId } = get()
    if (!sessionId) return
    const info = await window.nt.sessions.setIntegrations(sessionId, ids)
    if (get().sessionId === sessionId) set({ sessionConnectors: info.integrations ?? null })
  },

  async setMode(m) {
    if (get().mode === m) return
    const slotId = get()[`${m}SessionId`]
    if ((get().mode === 'agent' && get().running) || (m === 'agent' && get().sessions.some((x) => x.running && x.mode === 'agent' && x.id !== slotId))) {
      get().notify(en() ? 'Stop the running computer-control task first, then switch mode' : 'أوقف مهمة التحكم الجارية أولاً ثم بدّل الوضع', 'warn')
      return
    }
    const tok = ++navSeq
    let l: LoadedSession | null = null
    if (slotId) {
      try {
        l = await window.nt.sessions.load(slotId)
      } catch {
        get().notify(en() ? 'Could not load the previous chat — opening the latest instead' : 'تعذّر تحميل المحادثة السابقة — ستُفتح الأحدث بدلاً منها', 'error')
        l = null
      }
    }
    if (tok !== navSeq) return
    if (!l) {
      try {
        l = await window.nt.sessions.openLatest(m)
      } catch (e) {
        get().notify(en() ? `Failed to switch mode: ${e instanceof Error ? e.message : String(e)}` : `تعذّر تبديل الوضع: ${e instanceof Error ? e.message : String(e)}`, 'error')
        return
      }
    }
    if (tok !== navSeq) return
    get().applyLoaded(l)
  },

  async newSession() {
    if (get().mode === 'agent' && agentBusy()) {
      get().notify(en() ? 'Stop the running computer-control task first, then start a new chat' : 'أوقف مهمة التحكم الجارية أولاً ثم ابدأ محادثة جديدة', 'warn')
      return
    }
    const tok = ++navSeq
    const l = await window.nt.sessions.create(get().mode)
    if (tok !== navSeq) return
    get().applyLoaded(l)
    set({ overlay: null })
  },
  async openProject(id) {
    if (get().mode === 'agent' && agentBusy()) {
      get().notify(en() ? 'Stop the running computer-control task first, then switch project' : 'أوقف مهمة التحكم الجارية أولاً ثم بدّل المشروع', 'warn')
      return
    }
    const tok = ++navSeq
    const l = await window.nt.projects.open(id, get().sessionId)
    if (tok !== navSeq) return
    get().applyLoaded(l)
    set({ overlay: null })
  },
  async loadSession(id) {
    const target = get().sessions.find((x) => x.id === id)
    const targetAgent = (target?.mode ?? get().mode) === 'agent'
    if (targetAgent && agentBusy() && !target?.running) {
      get().notify(en() ? 'Stop the running computer-control task first, then switch session' : 'أوقف مهمة التحكم الجارية أولاً ثم بدّل الجلسة', 'warn')
      return
    }
    const tok = ++navSeq
    const l = await window.nt.sessions.load(id)
    if (tok !== navSeq) return
    get().applyLoaded(l)
  },

  async renameSession(id, title) {
    await window.nt.sessions.rename(id, title)
    await get().refreshSessions()
  },
  async setSessionPinned(id, pinned) {
    await window.nt.sessions.setPinned(id, pinned)
    await get().refreshSessions()
  },
  async setSessionArchived(id, archived) {
    await window.nt.sessions.setArchived(id, archived)
    await get().refreshSessions()
  },
  async deleteSessionPermanent(id) {
    const wasCurrent = get().sessionId === id
    const tok = wasCurrent ? ++navSeq : navSeq
    await window.nt.sessions.deletePermanent(id)
    lastSeqBySession.delete(id)
    set((s) => ({ unreadSessions: s.unreadSessions.filter((x) => x !== id) }))
    await get().refreshSessions()
    if (!wasCurrent || get().sessionId !== id) return
    curTask = undefined
    curTaskText = ''
    if (tok !== navSeq) return
    const next = get().sessions.find((s) => !s.archived && s.id !== id) ?? get().sessions.find((s) => s.id !== id)
    if (next) await get().loadSession(next.id)
    else await get().newSession()
  },
  async forkSession(id) {
    const tok = ++navSeq
    const l = await window.nt.sessions.fork(id)
    if (tok !== navSeq) return
    get().applyLoaded(l)
    set({ overlay: null })
    await get().refreshSessions()
  },
  async rewindTo(msgIndex, restoreFiles) {
    const sid = get().sessionId
    if (!sid || get().running) return
    const tok = ++navSeq
    const l = await window.nt.sessions.rewind(sid, msgIndex, restoreFiles)
    if (tok !== navSeq) return
    get().applyLoaded(l)
    if (l.rewindNote) get().notify(l.rewindNote, 'info')
    await get().refreshSessions()
    await get().refreshProjects()
  },
  async searchSessions(query) {
    return window.nt.sessions.search(query)
  },
  async cycleSession(dir) {
    const list = get().sessions.filter((x) => !x.archived)
    if (list.length < 2) return
    const i = list.findIndex((x) => x.id === get().sessionId)
    const next = i < 0 ? list[dir === 1 ? 0 : list.length - 1] : list[(i + dir + list.length) % list.length]
    if (next) await get().loadSession(next.id)
  },
  async deleteAllChats() {
    const tok = ++navSeq
    const removed = await window.nt.sessions.deleteAll()
    lastSeqBySession.clear()
    await get().refreshSessions()
    if (tok !== navSeq) return removed
    const ids = new Set(get().sessions.map((s) => s.id))
    const slotPatch: Partial<State> = {}
    for (const key of ['studioSessionId', 'agentSessionId'] as const) {
      const id = get()[key]
      if (id && !ids.has(id)) slotPatch[key] = null
    }
    if (Object.keys(slotPatch).length) set(slotPatch)
    if (removed > 0 && !get().sessions.some((s) => s.id === get().sessionId)) {
      const running = get().sessions.find((s) => s.running)
      if (running) {
        const l = await window.nt.sessions.load(running.id)
        if (tok !== navSeq) return removed
        get().applyLoaded(l)
      } else await get().newSession()
    }
    return removed
  },

  currentModel() {
    return get().settings?.defaultModel ?? null
  },

  async openNewChatFor(projectId) {
    if (get().mode === 'agent' && agentBusy()) {
      get().notify(en() ? 'Stop the running computer-control task first, then start a new chat' : 'أوقف مهمة التحكم الجارية أولاً ثم ابدأ محادثة جديدة', 'warn')
      return
    }
    const tok = ++navSeq
    const l = await window.nt.sessions.createForProject(projectId)
    if (tok !== navSeq) return
    get().applyLoaded(l)
    set({ overlay: null })
  },
  async newChatForProject() {
    const { project } = get()
    if (!project) {
      get().notify(en() ? 'Open a project first' : 'افتح مشروعاً أولاً', 'warn')
      return
    }
    await get().openNewChatFor(project.id)
    get().notify(en() ? 'New chat on the same project' : 'شات جديد على نفس المشروع', 'info')
  },

  async closePreview() {
    await window.nt.preview.close()
    set({ preview: { ...get().preview, open: false } })
  },

  async computerControl(action) {
    try {
      const next = await window.nt.computer.control(action, get().sessionId ?? undefined)
      set({ computer: next, computerLoaded: true })
      if (action === 'takeover') {
        get().notify(en() ? '✋ Take over the machine yourself — mouse and keyboard are yours' : '✋ تعامل مع الجهاز بنفسك — الماوس والكيبورد بين يديك', 'info')
      } else if (action === 'return') {
        get().notify(en() ? '🤖 Control returned to the agent — it is reviewing the screen and continuing' : '🤖 أُعيد التحكم للإيجنت — يقيّم الشاشة الآن ويكمل المهمة', 'info')
      } else if (action === 'pause') {
        get().notify(en() ? '⏸ Agent paused' : '⏸ أُوقف الإيجنت مؤقتاً', 'info')
      } else if (action === 'resume') {
        get().notify(en() ? '▶ Agent resumed' : '▶ استؤنف عمل الإيجنت', 'info')
      } else if (action === 'stop') {
        set((s) => ({
          running: false,
          phase: 'idle',
          phaseLabel: '',
          computer: clearedComputerState(s.computer)
        }))
        get().notify(en() ? '⏹ Agent stopped immediately' : '⏹ أُوقف الإيجنت فوراً', 'warn')
      }
    } catch (e) {
      get().notify(en() ? `Failed to run command: ${e instanceof Error ? e.message : String(e)}` : `تعذّر تنفيذ الأمر: ${e instanceof Error ? e.message : String(e)}`, 'error')
    }
  },

  async send(text, images) {
    const { sessionId, running, needsResume } = get()
    if (!sessionId) return false
    const safe = validateImages(images ?? [])
    if (safe.error) {
      get().notify(safe.message ? (en() ? safe.message.en : safe.message.ar) : safe.error, 'warn')
      return false
    }
    const body = text.trim()
    if (!body && !safe.ok.length) return false
    const id = uid()
    set((s) => ({
      items: [...s.items, { kind: 'user', id, text: body, images: safe.ok.map((im) => `data:${im.mediaType};base64,${im.data}`), at: Date.now(), ...(running ? { steer: true } : {}) }],
      running: true,
      needsResume: false
    }))
    if (get().items.length > ITEMS_CAP) set((s) => ({ items: windowItems(s.items) }))
    try {
      await window.nt.agent.send(sessionId, body, get().currentModel() ?? undefined, safe.ok.length ? safe.ok : undefined)
    } catch (e) {
      if (get().sessionId === sessionId) {
        set((s) => ({
          items: s.items.filter((i) => i.id !== id),
          running,
          needsResume,
          ...(running ? {} : { phase: 'idle' as const, phaseLabel: '' })
        }))
      }
      get().notify(en() ? `Failed to start work: ${(e as Error).message}` : `تعذّر بدء العمل: ${(e as Error).message}`, 'error')
      return false
    }
    if (!running && get().sessionId === sessionId) set({ phase: 'thinking' })
    return true
  },
  async regenerate() {
    const { sessionId, items, mode } = get()
    if (!sessionId) return
    if (mode === 'agent') {
      get().notify(en() ? 'Regeneration is available in Studio mode' : 'إعادة التوليد متاحة في وضع Studio', 'warn')
      return
    }
    if (get().running) {
      get().notify(en() ? 'Stop the running task first' : 'أوقف العمل الجاري أولاً', 'warn')
      return
    }
    let idx = -1
    for (let k = items.length - 1; k >= 0; k--) if (items[k].kind === 'user') { idx = k; break }
    if (idx < 0) {
      get().notify(en() ? 'No previous request to regenerate' : 'لا يوجد طلب سابق لإعادة توليده', 'warn')
      return
    }
    const savedItems = items
    set({ items: items.slice(0, idx + 1), running: true, needsResume: false, phase: 'thinking' })
    try {
      await window.nt.agent.regenerate(sessionId, get().currentModel() ?? undefined)
    } catch (e) {
      if (get().sessionId === sessionId) set({ items: savedItems, running: false, phase: 'idle', phaseLabel: '' })
      get().notify(en() ? `Failed to regenerate: ${(e as Error).message}` : `تعذّرت إعادة التوليد: ${(e as Error).message}`, 'error')
    }
  },
  async stop() {
    const st = get()
    const target = st.running ? st.sessionId : (st.sessions.find((x) => x.running)?.id ?? st.sessionId)
    if (!target) return
    const stopsCurrent = target === st.sessionId
    if (stopsCurrent) set({ phase: 'stopping', phaseLabel: en() ? 'Stopping the agent…' : 'جارٍ إيقاف الوكيل…' })
    try { await window.nt.agent.stop(target) }
    catch (e) {
      get().notify(en() ? `Failed to stop work: ${e instanceof Error ? e.message : String(e)}` : `تعذّر إيقاف العمل: ${e instanceof Error ? e.message : String(e)}`, 'error')
      if (stopsCurrent && get().sessionId === target) set({ phase: get().running ? 'thinking' : 'idle', phaseLabel: '' })
    }
    void get().refreshSessions().catch(() => {})
  },
  async resume() {
    const id = get().sessionId
    if (!id) return
    if (get().running) return
    set({ running: true, needsResume: false, phase: 'thinking' })
    try { await window.nt.agent.resume(id, get().currentModel() ?? undefined) }
    catch (e) {
      if (get().sessionId === id) set({ running: false, needsResume: true, phase: 'idle' })
      get().notify(en() ? `Failed to resume work: ${e instanceof Error ? e.message : String(e)}` : `تعذّر استئناف العمل: ${e instanceof Error ? e.message : String(e)}`, 'error')
    }
  },
  async answer(askId, value, display) {
    const item = get().items.find((i) => i.kind === 'ask' && i.id === askId)
    if (!item || item.kind !== 'ask' || item.answered !== undefined) return
    set((s) => ({ items: s.items.map((i) => (i.kind === 'ask' && i.id === askId ? { ...i, answered: display ?? value } : i)) }))
    try { await window.nt.agent.answer(askId, value) }
    catch (e) {
      set((s) => ({ items: s.items.map((i) => i.kind === 'ask' && i.id === askId ? { ...i, answered: undefined } : i) }))
      get().notify(en() ? `Failed to send answer: ${e instanceof Error ? e.message : String(e)}` : `تعذّر إرسال الإجابة: ${e instanceof Error ? e.message : String(e)}`, 'error')
    }
  },

  setTab: (tab) => { persistTab(tab); set({ tab }) },
  focusTab(tab) {
    get().setTab(tab)
    if (tab === 'preview') set((s) => ({ preview: { ...s.preview, open: true } }))
  },
  openFileInStage(path) {
    set({ selectedFile: path })
    get().setTab('code')
  },
  setChatWidth: (w) => set({ chatW: w }),
  setOverlay: (overlay) => set({ overlay }),
  bumpTreeRev: () => set((s) => ({ treeRev: s.treeRev + 1 })),
  notify(rawText, level = 'info') {
    const text = maskSecrets(rawText)
    if (toastTimer) { clearTimeout(toastTimer); toastTimer = null }
    set({ toast: { text, level } })
    toastTimer = setTimeout(() => {
      toastTimer = null
      set((s) => (s.toast?.text === text ? { toast: null } : {}))
    }, 4500)
  },

  handle(e) {
    if (e.sessionId !== get().sessionId) {
      if (get().sessions.some((x) => x.id === e.sessionId) && shouldApply(e, lastSeqBySession.get(e.sessionId))) {
        if (typeof e.__seq === 'number') lastSeqBySession.set(e.sessionId, e.__seq)
        if (e.t === 'permission_mode') {
          set((s) => ({ sessions: s.sessions.map((x) => (x.id === e.sessionId ? { ...x, permissionMode: e.mode } : x)) }))
        }
      }
      if (e.t === 'run_end') {
        if (!get().unreadSessions.includes(e.sessionId)) set((s) => ({ unreadSessions: [...s.unreadSessions, e.sessionId] }))
        void get().refreshSessions().catch(() => {})
      }
      return
    }
    const last = lastSeqBySession.get(e.sessionId)
    if (!shouldApply(e, last)) return
    if (typeof e.__seq === 'number') lastSeqBySession.set(e.sessionId, e.__seq)
    switch (e.t) {
      case 'status':
        set({ phase: e.phase, phaseLabel: e.label ?? '' })
        break
      case 'text_delta':
        set((s) => {
          const last = s.items[s.items.length - 1]
          if (last?.kind === 'assistant' && last.streaming) return { items: [...s.items.slice(0, -1), { ...last, text: last.text + e.text }] }
          const items = finalizeStreaming(s.items)
          return { items: [...items, { kind: 'assistant', id: uid(), text: e.text, streaming: true, task: curTask, taskText: curTaskText }] }
        })
        break
      case 'thinking_start':
        set((s) => {
          if (s.items.some((i) => i.kind === 'thinking' && i.streaming && i.id === e.id)) return {}
          return { items: [...finalizeStreaming(s.items), { kind: 'thinking', id: e.id, text: '', streaming: true, task: curTask, taskText: curTaskText }] }
        })
        break
      case 'thinking_delta':
        set((s) => {
          const idx = s.items.findIndex((i) => i.kind === 'thinking' && i.streaming && i.id === e.id)
          if (idx < 0) {
            if (s.items.some((i) => i.kind === 'thinking' && i.id === e.id)) return {}
            return { items: [...finalizeStreaming(s.items), { kind: 'thinking', id: e.id, text: e.text, streaming: true, task: curTask, taskText: curTaskText }] }
          }
          const items = [...s.items]
          const cur = items[idx] as Extract<ChatItem, { kind: 'thinking' }>
          items[idx] = { ...cur, text: cur.text + e.text }
          return { items }
        })
        break
      case 'thinking_reset':
        set((s) => (s.items.some((i) => i.kind === 'thinking' && i.streaming) ? { items: s.items.filter((i) => !(i.kind === 'thinking' && i.streaming)) } : {}))
        break
      case 'text_reset':
        set((s) => {
          const items = s.items.some((i) => i.kind === 'tool' && i.pending) ? s.items.filter((i) => !(i.kind === 'tool' && i.pending)) : s.items
          const last = items[items.length - 1]
          if (last?.kind === 'assistant' && last.streaming) return { items: items.slice(0, -1) }
          return items === s.items ? {} : { items }
        })
        break
      case 'assistant_done':
        set((s) => ({ items: finalizeStreaming(s.items) }))
        break
      case 'tool_pending':
        set((s) => {
          if (s.items.some((i) => i.id === e.callId)) return {}
          const items = finalizeStreaming(s.items)
          return { items: [...items, { kind: 'tool', id: e.callId, name: e.name, input: undefined, status: 'running', pending: true, startedAt: Date.now(), task: curTask, taskText: curTaskText }] }
        })
        break
      case 'tool_start':
        set((s) => {
          const found = s.items.find((i): i is Extract<ChatItem, { kind: 'tool' }> => i.kind === 'tool' && i.id === e.callId)
          if (found?.pending) return { items: s.items.map((i) => (i === found ? { ...found, name: e.name, input: e.input, pending: false, startedAt: found.startedAt ?? Date.now() } : i)), phase: 'acting' }
          if (found) return { phase: 'acting' }
          const items = finalizeStreaming(s.items)
          return { items: [...items, { kind: 'tool', id: e.callId, name: e.name, input: e.input, status: 'running', startedAt: Date.now(), task: curTask, taskText: curTaskText }], phase: 'acting' }
        })
        break
      case 'tool_progress':
        set((s) => ({
          items: s.items.map((i) => (i.kind === 'tool' && i.id === e.callId ? { ...i, output: e.output } : i))
        }))
        break
      case 'tool_end':
        set((s) => {
          const found = s.items.find((i): i is Extract<ChatItem, { kind: 'tool' }> => i.kind === 'tool' && i.id === e.callId)
          const rawIn = (found?.input ?? {}) as Record<string, unknown>
          const arg = maskSecrets(String(rawIn.path ?? rawIn.command ?? rawIn.pattern ?? rawIn.query ?? rawIn.target ?? rawIn.url ?? rawIn.text ?? rawIn.slug ?? '').slice(0, 80))
          const status = e.ok ? ('ok' as const) : e.denied ? ('denied' as const) : ('error' as const)
          const items = found
            ? s.items.map((i) => (i.kind === 'tool' && i.id === e.callId ? { ...i, status, output: e.output, ms: e.ms, image: e.image, diff: e.diff } : i))
            : [...finalizeStreaming(s.items), { kind: 'tool' as const, id: e.callId, name: 'tool', input: undefined, status, output: e.output, ms: e.ms, image: e.image, diff: e.diff, task: curTask, taskText: curTaskText }]
          return {
            items,
            log: [...s.log, entry({ kind: 'tool', text: found?.name ?? 'tool', arg, ok: e.ok, ms: e.ms })].slice(-400)
          }
        })
        break
      case 'project_bound':
        set({ project: e.project })
        void get().refreshProjects()
        break
      case 'ask_answered':
        set((s) => ({ items: s.items.map((item) => item.kind === 'ask' && item.id === e.askId ? { ...item, answered: e.value } : item) }))
        break
      case 'ask':
        set((s) => ({ items: [...finalizeStreaming(s.items), { kind: 'ask', id: e.askId, title: e.title, question: e.question, questions: e.questions, options: e.options }] }))
        break
      case 'plan': {
        const doingIdx = e.items.findIndex((x) => x.status === 'doing')
        const nextKey = doingIdx >= 0 ? `t${doingIdx}` : curTask
        const nextText = doingIdx >= 0 ? e.items[doingIdx].text : curTaskText
        const marks: ChatItem[] = []
        if (curTask && nextKey !== curTask) {
          marks.push({ kind: 'task', id: uid(), text: curTaskText, status: 'done' })
          if (nextText) marks.push({ kind: 'task', id: uid(), text: nextText, status: 'start' })
        }
        curTask = nextKey
        curTaskText = nextText
        set((s) => ({ plan: e.items, items: marks.length ? [...finalizeStreaming(s.items), ...marks] : finalizeStreaming(s.items) }))
        break
      }
      case 'notice':
        set((s) => ({
          items: [...finalizeStreaming(s.items), { kind: 'notice', id: uid(), level: e.level, text: e.text, task: curTask, taskText: curTaskText }],
          log: [...s.log, entry({ kind: 'notice', text: maskSecrets(e.text), level: e.level })].slice(-400)
        }))
        break
      case 'credit_exhausted':
        set((s) => ({
          items: [...finalizeStreaming(s.items), { kind: 'credit_exhausted', id: uid(), available: Math.max(0, e.available), charged: e.charged, unpaid: e.unpaid, requestId: e.requestId, resumable: e.resumable }]
        }))
        break
      case 'usage':
        set({ usage: { tokens: e.contextTokens, window: e.contextWindow, step: e.step, cost: e.cost ?? get().usage?.cost } })
        break
      case 'workflow':
        set((s) => ({ workflows: { ...s.workflows, [e.run.id]: e.run } }))
        break
      case 'permission_mode':
        set((s) => ({ sessions: s.sessions.map((x) => (x.id === e.sessionId ? { ...x, permissionMode: e.mode } : x)) }))
        break
      case 'run_end':
        set((s) => {
          const items = finalizeStreaming(s.items).filter((i) => !(i.kind === 'tool' && i.pending))
          return { items, running: false, phase: 'idle', phaseLabel: '', needsResume: e.reason !== 'done' && e.reason !== 'stopped' }
        })
        void get().refreshProjects()
        void get().refreshSessions().catch(() => {})
        break
    }
    if (get().items.length > ITEMS_CAP) set((s) => ({ items: windowItems(s.items) }))
  }
}))
