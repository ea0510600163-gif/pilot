import type {
  AgentEvent,
  AppInfo,
  ApprovalAnswer,
  ApprovalRequest,
  Bounds,
  ComputerControlAction,
  ComputerState,
  CustomMcpInfo,
  CustomMcpInput,
  DeviceKind,
  FileNode,
  HudPayload,
  ImageAttachment,
  IntegrationId,
  IntegrationState,
  LoadedSession,
  McpImportResult,
  McpImportSource,
  ModelInfo,
  ModelRef,
  PermissionMode,
  PickedFile,
  PickedFolder,
  PreviewState,
  ProcInfo,
  ProjectInfo,
  ProviderInput,
  ProviderPublic,
  SessionInfo,
  SessionMode,
  SessionSearchHit,
  Settings,
  SkillInfo
} from './types'

export const EVENT_CHANNELS = [
  'agent:event',
  'account:changed',
  'account:wallet-changed',
  'account:welcome-granted',
  'preview:state',
  'computer:state',
  'computer:hud',
  'computer:hudMotion',
  'computer:voice',
  'ui:focus',
  'fs:changed',
  'term:data',
  'term:procs',
  'providers:changed',
  'skills:changed',
  'integrations:changed',
  'permission:request',
  'window:state',
  'app:update',
  'montage:exportJob',
  'montage:frameRequest'
] as const
export type EventChannel = (typeof EVENT_CHANNELS)[number]

export interface TestResult {
  ok: boolean
  message: string
}

export interface AccountState {
  authenticated: boolean
  email: string | null
  lastEmail: string | null
  pending: boolean
  error: string | null
}

export interface AccountWallet {
  plan_id: string
  subscription_status: string
  payment_status?: string
  credits: number
  reserved: number
  available: number
  current_period_end: string | null
  lifetime_access?: boolean
}

export interface AccountActivation {
  status: 'applied' | 'stale'
  delta?: number
}

export interface AccountActivityEntry {
  id: number
  delta: number
  reason: 'usage' | 'gumroad_payment' | 'signup_bonus' | 'other'
  balance: number
  at: string
  model: string | null
  plan: string | null
}

export interface AccountWalletEvent {
  wallet: AccountWallet | null
  error: string | null
}

export type AppUpdate = { version: string; phase: 'downloading' | 'ready' | 'failed'; percent: number } | null

export interface NtApi {
  account: {
    state(): Promise<AccountState>
    wallet(): Promise<AccountWallet>
    activity(): Promise<AccountActivityEntry[]>
    activateLicense(licenseKey: string): Promise<AccountActivation>
    signIn(): Promise<void>
    signOut(): Promise<void>
    deleteAccount(): Promise<void>
    openCheckout(plan: string | null): Promise<void>
  }
  providers: {
    list(): Promise<{ providers: ProviderPublic[]; canManageProviders: boolean }>
    save(input: ProviderInput): Promise<ProviderPublic>
    remove(id: string): Promise<void>
    test(id: string, modelId?: string): Promise<TestResult>
    fetchModels(input: Pick<ProviderInput, 'baseUrl' | 'apiKey' | 'apiStyle' | 'id'>): Promise<ModelInfo[]>
  }
  settings: {
    get(): Promise<Settings>
    set(patch: Partial<Settings>): Promise<Settings>
    defaults(): Promise<{ studioPrompt: string; agentPrompt: string; workspaceRoot: string }>
  }
  skills: {
    list(): Promise<SkillInfo[]>
    save(input: { id: string; label: string; labelAr?: string; description: string; descriptionAr?: string; content: string }): Promise<SkillInfo>
    remove(id: string): Promise<void>
    import(): Promise<{ imported: SkillInfo[]; failed: string[] }>
  }
  projects: {
    list(): Promise<(ProjectInfo & { sessionId: string | null })[]>
    open(projectId: string, currentSessionId?: string | null): Promise<LoadedSession>
    import(): Promise<LoadedSession | null>
    undo(projectId: string): Promise<string>
    reveal(projectId: string): Promise<void>
    delete(projectId: string): Promise<{ removed: boolean; sessions: number }>
    deleteAll(): Promise<{ removed: number; sessions: number; failed: string[] }>
    removed(): Promise<ProjectInfo[]>
    restore(projectId: string): Promise<ProjectInfo | null>
    purge(projectId: string): Promise<{ purged: boolean; sessions: number }>
    setPinned(projectId: string, pinned: boolean): Promise<ProjectInfo | null>
  }
  sessions: {
    create(mode?: SessionMode): Promise<LoadedSession>
    createForProject(projectId: string): Promise<LoadedSession>
    load(sessionId: string): Promise<LoadedSession>
    list(): Promise<SessionInfo[]>
    deleteAll(): Promise<number>
    setIntegrations(sessionId: string, ids: IntegrationId[]): Promise<SessionInfo>
    rename(sessionId: string, title: string): Promise<SessionInfo>
    setPinned(sessionId: string, pinned: boolean): Promise<SessionInfo>
    setArchived(sessionId: string, archived: boolean): Promise<SessionInfo>
    setPermissionMode(sessionId: string, mode: PermissionMode | null): Promise<SessionInfo>
    deletePermanent(sessionId: string): Promise<boolean>
    fork(sessionId: string): Promise<LoadedSession>
    rewind(sessionId: string, msgIndex: number, restoreFiles: boolean): Promise<LoadedSession>
    search(query: string): Promise<SessionSearchHit[]>
  }
  agent: {
    send(sessionId: string, text: string, model?: ModelRef, images?: ImageAttachment[]): Promise<void>
    regenerate(sessionId: string, model?: ModelRef): Promise<void>
    stop(sessionId: string): Promise<void>
    resume(sessionId: string, model?: ModelRef): Promise<void>
    answer(askId: string, value: string): Promise<void>
    emergencyStop(): Promise<void>
  }
  permission: {
    answer(requestId: string, answer: ApprovalAnswer): Promise<void>
  }
  integrations: {
    list(): Promise<IntegrationState[]>
    connect(id: IntegrationId): Promise<IntegrationState[]>
    submitToken(id: IntegrationId, token: string): Promise<IntegrationState[]>
    submitClient(id: IntegrationId, clientId: string, clientSecret: string): Promise<IntegrationState[]>
    cancel(id: IntegrationId): Promise<IntegrationState[]>
    disconnect(id: IntegrationId): Promise<IntegrationState[]>
    refresh(id: IntegrationId): Promise<IntegrationState[]>
    listCustom(): Promise<CustomMcpInfo[]>
    addCustom(input: CustomMcpInput): Promise<CustomMcpInfo[]>
    removeCustom(slug: string): Promise<CustomMcpInfo[]>
    scanMcpImports(): Promise<McpImportSource[]>
    importMcpServers(selections: Array<{ sourceId: string; name: string }>, target: 'global' | 'project'): Promise<McpImportResult>
  }
  preview: {
    setBounds(b: Bounds): Promise<void>
    setSuppressed(v: boolean): Promise<void>
    setDevice(d: DeviceKind): Promise<void>
    reload(): Promise<void>
    external(): Promise<string | null>
    close(): Promise<void>
    state(): Promise<PreviewState>
  }
  computer: {
    voiceStarted(playbackId: number, playing: boolean): Promise<void>
    state(): Promise<ComputerState>
    control(action: ComputerControlAction, sessionId?: string): Promise<ComputerState>
  }
  hud: {
    payload(): Promise<HudPayload | null>
    control(action: ComputerControlAction): Promise<void>
    setExpanded(expanded: boolean): Promise<void>
    setPanelHeight(height: number): Promise<void>
    quit(): Promise<void>
    setInteractive(interactive: boolean): Promise<void>
    hide(): Promise<void>
    dragStart(x: number, y: number): Promise<void>
    dragMove(x: number, y: number): Promise<void>
    dragEnd(): Promise<void>
  }
  window: {
    minimize(): Promise<void>
    toggleMaximize(): Promise<void>
    close(): Promise<void>
    isMaximized(): Promise<boolean>
    setTourActive(active: boolean): Promise<void>
  }
  app: {
    updateState(): Promise<AppUpdate>
    applyUpdate(): Promise<'busy' | 'started' | 'unavailable'>
    info(): Promise<AppInfo>
    browsers(): Promise<string[]>
    openDataFolder(which: 'data' | 'logs'): Promise<string | null>
  }
  fs: {
    tree(sessionId: string): Promise<FileNode[]>
    read(sessionId: string, path: string): Promise<string>
    pickFiles(): Promise<PickedFile[]>
    pickFolder(): Promise<PickedFolder | null>
  }
  term: {
    procs(): Promise<ProcInfo[]>
    replay(procId: string, since?: number): Promise<{ text: string; total: number; dropped: number }>
    input(procId: string, data: string): Promise<void>
    stop(procId: string): Promise<void>
  }
  clipboard: {
    writeText(text: string): Promise<boolean>
  }
  dictation: {
    available(): Promise<boolean>
    transcribe(audioBase64: string, mimeType: string, lang: string): Promise<string>
  }
  voice: {
    quote(input:import('../../supabase/functions/_shared/voices').VoiceInput):Promise<import('../../supabase/functions/_shared/voices').VoicePrice>
    generate(id:string,input:import('../../supabase/functions/_shared/voices').VoiceInput,quote:string):Promise<import('../../supabase/functions/_shared/voices').VoiceClip>
    library(id:string):Promise<import('../../supabase/functions/_shared/voices').VoiceClip[]>
  }
  montage: {
    importMedia(id:string): Promise<{items:import('./montage').MontageScene[];errors:string[]} | null>
    render(sessionId: string, out?: string, codec?: string): Promise<{ ok: boolean; message: string; out?: string }>
    chooseOut(sessionId: string): Promise<string | null>
    openOut(sessionId: string): Promise<string | null>
    writeTimeline(sessionId: string, content: string): Promise<{ ok: boolean; message: string }>
    readClips(jobId: string, frame: number): Promise<Array<{ id: string; data: Uint8Array<ArrayBuffer> }>>
    writeFrames(jobId: string, frames: Array<{ i: number; data: ArrayBuffer }>, encoding?: import('./montage').MontageFrameEncoding): Promise<{ ok: boolean; written: number; skipped: number }>
    finishExport(jobId: string): Promise<{ ok: boolean; message: string }>
    failExport(jobId: string, message: string): Promise<boolean>
    frameResult(requestId: string, result: { scene: string; data?: string; error?: string }): Promise<boolean>
    assetUrl(sessionId: string, rel: string, proxy?: boolean): Promise<string | null>
  }
  game: {
    readScene(sessionId: string): Promise<{ state: 'ok'; raw: string } | { state: 'missing' } | { state: 'error'; message: string }>
    writeScene(sessionId: string, content: string): Promise<{ ok: boolean; message: string }>
  }
  site: {
    writeTokens(sessionId: string, content: string): Promise<{ ok: boolean; message: string }>
  }
  appConfig: {
    writeConfig(sessionId: string, content: string): Promise<{ ok: boolean; message: string }>
  }
  image: {
    readCollection(sessionId: string): Promise<{ state: 'ok'; raw: string } | { state: 'missing' } | { state: 'error'; message: string }>
    writeCollection(sessionId: string, content: string): Promise<{ ok: boolean; message: string }>
    quote(): Promise<{ creditsPerImage: number | null; available: number | null }>
    generate(sessionId: string, input: { prompt: string; aspectRatio?: string; count?: number; references?: string[] }): Promise<{ ok: boolean; message: string }>
  }
  on<T = unknown>(channel: EventChannel, cb: (payload: T) => void): () => void
}

export type { AgentEvent, ApprovalAnswer, ApprovalRequest }
