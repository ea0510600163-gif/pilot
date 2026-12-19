export type ApiStyle = 'openai' | 'anthropic' | 'responses'

export interface ModelCost {
  input: number
  output: number
  cacheRead?: number
  cacheWrite?: number
}

export type ReasoningEffort = 'medium' | 'high' | 'xhigh'

export interface ModelInfo {
  id: string
  effort?: ReasoningEffort
  tools: boolean
  vision: boolean
  contextWindow: number
  apiStyle?: ApiStyle
  maxOutput?: number
  origin?: 'catalog' | 'manual'
  cost?: ModelCost
}

export interface ProviderPublic {
  id: string
  name: string
  baseUrl: string
  apiStyle: ApiStyle
  models: ModelInfo[]
  hasKey: boolean
  opencode?: boolean
  headers?: Record<string, string>
  barePath?: boolean
  tool?: string
  keyless?: boolean
}

export interface ProviderInput {
  id?: string
  name: string
  baseUrl: string
  apiKey?: string
  clearKey?: boolean
  apiStyle: ApiStyle
  models: ModelInfo[]
  opencode?: boolean
  headers?: Record<string, string>
  barePath?: boolean
  tool?: string
  keyless?: boolean
}

export interface ModelRef {
  providerId: string
  modelId: string
}

export type PermissionMode = 'plan' | 'ask' | 'edit' | 'guarded' | 'full'

export type Lang = 'ar' | 'en'

export const DEFAULT_MAX_STEPS = 2000
export const DEFAULT_COMMAND_TIMEOUT_SEC = 900
export const DEFAULT_MAX_OUTPUT_TOKENS = 64000
export const DEFAULT_COMPACT_AT_PERCENT = 85
export const DEFAULT_MAX_RUN_MS = 14_400_000
export const DEFAULT_MAX_TOTAL_STEPS = 5000

export type BudgetStopReason = 'max_steps' | 'max_run_ms' | 'max_total_steps'

export type RunEndReason = 'done' | 'stopped' | 'error' | BudgetStopReason

export interface Settings {
  language: Lang
  languageOnboardingComplete: boolean
  welcomeTourPending: boolean
  workspaceRoot: string
  maxSteps: number
  commandTimeoutSec: number
  maxOutputTokens: number
  compactAtPercent: number
  maxRunMs: number
  maxTotalStepsAcrossResumes: number
  defaultModel: ModelRef | null
  fallbackModel: ModelRef | null
  permissionMode: PermissionMode
  autoApproveHighRisk?: boolean
  permissionAllowedTools?: string[]
  permissionDisallowedTools?: string[]
  autoArchiveDays?: number
  externalBrowser?: string
  externalBrowserPrivate?: boolean
  robotVoice?: boolean
  cronEnabled?: boolean
  persona?: string
  studioPrompt?: string
  agentPrompt?: string
}

export type IntegrationId =
  | 'github' | 'supabase' | 'gumroad'
  | 'gumroad_mcp' | 'shopify' | 'stripe' | 'supermetrics' | 'adspirer_ads' | 'adspirer_analytics'
  | 'metricool' | 'windsor_social' | 'instagram' | 'meta_ads' | 'polar_analytics' | 'gmail' | 'google_calendar' | 'google_drive' | 'google_cloud'
  | 'moda' | 'figma' | 'wonder' | 'we_inc' | 'higgsfield' | 'notion' | 'slack' | 'evernote'
  | 'meistertask' | 'read_ai' | 'supersei_crm' | 'nutshell_crm' | 'mychatbot' | 'codewords'
  | 'exa' | 'cloudflare' | 'huggingface' | 'fiverr'
export type IntegrationStatus = 'disconnected' | 'connecting' | 'connected' | 'error'
export type ConnectorAuth = 'oauth-dcr' | 'oauth-manual' | 'api-key' | 'none'

export interface Localized {
  ar: string
  en: string
}

export interface IntegrationToolInfo {
  name: string
  tool: string
  title: string
  readOnly: boolean
  destructive: boolean
}

export interface IntegrationOperation {
  id: string
  platform: IntegrationId
  tool: string
  title: string
  ok: boolean
  ms: number
  at: number
}

export interface CustomMcpInput {
  name: string
  transport: 'http' | 'stdio'
  url?: string
  command?: string
  args?: string[]
  env?: Record<string, string>
  headers?: Record<string, string>
}

export interface CustomMcpInfo {
  slug: string
  name: string
  transport: 'http' | 'stdio'
  url?: string
  command?: string
  status: IntegrationStatus
  detail: string | null
  tools: IntegrationToolInfo[]
}

export interface McpImportServer {
  name: string
  transport: 'http' | 'stdio'
  url?: string
  command?: string
  args?: string[]
  envKeys: string[]
  headerKeys: string[]
  skipReason?: string
}

export interface McpImportSource {
  id: string
  label: string
  scope: 'global' | 'project'
  path: string
  servers: McpImportServer[]
}

export interface McpImportResult {
  imported: string[]
  skipped: Array<{ name: string; reason: string }>
  failed: Array<{ name: string; error: string }>
}

export interface IntegrationState {
  id: IntegrationId
  status: IntegrationStatus
  account: string | null
  detail: string | null
  pending: { userCode: string } | null
  needsToken: boolean
  needsClient: boolean
  redirectUri: string | null
  tools: IntegrationToolInfo[]
  operations: IntegrationOperation[]
}

export interface IntegrationApproval {
  platform: IntegrationId
  tool: string
  title: Localized
  summary: Localized
  details: { label: Localized; value: string }[]
  destructive: boolean
}

export interface ApprovalRequest {
  requestId: string
  sessionId: string
  tool: string
  target: string
  reason: string
  danger: boolean
  canScope?: boolean
  integration?: IntegrationApproval
}

export interface ApprovalAnswer {
  ok: boolean
  scope?: 'session'
  feedback?: string
}

export interface SkillInfo {
  id: string
  label: string
  labelAr?: string
  description: string
  descriptionAr?: string
  content: string
  isDefault?: boolean
  dir?: string
}

export interface PickedFile {
  path: string
  name: string
  size: number
  preview?: string
  image?: ImageAttachment
}

export interface PickedFolder {
  path: string
  name: string
  entries: string[]
}

export interface ProjectInfo {
  id: string
  slug: string
  name: string
  description: string
  stack: string
  dir: string
  createdAt: number
  updatedAt: number
  pinned?: boolean
  deleted?: boolean
}

export interface SessionInfo {
  id: string
  projectId: string | null
  title: string
  updatedAt: number
  running: boolean
  mode?: SessionMode
  integrations?: IntegrationId[] | null
  pinned?: boolean
  archived?: boolean
  permissionMode?: PermissionMode | null
}

export interface SessionSearchHit {
  sessionId: string
  title: string
  updatedAt: number
  snippet: string
  archived: boolean
}

export type SessionMode = 'studio' | 'agent'

export type TodoStatus = 'pending' | 'doing' | 'done' | 'blocked'

export function normalizeTodoStatus(v: unknown): TodoStatus {
  if (v === 'in_progress') return 'doing'
  return v === 'doing' || v === 'done' || v === 'blocked' ? v : 'pending'
}
export interface TodoItem {
  id: string
  text: string
  status: TodoStatus
  priority?: 'high' | 'medium' | 'low'
}

export type Phase = 'idle' | 'thinking' | 'acting' | 'testing' | 'compacting' | 'waiting' | 'retrying' | 'stopping'

export interface FileDiff {
  path: string
  kind: 'create' | 'modify' | 'append' | 'delete'
  before: string
  after: string
  added: number
  removed: number
}

export interface ImageAttachment {
  mediaType: string
  data: string
}

export type ChatItem =
  | { kind: 'user'; id: string; text: string; images?: string[]; at?: number; step?: number; msg?: number; steer?: boolean }
  | { kind: 'task'; id: string; text: string; status: 'start' | 'done'; step?: number }
  | { kind: 'assistant'; id: string; text: string; streaming?: boolean; task?: string; taskText?: string; step?: number }
  | { kind: 'thinking'; id: string; text: string; streaming?: boolean; task?: string; taskText?: string; step?: number }
  | {
      kind: 'tool'
      id: string
      name: string
      input: unknown
      status: 'running' | 'ok' | 'error' | 'denied'
      pending?: boolean
      startedAt?: number
      output?: string
      ms?: number
      image?: string
      task?: string
      taskText?: string
      diff?: FileDiff
      step?: number
    }
  | { kind: 'notice'; id: string; level: 'info' | 'warn' | 'error'; text: string; task?: string; taskText?: string; step?: number }
  | { kind: 'credit_exhausted'; id: string; available: number; charged?: number; unpaid?: number; requestId?: string; resumable: boolean }
  | { kind: 'ask'; id: string; title?: string; question: string; questions?: AskQuestion[]; options?: string[]; answered?: string; step?: number }

export interface AskOption {
  voiceId?: string
  label: string
  description?: string
}

export interface AskQuestion {
  id: string
  question: string
  header?: string
  options?: AskOption[]
  multi?: boolean
}

export interface AskAnswer {
  id: string
  choices: string[]
  note?: string
}

export interface AskRequest {
  title?: string
  questions: AskQuestion[]
}

export type AgentEvent =
  | { t: 'status'; sessionId: string; phase: Phase; label?: string; __seq?: number }
  | { t: 'text_delta'; sessionId: string; text: string; __seq?: number }
  | { t: 'text_reset'; sessionId: string; __seq?: number }
  | { t: 'thinking_start'; sessionId: string; id: string; __seq?: number }
  | { t: 'thinking_delta'; sessionId: string; id: string; text: string; __seq?: number }
  | { t: 'thinking_reset'; sessionId: string; __seq?: number }
  | { t: 'assistant_done'; sessionId: string; text?: string; __seq?: number }
  | { t: 'tool_pending'; sessionId: string; callId: string; name: string; __seq?: number }
  | { t: 'tool_start'; sessionId: string; callId: string; name: string; input: unknown; __seq?: number }
  | { t: 'tool_progress'; sessionId: string; callId: string; output: string; __seq?: number }
  | {
      t: 'tool_end'
      sessionId: string
      callId: string
      ok: boolean
      denied?: boolean
      output: string
      ms: number
      image?: string
      diff?: FileDiff
      __seq?: number
    }
  | { t: 'permission_mode'; sessionId: string; mode: PermissionMode | null; __seq?: number }
  | {
      t: 'workflow'
      sessionId: string
      run: {
        id: string
        name: string
        status: 'running' | 'completed' | 'errored' | 'stopped' | 'superseded'
        phases: string[]
        artifacts: Array<{ id: string; kind: string; version: number; path?: string; title?: string; primary?: boolean }>
        reportedCount: number
        pendingHoles: Array<{ id: string; name: string; prompt: string; typeExpr: string }>
        pendingQuestions: Array<{ id: string; agentName: string; question: string }>
        scriptPath: string
      }
      __seq?: number
    }
  | { t: 'plan'; sessionId: string; items: TodoItem[]; __seq?: number }
  | { t: 'project_bound'; sessionId: string; project: ProjectInfo; __seq?: number }
  | { t: 'ask_answered'; sessionId: string; askId: string; value: string; __seq?: number }
  | { t: 'ask'; sessionId: string; askId: string; question: string; title?: string; questions?: AskQuestion[]; options?: string[]; __seq?: number }
  | { t: 'notice'; sessionId: string; level: 'info' | 'warn' | 'error'; text: string; __seq?: number }
  | { t: 'credit_exhausted'; sessionId: string; available: number; charged?: number; unpaid?: number; requestId?: string; resumable: boolean; __seq?: number }
  | { t: 'usage'; sessionId: string; contextTokens: number; contextWindow: number; step: number; cost?: number; __seq?: number }
  | {
      t: 'run_end'
      sessionId: string
      reason: RunEndReason
      __seq?: number
    }

export type DeviceKind = 'mobile' | 'tablet' | 'desktop'

export interface PreviewState {
  url: string
  title: string
  loading: boolean
  device: DeviceKind
  open: boolean
  errors: number
  boundsEpoch: number
  ownerSessionId?: string | null
}

export type ComputerAgentStatus = 'idle' | 'thinking' | 'acting' | 'waiting' | 'paused' | 'takeover' | 'done' | 'error'

export interface ComputerStats {
  clicks: number
  chars: number
  screenshots: number
  steps: number
  elapsedMs: number
}

export interface ComputerPlanStep {
  title: string
  state: 'done' | 'active' | 'pending'
}

export type ToolCat =
  | 'read' | 'edit' | 'search' | 'shell' | 'preview' | 'web'
  | 'plan' | 'project' | 'memory' | 'system' | 'agent' | 'workflow' | 'note' | 'other'

export const ROBOT_POSES = ['hero', 'camera', 'pointer', 'pen', 'keyboard', 'search', 'thinking', 'monitor', 'globe', 'folder', 'book', 'checklist', 'wrench', 'scroll', 'terminal', 'trash', 'agent', 'pause', 'done', 'alert'] as const
export type RobotPoseName = typeof ROBOT_POSES[number]

export type HandSource = 'target' | 'uia' | 'preview' | 'physical' | 'virtual' | 'idle'


export interface HandPoint {
  x: number
  y: number
  nx: number
  ny: number
  source: HandSource
  usesSystemCursor: boolean
  updatedAt: number
}

export type ExecutionMethod = 'uia-invoke' | 'uia-set-value' | 'physical' | 'preview' | 'none'

export interface ActionTimings {
  findMs?: number
  execMs?: number
  settleMs?: number
  shotMs?: number
  totalMs?: number
}

export interface ComputerActionTrace {
  id: string
  execId?: string
  kind: string
  x?: number
  y?: number
  nx?: number
  ny?: number
  startX?: number
  startY?: number
  startNx?: number
  startNy?: number
  text?: string
  detail?: string
  hitRole?: string
  hitName?: string
  pose?: RobotPoseName
  ms?: number
  ts: number
  changedScreen?: boolean
  method?: ExecutionMethod
  usesSystemCursor?: boolean
  verified?: boolean
  timings?: ActionTimings
}

export interface ComputerStuckState {
  kind: string
  x?: number
  y?: number
  repeats: number
  since: number
}

export type ComputerControlAction =
  | 'pause'
  | 'resume'
  | 'stop'
  | 'takeover'
  | 'return'
  | 'minimize_studio'
  | 'restore_studio'

export interface ComputerState {
  status: ComputerAgentStatus
  thought: string
  stats: ComputerStats
  plan: ComputerPlanStep[]
  lastAction: ComputerActionTrace | null
  lastActions: ComputerActionTrace[]
  cursor: { x: number; y: number; nx: number; ny: number }
  hand: HandPoint
  screenWidth: number
  screenHeight: number
  logicalWidth: number
  logicalHeight: number
  activeWindowTitle: string
  activeWindowProcess: string
  stuck: ComputerStuckState | null
  errorMessage?: string
  ownerSessionId?: string | null
}

export const EMPTY_COMPUTER_STATS: ComputerStats = { clicks: 0, chars: 0, screenshots: 0, steps: 0, elapsedMs: 0 }

export function clearedComputerState(state: ComputerState): ComputerState {
  return {
    ...state,
    status: 'idle',
    thought: '',
    stats: { ...EMPTY_COMPUTER_STATS },
    plan: [],
    lastAction: null,
    lastActions: [],
    stuck: null,
    errorMessage: undefined,
    ownerSessionId: null
  }
}

export interface HudMotion {
  centerX: number
  panelBelow: boolean
  lean: number
  speed: number
  look: { x: number; y: number }
  face: number
  touchId?: string
  touchVerified?: boolean
}

export type RobotVoiceEvent = 'start' | 'working' | 'looking' | 'done' | 'ask' | 'error' | 'paused' | 'takeover'

export interface RobotVoiceCue {
  event: RobotVoiceEvent
  lang: Lang
  playbackId?: number
}

export interface HudPayload extends HudMotion {
  status: ComputerAgentStatus
  thought: string
  activity: string
  message: string
  turn: number
  stuck: boolean
  lang: Lang
  voice: boolean
  expanded: boolean
  tool: string
  toolId: string
  action: {
    kind: string
    pose: RobotPoseName | ''
    id?: string
    method?: ExecutionMethod
    usesSystemCursor?: boolean
    verified?: boolean
  } | null
  askId: string
  enter: boolean
  desktopActive: boolean
  windowTitle: string
  killKey: string
  focus: { x: number; y: number; id: number } | null
}

export const POINTER_ACTIONS: ReadonlySet<string> = new Set([
  'left_click',
  'click',
  'double_click',
  'triple_click',
  'right_click',
  'middle_click',
  'left_click_drag',
  'drag',
  'scroll',
  'repeat_click',
  'click_sequence'
])

export interface Bounds {
  x: number
  y: number
  width: number
  height: number
  seq?: number
  boundsEpoch?: number
}

export interface LoadedSession {
  session: SessionInfo
  project: ProjectInfo | null
  items: ChatItem[]
  plan: TodoItem[]
  needsResume: boolean
  rewindNote?: string
}

export interface FileNode {
  name: string
  path: string
  dir: boolean
  children?: FileNode[]
}

export interface ProcInfo {
  id: string
  name: string
  command: string
  running: boolean
  exitCode: number | null
}

export interface AppInfo {
  version: string
  electron: string
  chrome: string
  node: string
  platform: string
  arch: string
  userData: string
  logsDir: string
}
