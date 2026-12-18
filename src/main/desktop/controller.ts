import { createHash } from 'node:crypto'
import { clipboard, desktopCapturer, globalShortcut, nativeImage, screen, shell } from 'electron'
import type {
  ComputerActionTrace,
  ComputerAgentStatus,
  ComputerControlAction,
  ComputerPlanStep,
  ComputerState,
  ComputerStuckState,
  ExecutionMethod,
  HandPoint,
  RobotPoseName,
  RunEndReason
} from '@shared/types'
import { clearedComputerState } from '@shared/types'
import { POINTER_ACTIONS, ROBOT_POSES } from '@shared/types'
import { ROBOT_ACTION_POSE } from '@shared/robotPoseMap'
import { getSession } from '../agent/session'
import { getWindow, send } from '../bus'
import { log, redact } from '../logger'
import { abortError, clip, errMsg, sleep, uid } from '../util/index'
import { screenStream } from './screenStream'
import { externalUrlVerdict } from '../util/externalUrl'
import { appQueryHint, launchApplication } from './appLaunch'
import { floatingHud } from './floatingHud'
import { actionUsesSystemCursor, GLIDE_MIN_MS, virtualGlideMs } from './hudRules'
import {
  drawCursorAndRulerOnBgra,
  fitLogical,
  mapZoomPointToLogical,
  pickPrimarySource,
  planZoom,
  toLogicalPoint,
  toPhysicalPoint,
  type Size,
  type ZoomPlan
} from './geometry'
import {
  ActionCycleGuard,
  type FrameFingerprint,
  actionSignature,
  compareFingerprints,
  describeAction,
  fingerprintBitmap
} from './visualDiff'
import {
  uiWorker,
  win32Worker,
  windowMatchesQuery,
  type Win32Classify,
  type Win32DirectResult,
  type Win32ElementState,
  type Win32FocusResult,
  type Win32HitResult,
  type Win32UiElement,
  type Win32WindowContext,
  type Win32WindowInfo
} from './win32Worker'
import {
  AxSnapshotCache,
  appendAttempt,
  applyAxEchoSurfaceTrust,
  classifyInsertionReadback,
  classifyReplacementReadback,
  decideSnapshotMode,
  diffAxSnapshots,
  finalizeDelivery,
  flattenAxTreeWithDepth,
  normalizeAxTree,
  uiaControlTypeToKind,
  type AxNode,
  type AxSnapshotLike,
  type DeliveryReceipt
} from './axSnapshot'
import {
  BROKER_KEY_CHORD_KEYS,
  cuaErrorLine,
  normalizeKeyChord,
  normalizeModifiers,
  normalizeReturnState,
  normalizeStrategy,
  RequestReplayGuard,
  resolveTextRange,
  textRangeSplitsUtf16SurrogatePair,
  validateKeyChord,
  validateScrollAmount,
  validateSyntheticText,
  type AppRef,
  type CuaStrategy
} from './cuaKeys'
import { findInstalledAppExact, isUninstallerRecord } from './appLaunch'
import { activeWindowLabel, closestUiNames } from './uiNames'
import { validateVerifyPredicates, waitForVerifyStable, type VerifyPredicate, type VerifySnapshot } from './verifyState'

const DEFAULT_LOGICAL: Size = { w: 1280, h: 720 }

interface DesktopShot {
  mediaType: string
  data: string
  width: number
  height: number
  cursorX: number
  cursorY: number
  handX: number
  handY: number
  activeTitle: string
  activeProc: string
  unchanged: boolean
  blank?: boolean
}

interface UiRefSnapshot {
  epoch: number
  windowTitle: string
  name: string
  role: string
  cx: number
  cy: number
  at: number
  physCx?: number
  physCy?: number
  hwnd?: number
  pid?: number
  index?: number
  actions?: string[]
  value?: string | null
  hasMenu?: boolean
}

export interface ComputerStepInput {
  action: string
  coordinate?: [number, number]
  start_coordinate?: [number, number]
  x?: number
  y?: number
  start_x?: number
  start_y?: number
  target?: string
  element_ref?: string
  element_index?: number
  element_action?: string
  value?: string
  condition?: 'exists' | 'enabled' | 'gone'
  timeout_ms?: number
  window?: string
  text?: string
  key?: string
  direction?: 'up' | 'down' | 'left' | 'right'
  amount?: number
  duration?: number
  submit?: boolean
  clear?: boolean
  from_zoom?: boolean
  thought?: string
  pose?: RobotPoseName
  region?: number[]
  steps?: ComputerStepInput[]
  delay_ms?: number
  repeat?: number
  repeat_gap_ms?: number
  fast?: boolean
  path?: number[][]
  regions?: number[][]
  app_ref?: AppRef
  app?: string
  url?: string
  args?: string[]
  maximize?: boolean
  minimize_studio?: boolean
  window_id?: number
  frame_id?: string
  strategy?: CuaStrategy
  return_state?: 'compact' | 'full' | 'none'
  modifiers?: string
  mouse_button?: string
  click_count?: number
  format?: string
  text_range?: [number, number]
  prefix?: string
  suffix?: string
  selection_type?: 'text' | 'cursor_before' | 'cursor_after'
  include_screenshot?: boolean
  disable_diffing?: boolean
  capabilities?: string[]
  reason?: string
  expect?: VerifyPredicate[]
  stable_samples?: number
  width?: number
  height?: number
}

interface FrameRecord {
  frameId: string
  hwnd: number
  pid: number
  originPhysX: number
  originPhysY: number
  sizePhysW: number
  sizePhysH: number
  rasterW: number
  rasterH: number
  boundsPhys: [number, number, number, number]
}

interface ObservationElement {
  index: number
  ref?: string
  kind: string
  role: string
  title: string
  value: string | null
  lx: number
  ly: number
  physCx: number
  physCy: number
  width: number
  height: number
  enabled: boolean
  focused: boolean
  editable: boolean
  hasMenu: boolean
  actions: string[]
  invoke?: boolean
  setValue?: boolean
  readOnly?: boolean
}

interface Observation {
  key: string
  pid: number
  hwnd: number
  windowTitle: string
  windowBoundsPhys: [number, number, number, number]
  stateId: string
  elements: ObservationElement[]
  snapshot: AxSnapshotLike
  at: number
}

interface ResolvedElement {
  hwnd: number
  pid: number
  role: string
  name: string
  kind: string
  value: string | null
  physCx: number
  physCy: number
  logCx: number
  logCy: number
  index?: number
  ref?: string
  actions: string[]
  hasMenu: boolean
  focused?: boolean
  editable?: boolean
  enabled?: boolean
  invoke?: boolean
  setValue?: boolean
  readOnly?: boolean
}

const KILL_SWITCH = 'Control+Alt+Escape'

type OcrBox = { text: string; x1: number; y1: number; x2: number; y2: number; exact?: boolean }
type OcrHit = { text: string; exact: boolean; cx: number; cy: number; x1: number; y1: number; x2: number; y2: number }

export function desktopFailure(summary: string): boolean {
  return summary.startsWith('توقفت الدفعة') || /\[code=[A-Z_]+ actionSent=(?:true|false|unknown) retry=\w+\]/.test(summary)
}

const OBSERVATION_ACTIONS: ReadonlySet<string> = new Set(['screenshot', 'inspect_ui', 'ui_map', 'verify_state', 'wait_for', 'zoom', 'cursor_position', 'get_app_state', 'list_apps'])
const BATCH_KEYBOARD_STEPS: ReadonlySet<string> = new Set(['type', 'key', 'hold_key', 'paste'])

class DesktopController {
  state: ComputerState = {
    status: 'idle',
    thought: '',
    stats: { clicks: 0, chars: 0, screenshots: 0, steps: 0, elapsedMs: 0 },
    plan: [],
    lastAction: null,
    lastActions: [],
    cursor: { x: 640, y: 360, nx: 0.5, ny: 0.5 },
    hand: { x: 640, y: 360, nx: 0.5, ny: 0.5, source: 'idle', usesSystemCursor: false, updatedAt: 0 },
    screenWidth: DEFAULT_LOGICAL.w,
    screenHeight: DEFAULT_LOGICAL.h,
    logicalWidth: DEFAULT_LOGICAL.w,
    logicalHeight: DEFAULT_LOGICAL.h,
    activeWindowTitle: '',
    activeWindowProcess: '',
    stuck: null
  }

  private runStartedAt: number | null = null
  private pausedAccumMs = 0
  private pauseStartedAt: number | null = null
  private ticker: ReturnType<typeof setInterval> | null = null
  private pauseResolvers: Array<() => void> = []
  private takeoverReturnedFlag = false
  private logical: Size = { ...DEFAULT_LOGICAL }
  private observed = false
  private lastShot: DesktopShot | null = null
  private stopCallback: ((sessionId?: string) => void) | null = null
  private ownerSessionId: string | null = null
  private leftButtonDown = false
  private frameFp: FrameFingerprint | null = null
  private prevFp: FrameFingerprint | null = null
  private cycleGuard = new ActionCycleGuard()
  private lastZoom: ZoomPlan | null = null
  private lastZoomSignature: string | null = null
  private uiCacheAt = 0
  private uiCacheEls: Win32UiElement[] = []
  private uiScanEpoch = 0
  private uiRefs = new Map<string, UiRefSnapshot>()
  private lastInspect: { title: string; sigs: Map<string, string> } | null = null
  private inputEpoch = 0
  private snapshotCache = new AxSnapshotCache()
  private snapshotCounter = 0
  private observations = new Map<string, Observation>()
  private latestObservationKey: string | null = null
  private boundAppRef: AppRef | null = null
  private frames = new Map<string, FrameRecord>()
  private frameCounter = 0
  private latestFrameByWindow = new Map<string, string>()
  private parkedUserPhys: { x: number; y: number } | null = null
  private engaged = false
  private killArmed = false
  private originPhysX = 0
  private originPhysY = 0
  private actionChain: Promise<unknown> = Promise.resolve()
  private lastBroadcastAt = 0
  private broadcastTimer: ReturnType<typeof setTimeout> | null = null
  private uiInspectError: string | null = null
  private replayGuard = new RequestReplayGuard()

  constructor() {
    floatingHud.setCommandHandler((action) => {
      void this.control(action, this.ownerSessionId ?? undefined)
    })
  }

  setStopHandler(fn: (sessionId?: string) => void) {
    this.stopCallback = fn
  }

  controlConflict(sessionId: string): string | null {
    if (!this.ownerSessionId || this.ownerSessionId === sessionId || !this.ownerIsLive()) return null
    return 'سطح المكتب يتحكم به جلسة أخرى تعمل الآن؛ انتظر انتهاءها أو أوقفها قبل استخدام أدوات سطح المكتب.'
  }

  async engage(sessionId: string): Promise<boolean> {
    if (!this.ownsSession(sessionId) || this.engaged) return false
    this.engaged = true
    this.armKillSwitch(true)
    this.broadcast()
    await floatingHud.announce('start')
    return this.ownsSession(sessionId) && this.engaged
  }

  private armKillSwitch(on: boolean) {
    if (on && !this.killArmed) {
      try {
        this.killArmed = globalShortcut.register(KILL_SWITCH, () => {
          log.info('إيقاف طوارئ من لوحة المفاتيح')
          void this.control('stop', this.ownerSessionId ?? undefined)
        })
      } catch (e) {
        log.warn('تعذّر تسجيل مفتاح الطوارئ', String(e))
        this.killArmed = false
      }
      if (!this.killArmed) log.warn(`مفتاح الطوارئ ${KILL_SWITCH} محجوز لدى تطبيق آخر`)
    } else if (!on && this.killArmed) {
      globalShortcut.unregister(KILL_SWITCH)
      this.killArmed = false
    }
    floatingHud.setKillKey(this.killArmed ? KILL_SWITCH : '')
  }

  ownsSession(sessionId: string): boolean {
    return this.ownerSessionId === sessionId
  }

  private ownerIsLive(): boolean {
    return this.ownerSessionId !== null && getSession(this.ownerSessionId)?.running === true
  }

  startSession(sessionId: string, goal?: string): string | null {
    const conflict = this.controlConflict(sessionId)
    if (conflict || this.ownsSession(sessionId)) return conflict
    this.ownerSessionId = sessionId
    this.engaged = false
    this.runStartedAt = Date.now()
    this.pausedAccumMs = 0
    this.pauseStartedAt = null
    this.takeoverReturnedFlag = false
    this.observed = false
    this.lastShot = null
    this.lastZoom = null
    this.lastZoomSignature = null
    this.uiScanEpoch++
    this.uiRefs.clear()
    this.lastInspect = null
    this.uiCacheAt = 0
    this.uiCacheEls = []
    this.prevFp = null
    this.replayGuard = new RequestReplayGuard()
    this.snapshotCache.clear()
    this.observations.clear()
    this.latestObservationKey = null
    this.boundAppRef = null
    this.frames.clear()
    this.latestFrameByWindow.clear()
    this.cycleGuard.reset()
    this.frameFp = null
    this.state = {
      ...this.state,
      status: 'thinking',
      thought: goal?.replace(/\s+/g, ' ').trim().split('\n')[0].slice(0, 140) || 'يبدأ المهمة…',
      stats: { clicks: 0, chars: 0, screenshots: 0, steps: 0, elapsedMs: 0 },
      plan: [],
      lastAction: null,
      lastActions: [],
      stuck: null,
      errorMessage: undefined
    }
    void win32Worker.ensure().catch(() => {})
    void uiWorker.ensure().catch(() => {})
    void screenStream.start(this.logical.w, this.logical.h)
    this.startTicker()
    this.syncScreenMetrics()
    this.broadcast()
    return null
  }

  endSession(sessionId: string, reason: RunEndReason) {
    if (this.ownsSession(sessionId)) this.finishRun(reason)
  }

  private finishRun(reason: RunEndReason, errorMessage?: string) {
    const clear = reason === 'stopped'
    const wasEngaged = this.engaged
    this.ownerSessionId = null
    this.engaged = false
    this.armKillSwitch(false)
    this.runStartedAt = null
    this.pausedAccumMs = 0
    this.pauseStartedAt = null
    this.takeoverReturnedFlag = false
    this.inputEpoch++
    floatingHud.cancelTracking()
    this.state.hand = { ...this.state.hand, usesSystemCursor: false }
    this.stopTicker()
    screenStream.stop()
    this.releasePauseWaiters()
    void this.releaseHeldButtons()
    this.parkedUserPhys = null
    const nextStatus: ComputerAgentStatus =
      reason === 'done'
        ? 'done'
        : reason === 'error'
          ? 'error'
          : 'idle'
    const nextThought =
      reason === 'done'
        ? this.state.thought || 'اكتملت المهمة بنجاح على سطح المكتب ✅'
        : reason === 'stopped'
          ? 'أُوقف الوكيل بناءً على طلبك.'
          : reason === 'error'
            ? errorMessage || 'توقف الوكيل بسبب خطأ.'
            : 'بلغ الوكيل حد التشغيل. يمكنك استئناف المهمة.'
    if (clear) this.state = clearedComputerState(this.state)
    else this.state = { ...this.state, status: nextStatus, thought: nextThought, errorMessage }
    this.broadcast()
    if (wasEngaged && (reason === 'done' || reason === 'error')) floatingHud.announce(reason)
  }

  private startTicker() {
    this.stopTicker()
    this.ticker = setInterval(() => {
      if (!this.runStartedAt) return
      if (
        this.state.status === 'paused' ||
        this.state.status === 'takeover' ||
        this.state.status === 'idle' ||
        this.state.status === 'done' ||
        this.state.status === 'error'
      ) {
        return
      }
      const elapsed = Math.max(0, Date.now() - this.runStartedAt - this.pausedAccumMs)
      this.state = {
        ...this.state,
        stats: { ...this.state.stats, elapsedMs: elapsed }
      }
      this.broadcast()
    }, 1000)
  }

  private stopTicker() {
    if (this.ticker) {
      clearInterval(this.ticker)
      this.ticker = null
    }
  }

  displayFacts(): { logical: Size; physical: Size; displays: number } {
    return { logical: { ...this.logical }, physical: this.screenSize(), displays: screen.getAllDisplays().length }
  }

  private applyOriginPhys(x: number, y: number) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    const nx = Math.round(x)
    const ny = Math.round(y)
    if (nx === this.originPhysX && ny === this.originPhysY) return
    this.originPhysX = nx
    this.originPhysY = ny
    floatingHud.setPrimaryOriginPhys(nx, ny)
  }

  private applyScreenSize(sw: number, sh: number) {
    if (!(sw > 0 && sh > 0)) return
    const nextW = Math.round(sw)
    const nextH = Math.round(sh)
    const changed = nextW !== this.state.screenWidth || nextH !== this.state.screenHeight
    this.logical = fitLogical(nextW, nextH)
    this.state.screenWidth = nextW
    this.state.screenHeight = nextH
    this.state.logicalWidth = this.logical.w
    this.state.logicalHeight = this.logical.h
    if (changed) {
      this.lastZoom = null
      this.uiCacheAt = 0
      this.uiCacheEls = []
      this.uiScanEpoch++
      this.uiRefs.clear()
      this.observations.clear()
      this.snapshotCache.clear()
      this.latestObservationKey = null
      this.lastInspect = null
      this.frameFp = null
      this.prevFp = null
      const h = this.state.hand
      this.state.hand = {
        ...h,
        x: Math.round(h.nx * this.logical.w),
        y: Math.round(h.ny * this.logical.h)
      }
      const c = this.state.cursor
      this.state.cursor = {
        ...c,
        x: Math.round(c.nx * this.logical.w),
        y: Math.round(c.ny * this.logical.h)
      }
    }
  }

  private setHand(x: number, y: number, nx: number, ny: number, source: HandPoint['source'], usesSystemCursor: boolean) {
    this.state.hand = { x, y, nx, ny, source, usesSystemCursor, updatedAt: Date.now() }
  }

  pointHandAtPhysical(physX: number, physY: number, pose: string, kind: string): string {
    const execId = uid('exec_')
    if (!Number.isFinite(physX) || !Number.isFinite(physY)) return execId
    this.syncScreenMetrics()
    const virtX = physX + this.originPhysX
    const virtY = physY + this.originPhysY
    const log = this.toLogical(virtX, virtY)
    this.setHand(log.x, log.y, log.nx, log.ny, 'preview', false)
    floatingHud.trackToPhysical(virtX, virtY, this.state.screenWidth, this.state.screenHeight, 260, pose, kind)
    this.broadcast()
    return execId
  }

  emitHandTouch(execId: string) {
    floatingHud.emitTouch(execId)
  }

  async foregroundTitle(): Promise<string> {
    try {
      const c = await win32Worker.call<any>('cursor')
      return String(c?.activeTitle ?? '')
    } catch {
      return ''
    }
  }

  private syncOriginPhys() {
    try {
      const disp = screen.getPrimaryDisplay()
      const sf = disp.scaleFactor || 1
      this.applyOriginPhys(disp.bounds.x * sf, disp.bounds.y * sf)
    } catch {}
  }

  private syncScreenMetrics() {
    this.syncOriginPhys()
    try {
      const disp = screen.getPrimaryDisplay()
      const sf = disp.scaleFactor || 1
      this.applyScreenSize(disp.bounds.width * sf, disp.bounds.height * sf)
    } catch (e) {
      log.warn('تعذّر قراءة مقاسات الشاشة', String(e))
    }
  }

  private screenSize(): Size {
    return { w: Math.max(1, this.state.screenWidth), h: Math.max(1, this.state.screenHeight) }
  }

  toPhysical(x: number, y: number): { physX: number; physY: number; nx: number; ny: number; clampedX: number; clampedY: number } {
    const p = toPhysicalPoint(x, y, this.logical, this.screenSize())
    return { physX: p.physX + this.originPhysX, physY: p.physY + this.originPhysY, nx: p.nx, ny: p.ny, clampedX: p.clampedX, clampedY: p.clampedY }
  }

  private async ocrScan(query: string, region?: number[]) {
    this.syncScreenMetrics()
    const scoped = !!region && region.length >= 4 && region.every(Number.isFinite)
    const a = scoped ? this.toPhysical(Math.min(region[0], region[2]), Math.min(region[1], region[3])) : null
    const b = scoped ? this.toPhysical(Math.max(region[0], region[2]), Math.max(region[1], region[3])) : null
    const size = this.screenSize()
    const startedAt = Date.now()
    const res = await uiWorker.call<{ lang?: string; lines?: OcrBox[]; matches?: OcrBox[] }>('ocrFind', {
      x1: a ? a.physX : this.originPhysX,
      y1: a ? a.physY : this.originPhysY,
      x2: b ? b.physX : this.originPhysX + size.w,
      y2: b ? b.physY : this.originPhysY + size.h,
      query
    }, 30000)
    const box = (o: OcrBox): OcrHit => {
      const tl = this.toLogical(o.x1, o.y1)
      const br = this.toLogical(o.x2, o.y2)
      return { text: o.text, exact: !!o.exact, cx: Math.round((tl.x + br.x) / 2), cy: Math.round((tl.y + br.y) / 2), x1: Math.round(tl.x), y1: Math.round(tl.y), x2: Math.round(br.x), y2: Math.round(br.y) }
    }
    const matches = (res.matches ?? []).map(box).sort((m, n) => Number(n.exact) - Number(m.exact))
    return { lang: res.lang ?? '?', ms: Date.now() - startedAt, lines: (res.lines ?? []).map(box), matches }
  }

  async findText(query: string, region?: number[]): Promise<string> {
    const scan = await this.ocrScan(query, region)
    const where = region ? `region [${region.slice(0, 4).join(', ')}]` : 'the full screen'
    const meta = `OCR ${scan.lang}, ${scan.ms}ms`
    if (query) {
      if (!scan.matches.length) {
        const seen = scan.lines.slice(0, 25).map((l) => `  "${l.text.slice(0, 60)}" @(${l.cx}, ${l.cy})`).join('\n')
        return `find_text: no on-screen text matches "${query}" in ${where} (${meta}). Visible text lines:\n${seen || '  (no text recognized)'}`
      }
      const rows = scan.matches.slice(0, 20).map((m, k) => `  ${k + 1}. "${m.text}" center=(${m.cx}, ${m.cy}) box=[${m.x1}, ${m.y1}, ${m.x2}, ${m.y2}]${m.exact ? ' exact' : ''}`).join('\n')
      return `find_text: ${scan.matches.length} match(es) for "${query}" in ${where} (${meta}). Centers are screenshot-pixel coordinates ready for coordinate:[x, y]:\n${rows}`
    }
    const rows = scan.lines.slice(0, 80).map((l) => `  "${l.text.slice(0, 80)}" center=(${l.cx}, ${l.cy})`).join('\n')
    return `find_text: ${scan.lines.length} text line(s) in ${where} (${meta}):\n${rows || '  (no text recognized)'}`
  }

  private async ocrTarget(query: string): Promise<{ hit: OcrHit; note: string } | { error: string } | null> {
    const scan = await this.ocrScan(query).catch(() => null)
    if (!scan || !scan.matches.length) return null
    const exact = scan.matches.filter((m) => m.exact)
    const pool = exact.length ? exact : scan.matches
    if (pool.length > 1) {
      const list = pool.slice(0, 8).map((m) => `  • "${m.text}" @(${m.cx}, ${m.cy})`).join('\n')
      return { error: `«${query}» يظهر ${pool.length} مرات على الشاشة (OCR) ولم يُنفَّذ شيء لتجنّب النقر على المكان الخطأ. اختر الإحداثي المقصود:\n${list}\naction_sent=false ${cuaErrorLine('ELEMENT_UNAVAILABLE', false)}` }
    }
    return { hit: pool[0], note: ` [🔎 OCR: «${pool[0].text}» @(${pool[0].cx},${pool[0].cy}) — لا عنصر UIA بهذا الاسم، فاستُخدم النص الظاهر]` }
  }

  toLogical(physX: number, physY: number): { x: number; y: number; nx: number; ny: number } {
    return toLogicalPoint(physX - this.originPhysX, physY - this.originPhysY, this.logical, this.screenSize())
  }

  setStatus(status: ComputerAgentStatus, thought?: string) {
    if (this.state.status === 'paused' || this.state.status === 'takeover') {
      if (thought) this.state.thought = thought
      this.broadcast()
      return
    }
    this.state = {
      ...this.state,
      status,
      ...(thought ? { thought: thought.trim() } : {})
    }
    this.broadcast()
  }

  setPose(pose: RobotPoseName | undefined, kind = 'pose', opts?: { usesSystemCursor?: boolean; hasTarget?: boolean }) {
    const usesSystemCursor = opts?.usesSystemCursor ?? actionUsesSystemCursor(kind, opts?.hasTarget ?? false)
    const method: ExecutionMethod = usesSystemCursor || kind === 'type' || kind === 'key' || kind === 'hold_key' ? 'physical' : 'none'
    const trace: ComputerActionTrace = {
      id: uid('act_'),
      kind,
      x: this.state.hand.x,
      y: this.state.hand.y,
      nx: this.state.hand.nx,
      ny: this.state.hand.ny,
      pose,
      ts: Date.now(),
      method,
      usesSystemCursor
    }
    this.state = { ...this.state, lastAction: trace }
    this.broadcast()
  }

  private describeActivity(kind: string, text: string | undefined, hitName: string | undefined, targetName: string | undefined): string {
    const rawName = (hitName?.trim() || targetName?.trim() || '').slice(0, 40)
    const quoted = rawName ? ` «${rawName}»` : ''
    switch (kind) {
      case 'screenshot':
        return 'يلتقط الشاشة'
      case 'zoom':
        return 'يُكبّر منطقة من الشاشة للفحص'
      case 'inspect_ui':
      case 'ui_map':
        return 'يمسح عناصر النافذة النشطة'
      case 'cursor_position':
        return 'يقرأ موقع المؤشر'
      case 'clipboard_read':
        return 'يقرأ محتوى الحافظة'
      case 'clipboard_write':
        return text ? `ينسخ إلى الحافظة: «${text.slice(0, 40)}»` : 'ينسخ إلى الحافظة'
      case 'left_click':
      case 'click':
        return text ? `ينقر${quoted} ويكتب: «${text.slice(0, 36)}»` : `ينقر${quoted}`
      case 'double_click':
        return `ينقر نقراً مزدوجاً${quoted}`
      case 'triple_click':
        return text ? `ينقر ثلاثياً${quoted} ويكتب: «${text.slice(0, 36)}»` : `ينقر ثلاثياً${quoted}`
      case 'right_click':
        return `ينقر بالزر الأيمن${quoted}`
      case 'middle_click':
        return `ينقر بالزر الأوسط${quoted}`
      case 'repeat_click':
        return `ينقر نقراً متكرراً${quoted}`
      case 'click_sequence':
        return `ينقر نقاطاً متتابعة${quoted}`
      case 'move_sequence':
        return `يتحرك عبر نقاط متتابعة${quoted}`
      case 'mouse_move':
        return `يمرّر المؤشر${quoted ? ` إلى${quoted}` : ''}`
      case 'left_click_drag':
      case 'drag':
        return `يسحب خطاً${quoted ? ` عند${quoted}` : ''}`
      case 'left_mouse_down':
        return 'يضغط الزر الأيسر باستمرار'
      case 'left_mouse_up':
        return 'يُفلت الزر الأيسر'
      case 'type':
        return text ? `يكتب: «${text.slice(0, 40)}»` : 'يكتب نصاً'
      case 'key':
      case 'hold_key':
        return text ? `يضغط «${text.slice(0, 30)}»` : 'يضغط مفتاحاً'
      case 'invoke_element':
        return `يُفعّل${quoted} مباشرة دون لمس مؤشر النظام`
      case 'set_value':
        return text ? `يُعيّن قيمة${quoted}: «${text.slice(0, 36)}»` : `يُعيّن قيمة${quoted} مباشرة`
      case 'wait_for':
        return `ينتظر حالة${quoted}`
      case 'scroll':
        return 'يمرّر الشاشة'
      case 'wait':
        return 'ينتظر'
      case 'batch':
        return 'ينفّذ سلسلة أوامر'
      default:
        return 'ينفّذ فعلاً على سطح المكتب'
    }
  }

  setThought(text: string) {
    const clean = text.replace(/\s+/g, ' ').trim()
    if (!clean) return
    const firstLine = clean.split('\n')[0].slice(0, 140)
    this.state = { ...this.state, thought: firstLine }
    this.broadcast()
  }

  updatePlan(planTitles: string[], doneIndexes: number[]) {
    const doneSet = new Set(doneIndexes.map((n) => Number(n)))
    let activeAssigned = false
    const steps: ComputerPlanStep[] = planTitles.map((title, idx) => {
      if (doneSet.has(idx)) {
        return { title: String(title).trim(), state: 'done' as const }
      }
      if (!activeAssigned) {
        activeAssigned = true
        return { title: String(title).trim(), state: 'active' as const }
      }
      return { title: String(title).trim(), state: 'pending' as const }
    })
    this.state = { ...this.state, plan: steps }
    this.broadcast()
  }

  incrementStep() {
    this.state = {
      ...this.state,
      stats: { ...this.state.stats, steps: this.state.stats.steps + 1 }
    }
    this.broadcast()
  }

  consumeTakeoverReturned(): boolean {
    if (!this.takeoverReturnedFlag) return false
    this.takeoverReturnedFlag = false
    return true
  }

  async waitWhilePaused(signal?: AbortSignal): Promise<void> {
    while (this.state.status === 'paused' || this.state.status === 'takeover') {
      if (signal?.aborted) return
      await new Promise<void>((resolve) => {
        let wake = () => {}
        const cleanup = () => {
          signal?.removeEventListener('abort', onAbort)
          this.pauseResolvers = this.pauseResolvers.filter((fn) => fn !== wake)
        }
        const onAbort = () => {
          cleanup()
          resolve()
        }
        wake = () => {
          cleanup()
          resolve()
        }
        this.pauseResolvers.push(wake)
        signal?.addEventListener('abort', onAbort, { once: true })
      })
    }
  }

  private releasePauseWaiters() {
    const list = this.pauseResolvers.splice(0)
    for (const r of list) r()
  }

  async control(action: ComputerControlAction, sessionId?: string): Promise<ComputerState> {
    switch (action) {
      case 'pause':
        if (this.state.status !== 'paused' && this.state.status !== 'takeover') {
          this.pauseStartedAt = Date.now()
          this.inputEpoch++
          floatingHud.cancelTracking()
          this.state.hand = { ...this.state.hand, usesSystemCursor: false }
          void this.releaseHeldButtons()
          this.parkedUserPhys = null
          this.state = { ...this.state, status: 'paused', thought: 'متوقف مؤقتاً — بانتظار استئنافك.' }
          this.broadcast()
          floatingHud.announce('paused')
        }
        break

      case 'takeover':
        if (this.state.status !== 'takeover') {
          if (!this.pauseStartedAt) this.pauseStartedAt = Date.now()
          this.inputEpoch++
          floatingHud.cancelTracking()
          this.state.hand = { ...this.state.hand, usesSystemCursor: false }
          const wasDown = this.leftButtonDown
          this.state = {
            ...this.state,
            status: 'takeover',
            thought: '✋ الجهاز بين يديك الآن — تحكّم بالماوس والكيبورد بحرية، ثم اضغط «أعد الإيجنت».'
          }
          this.broadcast()
          floatingHud.announce('takeover')
          if (wasDown) {
            try {
              await win32Worker.call('mouseButton', { button: 'left', down: false, x: -1, y: -1 }, 8000)
            } catch {}
          }
          this.leftButtonDown = false
          this.parkedUserPhys = null
          win32Worker.restart()
          uiWorker.restart()
        }
        break

      case 'resume':
        if (this.pauseStartedAt) {
          this.pausedAccumMs += Date.now() - this.pauseStartedAt
          this.pauseStartedAt = null
        }
        this.lastShot = null
        this.lastZoom = null
        this.uiCacheAt = 0
        this.uiCacheEls = []
        this.observed = false
        this.frameFp = null
        this.prevFp = null
        this.uiScanEpoch++
        this.uiRefs.clear()
        this.observations.clear()
        this.snapshotCache.clear()
        this.latestObservationKey = null
        this.frames.clear()
        this.latestFrameByWindow.clear()
        this.state = { ...this.state, status: 'thinking', thought: 'يستأنف العمل على سطح المكتب…' }
        this.releasePauseWaiters()
        this.broadcast()
        break

      case 'return':
        if (this.pauseStartedAt) {
          this.pausedAccumMs += Date.now() - this.pauseStartedAt
          this.pauseStartedAt = null
        }
        this.takeoverReturnedFlag = true
        this.lastShot = null
        this.lastZoom = null
        this.uiCacheAt = 0
        this.uiCacheEls = []
        this.observed = false
        this.frameFp = null
        this.prevFp = null
        this.uiScanEpoch++
        this.uiRefs.clear()
        this.snapshotCache.clear()
        this.state = {
          ...this.state,
          status: 'thinking',
          thought: 'يفحص التغييرات التي أجريتها على الشاشة ويكمل المهمة…'
        }
        this.releasePauseWaiters()
        this.broadcast()
        break

      case 'minimize_studio':
        this.minimizeStudio()
        break

      case 'restore_studio':
        this.restoreStudio()
        break

      case 'stop': {
        const target = sessionId ?? this.ownerSessionId
        if (!target) {
          log.warn('تُجاهل أمر إيقاف: لا جلسة سطح مكتب تملك التحكم حالياً — لم يُوقف أي شيء')
          break
        }
        try {
          this.stopCallback?.(target)
        } catch (e) {
          log.warn('تعذّر إيقاف الجلسة عبر معالج الإيقاف', String(e))
        }
        if (target === this.ownerSessionId) this.finishRun('stopped')
        break
      }
    }
    return this.state
  }

  minimizeStudio() {
    try {
      const w = getWindow()
      if (w && !w.isDestroyed() && !w.isMinimized()) w.minimize()
    } catch (e) {
      log.warn('تعذّر تصغير النافذة', String(e))
    }
  }

  restoreStudio() {
    try {
      const w = getWindow()
      if (w && !w.isDestroyed()) {
        if (w.isMinimized()) w.restore()
        w.show()
        w.focus()
      }
    } catch (e) {
      log.warn('تعذّر استعادة النافذة', String(e))
    }
  }

  private async captureBgra(w: number, h: number): Promise<Buffer> {
    try {
      const frame = await screenStream.grab(w, h)
      if (frame) return frame.bgra
      if (this.ownerSessionId && w === this.logical.w && h === this.logical.h) void screenStream.start(w, h)
    } catch (e) {
      log.warn('تعطّل بث الشاشة السريع؛ أُعيد تشغيله والالتقاط الحالي بالطريقة العادية', errMsg(e))
      screenStream.stop()
      if (this.ownerSessionId) void screenStream.start(w, h)
    }
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: w, height: h } })
    const primary = pickPrimarySource(sources, String(screen.getPrimaryDisplay().id))
    if (!primary) throw new Error('لم تُطابَق الشاشة الأساسية ضمن مصادر الالتقاط — أُوقف الالتقاط حتى لا تُنفَّذ إحداثيات على شاشة خاطئة')
    let img = primary.thumbnail
    const sz = img.getSize()
    if (sz.width !== w || sz.height !== h) img = img.resize({ width: w, height: h, quality: 'best' })
    return Buffer.from(img.toBitmap())
  }

  async screenshot(countStat = true): Promise<DesktopShot> {
    this.lastZoomSignature = null
    try {
      const cursorInfo = await win32Worker.call<any>('cursor')
      if (cursorInfo && cursorInfo.screenW && cursorInfo.screenH) {
        this.applyScreenSize(cursorInfo.screenW, cursorInfo.screenH)
        this.syncOriginPhys()
        const logPos = this.toLogical(cursorInfo.x ?? 0, cursorInfo.y ?? 0)
        this.state.cursor = logPos
        this.state.activeWindowTitle = String(cursorInfo.activeTitle ?? '')
        this.state.activeWindowProcess = String(cursorInfo.activeProc ?? '')
      } else {
        this.syncScreenMetrics()
      }
    } catch {
      this.syncScreenMetrics()
    }

    const { w: LW, h: LH } = this.logical
    const rawBmp = await this.captureBgra(LW, LH)
    let base64 = ''
    let unchanged = false
    let blank = false
    this.frameFp = fingerprintBitmap(rawBmp, LW, LH)
    if (this.frameFp.length > 0) {
      let mn = 255
      let mx = 0
      for (const v of this.frameFp) {
        if (v < mn) mn = v
        if (v > mx) mx = v
      }
      blank = mx - mn <= 2 && mx <= 2
    }
    drawCursorAndRulerOnBgra(rawBmp, LW, LH, this.state.cursor.x, this.state.cursor.y, this.state.hand.x, this.state.hand.y)
    base64 = nativeImage.createFromBitmap(rawBmp, { width: LW, height: LH }).toJPEG(82).toString('base64')

    if (this.frameFp && this.prevFp) {
      const d = compareFingerprints(this.prevFp, this.frameFp)
      unchanged = !d.changed
    }
    this.prevFp = this.frameFp

    this.observed = true
    this.state = {
      ...this.state,
      stats: countStat
        ? { ...this.state.stats, screenshots: this.state.stats.screenshots + 1 }
        : this.state.stats
    }
    this.broadcast()

    const shot: DesktopShot = {
      mediaType: 'image/jpeg',
      data: base64,
      width: LW,
      height: LH,
      cursorX: this.state.cursor.x,
      cursorY: this.state.cursor.y,
      handX: this.state.hand.x,
      handY: this.state.hand.y,
      activeTitle: this.state.activeWindowTitle,
      activeProc: this.state.activeWindowProcess,
      unchanged,
      blank
    }
    this.lastShot = shot
    return shot
  }

  private async capturedShot(countStat: boolean, capture: boolean): Promise<DesktopShot> {
    if (capture || !this.lastShot) return this.screenshot(countStat)
    return this.lastShot
  }

  private async shotAfterAction(capture: boolean): Promise<DesktopShot> {
    try {
      return await this.capturedShot(true, capture)
    } catch (e) {
      if (!capture && this.lastShot) return { ...this.lastShot, unchanged: true }
      throw e
    }
  }

  async inspectUiElements(maxItems = 35, region?: [number, number, number, number]): Promise<Win32UiElement[]> {
    try {
      const payload: Record<string, unknown> = { maxItems }
      if (region) {
        const a = this.toPhysical(region[0], region[1])
        const b = this.toPhysical(region[2], region[3])
        payload.regionX1 = a.physX
        payload.regionY1 = a.physY
        payload.regionX2 = b.physX
        payload.regionY2 = b.physY
      }
      const res = await uiWorker.call<{ elements?: Win32UiElement[]; activeTitle?: string }>('inspectUi', payload)
      this.uiInspectError = null
      if (res?.activeTitle) this.state.activeWindowTitle = String(res.activeTitle)
      const raw = Array.isArray(res?.elements) ? res.elements : []
      return raw.map((el) => {
        const c = this.toLogical(el.cx, el.cy)
        const tl = this.toLogical(el.x, el.y)
        const br = this.toLogical(el.x + el.width, el.y + el.height)
        return {
          ...el,
          cx: c.x,
          cy: c.y,
          x: tl.x,
          y: tl.y,
          width: Math.max(1, br.x - tl.x),
          height: Math.max(1, br.y - tl.y)
        }
      })
    } catch (e) {
      this.uiInspectError = (e as Error).message
      return []
    }
  }

  classifyElementPose(kind: string, lx: number, ly: number): RobotPoseName | undefined {
    const clickKinds = ['left_click', 'click', 'double_click', 'triple_click', 'right_click', 'middle_click']
    if (!clickKinds.includes(kind)) return undefined
    if (Date.now() - this.uiCacheAt > 4000) return undefined
    const inside = this.uiCacheEls.filter((e) => lx >= e.x && lx <= e.x + e.width && ly >= e.y && ly <= e.y + e.height)
    if (!inside.length) return undefined
    inside.sort((a, b) => a.width * a.height - b.width * b.height)
    const el = inside[0]
    const label = `${el.role ?? ''} ${el.name ?? ''}`.toLowerCase()
    if (/pen|pencil|brush|eraser|color|colour|palette|fill|قلم|فرشاة|ممحاة|لون|ألوان|الوان|رسم|تلوين/.test(label)) return 'pen'
    return undefined
  }

  async findUiTarget(query: string): Promise<{
    physX: number
    physY: number
    clampedX: number
    clampedY: number
    nx: number
    ny: number
    role: string
    name: string
    invoke?: boolean
    setValue?: boolean
    readOnly?: boolean
    enabled?: boolean
  } | null> {
    const q = String(query ?? '').trim()
    if (!q) return null
    const state = await this.physicalElementState(q)
    if ((state.matches ?? 0) > 1) throw new Error(`تطابق الاسم «${q}» مع أكثر من عنصر. يميّز inspect_ui العناصر بمراجع مستقلة. ${cuaErrorLine('AMBIGUOUS_ELEMENT', false)}`)
    const el = state.element
    if (!el || !state.found) return null
    if (el.enabled === false || el.offscreen) throw new Error(`العنصر «${q}» غير متاح. ${cuaErrorLine('ELEMENT_DISABLED', false)}`)
    const logPt = this.toLogical(el.cx, el.cy)
    return {
      physX: el.cx,
      physY: el.cy,
      clampedX: logPt.x,
      clampedY: logPt.y,
      nx: logPt.nx,
      ny: logPt.ny,
      role: el.role || 'Control',
      name: el.name || q,
      invoke: el.invoke,
      setValue: el.setValue,
      readOnly: el.readOnly,
      enabled: el.enabled
    }
  }

  private parseWorkerResult<T>(v: T | string): T {
    return (typeof v === 'string' ? JSON.parse(v) : v) as T
  }

  async windowContext(hwnd: number): Promise<Win32WindowContext | null> {
    try {
      const res = await win32Worker.call<{ context?: Win32WindowContext | string }>('windowContext', { hwnd })
      return res?.context ? this.parseWorkerResult<Win32WindowContext>(res.context) : null
    } catch {
      return null
    }
  }

  async classifyWindow(hwnd: number, kind: string): Promise<Win32Classify> {
    try {
      const res = await win32Worker.call<{ result?: Win32Classify | string }>('classifyWindow', { hwnd, kind })
      const parsed = res?.result ? this.parseWorkerResult<Win32Classify>(res.result) : null
      if (parsed && typeof parsed.host === 'string') return parsed
    } catch {}
    return { host: 'unknown', delivery: 'deliverable', className: '' }
  }

  private async settleFreshlyLaunchedTree(pid: number, hwnd: number): Promise<boolean> {
    const deadline = Date.now() + 3000
    let previous: number | null = null
    let stableStreak = 0
    let nullStreak = 0
    while (Date.now() < deadline) {
      await sleep(300)
      let current: number | null = null
      try {
        const res = await uiWorker.call<{ elements?: unknown[] }>('captureTree', { hwnd, maxItems: 50 }, 15000)
        current = Array.isArray(res?.elements) ? res.elements.length : null
      } catch {
        current = null
      }
      void pid
      if (current === null) {
        nullStreak += 1
        if (nullStreak >= 3) return false
        stableStreak = 0
        previous = null
        continue
      }
      nullStreak = 0
      stableStreak = current === previous ? stableStreak + 1 : 0
      previous = current
      if (stableStreak >= 2) return true
    }
    return previous !== null
  }

  async resolveWindowForAppRef(
    appRef: AppRef,
    launch = false
  ): Promise<{ hwnd: number; pid: number; title: string; fallback?: boolean } | { error: string; code: string }> {
    const wins = await this.listWindows().catch(() => [] as Win32WindowInfo[])
    const pick = (list: Win32WindowInfo[]) => list.find((w) => w.focused) ?? list[0]
    if (typeof appRef.window_id === 'number' && appRef.window_id > 0) {
      const byId = wins.find((w) => w.hwnd === appRef.window_id)
      if (byId) {
        if (typeof appRef.pid === 'number' && appRef.pid > 0 && byId.pid !== appRef.pid) {
          return {
            error: `app_ref identity mismatch: window ${appRef.window_id} belongs to pid ${byId.pid}, not requested pid ${appRef.pid}. Call list_apps and retry with pid, bundle_id, and window_id from the same live window. ${cuaErrorLine('ELEMENT_UNAVAILABLE', false)}`,
            code: 'ELEMENT_UNAVAILABLE'
          }
        }
        return { hwnd: byId.hwnd, pid: byId.pid, title: byId.title }
      }
      const anyPid = typeof appRef.pid === 'number' ? wins.filter((w) => w.pid === appRef.pid) : []
      const chosen = pick(anyPid)
      if (chosen) return { hwnd: chosen.hwnd, pid: chosen.pid, title: chosen.title, fallback: true }
    }
    if (typeof appRef.pid === 'number' && appRef.pid > 0) {
      const list = wins.filter((w) => w.pid === appRef.pid)
      const chosen = pick(list)
      if (chosen) return { hwnd: chosen.hwnd, pid: chosen.pid, title: chosen.title }
      if (!launch) {
        return {
          error: `target app is not running: no live window for pid ${appRef.pid}. Call list_apps and retry with a pid it reports. ${cuaErrorLine('APP_NOT_FOUND', false)}`,
          code: 'APP_NOT_FOUND'
        }
      }
    }
    if (appRef.bundle_id && appRef.bundle_id.trim()) {
      const wanted = appRef.bundle_id.replaceAll('/', '\\').split('\\').pop()?.replace(/\.exe$/i, '').toLowerCase() ?? ''
      const list = wins.filter((w) => w.process.toLowerCase() === wanted)
      const chosen = pick(list)
      if (chosen) return { hwnd: chosen.hwnd, pid: chosen.pid, title: chosen.title }
      if (!launch) {
        return {
          error: `target app is not running: no live window matched bundle_id ${JSON.stringify(appRef.bundle_id)}. Call list_apps and retry with the pid it reports. ${cuaErrorLine('APP_NOT_FOUND', false)}`,
          code: 'APP_NOT_FOUND'
        }
      }
    }
    const requestedName = appRef.name?.trim() ?? ''
    if (requestedName) {
      const list = wins.filter((w) => windowMatchesQuery(w.title, w.process, requestedName))
      const pids = [...new Set(list.map((w) => w.pid))]
      if (pids.length > 1 && !appRef.bundle_id) {
        return {
          error: `app_ref.name is ambiguous: ${JSON.stringify(requestedName)} matched ${pids.length} live applications ${JSON.stringify(list.map((w) => ({ pid: w.pid, name: w.process })))}. Call list_apps and retry with app_ref.pid. ${cuaErrorLine('AMBIGUOUS_APP', false)}`,
          code: 'AMBIGUOUS_APP'
        }
      }
      const chosen = pick(list)
      if (chosen) return { hwnd: chosen.hwnd, pid: chosen.pid, title: chosen.title }
      if (!launch) {
        return {
          error: `target app is not running: no live window matched name ${JSON.stringify(requestedName)}. An app name must match its Start-menu display name character-for-character (that is what Windows registers); a window title is not an app name. Call list_apps and retry with the pid it reports. ${cuaErrorLine('APP_NOT_FOUND', false)}`,
          code: 'APP_NOT_FOUND'
        }
      }
      const found = await findInstalledAppExact(requestedName)
      if (found.status === 'ambiguous') {
        return {
          error: `app_ref.name ${JSON.stringify(requestedName)} is ambiguous: it matched ${found.candidates.length} installed applications ${JSON.stringify(found.candidates.map((c) => ({ name: c.name, target_path: c.target_path })))}. Retry with the full Start-menu display name. ${cuaErrorLine('AMBIGUOUS_APP', false)}`,
          code: 'AMBIGUOUS_APP'
        }
      }
      if (found.status === 'found') {
        if (isUninstallerRecord(found.app)) {
          return {
            error: `capture_app refuses to launch ${JSON.stringify(found.app.name)}: it resolves to an uninstaller (${JSON.stringify(found.app.target_path)}). Name an application, not its uninstaller. ${cuaErrorLine('APP_NOT_FOUND', false)}`,
            code: 'APP_NOT_FOUND'
          }
        }
        const launched = await launchApplication(found.app.target_path)
        if (!launched.ok) {
          return {
            error: `capture_app: launching ${JSON.stringify(found.app.name)} failed: ${launched.message} ${cuaErrorLine('LAUNCH_FAILED', false)}`,
            code: 'LAUNCH_FAILED'
          }
        }
        let target: { hwnd: number; pid: number; title: string } | null = null
        for (let attempt = 0; attempt < 20 && target === null; attempt += 1) {
          const fresh = await this.listWindows().catch(() => [] as Win32WindowInfo[])
          const lowerPath = found.app.target_path.replaceAll('/', '\\').split('\\').pop()?.replace(/\.exe$/i, '').toLowerCase() ?? ''
          const matches = fresh.filter(
            (w) => w.process.toLowerCase() === lowerPath || windowMatchesQuery(w.title, w.process, requestedName)
          )
          const chosen = pick(matches)
          if (chosen) target = { hwnd: chosen.hwnd, pid: chosen.pid, title: chosen.title }
          if (target === null) await sleep(500)
        }
        if (target === null) {
          return {
            error: `capture_app: launch succeeded for ${JSON.stringify(found.app.name)}, but no visible window appeared within 10 seconds — the app is probably still starting. Bind the app again after a short wait with the same name. ${cuaErrorLine('ELEMENT_UNAVAILABLE', false)}`,
            code: 'ELEMENT_UNAVAILABLE'
          }
        }
        await this.settleFreshlyLaunchedTree(target.pid, target.hwnd)
        return target
      }
      return {
        error: `target app is not running: no live window matched name ${JSON.stringify(requestedName)}, and no installed application matched that name exactly. An app name must match its Start-menu display name character-for-character; a window title is not an app name. Call list_apps and retry with the pid it reports. ${cuaErrorLine('APP_NOT_FOUND', false)}`,
        code: 'APP_NOT_FOUND'
      }
    }
    return {
      error: `app_ref did not resolve to a live window. Call list_apps and retry with name, pid, or window_id it reports. ${cuaErrorLine('APP_NOT_FOUND', false)}`,
      code: 'APP_NOT_FOUND'
    }
  }

  private async foregroundBlocksStep(next: ComputerStepInput, title: string): Promise<Win32WindowInfo | null> {
    const kind = String(next.action || '').trim().toLowerCase()
    if (!['left_click', 'right_click', 'middle_click', 'double_click', 'triple_click', 'left_click_drag', 'drag', 'left_mouse_down'].includes(kind)) return null
    const point =
      Array.isArray(next.coordinate) && next.coordinate.length >= 2
        ? next.coordinate
        : next.x != null && next.y != null
          ? [next.x, next.y]
          : Array.isArray(next.start_coordinate) && next.start_coordinate.length >= 2
            ? next.start_coordinate
            : Array.isArray(next.path) && next.path.length > 0
              ? next.path[0]
              : null
    if (!point || !Number.isFinite(Number(point[0])) || !Number.isFinite(Number(point[1]))) return null
    const wins = await this.listWindows().catch(() => [] as Win32WindowInfo[])
    const fg = wins.find((w) => w.title === title && !w.minimized) ?? this.foregroundHwndFromWindows(wins)
    if (!fg) return null
    const phys = this.toPhysical(Number(point[0]), Number(point[1]))
    const inside = phys.physX >= fg.x && phys.physX <= fg.x + fg.width && phys.physY >= fg.y && phys.physY <= fg.y + fg.height
    return inside ? null : fg
  }

  private foregroundHwndFromWindows(wins: Win32WindowInfo[]): Win32WindowInfo | undefined {
    return wins.find((w) => w.focused) ?? wins[0]
  }

  async captureObservation(
    hwnd: number,
    pid: number,
    windowTitle: string,
    maxItems: number,
    timeoutMs = 12000
  ): Promise<{ obs: Observation; snapshot: AxSnapshotLike }> {
    const res = await uiWorker.call<{ elements?: Win32UiElement[]; activeTitle?: string }>(
      'captureTree',
      { hwnd, maxItems, timeoutMs },
      timeoutMs + 3000
    )
    const raw = Array.isArray(res?.elements) ? res.elements : []
    interface FlexNode extends AxNode {
      physCx: number
      physCy: number
      nameRaw: string
      roleRaw: string
    }
    const roots: FlexNode[] = []
    const stack: FlexNode[] = []
    for (const el of raw) {
      const tl = this.toLogical(el.x, el.y)
      const br = this.toLogical(el.x + el.width, el.y + el.height)
      const node: FlexNode = {
        role: el.role || 'Control',
        title: el.name || '',
        value: typeof el.value === 'string' ? el.value : null,
        bounds: [tl.x, tl.y, Math.max(1, br.x - tl.x), Math.max(1, br.y - tl.y)],
        enabled: el.enabled !== false,
        focused: el.focused === true,
        editable: el.editable === true,
        actions: Array.isArray(el.actions) ? el.actions : [],
        hasMenu: el.hasMenu === true,
        children: [],
        ownerPid: pid,
        physCx: el.cx,
        physCy: el.cy,
        nameRaw: el.name || '',
        roleRaw: el.role || 'Control'
      }
      const depth = typeof el.depth === 'number' ? el.depth : 0
      while (stack.length > depth) stack.pop()
      if (stack.length === 0) roots.push(node)
      else (stack[stack.length - 1].children as FlexNode[]).push(node)
      stack.push(node)
    }
    const normalized = normalizeAxTree(roots) as FlexNode[]
    const { elements: flat } = flattenAxTreeWithDepth(normalized)
    const physByNode = new Map<AxNode, { physCx: number; physCy: number; nameRaw: string; roleRaw: string }>()
    const collectStack: FlexNode[] = [...normalized]
    while (collectStack.length > 0) {
      const el = collectStack.pop() as FlexNode
      physByNode.set(el, { physCx: el.physCx, physCy: el.physCy, nameRaw: el.nameRaw, roleRaw: el.roleRaw })
      if (el.children) collectStack.push(...(el.children as FlexNode[]))
    }
    const ctx = await this.windowContext(hwnd)
    const boundsPhys: [number, number, number, number] = ctx
      ? [ctx.x, ctx.y, ctx.width, ctx.height]
      : [0, 0, 0, 0]
    const elements: ObservationElement[] = flat.map((el, index) => {
      const phys = physByNode.get(el) ?? { physCx: 0, physCy: 0, nameRaw: el.title ?? '', roleRaw: el.role }
      const acts = el.actions ?? []
      return {
        index,
        kind: uiaControlTypeToKind(phys.roleRaw),
        role: phys.roleRaw,
        title: el.title ?? '',
        value: el.value ?? null,
        lx: Math.round(el.bounds[0] + el.bounds[2] / 2),
        ly: Math.round(el.bounds[1] + el.bounds[3] / 2),
        physCx: phys.physCx,
        physCy: phys.physCy,
        width: el.bounds[2],
        height: el.bounds[3],
        enabled: el.enabled ?? true,
        focused: el.focused === true,
        editable: el.editable === true,
        hasMenu: el.hasMenu === true,
        actions: acts,
        invoke: acts.includes('AXPress'),
        setValue: acts.includes('AXSelectText') || el.editable === true
      }
    })
    const snapshot: AxSnapshotLike = {
      window: { title: windowTitle, window_id: hwnd, bounds: boundsPhys },
      elements: flat
    }
    const key = `${pid}:${hwnd}`
    const obs: Observation = {
      key,
      pid,
      hwnd,
      windowTitle,
      windowBoundsPhys: boundsPhys,
      stateId: '',
      elements,
      snapshot,
      at: Date.now()
    }
    return { obs, snapshot }
  }

  private storeObservation(obs: Observation): void {
    this.observations.set(obs.key, obs)
    this.latestObservationKey = obs.key
  }

  private formatObservationText(
    obs: Observation,
    mode: 'full' | 'delta' | 'no_change',
    diff: ReturnType<typeof diffAxSnapshots> | null,
    baseStateId: string | null
  ): string {
    const header =
      `state_id=${obs.stateId} snapshot_mode=${mode}` +
      (baseStateId ? ` base_state_id=${baseStateId}` : '') +
      ` window_id=${obs.hwnd} pid=${obs.pid} elements=${obs.elements.length}`
    if (mode === 'no_change') {
      return `${header}\n(no change since the previous observation of this window; element indices remain valid)`
    }
    if (mode === 'delta' && diff) {
      const lines: string[] = [
        header,
        `Δ +${diff.added_count} added, −${diff.removed_count} removed, ~${diff.updated_count} updated${diff.focus_changed ? `, focus → «${diff.focused_title ?? ''}»` : ''}`
      ]
      for (const a of diff.added) lines.push(`  + [${a.index}] ${a.role} «${a.title ?? ''}»`)
      for (const u of diff.updated) lines.push(`  ~ [${u.index}] ${u.role} «${u.title ?? ''}» ${JSON.stringify(u.changes)}`)
      for (const r of diff.removed) lines.push(`  − ${r.role} «${r.title ?? ''}»`)
      return lines.join('\n')
    }
    const lines: string[] = [header]
    const renderAll = obs.elements
    const limit = 400
    const shown = renderAll.slice(0, limit)
    for (const el of shown) {
      const caps: string[] = []
      if (!el.enabled) caps.push('disabled')
      if (el.focused) caps.push('focused')
      if (el.editable) caps.push('editable')
      if (el.invoke) caps.push('invoke')
      if (el.setValue) caps.push('setValue')
      if (el.actions.length) caps.push(`actions=[${el.actions.join(',')}]`)
      const val = el.value ? ` value=${JSON.stringify(el.value.slice(0, 120))}` : ''
      const kindTag = el.kind ? ` kind=${el.kind}` : ''
      lines.push(
        `  [${el.index}]${el.ref ? ` [${el.ref}]` : ''} ${el.role}${kindTag} «${el.title || 'بلا عنوان'}» ← phys:[${el.physCx},${el.physCy}] logical:[${el.lx},${el.ly}] (${el.width}×${el.height})${val}${caps.length ? ` [${caps.join(', ')}]` : ''}`
      )
    }
    if (renderAll.length > limit) {
      lines.push(`  … showing ${limit} of ${renderAll.length} elements; indices are sparse — act on an index above or re-inspect with a narrower window.`)
    }
    return lines.join('\n')
  }

  private async observeWindow(
    hwnd: number,
    pid: number,
    windowTitle: string,
    maxItems: number,
    disableDiffing: boolean,
    timeoutMs?: number
  ): Promise<{ obs: Observation; text: string }> {
    const { obs } = await this.captureObservation(hwnd, pid, windowTitle, maxItems, timeoutMs)
    const cached = this.snapshotCache.get(pid, obs.snapshot.window)
    const diff = cached ? diffAxSnapshots(cached.snapshot, obs.snapshot) : null
    let mode: 'full' | 'delta' | 'no_change' = 'full'
    if (!disableDiffing) {
      mode = decideSnapshotMode(diff, {
        previousWindowTitle: cached?.snapshot.window?.title ?? null,
        newWindowTitle: obs.snapshot.window?.title ?? null,
        previousWindowId: cached?.snapshot.window?.window_id ?? null,
        newWindowId: obs.snapshot.window?.window_id ?? null,
        previousWindowBounds: cached?.snapshot.window?.bounds ?? null,
        newWindowBounds: obs.snapshot.window?.bounds ?? null,
        totalElements: obs.elements.length
      })
    }
    const stateId = `s-${++this.snapshotCounter}`
    obs.stateId = stateId
    this.snapshotCache.set(pid, obs.snapshot, stateId)
    this.storeObservation(obs)
    const text = this.formatObservationText(obs, mode, mode === 'full' ? null : diff, cached?.stateId ?? null)
    return { obs, text }
  }

  private resolveObservationElement(
    obs: Observation,
    selector: { element_index?: number; element_ref?: string; target?: string }
  ): ObservationElement | null {
    if (typeof selector.element_index === 'number') {
      return obs.elements.find((e) => e.index === selector.element_index) ?? null
    }
    if (selector.element_ref) {
      return obs.elements.find((e) => e.ref === selector.element_ref) ?? null
    }
    if (selector.target) {
      const q = selector.target.trim().toLowerCase()
      let best: ObservationElement | null = null
      let bestScore = 0
      for (const el of obs.elements) {
        const nl = el.title.toLowerCase()
        let score = 0
        if (nl === q) score = 100
        else if (nl.startsWith(q)) score = 85
        else if (nl.includes(q)) score = 70
        else if (q.includes(nl) && nl.length >= 3) score = 55
        if (score === 0) continue
        if (!['Text'].includes(el.role)) score += 5
        if (score > bestScore) {
          bestScore = score
          best = el
        }
      }
      return best
    }
    return null
  }

  async resolveElementForInput(input: ComputerStepInput): Promise<ResolvedElement | { error: string; code: string }> {
    if (input.element_ref) {
      const resolvedRef = await this.resolveRef(String(input.element_ref))
      if ('error' in resolvedRef) return { error: resolvedRef.error + ' ' + cuaErrorLine('STALE_STATE', false), code: 'STALE_STATE' }
      const snap = resolvedRef.snap
      const phys = snap.physCx != null && snap.physCy != null ? { physX: snap.physCx, physY: snap.physCy } : this.toPhysical(snap.cx, snap.cy)
      const log = this.toLogical(phys.physX, phys.physY)
      return {
        hwnd: snap.hwnd ?? 0,
        pid: snap.pid ?? 0,
        role: snap.role,
        name: snap.name,
        kind: uiaControlTypeToKind(snap.role),
        value: snap.value ?? null,
        physCx: phys.physX,
        physCy: phys.physY,
        logCx: log.x,
        logCy: log.y,
        ref: String(input.element_ref),
        index: snap.index,
        actions: snap.actions ?? [],
        hasMenu: snap.hasMenu === true
      }
    }
    if (typeof input.element_index === 'number') {
      let obs: Observation | undefined
      if (input.app_ref || typeof input.window_id === 'number') {
        const resolved = await this.resolveWindowForAppRef(input.app_ref ?? { window_id: input.window_id }, false)
        if ('error' in resolved) return resolved
        obs = this.observations.get(`${resolved.pid}:${resolved.hwnd}`)
      } else if (this.latestObservationKey) {
        obs = this.observations.get(this.latestObservationKey)
      }
      if (!obs) {
        return {
          error: `element index ${input.element_index} needs a fresh accessibility state before it can be resolved. Call inspect_ui or get_app_state on the bound app first, then act in the same turn. ${cuaErrorLine('STALE_STATE', false)}`,
          code: 'STALE_STATE'
        }
      }
      const el = obs.elements.find((e) => e.index === input.element_index)
      if (!el) {
        return {
          error: `element index ${input.element_index} is not in the latest observation of window ${obs.hwnd} (state_id=${obs.stateId}). Re-observe with inspect_ui. ${cuaErrorLine('ELEMENT_UNAVAILABLE', false)}`,
          code: 'ELEMENT_UNAVAILABLE'
        }
      }
      return {
        hwnd: obs.hwnd,
        pid: obs.pid,
        role: el.role,
        name: el.title,
        kind: el.kind,
        value: el.value,
        physCx: el.physCx,
        physCy: el.physCy,
        logCx: el.lx,
        logCy: el.ly,
        index: el.index,
        ref: el.ref,
        actions: el.actions,
        hasMenu: el.hasMenu,
        focused: el.focused,
        editable: el.editable,
        enabled: el.enabled,
        invoke: el.invoke,
        setValue: el.setValue
      }
    }
    if (input.target && String(input.target).trim()) {
      if (input.app_ref || typeof input.window_id === 'number') {
        const resolved = await this.resolveWindowForAppRef(input.app_ref ?? { window_id: input.window_id }, false)
        if ('error' in resolved) return resolved
        let obs = this.observations.get(`${resolved.pid}:${resolved.hwnd}`)
        if (!obs) {
          const observed = await this.observeWindow(resolved.hwnd, resolved.pid, resolved.title, 600, true)
          obs = observed.obs
        }
        const el = this.resolveObservationElement(obs, { target: String(input.target) })
        if (!el) {
          return {
            error: `لم يُعثر على عنصر واجهة باسم «${String(input.target).trim()}» في النافذة «${resolved.title}». نفّذ inspect_ui لرؤية العناصر الحالية. ${cuaErrorLine('ELEMENT_UNAVAILABLE', false)}`,
            code: 'ELEMENT_UNAVAILABLE'
          }
        }
        return {
          hwnd: obs.hwnd,
          pid: obs.pid,
          role: el.role,
          name: el.title,
          kind: el.kind,
          value: el.value,
          physCx: el.physCx,
          physCy: el.physCy,
          logCx: el.lx,
          logCy: el.ly,
          index: el.index,
          ref: el.ref,
          actions: el.actions,
          hasMenu: el.hasMenu,
          focused: el.focused,
          editable: el.editable,
          enabled: el.enabled,
          invoke: el.invoke,
          setValue: el.setValue
        }
      }
      const found = await this.findUiTarget(String(input.target))
      if (!found) {
        return {
          error: `لم يُعثر على عنصر واجهة باسم «${String(input.target).trim()}» في النافذة النشطة. نفّذ inspect_ui لرؤية العناصر الحالية. ${cuaErrorLine('ELEMENT_UNAVAILABLE', false)}`,
          code: 'ELEMENT_UNAVAILABLE'
        }
      }
      const wins = await this.listWindows().catch(() => [] as Win32WindowInfo[])
      const fgWin = this.foregroundHwndFromWindows(wins)
      return {
        hwnd: fgWin?.hwnd ?? 0,
        pid: fgWin?.pid ?? 0,
        role: found.role,
        name: found.name,
        kind: uiaControlTypeToKind(found.role),
        value: null,
        physCx: found.physX,
        physCy: found.physY,
        logCx: found.clampedX,
        logCy: found.clampedY,
        actions: [],
        hasMenu: false,
        enabled: found.enabled,
        invoke: found.invoke,
        setValue: found.setValue,
        readOnly: found.readOnly
      }
    }
    return {
      error: `element resolution needs element_index, element_ref, or target. ${cuaErrorLine('ELEMENT_UNAVAILABLE', false)}`,
      code: 'ELEMENT_UNAVAILABLE'
    }
  }

  private frameKey(pid: number, hwnd: number): string {
    return `${pid}:${hwnd}`
  }

  registerFrame(frame: Omit<FrameRecord, 'frameId'>): FrameRecord {
    const frameId = `f-${++this.frameCounter}`
    const record: FrameRecord = { ...frame, frameId }
    while (this.frames.size >= 32) {
      const oldest = this.frames.keys().next()
      if (oldest.done) break
      const evicted = this.frames.get(oldest.value)
      this.frames.delete(oldest.value)
      if (evicted && this.latestFrameByWindow.get(this.frameKey(evicted.pid, evicted.hwnd)) === oldest.value) {
        this.latestFrameByWindow.delete(this.frameKey(evicted.pid, evicted.hwnd))
      }
    }
    this.frames.set(frameId, record)
    this.latestFrameByWindow.set(this.frameKey(frame.pid, frame.hwnd), frameId)
    return record
  }

  frameForInput(input: ComputerStepInput, pidHwnd?: { pid: number; hwnd: number } | null): FrameRecord | null {
    if (input.frame_id) return this.frames.get(String(input.frame_id)) ?? null
    if (pidHwnd) {
      const id = this.latestFrameByWindow.get(this.frameKey(pidHwnd.pid, pidHwnd.hwnd))
      if (id) return this.frames.get(id) ?? null
    }
    return null
  }

  mapFramePoint(frame: FrameRecord, x: number, y: number): { physX: number; physY: number } {
    const physX = frame.originPhysX + ((Number(x) + 0.5) / Math.max(1, frame.rasterW)) * frame.sizePhysW
    const physY = frame.originPhysY + ((Number(y) + 0.5) / Math.max(1, frame.rasterH)) * frame.sizePhysH
    return {
      physX: Math.max(this.originPhysX, Math.min(this.originPhysX + this.state.screenWidth - 1, Math.round(physX))),
      physY: Math.max(this.originPhysY, Math.min(this.originPhysY + this.state.screenHeight - 1, Math.round(physY)))
    }
  }

  async validateFrame(frame: FrameRecord): Promise<{ ok: true } | { ok: false; error: string }> {
    const ctx = await this.windowContext(frame.hwnd)
    if (!ctx) {
      return {
        ok: false,
        error: `frame ${frame.frameId} is stale: its window no longer exists. Take a new screenshot and resubmit coordinates chosen from the new raster; frame binding is internal. ${cuaErrorLine('STALE_STATE', false)}`
      }
    }
    const [bx, by, bw, bh] = frame.boundsPhys
    if (ctx.pid !== frame.pid || Math.abs(ctx.x - bx) > 1 || Math.abs(ctx.y - by) > 1 || Math.abs(ctx.width - bw) > 1 || Math.abs(ctx.height - bh) > 1) {
      return {
        ok: false,
        error: `frame ${frame.frameId} is stale: window geometry or owner changed since capture. Take a new screenshot and resubmit coordinates chosen from the new raster; frame binding is internal. ${cuaErrorLine('STALE_STATE', false)}`
      }
    }
    return { ok: true }
  }

  async foregroundKeyed<T>(
    hwnd: number,
    method: string,
    dispatch: () => Promise<T>
  ): Promise<T> {
    let activated = false
    let previous = 0
    try {
      const res = await win32Worker.call<{ result?: string | { focused?: boolean; previousHwnd?: number } }>('activateWindowHwnd', { hwnd })
      const parsed = res?.result ? this.parseWorkerResult<{ focused?: boolean; previousHwnd?: number }>(res.result) : null
      previous = typeof parsed?.previousHwnd === 'number' ? parsed.previousHwnd : 0
      activated = parsed?.focused === true
      if (!activated) {
        const ctx = await this.windowContext(hwnd)
        activated = ctx?.focused === true
      }
      if (!activated) {
        throw new Error(
          `${method}: target window ${hwnd} could not be brought to the foreground, so nothing was sent. action_sent=false. ${cuaErrorLine('PERMISSION_DENIED', false)}`
        )
      }
      const result = await dispatch()
      await sleep(50)
      return result
    } finally {
      if (activated && previous && previous !== hwnd) {
        await win32Worker.call('restoreForeground', { hwnd: previous }).catch(() => {})
      }
    }
  }

  private async appendReturnState(base: string, input: ComputerStepInput): Promise<string> {
    const mode = normalizeReturnState(input.return_state)
    if (mode === 'none') return base
    try {
      let hwnd = 0
      let pid = 0
      let title = this.state.activeWindowTitle
      if (input.app_ref || typeof input.window_id === 'number') {
        const resolved = await this.resolveWindowForAppRef(input.app_ref ?? { window_id: input.window_id }, false)
        if ('error' in resolved) return `${base}\n(return_state unavailable: ${resolved.error})`
        hwnd = resolved.hwnd
        pid = resolved.pid
        title = resolved.title
      } else if (this.latestObservationKey) {
        const obs = this.observations.get(this.latestObservationKey)
        if (obs) {
          hwnd = obs.hwnd
          pid = obs.pid
          title = obs.windowTitle
        }
      }
      if (!hwnd) {
        const wins = await this.listWindows().catch(() => [] as Win32WindowInfo[])
        const fg = this.foregroundHwndFromWindows(wins)
        if (!fg) return `${base}\n(return_state unavailable: no live window)`
        hwnd = fg.hwnd
        pid = fg.pid
        title = fg.title
      }
      const observed = await this.observeWindow(hwnd, pid, title, 600, mode === 'full')
      return `${base}\n--- return_state (${mode}, state_id=${observed.obs.stateId}) ---\n${observed.text}`
    } catch (e) {
      return `${base}\n(return_state unavailable: ${(e as Error).message})`
    }
  }

  private async physicalElementState(query: string, expected?: { physX: number; physY: number }, budgetMs?: number): Promise<Win32ElementState> {
    const res = await uiWorker.call<{ state?: Win32ElementState | string }>(
      'elementState',
      {
        query,
        expectedX: expected?.physX ?? -1,
        expectedY: expected?.physY ?? -1,
        ...(budgetMs !== undefined ? { timeoutMs: Math.max(0, Math.round(budgetMs)) } : {})
      },
      budgetMs === undefined ? 8000 : Math.max(4000, Math.min(8000, Math.round(budgetMs) + 1000))
    )
    const st = typeof res?.state === 'string' ? (JSON.parse(res.state) as Win32ElementState) : res?.state
    if (typeof st?.found !== 'boolean') throw new Error(`UIA ${st?.status ?? 'invalid response'} ${cuaErrorLine('UIA_TIMEOUT', false)}`)
    return st
  }

  async elementState(query: string, expected?: { physX: number; physY: number }, budgetMs?: number): Promise<Win32ElementState> {
    const st = await this.physicalElementState(query, expected, budgetMs)
    if (st.element && typeof st.element.cx === 'number') {
      const c = this.toLogical(st.element.cx, st.element.cy)
      const tl = this.toLogical(st.element.x ?? st.element.cx, st.element.y ?? st.element.cy)
      const br = this.toLogical((st.element.x ?? 0) + (st.element.width ?? 0), (st.element.y ?? 0) + (st.element.height ?? 0))
      st.element = {
        ...st.element,
        cx: c.x,
        cy: c.y,
        x: tl.x,
        y: tl.y,
        width: Math.max(1, br.x - tl.x),
        height: Math.max(1, br.y - tl.y)
      }
    }
    return st
  }

  private async invokeUiElement(query: string, expected?: { physX: number; physY: number }): Promise<Win32DirectResult> {
    const res = await uiWorker.call<{ result?: Win32DirectResult | string }>(
      'invokeTarget',
      { query, expectedX: expected?.physX ?? -1, expectedY: expected?.physY ?? -1 },
      15000
    )
    return typeof res?.result === 'string' ? (JSON.parse(res.result) as Win32DirectResult) : (res.result as Win32DirectResult)
  }

  private async setUiValue(query: string, text: string, expected?: { physX: number; physY: number }): Promise<Win32DirectResult> {
    const res = await uiWorker.call<{ result?: Win32DirectResult | string }>(
      'setValueTarget',
      { query, text, expectedX: expected?.physX ?? -1, expectedY: expected?.physY ?? -1 },
      15000
    )
    return typeof res?.result === 'string' ? (JSON.parse(res.result) as Win32DirectResult) : (res.result as Win32DirectResult)
  }

  private async resolveRef(refRaw: string): Promise<{ snap: UiRefSnapshot } | { error: string }> {
    const ref = String(refRaw ?? '').trim()
    const snap = this.uiRefs.get(ref)
    if (!snap) return { error: `المرجع «${ref}» غير معروف أو انتهى بفحص عناصر أحدث — نفّذ inspect_ui من جديد للحصول على مرجع حالي ثم أعد المحاولة.` }
    if (snap.epoch !== this.uiScanEpoch)
      return { error: `المرجع «${ref}» قديم: أُخذ قبل تبدّل النافذة أو فحصٍ أحدث. لم يُنفَّذ شيء على أي عنصر بديل. نفّذ inspect_ui من جديد ثم أعد المحاولة.` }
    if (Date.now() - snap.at > 120000)
      return { error: `المرجع «${ref}» تجاوز عمره دقيقتين. لم يُنفَّذ شيء. نفّذ inspect_ui من جديد.` }
    const active = await this.foregroundTitle()
    if (!active || !snap.windowTitle)
      return { error: `تعذّر التحقق من النافذة النشطة لمطابقة المرجع «${ref}». لم يُنفَّذ شيء. نفّذ inspect_ui من جديد.` }
    if (active !== snap.windowTitle)
      return { error: `المرجع «${ref}» يخص نافذة «${snap.windowTitle}» بينما النافذة النشطة الآن «${active}». لم يُنفَّذ شيء على العنصر البديل. ركّز النافذة الأصلية أو نفّذ inspect_ui من جديد.` }
    if (snap.hwnd && snap.hwnd > 0 && snap.pid && snap.pid > 0) {
      const ctx = await this.windowContext(snap.hwnd)
      if (!ctx?.focused || ctx.pid !== snap.pid)
        return { error: `المرجع «${ref}» أصبح قديماً: النافذة الأصلية (pid ${snap.pid}) لم تعد موجودة بنفس الهوية. لم يُنفَّذ شيء. نفّذ inspect_ui من جديد.` }
    }
    return { snap }
  }

  private async dialogNotice(): Promise<string> {
    try {
      const res = await win32Worker.call<any>('ensureNoDialog')
      const r = typeof res?.result === 'string' ? JSON.parse(res.result) : res?.result
      return r?.dialog ? ` [⚠ حوار نظام مفتوح في «${String(r.window ?? '')}» — لم يُغلق تلقائياً؛ اقرأ اللقطة وتصرّف فيه]` : ''
    } catch {
      return ''
    }
  }

  private releasePromise: Promise<void> | null = null

  private releaseHeldButtons(): Promise<void> {
    if (this.releasePromise) return this.releasePromise
    if (!this.leftButtonDown) return Promise.resolve()
    const parked = this.parkedUserPhys
    this.parkedUserPhys = null
    this.releasePromise = (async () => {
      let upRes: { interfered?: boolean; restored?: boolean } | null = null
      try {
        upRes = await win32Worker.call<{ interfered?: boolean; restored?: boolean }>('mouseButton', { button: 'left', down: false, x: -1, y: -1 })
      } catch (e) {
        log.warn('تعذّر إفلات زر الماوس الأيسر', String(e))
      } finally {
        this.leftButtonDown = false
        this.releasePromise = null
      }
      if (parked && upRes?.interfered !== true && upRes?.restored !== true) {
        try {
          await win32Worker.call('restoreCursor', { x: parked.x, y: parked.y })
        } catch (e) {
          log.warn('تعذّرت إعادة مؤشر المستخدم بعد إفلات الزر', String(e))
        }
      }
    })()
    return this.releasePromise
  }

  private async currentSystemPhys(): Promise<{ x: number; y: number } | null> {
    try {
      const c = await win32Worker.call<any>('cursor')
      if (typeof c?.x === 'number' && typeof c?.y === 'number') return { x: c.x, y: c.y }
    } catch {}
    return null
  }

  private async workerType(text: string, clear: boolean): Promise<void> {
    const verdict = validateSyntheticText(text, 'type')
    if (!verdict.ok && !verdict.error?.includes('exceeds')) {
      throw new Error(verdict.error ?? 'invalid synthetic text')
    }
    if (text.length > 16384) {
      throw new Error('النص طويل جداً على الكتابة المباشرة (الحد 16384 حرفاً) — استخدم paste أو clipboard_write مع Ctrl+V للنصوص الضخمة حتى لا يحتل عامل الإدخال دقائق كاملة بلا مراقبة.')
    }
    await win32Worker.call('type', { text, delayMs: 0, clear }, Math.max(12000, text.length * 25 + 6000))
  }

  private async focusSignature(hwnd: number, role: string, name: string, cx: number, cy: number): Promise<void> {
    const res = await uiWorker.call<{ result?: string | { focused: boolean } }>('focusBySignature', { hwnd, role, name, cx, cy }, 8000)
    if (!res.result || !this.parseWorkerResult<{ focused: boolean }>(res.result).focused) {
      throw new Error('Could not confirm input focus. ' + cuaErrorLine('ELEMENT_UNAVAILABLE', false))
    }
  }

  async focusUiTarget(query: string): Promise<boolean> {
    try {
      const res = await uiWorker.call<any>('focusTarget', { query })
      const el = res?.element
      return !!el && el.focused !== false
    } catch {
      return false
    }
  }

  private async captureZoomFrame(): Promise<Electron.NativeImage> {
    const cur = await win32Worker.call<any>('cursor').catch(() => null)
    if (cur?.screenW && cur?.screenH) {
      this.applyScreenSize(cur.screenW, cur.screenH)
      this.syncOriginPhys()
    }
    if (cur && typeof cur.x === 'number' && typeof cur.y === 'number') {
      this.state.cursor = this.toLogical(cur.x, cur.y)
      this.state.activeWindowTitle = String(cur.activeTitle ?? this.state.activeWindowTitle)
      this.state.activeWindowProcess = String(cur.activeProc ?? this.state.activeWindowProcess)
    }
    const { w, h } = this.screenSize()
    return nativeImage.createFromBitmap(await this.captureBgra(w, h), { width: w, height: h })
  }

  private async zoomShot(region?: number[], sharedFrame?: Electron.NativeImage): Promise<{ image: DesktopShot; note: string }> {
    if (!Array.isArray(region) || region.length < 4 || region.slice(0, 4).some((v) => isNaN(Number(v)))) {
      throw new Error('zoom يتطلب region: [x1, y1, x2, y2] بإحداثيات اللقطة (الزاوية العليا اليسرى ثم السفلى اليمنى).')
    }
    const full = sharedFrame ?? await this.captureZoomFrame()
    const { width, height } = full.getSize()
    const plan = planZoom(region, this.logical, { w: width, h: height })
    this.lastZoom = plan
    const crop = plan.crop
    const cropped = full.crop(crop)
    const bitmap = cropped.toBitmap()
    const signature = sharedFrame ? null : createHash('sha256')
      .update(JSON.stringify([plan, this.state.activeWindowTitle, this.state.activeWindowProcess]))
      .update(bitmap)
      .digest('hex')
    const unchanged = signature !== null && signature === this.lastZoomSignature
    this.lastZoomSignature = signature
    this.lastShot = null
    this.prevFp = null
    this.observed = true

    const [x1, y1, x2, y2] = plan.region
    const cxMid = Math.round((x1 + x2) / 2)
    const cyMid = Math.round((y1 + y2) / 2)

    const cachedUi = Date.now() - this.uiCacheAt < 4000 ? this.uiCacheEls : []
    const inRegion = cachedUi.filter((u) => u.cx >= x1 - 15 && u.cx <= x2 + 15 && u.cy >= y1 - 15 && u.cy <= y2 + 15)
    const uiLines = inRegion.length
      ? '\n🎯 عناصر قابلة للنقر مباشرة داخل هذه المنطقة (من آخر مسح UIA، استعمل إحداثيات الشاشة الكاملة هذه مباشرة):\n' +
        inRegion.slice(0, 12).map((u) => `  • [${u.role}] «${u.name || 'عنصر'}» ← انقر مباشرة عند coordinate: [${u.cx}, ${u.cy}]`).join('\n')
      : ''

    let colorLines = ''
    try {
      const cols = 16
      const rows = Math.max(6, Math.min(16, Math.round((16 * crop.height) / Math.max(1, crop.width))))
      const codes = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
      const legend = new Map<string, { n: number; r: number; g: number; b: number; cx: number; cy: number }>()
      const gridRows: string[] = []
      const sampleAt = (px: number, py: number) => {
        let r = 0
        let g = 0
        let b = 0
        let cnt = 0
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const sx = Math.max(0, Math.min(crop.width - 1, Math.round(px + dx) - crop.x))
            const sy = Math.max(0, Math.min(crop.height - 1, Math.round(py + dy) - crop.y))
            const off = (sy * crop.width + sx) * 4
            b += bitmap[off] ?? 0
            g += bitmap[off + 1] ?? 0
            r += bitmap[off + 2] ?? 0
            cnt++
          }
        }
        if (!cnt) return { r: 0, g: 0, b: 0 }
        return { r: Math.round(r / cnt), g: Math.round(g / cnt), b: Math.round(b / cnt) }
      }
      for (let row = 0; row < rows; row++) {
        let line = ''
        for (let col = 0; col < cols; col++) {
          const px = crop.x + ((col + 0.5) * crop.width) / cols
          const py = crop.y + ((row + 0.5) * crop.height) / rows
          const c = sampleAt(px, py)
          const key = `${c.r >> 5},${c.g >> 5},${c.b >> 5}`
          let ent = legend.get(key)
          if (!ent) {
            ent = { n: 0, r: 0, g: 0, b: 0, cx: 0, cy: 0 }
            legend.set(key, ent)
          }
          const lg = toLogicalPoint(px, py, this.logical, this.screenSize())
          ent.n++
          ent.r += c.r
          ent.g += c.g
          ent.b += c.b
          ent.cx += lg.x
          ent.cy += lg.y
          const idx = [...legend.keys()].indexOf(key)
          line += idx >= 0 && idx < codes.length ? codes[idx] : '?'
        }
        gridRows.push(line)
      }
      const entries = [...legend.entries()].slice(0, codes.length)
      const hex = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0').toUpperCase()
      const legendLines = entries
        .map(([, e], i) => {
          const avgR = e.r / e.n
          const avgG = e.g / e.n
          const avgB = e.b / e.n
          return `  • ${codes[i]} ← #${hex(avgR)}${hex(avgG)}${hex(avgB)} ← مركز لون هذه الخلية [${Math.round(e.cx / e.n)}, ${Math.round(e.cy / e.n)}]`
        })
        .join('\n')
      colorLines =
        `\n🎨 خريطة ألوان المنطقة (${cols}×${rows} خلية، كل رمز = لون متقارب) — لاختيار لون من لوحة ألوان انقر مركز لون خلاياه من الأسطورة مباشرة بدل تقدير النسب:\n` +
        gridRows.join('\n') +
        `\nأسطورة الألوان (رمز ← اللون ← إحداثيات مركزها بالشاشة الكاملة):\n${legendLines}`
    } catch {
      colorLines = ''
    }

    const note =
      `🔍 تكبير المنطقة [${x1}, ${y1}, ${x2}, ${y2}] (مركزها في الشاشة الكاملة: [${cxMid}, ${cyMid}]).\n` +
      `إحداثيات الشاشة الكاملة للمنطقة (${this.logical.w}×${this.logical.h}).${uiLines}${colorLines}`

    return {
      image: {
        mediaType: 'image/jpeg',
        data: unchanged ? '' : cropped.resize({ width: plan.out.w, height: plan.out.h, quality: 'best' }).toJPEG(88).toString('base64'),
        width: plan.out.w,
        height: plan.out.h,
        cursorX: this.state.cursor.x,
        cursorY: this.state.cursor.y,
        handX: this.state.hand.x,
        handY: this.state.hand.y,
        activeTitle: this.state.activeWindowTitle,
        activeProc: this.state.activeWindowProcess,
        unchanged
      },
      note
    }
  }

  async zoomRegionsShot(regionsRaw: number[][]): Promise<{ image: Awaited<ReturnType<DesktopController['screenshot']>>; note: string }> {
    const regions = regionsRaw.filter((r) => Array.isArray(r) && r.length >= 4).slice(0, 6)
    if (regions.length < 2) throw new Error('zoom متعدد المناطق يتطلب regions: [[x1,y1,x2,y2],...] بمنطقتين على الأقل.')
    const parts: { note: string; img: Electron.NativeImage; region: number[] }[] = []
    const frame = await this.captureZoomFrame()
    for (const region of regions) {
      const z = await this.zoomShot(region, frame)
      const decoded = nativeImage.createFromBuffer(Buffer.from(z.image.data, 'base64'))
      parts.push({ note: z.note, img: decoded.resize({ width: 640, quality: 'good' }), region })
    }
    const cellW = Math.max(...parts.map((p) => p.img.getSize().width))
    const cellH = Math.max(...parts.map((p) => p.img.getSize().height))
    const cols = Math.ceil(Math.sqrt(parts.length))
    const rows = Math.ceil(parts.length / cols)
    const pad = 10
    const W = cols * cellW + (cols + 1) * pad
    const H = rows * cellH + (rows + 1) * pad
    const montage = Buffer.alloc(W * H * 4)
    for (let i = 0; i < W * H; i++) {
      montage[i * 4] = 36
      montage[i * 4 + 1] = 36
      montage[i * 4 + 2] = 46
      montage[i * 4 + 3] = 255
    }
    parts.forEach((p, idx) => {
      const bmp = p.img.toBitmap()
      const tw = p.img.getSize().width
      const th = p.img.getSize().height
      const ox = pad + (idx % cols) * (cellW + pad)
      const oy = pad + Math.floor(idx / cols) * (cellH + pad)
      for (let y = 0; y < th; y++) {
        const srcOff = y * tw * 4
        montage.set(bmp.subarray(srcOff, srcOff + tw * 4), ((oy + y) * W + ox) * 4)
      }
    })
    const joined = nativeImage.createFromBitmap(montage, { width: W, height: H })
    const note =
      `🔍 تكبير متعدد المناطق في طلب واحد (${parts.length} مناطق، اللوحات من اليسار لليمين ثم من الأعلى لأسفل بنفس ترتيب regions):\n` +
      parts.map((p, i) => `\n— لوحة ${i + 1} من ${parts.length} للمنطقة [${p.region.slice(0, 4).join(', ')}] —\n${p.note}`).join('\n')
    return {
      image: {
        mediaType: 'image/jpeg',
        data: joined.toJPEG(85).toString('base64'),
        width: W,
        height: H,
        cursorX: this.state.cursor.x,
        cursorY: this.state.cursor.y,
        handX: this.state.hand.x,
        handY: this.state.hand.y,
        activeTitle: this.state.activeWindowTitle,
        activeProc: this.state.activeWindowProcess,
        unchanged: false
      },
      note
    }
  }

  async executeComputerAction(
    input: ComputerStepInput,
    signal?: AbortSignal,
    capture = true,
    opts?: { requestId?: string }
  ): Promise<{ summary: string; shot: DesktopShot }> {
    if (opts?.requestId && this.replayGuard.checkAndMark(opts.requestId)) {
      throw new Error(
        `طلب سطح مكتب مكرر مرفوض: أُرسل هذا النداء من قبل (requestId=${opts.requestId}) ولن يُعاد إرسال أثره. خذ screenshot جديدة وراقب الحالة قبل أي خطوة تالية. action_sent=false ${cuaErrorLine('STALE_STATE', false)}`
      )
    }
    const epochAtEntry = this.inputEpoch
    const run = async (): Promise<{ summary: string; shot: DesktopShot }> => {
      await this.waitWhilePaused(signal)
      if (epochAtEntry !== this.inputEpoch) {
        throw new Error('تغيّر التحكم أثناء انتظار الاستئناف (أوقف المستخدم التنفيذ أو استلمه) — لم يُنفَّذ هذا الإجراء بإحداثيات قديمة. خذ screenshot جديدة ثم أعد التخطيط.')
      }
      if (signal?.aborted) throw abortError()
      if (this.engaged) floatingHud.announce(OBSERVATION_ACTIONS.has(String(input.action ?? '').trim().toLowerCase()) ? 'looking' : 'working')
      try {
        return await this.runComputerAction(input, signal, capture)
      } catch (e) {
        await this.releaseHeldButtons()
        throw e
      }
    }
    const next = this.actionChain.then(run, run)
    this.actionChain = next
    return next
  }

  private assertControl(epoch: number, signal?: AbortSignal) {
    if (signal?.aborted) throw abortError()
    if (epoch !== this.inputEpoch || this.state.status === 'paused' || this.state.status === 'takeover') {
      throw new Error('استلم المستخدم التحكم أو أوقفه أثناء التنفيذ — لم يُنفَّذ الأثر الفيزيائي لهذا الإجراء. خذ screenshot جديدة قبل أي خطوة تالية.')
    }
  }

  private async assertForegroundStable() {
    const title = await this.foregroundTitle()
    if (title && this.state.activeWindowTitle && title !== this.state.activeWindowTitle) {
      throw new Error(`تغيّرت النافذة النشطة إلى «${title}» أثناء التجهيز (كانت «${this.state.activeWindowTitle}») — أُوقفت الكتابة حتى لا تذهب إلى نافذة خاطئة. خذ screenshot جديدة.`)
    }
    if (title) this.state.activeWindowTitle = title
  }

  private async runComputerAction(
    input: ComputerStepInput,
    signal?: AbortSignal,
    capture = true
  ): Promise<{ summary: string; shot: DesktopShot }> {
    if (signal?.aborted) throw abortError()
    this.syncScreenMetrics()
    const actionEpoch = this.inputEpoch

    const actionStartMs = Date.now()
    const execId = uid('exec_')
    let findMs = 0
    let execMs = 0
    let directVerified: boolean | undefined
    const kind = String(input.action || '').trim().toLowerCase()
    if (kind !== 'zoom' || !capture) this.lastZoomSignature = null
    if (input.pose !== undefined && !ROBOT_POSES.includes(input.pose)) throw new Error('وضعية الروبوت غير معروفة.')
    if (input.thought) this.setThought(String(input.thought))
    this.setStatus('acting')
    if (kind !== 'batch') {
      const hasTargetHint = input.coordinate != null || input.x != null || input.y != null || !!input.target || !!input.element_ref || input.start_coordinate != null || input.start_x != null
      this.setPose(input.pose, kind, { hasTarget: hasTargetHint })
    }

    if (kind === 'batch') {
      if (!input.steps?.length) throw new Error('batch requires steps. ' + cuaErrorLine('INVALID_APP', false))
      const stepSummaries: string[] = []
      let lastRes: { summary: string; shot: DesktopShot } | null = null
      const rawSteps = input.steps
      const steps = rawSteps.slice(0, 25)
      const truncatedNote = rawSteps.length > steps.length ? ` (قُصّت الدفعة إلى ${steps.length} خطوة من ${rawSteps.length} — قسّم الباقي على دفعة تالية)` : ''
      const batchEpoch = this.inputEpoch
      let knownTitle = this.state.activeWindowTitle
      for (const [index, sub] of steps.entries()) {
        if (signal?.aborted) throw abortError()
        if (batchEpoch !== this.inputEpoch || this.state.status === 'paused' || this.state.status === 'takeover') {
          if (lastRes) {
            return {
              summary: `توقفت الدفعة بعد ${index} من ${steps.length} خطوة${truncatedNote} لأن المستخدم استلم التحكم أو أوقفه — لم تُنفَّذ الخطوات المتبقية حتى لا تُنفَّذ بإحداثيات قديمة. خذ screenshot جديدة.`,
              shot: lastRes.shot
            }
          }
          throw new Error('استلم المستخدم التحكم قبل بدء الدفعة — لم يُنفَّذ شيء. خذ screenshot جديدة.')
        }
        try {
          const delayMs = Math.max(0, Math.min(60000, Number(sub.delay_ms ?? 0) || 0))
          if (delayMs > 0) await sleep(delayMs, signal)
          this.assertControl(batchEpoch, signal)
          const subKind = String(sub.action).trim().toLowerCase()
          const repeats = subKind === 'repeat_click' ? 1 : Math.max(1, Math.min(20, Math.round(Number(sub.repeat ?? 1)) || 1))
          const gapMs = Math.max(0, Math.min(5000, Number(sub.repeat_gap_ms ?? 0) || 0))
          for (let iter = 0; iter < repeats; iter++) {
            if (iter > 0 && gapMs > 0) await sleep(gapMs, signal)
            this.assertControl(batchEpoch, signal)
            const isLastOverall = index === steps.length - 1 && iter === repeats - 1
            try {
              if ((index || iter) && !sub.window && !sub.app_ref && !sub.frame_id && !sub.window_id && !sub.from_zoom &&
                  (sub.coordinate || sub.x != null || sub.start_coordinate || sub.path) && POINTER_ACTIONS.has(subKind)) {
                const title = await this.foregroundTitle()
                if (title && title !== knownTitle) {
                  const blocking = await this.foregroundBlocksStep(sub, title)
                  if (blocking) throw new Error(`ظهرت نافذة جديدة «${blocking.title}» والخطوة خارج حدودها. لم يُرسل الإدخال. ${cuaErrorLine('STALE_STATE', false)}`)
                  knownTitle = title
                }
                this.assertControl(batchEpoch, signal)
              }
              if (subKind === 'open_app' || subKind === 'open_url') {
                this.setPose(sub.pose ?? input.pose, subKind)
                let summary: string
                if (subKind === 'open_url') {
                  const url = String(sub.url ?? '').trim()
                  if (!url) throw new Error('حدّد url: الرابط المطلوب فتحه.')
                  const verdict = externalUrlVerdict(url)
                  if (!verdict.ok) throw new Error(`${verdict.reason}: ${url}`)
                  await shell.openExternal(verdict.url)
                  summary = `فتح الرابط في المتصفح: ${url}`
                } else {
                  const appName = String(sub.app ?? '').trim()
                  if (!appName) throw new Error('حدّد اسم البرنامج أو مساره في حقل app.')
                  const appArgs = Array.isArray(sub.args) ? sub.args.map(String) : []
                  const opened = await this.openApp(appName, appArgs, sub.maximize === true, sub.minimize_studio !== false)
                  if (!opened.ok) throw new Error(opened.message)
                  if (!opened.focus.ok && !isLastOverall) throw new Error(opened.message)
                  knownTitle = opened.focus.ok ? opened.focus.activeTitle : ''
                  summary = opened.message
                }
                lastRes = { summary, shot: await this.capturedShot(false, isLastOverall) }
                continue
              }
              if ((index || iter) && BATCH_KEYBOARD_STEPS.has(subKind)) {
                const title = await this.foregroundTitle()
                if (title) {
                  this.state.activeWindowTitle = title
                  knownTitle = title
                }
                this.assertControl(batchEpoch, signal)
              }
              lastRes = await this.runComputerAction(
                { ...sub, repeat: subKind === 'repeat_click' ? sub.repeat : undefined, pose: sub.pose ?? input.pose, steps: undefined, fast: sub.fast ?? input.fast },
                signal,
                isLastOverall
              )
              if (desktopFailure(lastRes.summary)) throw new Error(lastRes.summary)
              if (subKind === 'screenshot' || sub.window) knownTitle = this.state.activeWindowTitle
            } catch (e) {
              if (signal?.aborted) throw abortError()
              throw new Error(
                `توقفت الدفعة عند الخطوة ${index + 1} من ${steps.length} (${String(sub.action || '')}) التكرار ${iter + 1}/${repeats}؛ اكتملت ${index} خطوة قبلها وقد تكون الخطوة المتوقفة نُفّذت جزئياً: ${(e as Error).message}`
              )
            }
          }
          if (lastRes) stepSummaries.push(lastRes.summary.split(' | ')[0] || sub.action)
        } catch (e) {
          if (signal?.aborted) throw abortError()
          let partialShot: DesktopShot | null = lastRes?.shot ?? null
          try {
            partialShot = await this.shotAfterAction(true)
          } catch {
            if (!partialShot) partialShot = this.lastShot
          }
          if (!partialShot) throw e
          return {
            summary: `توقفت الدفعة عند الخطوة ${index + 1} من ${steps.length} (${String(sub.action || '')})${truncatedNote}؛ اكتملت ${index} خطوة قبلها (${stepSummaries.join(' ← ') || 'لا شيء'}) وقد تكون الخطوة المتوقفة نُفّذت جزئياً: ${(e as Error).message} | لقطة الحالة الراهنة مرفقة — تحقق منها قبل أي متابعة بدل إعادة تشغيل الدفعة كاملة.`,
            shot: partialShot
          }
        }
      }
      if (lastRes) {
        return {
          summary: `نُفّذت سلسلة أوامر (${stepSummaries.length} من ${steps.length} خطوة)${truncatedNote}: ${stepSummaries.join(' ← ')} | مؤشر النظام: (${lastRes.shot.cursorX}, ${lastRes.shot.cursorY}) | يد الروبوت: (${lastRes.shot.handX}, ${lastRes.shot.handY}) | النافذة النشطة: «${activeWindowLabel(lastRes.shot.activeTitle, this.state.activeWindowProcess)}»`,
          shot: lastRes.shot
        }
      }
    }

    if (kind === 'clipboard_read') {
      const raw = String((await Promise.resolve(clipboard.readText())) ?? '')
      const text = clip(redact(raw), 8000)
      const trace: ComputerActionTrace = {
        id: uid('act_'), execId, kind,
        x: this.state.hand.x, y: this.state.hand.y,
        nx: this.state.hand.nx, ny: this.state.hand.ny,
        pose: input.pose ?? 'keyboard', ts: Date.now(), method: 'none', usesSystemCursor: false
      }
      this.state = { ...this.state, lastAction: trace }
      this.broadcast()
      const shot = await this.capturedShot(false, capture)
      return {
        summary: `محتوى الحافظة (${raw.length} حرف):\n${text || '(الحافظة فارغة)'}`,
        shot
      }
    }

    if (kind === 'clipboard_write') {
      const text = String(input.text ?? '')
      await clipboard.writeText(text)
      const trace: ComputerActionTrace = {
        id: uid('act_'), execId, kind,
        x: this.state.hand.x, y: this.state.hand.y,
        nx: this.state.hand.nx, ny: this.state.hand.ny,
        pose: input.pose ?? 'keyboard', ts: Date.now(), method: 'none', usesSystemCursor: false
      }
      this.state = { ...this.state, lastAction: trace }
      this.broadcast()
      const shot = await this.capturedShot(false, capture)
      return {
        summary: `نُسخ إلى الحافظة (${text.length} حرف): «${text.slice(0, 80)}»`,
        shot
      }
    }

    if (kind === 'list_apps') {
      const wins = await this.listWindows().catch(() => [] as Win32WindowInfo[])
      const byPid = new Map<number, Win32WindowInfo[]>()
      for (const w of wins) {
        const list = byPid.get(w.pid) ?? []
        list.push(w)
        byPid.set(w.pid, list)
      }
      const fgPid = wins.find((w) => w.focused)?.pid
      const apps = [...byPid.entries()].map(([pid, list]) => ({
        pid,
        name: list[0]?.process ?? '',
        active: pid === fgPid,
        windows: list.length
      }))
      const shot = await this.capturedShot(false, capture)
      const formatted = apps.length
        ? apps.map((a) => `pid=${a.pid} name=${JSON.stringify(a.name)} active=${a.active} windows=${a.windows}`).join('\n')
        : '(لا تطبيقات ذات نوافذ مرئية حالياً)'
      return {
        summary: `list_apps (${apps.length} تطبيق حي):\n${formatted}${wins.length >= 40 ? '\n(window enumeration stops at the first 40 visible titled windows; a running app missing here may simply be beyond that cap)' : ''}`,
        shot
      }
    }

    if (kind === 'set_window_frame') {
      let hwnd = 0
      let pid = 0
      let title = ''
      if (input.app_ref || typeof input.window_id === 'number') {
        const resolved = await this.resolveWindowForAppRef(input.app_ref ?? { window_id: input.window_id }, false)
        if ('error' in resolved) {
          const shot = await this.capturedShot(false, capture)
          return { summary: resolved.error, shot }
        }
        if ('fallback' in resolved && resolved.fallback) {
          const shot = await this.capturedShot(false, capture)
          return { summary: `Window ${String(input.window_id)} could not be resolved; the requested window is gone or owned by another process. Call list_windows to pick a fresh window_id. ${cuaErrorLine('STALE_STATE', false)}`, shot }
        }
        hwnd = resolved.hwnd
        pid = resolved.pid
        title = resolved.title
      } else if (input.window && String(input.window).trim()) {
        const q = String(input.window).trim()
        const wins = await this.listWindows().catch(() => [] as Win32WindowInfo[])
        const found = wins.find((w) => windowMatchesQuery(w.title, w.process, q))
        if (!found) {
          const shot = await this.capturedShot(false, capture)
          return { summary: `set_window_frame: no live window matches ${JSON.stringify(q)}. Call list_windows and retry with a window_id it reports. ${cuaErrorLine('ELEMENT_UNAVAILABLE', false)}`, shot }
        }
        hwnd = found.hwnd
        pid = found.pid
        title = found.title
      } else {
        const wins = await this.listWindows().catch(() => [] as Win32WindowInfo[])
        const fg = this.foregroundHwndFromWindows(wins)
        if (!fg) {
          const shot = await this.capturedShot(false, capture)
          return { summary: `set_window_frame: no live window to move. Call list_windows first. ${cuaErrorLine('ELEMENT_UNAVAILABLE', false)}`, shot }
        }
        hwnd = fg.hwnd
        pid = fg.pid
        title = fg.title
      }
      const ctxBefore = await this.windowContext(hwnd)
      if (!ctxBefore) {
        const shot = await this.capturedShot(false, capture)
        return { summary: `set_window_frame: window ${hwnd} no longer exists, so nothing was moved. Call list_windows for a fresh window_id. ${cuaErrorLine('STALE_STATE', false)}`, shot }
      }
      const reqX = input.x != null ? Number(input.x) : input.coordinate?.[0] != null ? Number(input.coordinate[0]) : ctxBefore.x
      const reqY = input.y != null ? Number(input.y) : input.coordinate?.[1] != null ? Number(input.coordinate[1]) : ctxBefore.y
      const reqW = input.width != null ? Number(input.width) : ctxBefore.width
      const reqH = input.height != null ? Number(input.height) : ctxBefore.height
      if (![reqX, reqY, reqW, reqH].every((n) => Number.isFinite(n)) || reqW < 1 || reqH < 1) {
        const shot = await this.capturedShot(false, capture)
        return { summary: `set_window_frame: invalid frame x=${reqX} y=${reqY} width=${reqW} height=${reqH}; nothing was moved. action_sent=false ${cuaErrorLine('INVALID_APP', false)}`, shot }
      }
      const frameRes = await win32Worker.call<{ result?: { ok?: boolean; error?: string } | string }>(
        'setWindowFrame',
        { hwnd, x: Math.round(reqX), y: Math.round(reqY), width: Math.round(reqW), height: Math.round(reqH) },
        15000
      )
      const parsedFrame = frameRes?.result ? this.parseWorkerResult<{ ok?: boolean; error?: string }>(frameRes.result) : null
      const ctxAfter = await this.windowContext(hwnd)
      const shot = await this.shotAfterAction(capture)
      if (!ctxAfter || parsedFrame?.ok !== true) {
        return { summary: `set_window_frame: ضبط إطار «${title}» لم يُؤكَّد (${parsedFrame?.error ?? 'no readback'}). أعد الفحص بـ list_windows قبل أي تكرار. ${cuaErrorLine('ELEMENT_UNAVAILABLE', false)}`, shot }
      }
      const mismatch = Math.abs(ctxAfter.x - Math.round(reqX)) > 2 || Math.abs(ctxAfter.y - Math.round(reqY)) > 2 || Math.abs(ctxAfter.width - Math.round(reqW)) > 2 || Math.abs(ctxAfter.height - Math.round(reqH)) > 2
      return {
        summary: `set_window_frame: «${title}» pid=${pid} window_id=${hwnd} قبل=[${ctxBefore.x},${ctxBefore.y} ${ctxBefore.width}×${ctxBefore.height}] بعد=[${ctxAfter.x},${ctxAfter.y} ${ctxAfter.width}×${ctxAfter.height}]${mismatch ? ' — القراءة اللاحقة تختلف عن المطلوب بأكثر من 2px؛ راجع اللقطة قبل أي تكرار' : ' — مطابقة بالقراءة اللاحقة'}.`,
        shot
      }
    }

    if (kind === 'get_app_state') {
      const appRef: AppRef =
        input.app_ref ??
        (typeof input.window_id === 'number'
          ? { window_id: input.window_id }
          : this.boundAppRef ?? { name: String(input.app ?? input.target ?? '') })
      if (!appRef.name && !appRef.bundle_id && typeof appRef.pid !== 'number' && typeof appRef.window_id !== 'number') {
        const shot = await this.capturedShot(false, capture)
        return {
          summary: `get_app_state يتطلب app_ref {name|bundle_id|pid} أو window_id. ${cuaErrorLine('INVALID_APP', false)}`,
          shot
        }
      }
      const requestedWindowId = typeof appRef.window_id === 'number' ? appRef.window_id : undefined
      const resolved = await this.resolveWindowForAppRef(appRef, true)
      if ('error' in resolved) {
        const shot = await this.capturedShot(false, capture)
        return { summary: resolved.error, shot }
      }
      if (resolved.fallback && requestedWindowId !== undefined) {
        const shot = await this.capturedShot(false, capture)
        return {
          summary: `Window ${requestedWindowId} could not be resolved; the requested window is gone or owned by another process. Call list_windows to pick a fresh window_id. ${cuaErrorLine('STALE_STATE', false)}`,
          shot
        }
      }
      this.boundAppRef = { pid: resolved.pid, window_id: resolved.hwnd }
      const observed = await this.observeWindow(
        resolved.hwnd,
        resolved.pid,
        resolved.title,
        600,
        input.disable_diffing === true
      )
      const includeShot = input.include_screenshot !== false
      let frameNote = ''
      const ctxBefore = includeShot ? await this.windowContext(resolved.hwnd) : null
      let shot = await this.shotAfterAction(includeShot ? true : capture)
      if (includeShot) {
        try {
          const ctx = ctxBefore
          const ctxAfter = await this.windowContext(resolved.hwnd)
          const geometryStable =
            !!ctx &&
            !!ctxAfter &&
            ctx.pid === ctxAfter.pid &&
            Math.abs(ctxAfter.x - ctx.x) <= 1 &&
            Math.abs(ctxAfter.y - ctx.y) <= 1 &&
            Math.abs(ctxAfter.width - ctx.width) <= 1 &&
            Math.abs(ctxAfter.height - ctx.height) <= 1
          if (geometryStable && ctx && ctx.width > 0 && ctx.height > 0) {
            const tl = this.toLogical(ctx.x, ctx.y)
            const br = this.toLogical(ctx.x + ctx.width, ctx.y + ctx.height)
            if (tl.x < 0 || tl.y < 0 || br.x > shot.width || br.y > shot.height) {
              frameNote = `\nframe_id unavailable: this window extends beyond the primary screenshot raster, so no frame was bound; act on element indices (physical coordinates remain valid).`
            } else {
              const full = nativeImage.createFromBuffer(Buffer.from(shot.data, 'base64'))
              const cropW = Math.max(1, br.x - tl.x)
              const cropH = Math.max(1, br.y - tl.y)
              let cropped = full.crop({ x: Math.max(0, tl.x), y: Math.max(0, tl.y), width: cropW, height: cropH })
              const cs = cropped.getSize()
              const scale = Math.min(1, 1280 / Math.max(cs.width, cs.height))
              if (scale < 1) cropped = cropped.resize({ width: Math.max(1, Math.round(cs.width * scale)), height: Math.max(1, Math.round(cs.height * scale)), quality: 'best' })
              const csz = cropped.getSize()
              const frame = this.registerFrame({
                hwnd: resolved.hwnd,
                pid: resolved.pid,
                originPhysX: ctx.x,
                originPhysY: ctx.y,
                sizePhysW: ctx.width,
                sizePhysH: ctx.height,
                rasterW: csz.width,
                rasterH: csz.height,
                boundsPhys: [ctx.x, ctx.y, ctx.width, ctx.height]
              })
              frameNote = `\nframe_id=${frame.frameId} coordinate_contract=frame_pixel_projection_v1 raster=${csz.width}x${csz.height} window_phys=[${ctx.x},${ctx.y},${ctx.width},${ctx.height}] — coordinates for this app are pixels of this raster; element bounds are diagnostic global points, never coordinates.${shot.blank ? '\n[screenshot_blank] the captured raster was blank; the accessibility tree above is complete — act on element indices.' : ''}`
              shot = {
                ...shot,
                mediaType: 'image/jpeg',
                data: cropped.toJPEG(90).toString('base64'),
                width: csz.width,
                height: csz.height,
                unchanged: false
              }
            }
          } else if (ctxAfter) {
            frameNote = `\nframe_id unavailable: window geometry changed during capture, so no frame was bound to a mismatched raster; act on element indices and re-run get_app_state for a fresh frame.`
          }
        } catch {}
      }
      return {
        summary: `get_app_state «${resolved.title}» pid=${resolved.pid} window_id=${resolved.hwnd}:\n${observed.text}${frameNote}`,
        shot
      }
    }

    if (kind === 'perform_action') {
      const resolvedEl = await this.resolveElementForInput(input)
      if ('error' in resolvedEl) {
        const shot = await this.capturedShot(false, capture)
        return { summary: resolvedEl.error, shot }
      }
      const friendly: Record<string, string> = {
        press: 'AXPress',
        invoke: 'AXPress',
        toggle: 'AXToggle',
        select: 'AXSelect',
        expand: 'AXExpand',
        collapse: 'AXExpand',
        show_menu: 'AXShowMenu',
        scroll: 'AXScroll'
      }
      const rawAction = String(input.element_action ?? input.text ?? '').trim()
      const action = friendly[rawAction.toLowerCase()] ?? rawAction
      if (!action) {
        const shot = await this.capturedShot(false, capture)
        return {
          summary: `perform_action يتطلب element_action من قائمة actions التي يعلنها العنصر في آخر observation. ${cuaErrorLine('ACTION_UNAVAILABLE', false)}`,
          shot
        }
      }
      if (resolvedEl.actions.length > 0 && !resolvedEl.actions.includes(action) && !(action === 'AXPress')) {
        const shot = await this.capturedShot(false, capture)
        return {
          summary: `element_perform_action: action ${JSON.stringify(action)} is not available on this element; allowed: ${JSON.stringify(resolvedEl.actions)}. action_sent=false. Observe with get_app_state and pass one of the target element's actions. ${cuaErrorLine('ACTION_UNAVAILABLE', false)}`,
          shot
        }
      }
      const glide = virtualGlideMs(this.state.hand.x, this.state.hand.y, resolvedEl.logCx, resolvedEl.logCy)
      floatingHud.trackToPhysical(resolvedEl.physCx, resolvedEl.physCy, this.state.screenWidth, this.state.screenHeight, input.fast ? 80 : glide, input.pose ?? 'pointer', kind)
      if (!input.fast) await sleep(glide, signal)
      this.assertControl(actionEpoch, signal)
      const ladderFor = (act: string): string[] => {
        if (act === 'AXPress') {
          if (input.click_count === 2) return ['invoke_double']
          return resolvedEl.hasMenu ? ['expand', 'invoke', 'toggle', 'select', 'legacy'] : ['invoke', 'toggle', 'select', 'expand', 'legacy']
        }
        if (act === 'AXToggle') return ['toggle']
        if (act === 'AXSelect') return ['select']
        if (act === 'AXExpand') return ['expand']
        if (act === 'AXShowMenu') return ['expand', 'legacy']
        return ['invoke']
      }
      let delivery: DeliveryReceipt | null = null
      let outcome = 'pattern_absent'
      for (const rung of ladderFor(action)) {
        this.assertControl(actionEpoch, signal)
        let callRes: { result?: string } | null = null
        try {
          const res = await uiWorker.call<{ result?: { result?: string } | string }>(
            'patternCall',
            { hwnd: resolvedEl.hwnd, role: resolvedEl.role, name: resolvedEl.name, cx: resolvedEl.physCx, cy: resolvedEl.physCy, rung },
            12000
          )
          callRes = res?.result ? this.parseWorkerResult<{ result?: string }>(res.result) : null
        } catch {
          callRes = { result: 'timeout' }
        }
        outcome = callRes?.result ?? 'error'
        delivery = appendAttempt(delivery, {
          path: 'ax',
          dispatch_status: outcome === 'invoked' ? 'sent' : outcome === 'timeout' ? 'possibly_sent' : 'not_sent',
          reason: `${rung}:${outcome}`
        })
        if (outcome === 'invoked') break
        if (outcome === 'timeout') break
        if (outcome === 'busy' || outcome === 'unavailable') {
          const shot = await this.shotAfterAction(capture)
          return {
            summary: `element_perform_action could not complete (${outcome}). action_sent=false. delivery=${JSON.stringify(finalizeDelivery(delivery))} ${cuaErrorLine('ELEMENT_UNAVAILABLE', false)}`,
            shot
          }
        }
        if (outcome === 'notfound' || outcome === 'ambiguous') break
      }
      if (outcome !== 'invoked') {
        const shot = await this.shotAfterAction(capture)
        const code = outcome === 'timeout' ? 'TIMEOUT' : outcome === 'notfound' ? 'ELEMENT_UNAVAILABLE' : outcome === 'ambiguous' ? 'AMBIGUOUS_APP' : 'ACTION_UNAVAILABLE'
        const sent = outcome === 'timeout' ? 'unknown' : false
        return {
          summary: `element_perform_action (${action}) على «${resolvedEl.name}»: لم يُنفَّذ. delivery=${JSON.stringify(finalizeDelivery(delivery))} ${cuaErrorLine(code, sent)}`,
          shot
        }
      }
      floatingHud.emitTouch(execId)
      this.state.stats = { ...this.state.stats, clicks: this.state.stats.clicks + 1 }
      const shot = await this.shotAfterAction(capture)
      const base = `perform_action ${action} على «${resolvedEl.name}» [${resolvedEl.role}] via AX pattern مرة واحدة دون تحريك مؤشر النظام. delivery=${JSON.stringify(finalizeDelivery(delivery))}`
      return { summary: await this.appendReturnState(base, input), shot }
    }

    if (kind === 'select_text') {
      const resolvedEl = await this.resolveElementForInput(input)
      if ('error' in resolvedEl) {
        const shot = await this.capturedShot(false, capture)
        return { summary: resolvedEl.error, shot }
      }
      let elementValue = resolvedEl.value
      if (typeof elementValue !== 'string') {
        try {
          const res = await uiWorker.call<{ result?: { found?: boolean; value?: string | null } | string }>(
            'elementValue',
            { hwnd: resolvedEl.hwnd, role: resolvedEl.role, name: resolvedEl.name, cx: resolvedEl.physCx, cy: resolvedEl.physCy },
            8000
          )
          const parsed = res?.result ? this.parseWorkerResult<{ found?: boolean; value?: string | null }>(res.result) : null
          elementValue = typeof parsed?.value === 'string' ? parsed.value : null
        } catch {}
      }
      const isTextEntry = ['textfield', 'textarea', 'securefield', 'combobox', 'Edit', 'Document'].includes(resolvedEl.kind) || resolvedEl.actions.includes('AXSelectText')
      if (!isTextEntry && !(typeof input.text_range !== 'undefined')) {
        if (!resolvedEl.actions.includes('AXSelectText')) {
          const shot = await this.capturedShot(false, capture)
          return {
            summary: `element_select_text: element (role ${resolvedEl.role}) is not selectable; refuse select_text. action_sent=false. Use get_app_state to pick a text/entry element target that supports text selection. ${cuaErrorLine('NOT_SELECTABLE', false)}`,
            shot
          }
        }
      }
      let range: [number, number]
      if (Array.isArray(input.text_range) && input.text_range.length === 2) {
        range = [Number(input.text_range[0]), Number(input.text_range[1])]
        if (!Number.isInteger(range[0]) || !Number.isInteger(range[1]) || range[0] < 0 || range[1] < 0) {
          const shot = await this.capturedShot(false, capture)
          return {
            summary: `element_select_text: text_range start/length must be non-negative integers; action_sent=false. ${cuaErrorLine('INVALID_APP', false)}`,
            shot
          }
        }
        if (typeof elementValue === 'string' && (range[0] > elementValue.length || range[1] > elementValue.length - range[0])) {
          const shot = await this.capturedShot(false, capture)
          return {
            summary: `element_select_text: text_range [${range[0]}, ${range[1]}] exceeds the element value length ${elementValue.length}; action_sent=false. ${cuaErrorLine('NOT_SELECTABLE', false)}`,
            shot
          }
        }
        if (typeof elementValue === 'string' && range[1] > 0) {
          if (textRangeSplitsUtf16SurrogatePair(elementValue, range)) {
            const shot = await this.capturedShot(false, capture)
            return {
              summary: `element_select_text: text_range splits a surrogate pair; action_sent=false. ${cuaErrorLine('NOT_SELECTABLE', false)}`,
              shot
            }
          }
        }
      } else if (input.text) {
        const verdict = resolveTextRange(elementValue, String(input.text), {
          ...(input.prefix ? { prefix: String(input.prefix) } : {}),
          ...(input.suffix ? { suffix: String(input.suffix) } : {}),
          ...(input.selection_type ? { selectionType: input.selection_type } : {})
        })
        if (!verdict.ok || !verdict.range) {
          const shot = await this.capturedShot(false, capture)
          return {
            summary: `${verdict.error ?? 'selectText failed'} ${cuaErrorLine(verdict.code ?? 'NOT_SELECTABLE', false)}`,
            shot
          }
        }
        range = verdict.range
      } else {
        range = [0, typeof elementValue === 'string' ? elementValue.length : 0]
      }
      floatingHud.trackToPhysical(resolvedEl.physCx, resolvedEl.physCy, this.state.screenWidth, this.state.screenHeight, input.fast ? 80 : 160, input.pose ?? 'pointer', kind)
      if (!input.fast) await sleep(GLIDE_MIN_MS, signal)
      this.assertControl(actionEpoch, signal)
      const res = await uiWorker.call<{ result?: { status?: string; matches?: number } | string }>(
        'selectTextElement',
        { hwnd: resolvedEl.hwnd, role: resolvedEl.role, name: resolvedEl.name, cx: resolvedEl.physCx, cy: resolvedEl.physCy, start: range[0], length: range[1], text: '' },
        10000
      )
      const parsed = res?.result ? this.parseWorkerResult<{ status?: string; matches?: number }>(res.result) : null
      const status = parsed?.status ?? 'error'
      const shot = await this.shotAfterAction(capture)
      if (status !== 'selected') {
        const code = status === 'unsupported' ? 'NOT_SELECTABLE' : status === 'notfound' ? 'ELEMENT_UNAVAILABLE' : status === 'ambiguous' ? 'NOT_SELECTABLE' : status === 'mismatch' ? 'VERIFY_MISMATCH' : 'INTERNAL'
        const sent = status === 'mismatch'
        return {
          summary: `element_select_text على «${resolvedEl.name}»: status=${status}${parsed?.matches ? ` matches=${parsed.matches}` : ''}. action_sent=${sent}. ${cuaErrorLine(code, sent)}`,
          shot
        }
      }
      floatingHud.emitTouch(execId)
      const base = `select_text على «${resolvedEl.name}»: حُدّد النطاق [${range[0]}, ${range[1]}] عبر TextPattern دون إرسال مفاتيح.`
      return { summary: await this.appendReturnState(base, input), shot }
    }

    if (kind === 'paste') {
      const text = String(input.text ?? '')
      const format = typeof input.format === 'string' && input.format ? input.format : 'text'
      if (!text) {
        const shot = await this.capturedShot(false, capture)
        return { summary: `paste requires text. ${cuaErrorLine('INVALID_APP', false)}`, shot }
      }
      if (text.length > 8388608) {
        const shot = await this.capturedShot(false, capture)
        return { summary: `paste text exceeds the clipboard limit. action_sent=false. ${cuaErrorLine('INVALID_APP', false)}`, shot }
      }
      if (format !== 'text' && format !== 'html') {
        const shot = await this.capturedShot(false, capture)
        return {
          summary: `paste format "${format}" requires the provided-paste path, which is unavailable in this build; use format "text" or "html". action_sent=false. ${cuaErrorLine('ACTION_UNAVAILABLE', false)}`,
          shot
        }
      }
      let precise: { hwnd: number; pid: number } | null = null
      if (input.app_ref || typeof input.window_id === 'number') {
        const resolved = await this.resolveWindowForAppRef(input.app_ref ?? { window_id: input.window_id }, false)
        if ('error' in resolved) {
          const shot = await this.capturedShot(false, capture)
          return { summary: resolved.error, shot }
        }
        precise = { hwnd: resolved.hwnd, pid: resolved.pid }
        if ('fallback' in resolved && resolved.fallback) {
          const shot = await this.capturedShot(false, capture)
          return {
            summary: `The requested window is gone; refusing to paste into a different window of the same app (window ${resolved.hwnd}). Call list_windows or get_app_state and retry with a fresh window_id. ${cuaErrorLine('STALE_STATE', false)}`,
            shot
          }
        }
      }
      const strategy = normalizeStrategy(input.strategy)
      if (precise && strategy === 'event') {
        const ctx = await this.windowContext(precise.hwnd)
        if (!ctx?.focused) {
          const shot = await this.capturedShot(false, capture)
          return {
            summary: `paste: strategy=event requires the target window in the foreground; nothing was sent. action_sent=false. ${cuaErrorLine('FOREGROUND_REQUIRED', false)}`,
            shot
          }
        }
      }
      let previous: string | null = null
      try {
        previous = await clipboard.readText()
      } catch {
        previous = null
      }
      try {
        if (format === 'html') await (clipboard.write as unknown as (data: Array<Record<string, unknown>>) => Promise<void>)([{ entries: [{ format: 'text/plain', text }, { format: 'text/html', html: text }] }])
        else await clipboard.writeText(text)
      } catch (e) {
        if (previous !== null) {
          try {
            await clipboard.writeText(previous)
          } catch {}
        }
        const shot = await this.capturedShot(false, capture)
        return { summary: `paste could not take over the system clipboard, so nothing was sent: ${(e as Error).message} action_sent=false. ${cuaErrorLine('INTERNAL', false)}`, shot }
      }
      let dispatchErr: string | null = null
      try {
        this.assertControl(actionEpoch, signal)
        await this.assertForegroundStable()
        if (precise && strategy !== 'event') {
          await this.foregroundKeyed(precise.hwnd, 'paste', async () => {
            await win32Worker.call('key', { key: 'ctrl+v', holdMs: 25 })
          })
        } else {
          await win32Worker.call('key', { key: 'ctrl+v', holdMs: 25 })
        }
      } catch (e) {
        dispatchErr = (e as Error).message
      } finally {
        if (previous !== null) {
          await sleep(120).catch(() => {})
          try {
            if ((await clipboard.readText()) === text) await clipboard.writeText(previous)
          } catch {}
        }
      }
      const shot = await this.shotAfterAction(capture)
      if (dispatchErr) {
        return {
          summary: `paste: dispatch failed after writing the clipboard (now restored): ${dispatchErr}. The paste shortcut may already have been sent; observe before retrying. delivery={"path":"foreground_send_input","effect":"unverifiable","attempts":[{"path":"foreground_send_input","dispatch_status":"possibly_sent"}],"escalated":false} ${cuaErrorLine('ELEMENT_UNAVAILABLE', true)}`,
          shot
        }
      }
      const base = `paste (format=${format}, ${text.length} حرف): حُفظت حافظة المستخدم، كُتب النص، أُرسل Ctrl+V، وأُعيدت الحافظة الأصلية.`
      return { summary: await this.appendReturnState(base, input), shot }
    }

    if (kind === 'request_access') {
      const caps = Array.isArray(input.capabilities) ? input.capabilities.map(String) : []
      const wantsA11y = caps.length === 0 || caps.some((c) => ['accessibility', 'input', 'keyboard', 'mouse', 'a11y'].includes(c.toLowerCase()))
      const wantsScreen = caps.length === 0 || caps.some((c) => ['screen', 'screen_recording', 'screenshot', 'capture'].includes(c.toLowerCase()))
      let a11yOk = false
      try {
        const cursor = await win32Worker.call<{ ok?: boolean }>('cursor', {}, 8000)
        a11yOk = cursor?.ok !== false
      } catch {
        a11yOk = false
      }
      let screenOk = false
      try {
        const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 16, height: 16 } })
        screenOk = sources.length > 0
      } catch {
        screenOk = false
      }
      const a11yStatus = a11yOk ? 'granted' : 'denied'
      const screenStatus = screenOk ? 'granted' : 'denied'
      const missing: string[] = []
      if (wantsA11y && !a11yOk) missing.push('accessibility')
      if (wantsScreen && !screenOk) missing.push('screen_recording')
      const shot = await this.capturedShot(false, capture)
      return {
        summary:
          `request_access: ready=${missing.length === 0} accessibility=${wantsA11y ? a11yStatus : 'not_required'} screen_recording=${wantsScreen ? screenStatus : 'not_required'} missing=[${missing.join(',')}] requested_capabilities=${JSON.stringify(caps)} note="On Windows there is no permission prompt to grant; readiness is proven by a live worker probe and a captured-pixel probe."`,
        shot
      }
    }

    if (kind === 'stop_control') {
      const reason = String(input.reason ?? input.text ?? '').trim()
      await this.control('stop', this.ownerSessionId ?? undefined)
      const shot = await this.capturedShot(false, capture).catch(() => this.lastShot as DesktopShot)
      return {
        summary: `stop_computer_control: stopped${reason ? ` (${reason})` : ''}. Control released; no further desktop action will be sent for this session.`,
        shot: shot ?? (await this.screenshot(false))
      }
    }

    if (kind === 'verify_state') {
      const verdict = validateVerifyPredicates(input.expect)
      if (!verdict.ok) {
        const shot = await this.capturedShot(false, capture)
        return { summary: `verify_state: ${verdict.error}. action_sent=false ${cuaErrorLine('INVALID_APP', false)}`, shot }
      }
      const timeoutMs = Math.min(120_000, Math.max(250, Math.floor(Number(input.timeout_ms ?? 8000)) || 8000))
      const stableSamples = Math.min(10, Math.max(1, Math.floor(Number(input.stable_samples ?? 1)) || 1))
      const elementNames = [...new Set(verdict.predicates.flatMap((p) => ('element' in p ? [p.element.name] : [])))]
      const probe = async (): Promise<VerifySnapshot> => {
        const elements = new Map<string, VerifySnapshot['elements'] extends Map<string, infer V> ? V : never>()
        for (const name of elementNames) {
          const st = await this.elementState(name, undefined, Math.min(timeoutMs, 2000))
          elements.set(name, {
              found: st.found === true && st.stale !== true,
              enabled: st.element?.enabled,
              offscreen: st.element?.offscreen,
              value: st.element?.value ?? null
          })
        }
        return { windowTitle: await this.foregroundTitle(), elements }
      }
      const res = await waitForVerifyStable(probe, verdict.predicates, { timeoutMs, stableSamples, pollMs: 120, signal, sleep: ms => sleep(ms, signal) })
      const shot = await this.capturedShot(false, capture)
      if (!res.met) {
        return {
          summary: `verify_state: لم تتحقق المسندات خلال ${timeoutMs}ms (${res.polls} فحوص، ثبات مطلوب ${stableSamples}). الفاشل: ${res.failures.join('؛ ')}. action_sent=false ${cuaErrorLine('VERIFY_MISMATCH', false)}`,
          shot
        }
      }
      return {
        summary: `verify_state: تحققت كل المسندات (${verdict.predicates.length}) بعد ${res.elapsedMs}ms في ${res.polls} فحوص بثبات ${stableSamples}. لم يُرسل أي أثر.`,
        shot
      }
    }

    if (kind === 'inspect_ui' || kind === 'ui_map') {
      const thinkingTrace: ComputerActionTrace = {
        id: uid('act_'), execId, kind,
        x: this.state.hand.x, y: this.state.hand.y,
        nx: this.state.hand.nx, ny: this.state.hand.ny,
        pose: input.pose ?? 'thinking', ts: Date.now(),
        method: 'none'
      }
      this.state = { ...this.state, lastAction: thinkingTrace }
      this.broadcast()
      if (signal?.aborted) throw abortError()
      {
        let hwnd = 0
        let pid = 0
        let wtitle = this.state.activeWindowTitle
        let bindError: string | null = null
        if (input.app_ref || typeof input.window_id === 'number') {
          const resolved = await this.resolveWindowForAppRef(input.app_ref ?? { window_id: input.window_id }, true)
          if ('error' in resolved) bindError = resolved.error
          else {
            hwnd = resolved.hwnd
            pid = resolved.pid
            wtitle = resolved.title
            this.boundAppRef = { pid: resolved.pid, window_id: resolved.hwnd }
          }
        } else {
          const fg = await this.windowContext(0)
          if (fg?.focused) {
            hwnd = fg.hwnd
            pid = fg.pid
            wtitle = fg.title
          }
        }
        if (bindError) {
          const shot = await this.capturedShot(false, capture)
          return { summary: bindError, shot }
        }
        if (hwnd > 0) {
          const scanStart = Date.now()
          this.uiScanEpoch++
          this.uiRefs.clear()
          this.uiCacheAt = 0
          this.uiCacheEls = []
          let observed: Awaited<ReturnType<DesktopController['observeWindow']>>
          try {
            observed = await this.observeWindow(hwnd, pid, wtitle, 600, input.disable_diffing === true, 3000)
          } catch (e) {
            const shot = await this.capturedShot(false, capture)
            return {
              summary: `تعذّر فحص UIA لنافذة «${wtitle}» (${errMsg(e)}). اللقطة تعرض حالة الشاشة الحالية. ${cuaErrorLine(/timeout/i.test(errMsg(e)) ? 'UIA_TIMEOUT' : 'UIA_UNAVAILABLE', false)}`,
              shot
            }
          }
          for (const el of observed.obs.elements) {
            const ref = `e${this.uiScanEpoch}-${el.index + 1}`
            el.ref = ref
            this.uiRefs.set(ref, {
              epoch: this.uiScanEpoch,
              windowTitle: wtitle,
              name: el.title,
              role: el.role,
              cx: el.lx,
              cy: el.ly,
              at: Date.now(),
              physCx: el.physCx,
              physCy: el.physCy,
              hwnd,
              pid,
              index: el.index,
              actions: el.actions,
              value: el.value,
              hasMenu: el.hasMenu
            })
          }
          findMs = Date.now() - scanStart
          const shot = await this.capturedShot(false, capture)
          const empty = observed.obs.elements.length === 0 ? '\nلم يعرض UIA عناصر لهذه النافذة. اللقطة تعرض الواجهة المرئية.' : ''
          return {
            summary: `🎯 inspect_ui «${wtitle}» window_id=${hwnd} pid=${pid} (لقطة الشاشة ${shot.width}×${shot.height}). إحداثيات logical تطابق فضاء اللقطة وphys بالبكسلات الفيزيائية. ⏱ فحص=${findMs}ms\n${observed.text}${empty}`,
            shot
          }
        }
      }
      const scanStart = Date.now()
      const els = await this.inspectUiElements(45)
      this.uiCacheEls = els
      this.uiCacheAt = Date.now()
      findMs = Date.now() - scanStart
      this.uiScanEpoch++
      this.uiRefs.clear()
      const winTitle = this.state.activeWindowTitle
      const withRefs = els.map((e, idx) => {
        if (!e.name) return e
        const ref = `e${this.uiScanEpoch}-${idx + 1}`
        e.ref = ref
        this.uiRefs.set(ref, {
          epoch: this.uiScanEpoch,
          windowTitle: winTitle,
          name: e.name,
          role: e.role,
          cx: e.cx,
          cy: e.cy,
          at: Date.now()
        })
        return e
      })
      const scanTrace: ComputerActionTrace = {
        id: uid('act_'), execId, kind,
        x: this.state.hand.x, y: this.state.hand.y,
        nx: this.state.hand.nx, ny: this.state.hand.ny,
        pose: input.pose ?? 'monitor', ts: Date.now(),
        method: 'none',
        timings: { findMs, totalMs: Date.now() - actionStartMs }
      }
      this.state = { ...this.state, lastAction: scanTrace }
      this.broadcast()
      const shot = await this.capturedShot(false, capture)
      const caps = (e: Win32UiElement) => {
        const parts: string[] = []
        if (e.enabled === false) parts.push('معطّل')
        if (e.invoke) parts.push('invoke')
        if (e.setValue && !e.readOnly) parts.push('setValue')
        else if (e.setValue) parts.push('value(readonly)')
        return parts.length ? ` [${parts.join(', ')}]` : ''
      }
      const formatted = this.uiInspectError
        ? `تعذّر فحص UIA (${this.uiInspectError}). اللقطة تعرض حالة الشاشة الحالية.`
        : withRefs.length
        ? withRefs.map((e) => `${e.ref ? `[${e.ref}]` : '[—]'} ${e.role} «${e.name || 'بلا عنوان'}» ← coordinate: [${e.cx}, ${e.cy}] (${e.width}×${e.height})${caps(e)}`).join('\n')
        : '(لم تُكتشف عناصر UIA قياسية في هذه النافذة — اعتمد على الإحداثيات البصرية المباشرة من اللقطة)'
      const dupNames = new Map<string, number>()
      for (const e of withRefs) if (e.name) dupNames.set(e.name, (dupNames.get(e.name) ?? 0) + 1)
      const dupNote = [...dupNames.entries()].filter(([, n]) => n > 1).map(([n]) => n)
      const sigOf = (e: Win32UiElement) => `${e.role}|${e.name || ''}|${Math.round((e.cx ?? 0) / 24) * 24},${Math.round((e.cy ?? 0) / 24) * 24}|${e.enabled === false ? 'off' : 'on'}`
      const lineOf = (e: Win32UiElement) => `${e.ref ? `[${e.ref}]` : '[—]'} ${e.role} «${e.name || 'بلا عنوان'}» ← coordinate: [${e.cx}, ${e.cy}] (${e.width}×${e.height})${caps(e)}`
      const curSigs = new Map<string, string>()
      for (const e of withRefs) {
        const k = sigOf(e)
        if (!curSigs.has(k)) curSigs.set(k, lineOf(e))
      }
      let diffNote = ''
      if (this.lastInspect && this.lastInspect.title === winTitle) {
        const added = [...curSigs.entries()].filter(([k]) => !this.lastInspect!.sigs.has(k)).map(([, v]) => v)
        const removed = [...this.lastInspect.sigs.entries()].filter(([k]) => !curSigs.has(k)).map(([, v]) => v)
        if (added.length || removed.length) {
          const sample = (arr: string[]) => arr.slice(0, 12).join('\n') + (arr.length > 12 ? `\n… و${arr.length - 12} أخرى` : '')
          diffNote =
            `\nΔ منذ الفحص السابق في هذه النافذة: +${added.length} عنصر جديد، −${removed.length} عنصر غائب/متغير.` +
            (added.length ? `\nجديد/متغير:\n${sample(added)}` : '') +
            (removed.length ? `\nغائب/متغير:\n${sample(removed)}` : '')
        }
      }
      this.lastInspect = { title: winTitle, sigs: curSigs }
      return {
        summary:
          `🎯 الخريطة الهندسية للعناصر التفاعلية في «${activeWindowLabel(shot.activeTitle, this.state.activeWindowProcess)}» (${withRefs.length} عنصر — بإحداثيات الشاشة ${shot.width}×${shot.height}). ` +
          `مرجع العنصر (مثل e${this.uiScanEpoch}-3) صالح لهذا الفحص وهذه النافذة فقط. ⏱ فحص=${findMs}ms\n${formatted}` +
          diffNote +
          (dupNote.length ? `\n⚠ أسماء مكررة (ميّزها بالمرجع أو الإحداثيات): ${dupNote.map((n) => `«${n}»`).join('، ')}` : ''),
        shot
      }
    }

    let rawX = input.coordinate?.[0] ?? input.x
    let rawY = input.coordinate?.[1] ?? input.y
    const rawStartX = input.start_coordinate?.[0] ?? input.start_x
    const rawStartY = input.start_coordinate?.[1] ?? input.start_y

    if (input.from_zoom && !this.lastZoom) throw new Error('No current zoom crop. ' + cuaErrorLine('STALE_STATE', false))
    if (input.from_zoom && this.lastZoom && rawX != null && rawY != null) {
      if (rawX < 0 || rawY < 0 || rawX >= this.lastZoom.out.w || rawY >= this.lastZoom.out.h) {
        throw new Error('Point outside zoom crop. ' + cuaErrorLine('STALE_STATE', false))
      }
      const mapped = mapZoomPointToLogical(Number(rawX), Number(rawY), this.lastZoom)
      rawX = mapped.x
      rawY = mapped.y
    }

    const hasXY = rawX != null && rawY != null && !isNaN(Number(rawX)) && !isNaN(Number(rawY))

    if (hasXY && (input.element_ref || typeof input.element_index === 'number')) {
      const shot = await this.capturedShot(false, capture)
      const selector = input.element_ref ? `element_ref=${String(input.element_ref)}` : `element_index=${input.element_index}`
      return {
        summary: `refusing mixed input target: ${selector} and coordinates were both supplied, and no input was sent. Omit the coordinates to act on the element, or omit ${selector} to act at the coordinates. action_sent=false ${cuaErrorLine('INVALID_APP', false)}`,
        shot
      }
    }

    let windowNote = ''
    if (input.window && String(input.window).trim()) {
      const wq = String(input.window).trim()
      const fw = await this.focusWindow(wq, false, false)
      if (fw.ok) {
        windowNote = ` [🪟 تم تفعيل «${fw.activeTitle || wq}» أولاً]`
        await sleep(120, signal)
      } else {
        throw new Error(`تعذّر تفعيل النافذة «${wq}». النافذة النشطة «${fw.activeTitle || 'سطح المكتب'}».`)
      }
    }

    let targetMatchedInfo = ''
    let target = hasXY ? this.toPhysical(Number(rawX), Number(rawY)) : null

    const DIRECT_KINDS = ['invoke_element', 'set_value', 'wait_for']
    if (input.target && String(input.target).trim() && !DIRECT_KINDS.includes(kind) && !(input.strategy === 'a11y' && (kind === 'scroll' || kind.includes('click')))) {
      const findStart = Date.now()
      const uiTarget = await this.findUiTarget(String(input.target))
      findMs = Date.now() - findStart
      if (uiTarget) {
        target = {
          physX: uiTarget.physX,
          physY: uiTarget.physY,
          clampedX: uiTarget.clampedX,
          clampedY: uiTarget.clampedY,
          nx: uiTarget.nx,
          ny: uiTarget.ny
        }
        targetMatchedInfo = ` [🎯 UIA: ${uiTarget.role} «${uiTarget.name}» @(${uiTarget.clampedX},${uiTarget.clampedY})]`
      } else if (!target) {
        const viaOcr = await this.ocrTarget(String(input.target).trim())
        if (viaOcr && 'error' in viaOcr) return { summary: viaOcr.error, shot: await this.capturedShot(false, capture) }
        if (viaOcr) {
          target = this.toPhysical(viaOcr.hit.cx, viaOcr.hit.cy)
          targetMatchedInfo = viaOcr.note
        }
      }
      if (!target) {
        const candidates = await this.inspectUiElements(25)
        const near = candidates
          .map((c) => c.name)
          .filter(Boolean)
          .slice(0, 12)
        const shot = await this.capturedShot(false, capture)
        return {
          summary:
            `لم يُعثر على عنصر واجهة باسم «${String(input.target).trim()}» ${cuaErrorLine('ELEMENT_UNAVAILABLE', false)} في النافذة «${this.state.activeWindowTitle || 'سطح المكتب'}».\n` +
            (near.length
              ? `العناصر التفاعلية المتاحة فعلياً الآن:\n` +
                near.map((n) => `  • ${n}`).join('\n') +
                `\nأو استعمل الإحداثيات المباشرة من اللقطة المرفقة (${this.logical.w}×${this.logical.h}).`
              : `لا توجد عناصر UIA قياسية في هذه النافذة — استعمل الإحداثيات المباشرة من اللقطة المرفقة (${this.logical.w}×${this.logical.h}).`),
          shot
        }
      }
    }

    const hasStart = rawStartX != null && rawStartY != null && !isNaN(Number(rawStartX)) && !isNaN(Number(rawStartY))
    const startTarget = hasStart ? this.toPhysical(Number(rawStartX), Number(rawStartY)) : null

    let pendingPose: RobotPoseName | undefined
    let glideMs = -1
    let glideSyncMs = 0
    const recordTrace = (
      detail?: string,
      hit?: Win32HitResult | null,
      pose?: RobotPoseName,
      opts?: {
        method?: ExecutionMethod
        usesSystemCursor?: boolean
        verified?: boolean
        point?: { x: number; y: number; nx: number; ny: number }
        source?: HandPoint['source']
      }
    ) => {
      const px = opts?.point ?? (target ? { x: target.clampedX, y: target.clampedY, nx: target.nx, ny: target.ny } : null)
      const usesSystemCursor = opts?.usesSystemCursor ?? actionUsesSystemCursor(kind, !!target)
      const method: ExecutionMethod =
        opts?.method ?? (usesSystemCursor ? 'physical' : kind === 'type' || kind === 'key' || kind === 'hold_key' ? 'physical' : 'none')
      const trace: ComputerActionTrace = {
        id: uid('act_'),
        execId,
        kind,
        x: px?.x ?? this.state.hand.x,
        y: px?.y ?? this.state.hand.y,
        nx: px?.nx ?? this.state.hand.nx,
        ny: px?.ny ?? this.state.hand.ny,
        startX: startTarget?.clampedX,
        startY: startTarget?.clampedY,
        startNx: startTarget?.nx,
        startNy: startTarget?.ny,
        text: input.text ?? input.key ?? input.target,
        detail,
        hitRole: hit?.role,
        hitName: hit?.name,
        pose: input.pose ?? pose ?? pendingPose,
        ms: Date.now() - actionStartMs,
        ts: Date.now(),
        method,
        usesSystemCursor,
        verified: opts?.verified
      }
      const mayMoveHand = !!opts?.point || actionUsesSystemCursor(kind, !!target)
      if (px && mayMoveHand) {
        const source: HandPoint['source'] =
          opts?.source ?? (method === 'uia-invoke' || method === 'uia-set-value' ? 'uia' : usesSystemCursor ? 'physical' : 'target')
        this.setHand(px.x, px.y, px.nx, px.ny, source, usesSystemCursor)
      } else if (!usesSystemCursor) {
        this.state.hand = { ...this.state.hand, usesSystemCursor: false }
      }
      this.state = { ...this.state, lastAction: trace, thought: this.describeActivity(kind, trace.text, trace.hitName, input.target) }
      this.broadcast()
    }

    const syncCursorFrom = (res: any) => {
      if (res && typeof res.x === 'number' && typeof res.y === 'number') {
        this.state.cursor = this.toLogical(res.x, res.y)
      }
    }

    if (!this.observed && !['screenshot', 'cursor_position', 'zoom', 'wait'].includes(kind)) {
      await this.screenshot(true)
    }

    const sig = actionSignature(kind, {
      ...input,
      x: target?.clampedX ?? rawX,
      y: target?.clampedY ?? rawY
    })
    const beforeFp = this.frameFp

    this.assertControl(actionEpoch, signal)
    const gate = this.cycleGuard.preflight(kind, target?.clampedX, target?.clampedY, sig)
    if (gate.blocked && POINTER_ACTIONS.has(kind)) {
      const where = describeAction(kind, target?.clampedX, target?.clampedY)
      log.warn(`[loop-guard] تكرر «${where}» في ${gate.unchangedRepeats} محاولات بلا تغيير مرئي`)
    }

    if (!target && !input.element_ref && input.element_index == null && ['left_click', 'click', 'double_click', 'triple_click', 'right_click', 'middle_click', 'left_mouse_down', 'left_mouse_up', 'scroll'].includes(kind)) {
      try {
        const cur = await win32Worker.call<any>('cursor')
        if (cur && typeof cur.x === 'number' && typeof cur.y === 'number') {
          if (cur.screenW && cur.screenH) {
            this.applyScreenSize(cur.screenW, cur.screenH)
            this.syncOriginPhys()
          }
          this.state.cursor = this.toLogical(cur.x, cur.y)
          target = this.toPhysical(this.state.cursor.x, this.state.cursor.y)
        }
      } catch {}
    }

    if (target) {
      const classified = input.pose ?? this.classifyElementPose(kind, target.clampedX, target.clampedY)
      if (classified) {
        pendingPose = classified
        this.setPose(classified, kind, { hasTarget: true })
      }
      glideMs = virtualGlideMs(this.state.hand.x, this.state.hand.y, target.clampedX, target.clampedY)
      if (kind !== 'left_click_drag' && kind !== 'drag' && !input.frame_id) {
        const trackDur = input.fast ? 80 : kind === 'left_mouse_down' || kind === 'left_mouse_up' ? GLIDE_MIN_MS : glideMs
        glideSyncMs = trackDur
        floatingHud.trackToPhysical(target.physX, target.physY, this.state.screenWidth, this.state.screenHeight, trackDur, pendingPose ?? input.pose ?? (ROBOT_ACTION_POSE[kind] === 'keyboard' ? 'pointer' : ''), kind)
      }
    }
    if (signal?.aborted) throw abortError()

    if (DIRECT_KINDS.includes(kind)) {
      const isInvoke = kind === 'invoke_element'
      const method: ExecutionMethod = isInvoke ? 'uia-invoke' : 'uia-set-value'
      let query = String(input.target ?? '').trim()
      let expectedPhys: { physX: number; physY: number } | undefined
      let handPoint: { x: number; y: number; nx: number; ny: number } | undefined
      let handTracked = false
      if (input.element_ref) {
        const resolvedRef = await this.resolveRef(String(input.element_ref))
        if ('error' in resolvedRef) {
          const shot = await this.capturedShot(false, capture)
          recordTrace(resolvedRef.error, null, input.pose ?? 'search', { method: 'none', usesSystemCursor: false })
          return { summary: resolvedRef.error + ' ' + cuaErrorLine('STALE_STATE', false), shot }
        }
        query = resolvedRef.snap.name.trim()
        const phys = this.toPhysical(resolvedRef.snap.cx, resolvedRef.snap.cy)
        expectedPhys = { physX: phys.physX, physY: phys.physY }
        handPoint = { x: phys.clampedX, y: phys.clampedY, nx: phys.nx, ny: phys.ny }
        handTracked = true
        floatingHud.trackToPhysical(phys.physX, phys.physY, this.state.screenWidth, this.state.screenHeight, 320, input.pose ?? '', kind)
      }
      if (!query && typeof input.element_index === 'number') {
        const resolvedIdx = await this.resolveElementForInput(input)
        if ('error' in resolvedIdx) {
          const shot = await this.capturedShot(false, capture)
          recordTrace(resolvedIdx.error, null, input.pose ?? 'search', { method: 'none', usesSystemCursor: false })
          return { summary: resolvedIdx.error, shot }
        }
        query = resolvedIdx.name
        expectedPhys = { physX: resolvedIdx.physCx, physY: resolvedIdx.physCy }
        handPoint = { x: resolvedIdx.logCx, y: resolvedIdx.logCy, nx: resolvedIdx.logCx / Math.max(1, this.logical.w), ny: resolvedIdx.logCy / Math.max(1, this.logical.h) }
        handTracked = true
        floatingHud.trackToPhysical(resolvedIdx.physCx, resolvedIdx.physCy, this.state.screenWidth, this.state.screenHeight, 320, input.pose ?? '', kind)
      }
      if (!query) {
        const shot = await this.capturedShot(false, capture)
        const msg = 'العملية المباشرة تتطلب target (اسم العنصر كما في inspect_ui) أو element_ref من أحدث فحص. لم يُنفَّذ شيء.'
        recordTrace(msg, null, input.pose ?? 'search', { method: 'none', usesSystemCursor: false, point: handPoint })
        return { summary: msg, shot }
      }

      if (kind === 'wait_for') {
        const cond = input.condition ?? 'exists'
        const timeoutMs = Math.min(60000, Math.max(250, Number(input.timeout_ms ?? (input.duration != null ? Number(input.duration) * 1000 : 8000)) || 8000))
        const waitStart = Date.now()
        let lastState: Win32ElementState | null = null
        let met = false
        let workerErr = ''
        while (Date.now() - waitStart < timeoutMs) {
          if (signal?.aborted) throw abortError()
          await this.waitWhilePaused(signal)
          if (signal?.aborted) throw abortError()
          const remainingMs = timeoutMs - (Date.now() - waitStart)
          if (remainingMs <= 0) break
          try {
            lastState = await this.elementState(query, expectedPhys, remainingMs)
          } catch (e) {
            workerErr = (e as Error).message
            break
          }
          const el = lastState.element
          const stale = lastState.stale === true
          met =
            cond === 'exists'
              ? !!lastState.found && !stale && el?.offscreen !== true
              : cond === 'enabled'
                ? !!lastState.found && !stale && el?.enabled === true && el?.offscreen !== true
                : !lastState.found || el?.offscreen === true || stale
          if (met) break
          const remain = timeoutMs - (Date.now() - waitStart)
          if (remain <= 0) break
          await sleep(Math.min(Date.now() - waitStart < 500 ? 75 : 200, remain), signal)
        }
        findMs = Date.now() - waitStart
        const el = lastState?.element
        if (el && typeof el.cx === 'number' && typeof el.cy === 'number') {
          handPoint = { x: el.cx, y: el.cy, nx: el.cx / Math.max(1, this.logical.w), ny: el.cy / Math.max(1, this.logical.h) }
          const physPt = this.toPhysical(el.cx, el.cy)
          floatingHud.trackToPhysical(physPt.physX, physPt.physY, this.state.screenWidth, this.state.screenHeight, 240, input.pose ?? 'search', kind)
        }
        const shot = await this.capturedShot(false, capture)
        const lastText = workerErr
          ? `تعذّر الاتصال بعامل UIA أثناء الانتظار: ${workerErr}`
          : lastState?.stale && el
            ? `العنصر تغيّر موضعه منذ المرجع: [${el.role}] «${el.name || query}» عند [${el.cx}, ${el.cy}]`
            : lastState?.found && el
              ? `موجود: [${el.role}] «${el.name || query}» enabled=${el.enabled === false ? 'false' : 'true'} offscreen=${el.offscreen === true ? 'true' : 'false'}`
              : `غير موجود في النافذة النشطة «${this.state.activeWindowTitle || 'سطح المكتب'}»`
        recordTrace(
          met ? `تحققت حالة «${cond}» للعنصر «${query}»` : `انتهت مهلة انتظار حالة «${cond}» للعنصر «${query}»`,
          null,
          input.pose ?? 'search',
          { method: 'none', usesSystemCursor: false, verified: met, point: handPoint }
        )
        return {
          summary: `⏳ انتظار «${query}» (شرط: ${cond}): ${met ? 'تحقق الشرط' : 'لم يتحقق الشرط خلال المهلة'} بعد ${findMs}ms. آخر حالة مرصودة: ${lastText}. | يد الروبوت: (${this.state.hand.x}, ${this.state.hand.y}) | مؤشر النظام لم يتحرك بفعل هذا الانتظار.${met ? '' : ' ' + cuaErrorLine(workerErr ? 'UIA_TIMEOUT' : 'VERIFY_MISMATCH', false)}`,
          shot
        }
      }

      const setText = String(input.value ?? input.text ?? '')
      if (!isInvoke && input.value == null && input.text == null) {
        const shot = await this.capturedShot(false, capture)
        const msg = 'set_value يتطلب حقل value (القيمة المراد تعيينها كاملة). لم يُنفَّذ شيء.'
        recordTrace(msg, null, input.pose ?? ROBOT_ACTION_POSE[kind] ?? 'pointer', { method: 'uia-set-value', usesSystemCursor: false, point: handPoint })
        return { summary: msg, shot }
      }
      if (!isInvoke && normalizeStrategy(input.strategy) === 'event') {
        const execStartEv = Date.now()
        let elHwnd = 0
        let elRole = ''
        let elPhysCx = expectedPhys?.physX ?? -1
        let elPhysCy = expectedPhys?.physY ?? -1
        let beforeValue: string | null = null
        if (input.element_ref) {
          const rr = await this.resolveRef(String(input.element_ref))
          if (!('error' in rr)) {
            elHwnd = rr.snap.hwnd ?? 0
            elRole = rr.snap.role
            beforeValue = rr.snap.value ?? null
            if (rr.snap.physCx != null) elPhysCx = rr.snap.physCx
            if (rr.snap.physCy != null) elPhysCy = rr.snap.physCy
          }
        }
        if (!elHwnd) {
          const winsEv = await this.listWindows().catch(() => [] as Win32WindowInfo[])
          elHwnd = winsEv.find((w) => w.focused)?.hwnd ?? 0
        }
        const doEventSet = async () => {
          if (elHwnd > 0 && elPhysCx >= 0) await this.focusSignature(elHwnd, elRole, query, elPhysCx, elPhysCy)
          else if (!await this.focusUiTarget(query)) throw new Error('Field not focused. ' + cuaErrorLine('ELEMENT_UNAVAILABLE', false))
          this.assertControl(actionEpoch, signal)
          await win32Worker.call('key', { key: 'ctrl+a', holdMs: 25 })
          await sleep(75, signal)
          this.assertControl(actionEpoch, signal)
          if (setText.length > 0) {
            await this.workerType(setText, false)
          } else {
            await win32Worker.call('key', { key: 'BackSpace', holdMs: 25 })
          }
        }
        if (elHwnd > 0) await this.foregroundKeyed(elHwnd, 'element_set_value:event', doEventSet)
        else await doEventSet()
        execMs = Date.now() - execStartEv
        let afterValue: string | null = null
        if (elHwnd > 0 && elPhysCx >= 0) {
          try {
            const resV = await uiWorker.call<{ result?: { found?: boolean; value?: string | null } | string }>(
              'elementValue',
              { hwnd: elHwnd, role: elRole, name: query, cx: elPhysCx, cy: elPhysCy },
              8000
            )
            const pv = resV?.result ? this.parseWorkerResult<{ found?: boolean; value?: string | null }>(resV.result) : null
            afterValue = typeof pv?.value === 'string' ? pv.value : null
          } catch {}
        }
        let verdict = classifyReplacementReadback(beforeValue, afterValue, setText)
        if (elHwnd > 0) {
          const cls = await this.classifyWindow(elHwnd, 'mouse_click')
          verdict = applyAxEchoSurfaceTrust(verdict, cls.host === 'chromium')
        }
        execMs = Date.now() - execStartEv
        const shotEv = await this.shotAfterAction(capture)
        recordTrace(
          `تعيين قيمة الحقل «${query}» عبر إدخال موثّق (strategy=event): readback=${verdict.verify}`,
          null,
          input.pose ?? ROBOT_ACTION_POSE[kind] ?? 'pointer',
          { method: 'uia-set-value', usesSystemCursor: false, verified: verdict.effect === 'confirmed', point: handPoint }
        )
        const baseEv =
          `عُيّنت قيمة الحقل «${query}» عبر مسار event الموثّق (تركيز العنصر ← Ctrl+A ← كتابة ← قراءة لاحقة). ` +
          `التحقق: ${verdict.verify === 'confirmed' ? 'تطابقت القراءة اللاحقة مع القيمة المطلوبة' : `readback=${verdict.verify} effect=${verdict.effect} — راجع اللقطة قبل أي تكرار`}. ` +
          `delivery={"path":"foreground_send_input","effect":"${verdict.effect}","attempts":[{"path":"foreground_send_input","dispatch_status":"sent"}],"escalated":false} | ⏱ تنفيذ=${execMs}ms إجمالي=${Date.now() - actionStartMs}ms`
        return { summary: await this.appendReturnState(baseEv, input), shot: shotEv }
      }
      const execStart = Date.now()
      let res: Win32DirectResult
      try {
        res = isInvoke ? await this.invokeUiElement(query, expectedPhys) : await this.setUiValue(query, setText, expectedPhys)
      } catch (e) {
        const shot = await this.capturedShot(false, capture)
        const msg = `تعذّر اتصال عامل UIA أثناء ${isInvoke ? 'التفعيل المباشر' : 'تعيين القيمة'} («${query}»): ${(e as Error).message}. هذا عطل اتصال بالعامل وليس غيابَ عنصر — لم يُؤكَّد تنفيذ أي أثر، فلا تكرر العملية حتى تتأكد بلقطة جديدة.\n[code=HELPER_UNAVAILABLE actionSent=unknown retry=screenshot_first]`
        recordTrace(msg, null, input.pose ?? ROBOT_ACTION_POSE[kind] ?? 'pointer', { method, usesSystemCursor: false, point: handPoint })
        return { summary: msg, shot }
      }
      execMs = Date.now() - execStart
      const fgNote =
        res.fgBefore != null && res.fgAfter != null && res.fgBefore !== res.fgAfter
          ? ` انتقل تركيز النافذة من «${res.fgBefore}» إلى «${res.fgAfter}».`
          : ''
      let statusText = ''
      let ambiguousList = ''
      if (res.status === 'ambiguous') {
        const els = await this.inspectUiElements(45).catch(() => [] as Win32UiElement[])
        const same = els.filter((e) => e.name === query || e.name.toLowerCase() === query.toLowerCase())
        ambiguousList = same.length
          ? `\nالمرشحون المتماثلون:\n${same.map((e) => `  • [${e.role}] «${e.name}» عند [${e.cx}, ${e.cy}]`).join('\n')}\nاستخدم coordinate مباشرة أو element_ref من inspect_ui للتمييز بينهم.`
          : ''
      }
      switch (res.status) {
        case 'invoked':
          statusText = `فُعّل العنصر «${query}» عبر InvokePattern مرة واحدة دون تحريك مؤشر النظام أو النقر الفيزيائي.${fgNote}`
          break
        case 'set':
          statusText = `عُيّنت قيمة الحقل «${query}» عبر ValuePattern دون كتابة فيزيائية ودون إرسال Enter. قراءة لاحقة: «${String(res.readBack ?? '').slice(0, 120)}» — مطابقة للقيمة المطلوبة: ${res.verified ? 'نعم' : 'لا'}.${fgNote}`
          break
        case 'unsupported':
          statusText = isInvoke
            ? `العنصر «${query}» لا يعلن دعم InvokePattern، لذلك لم يُنفَّذ أي تفعيل. البدائل المتاحة: نقرة فيزيائية عند مركزه (coordinate من inspect_ui أو left_click مع target) ستستخدم مؤشر النظام.`
            : `العنصر «${query}» لا يدعم ValuePattern القابل للكتابة، لذلك لم تُغيَّر قيمته. البديل: action=type مع target (كتابة فيزيائية تُحرّك مؤشر النظام عند الحقل) أو left_click في الحقل ثم type.`
          break
        case 'readonly':
          statusText = `الحقل «${query}» يدعم ValuePattern لكنه للقراءة فقط (IsReadOnly)، لذلك لم تُغيَّر قيمته. البديل إن أمكن: type عند الحقل إن كان قابلاً للتحرير بالكيبورد.`
          break
        case 'disabled':
          statusText = `العنصر «${query}» موجود لكنه معطّل حالياً، لذلك لم يُنفَّذ شيء. انتظر تمكينه (wait_for condition=enabled) أو اختر عنصراً آخر.`
          break
        case 'ambiguous':
          statusText = `وُجد أكثر من عنصر مطابق للاسم «${query}»، لذلك لم يُنفَّذ شيء حتى لا يقع الأثر على العنصر الخاطئ.${ambiguousList}`
          break
        case 'stale':
          statusText = `العنصر «${query}» تغيّر موضعه أو زال منذ أخذ المرجع [( ${res.element?.cx ?? ''}, ${res.element?.cy ?? ''} ) ببكسلات فيزيائية]، لذلك لم يُنفَّذ شيء على أي بديل. نفّذ inspect_ui من جديد.`
          break
        case 'notfound': {
          const pool = await this.inspectUiElements(150).catch(() => [] as Win32UiElement[])
          const near = closestUiNames(query, pool.map((e) => e.name), 6)
          statusText =
            `لا يوجد عنصر واجهة باسم «${query}» في النافذة النشطة «${activeWindowLabel(this.state.activeWindowTitle, this.state.activeWindowProcess)}».` +
            (near.length ? ` أقرب الأسماء الموجودة فعلاً: ${near.map((n) => `«${n}»`).join('، ')} — استعمل الاسم حرفياً.` : ' لا اسم قريب في النافذة النشطة؛ قد تكون قائمة منبثقة مفتوحة أو نافذة أخرى في المقدمة.') +
            ' نفّذ inspect_ui لرؤية العناصر الحالية الحقيقية ثم أعد المحاولة.'
          break
        }
        case 'timeout':
          statusText = `انتهت مهلة عامل UIA أثناء تنفيذ العملية على «${query}» — تعذّر التأكد هل وقع الأثر أم لا. لا تكرر العملية فوراً؛ خذ screenshot جديدة للتحقق من الحالة أولاً.`
          break
        case 'busy':
          statusText = `عامل UIA ما زال منشغلاً بعملية مباشرة سابقة على «${query}» لم تُؤكَّد نتيجتها بعد، لذلك لم يُنفَّذ شيء جديد. انتظر قليلاً ثم خذ screenshot جديدة للتحقق قبل أي محاولة.`
          break
        default:
          statusText = `فشلت العملية المباشرة على «${query}»: ${res.error || res.status}. لم يُؤكَّد أي أثر.`
      }
      const CODE_LINES: Record<string, string> = {
        unsupported: '[code=ACTION_UNAVAILABLE actionSent=false retry=physical_click_or_type]',
        readonly: '[code=NOT_SETTABLE actionSent=false retry=type]',
        disabled: '[code=ELEMENT_DISABLED actionSent=false retry=wait_for_enabled]',
        ambiguous: '[code=AMBIGUOUS_ELEMENT actionSent=false retry=inspect_ui]',
        stale: '[code=STALE_STATE actionSent=false retry=inspect_ui]',
        notfound: '[code=ELEMENT_UNAVAILABLE actionSent=false retry=inspect_ui]',
        timeout: '[code=UIA_TIMEOUT actionSent=unknown retry=screenshot_first]',
        busy: '[code=CONTROLLER_BUSY actionSent=false retry=wait_screenshot]'
      }
      const codeLine = CODE_LINES[res.status] ?? (res.status === 'invoked' || res.status === 'set' ? '' : '[code=INTERNAL actionSent=unknown retry=screenshot_first]')
      if (codeLine) statusText += `\n${codeLine}`
      const elPhys = res.element
      const executed = res.status === 'invoked' || res.status === 'set'
      if (elPhys && typeof elPhys.cx === 'number' && typeof elPhys.cy === 'number') {
        const lp = this.toLogical(elPhys.cx, elPhys.cy)
        handPoint = { x: lp.x, y: lp.y, nx: lp.nx, ny: lp.ny }
        if (!handTracked && ['invoked', 'set', 'unsupported', 'readonly', 'disabled', 'stale'].includes(res.status)) {
          floatingHud.trackToPhysical(
            elPhys.cx, elPhys.cy, this.state.screenWidth, this.state.screenHeight, 300, input.pose ?? '', kind,
            executed ? execId : undefined,
            res.status === 'set' ? res.verified === true : undefined
          )
        } else if (handTracked && executed) {
          floatingHud.emitTouch(execId, res.status === 'set' ? res.verified === true : undefined)
        }
      } else if (executed) {
        floatingHud.emitTouch(execId, res.status === 'set' ? res.verified === true : undefined)
      }
      const shotStart = Date.now()
      const shot = await this.shotAfterAction(capture)
      const shotMs = Date.now() - shotStart
      const deltaNow = compareFingerprints(beforeFp, this.frameFp)
      const post = res.post
      const postChanged = res.status === 'invoked' && post ? post.enabled !== res.element?.enabled : false
      directVerified =
        res.status === 'invoked'
          ? deltaNow.changed || postChanged === true
          : res.status === 'set'
            ? res.verified === true
            : undefined
      const verifyNote =
        res.status === 'invoked' || res.status === 'set'
          ? directVerified
            ? ' التحقق: وقع أثر مرئي أو تطابقت قراءة العنصر اللاحقة.'
            : res.status === 'set'
              ? ' التحقق: تعذّر تأكيد مطابقة القيمة من القراءة اللاحقة — راجع اللقطة.'
              : ' التحقق: تعذّر التحقق من أثر مرئي؛ راجع اللقطة قبل أي تكرار.'
          : ''
      recordTrace(statusText, null, input.pose ?? ROBOT_ACTION_POSE[kind] ?? 'pointer', {
        method,
        usesSystemCursor: false,
        verified: directVerified,
        point: handPoint
      })
      const totalMs = Date.now() - actionStartMs
      return {
        summary: `${statusText}${verifyNote} | يد الروبوت: (${this.state.hand.x}, ${this.state.hand.y}) من مصدر ${this.state.hand.source} | مؤشر النظام بقي عند (${shot.cursorX}, ${shot.cursorY}) | ⏱ إيجاد=${findMs}ms تنفيذ=${execMs}ms لقطة=${shotMs}ms إجمالي=${totalMs}ms`,
        shot
      }
    }

    {
      const strategy = normalizeStrategy(input.strategy)
      const clickKinds = new Set(['left_click', 'click', 'double_click', 'triple_click', 'right_click', 'middle_click'])
      if (
        (clickKinds.has(kind) || kind === 'repeat_click' || kind === 'click_sequence' || kind === 'left_click_drag' || kind === 'drag') &&
        input.modifiers !== undefined
      ) {
        const chords = normalizeModifiers(input.modifiers, kind)
        if (!chords.ok) {
          const shot = await this.capturedShot(false, capture)
          return { summary: `${chords.error ?? 'invalid modifiers'} ${cuaErrorLine('PERMISSION_DENIED', false)}`, shot }
        }
        if (chords.chord) {
          const shot = await this.capturedShot(false, capture)
          return {
            summary: `click/drag modifiers '${chords.chord}' require held-modifier delivery, which this build cannot perform (the worker click primitive carries no modifier chord); nothing was sent — a modifier-less click would be the wrong action. Use element activation (perform_action/invoke_element) or keyboard shortcuts (key/type) instead. ${cuaErrorLine('ACTION_UNAVAILABLE', false)}`,
            shot
          }
        }
      }
      let precise: { hwnd: number; pid: number } | null = null
      if (input.app_ref || typeof input.window_id === 'number') {
        const resolvedPrecise = await this.resolveWindowForAppRef(input.app_ref ?? { window_id: input.window_id }, false)
        if ('error' in resolvedPrecise) {
          const shot = await this.capturedShot(false, capture)
          return { summary: resolvedPrecise.error, shot }
        }
        precise = { hwnd: resolvedPrecise.hwnd, pid: resolvedPrecise.pid }
        if ('fallback' in resolvedPrecise && resolvedPrecise.fallback) {
          const shot = await this.capturedShot(false, capture)
          return {
            summary: `The requested window is gone; refusing to retarget this action to a different window of the same app (window ${resolvedPrecise.hwnd}). Call list_windows or get_app_state and retry with a fresh window_id. ${cuaErrorLine('STALE_STATE', false)}`,
            shot
          }
        }
      }
      const frame = this.frameForInput(input, precise)
      if (input.frame_id && !frame) {
        const shot = await this.capturedShot(false, capture)
        return {
          summary: `frame ${input.frame_id} is stale or unknown (evicted or from a previous session); nothing was sent. Take a new screenshot or get_app_state and resubmit coordinates from the new raster. ${cuaErrorLine('STALE_STATE', false)}`,
          shot
        }
      }
      if (frame) {
        if ((precise && (precise.hwnd !== frame.hwnd || precise.pid !== frame.pid)) ||
            (hasXY && (Number(rawX) < 0 || Number(rawY) < 0 || Number(rawX) >= frame.rasterW || Number(rawY) >= frame.rasterH))) {
          throw new Error('Window or point does not match frame. ' + cuaErrorLine('STALE_STATE', false))
        }
        const valid = await this.validateFrame(frame)
        if (!valid.ok) {
          const shot = await this.capturedShot(false, capture)
          return { summary: valid.error, shot }
        }
        precise = { hwnd: frame.hwnd, pid: frame.pid }
        if (hasXY) {
          const physPt = this.mapFramePoint(frame, Number(rawX), Number(rawY))
          const logPt = this.toLogical(physPt.physX, physPt.physY)
          target = { physX: physPt.physX, physY: physPt.physY, clampedX: logPt.x, clampedY: logPt.y, nx: logPt.nx, ny: logPt.ny }
          floatingHud.trackToPhysical(physPt.physX, physPt.physY, this.state.screenWidth, this.state.screenHeight, 200, input.pose ?? '', kind)
        }
      }
      const pressElementLadder = async (
        el: ResolvedElement,
        count: number,
        button: string
      ): Promise<{ ok: boolean; outcome: string; delivery: DeliveryReceipt | null }> => {
        const ladder =
          button === 'right'
            ? ['expand', 'legacy']
            : count === 2
              ? ['invoke_double']
              : el.hasMenu
                ? ['expand', 'invoke', 'toggle', 'select', 'legacy']
                : ['invoke', 'toggle', 'select', 'expand', 'legacy']
        let delivery: DeliveryReceipt | null = null
        let outcome = 'pattern_absent'
        for (const rung of ladder) {
          let callRes: { result?: string } | null = null
          try {
            const res = await uiWorker.call<{ result?: { result?: string } | string }>(
              'patternCall',
              { hwnd: el.hwnd, role: el.role, name: el.name, cx: el.physCx, cy: el.physCy, rung },
              12000
            )
            callRes = res?.result ? this.parseWorkerResult<{ result?: string }>(res.result) : null
          } catch {
            callRes = { result: 'timeout' }
          }
          outcome = callRes?.result ?? 'error'
          delivery = appendAttempt(delivery, {
            path: 'ax',
            dispatch_status: outcome === 'invoked' ? 'sent' : outcome === 'timeout' ? 'possibly_sent' : 'not_sent',
            reason: `${rung}:${outcome}`
          })
          if (outcome === 'invoked') break
          if (outcome === 'pattern_absent') continue
          break
        }
        return { ok: outcome === 'invoked', outcome, delivery }
      }
      const foregroundClickAt = async (
        physX: number,
        physY: number,
        button: string,
        count: number,
        hwndForGate: number | null
      ): Promise<{ delivery: DeliveryReceipt; placed: boolean; interfered: boolean }> => {
        const doClick = async () => {
          const res = await win32Worker.call<{ hit?: Win32HitResult | null; placed?: boolean; interfered?: boolean }>('click', {
            button,
            x: physX,
            y: physY,
            count,
            moveMs: 0
          })
          syncCursorFrom(res)
          return res
        }
        const clickRes = hwndForGate ? await this.foregroundKeyed(hwndForGate, 'click', doClick) : await doClick()
        const placed = clickRes?.placed !== false
        const interfered = clickRes?.interfered === true
        let delivery = appendAttempt(null, { path: 'foreground_send_input', dispatch_status: 'not_sent', reason: 'entry' })
        delivery = appendAttempt(delivery, { path: 'foreground_send_input', dispatch_status: placed ? 'sent' : 'not_sent', ...(placed ? {} : { reason: 'unplaced' }) })
        return { delivery: finalizeDelivery(delivery) as DeliveryReceipt, placed, interfered }
      }
      const hasElementAddress =
        typeof input.element_index === 'number' || !!input.element_ref || (strategy === 'a11y' && !!input.target)
      if (clickKinds.has(kind) && hasElementAddress) {
        const button =
          kind === 'right_click' ? 'right' : kind === 'middle_click' ? 'middle' : 'left'
        const count = kind === 'double_click' ? 2 : kind === 'triple_click' ? 3 : 1
        const resolvedEl = await this.resolveElementForInput(input)
        if ('error' in resolvedEl) {
          const shot = await this.capturedShot(false, capture)
          return { summary: resolvedEl.error, shot }
        }
        precise = { hwnd: resolvedEl.hwnd, pid: resolvedEl.pid }
        const duration = input.fast ? GLIDE_MIN_MS : virtualGlideMs(this.state.hand.x, this.state.hand.y, resolvedEl.logCx, resolvedEl.logCy)
        floatingHud.trackToPhysical(resolvedEl.physCx, resolvedEl.physCy, this.state.screenWidth, this.state.screenHeight, duration, input.pose ?? 'pointer', kind)
        if (!input.fast) await sleep(duration, signal)
        this.assertControl(actionEpoch, signal)
        const point = { x: resolvedEl.logCx, y: resolvedEl.logCy, nx: resolvedEl.logCx / this.logical.w, ny: resolvedEl.logCy / this.logical.h }
        const modifiersNorm = normalizeModifiers(input.modifiers, kind)
        if (!modifiersNorm.ok) {
          const shot = await this.capturedShot(false, capture)
          return { summary: `${modifiersNorm.error ?? 'invalid modifiers'} ${cuaErrorLine('PERMISSION_DENIED', false)}`, shot }
        }
        if (strategy === 'event' || modifiersNorm.chord) {
          if (strategy === 'event') {
            const ctx = await this.windowContext(resolvedEl.hwnd)
            if (resolvedEl.hwnd > 0 && ctx && !ctx.focused) {
              const shot = await this.capturedShot(false, capture)
              return {
                summary: `click: strategy=event requires the target window (pid ${resolvedEl.pid}) in the foreground; nothing was sent. Act on an element index with strategy=a11y instead, which works on a background app. ${cuaErrorLine('FOREGROUND_REQUIRED', false)}`,
                shot
              }
            }
          }
          let clickPhysX = resolvedEl.physCx
          let clickPhysY = resolvedEl.physCy
          if (resolvedEl.hwnd > 0 && resolvedEl.name) {
            const probeResult: { refused: string | null } = { refused: null }
            const probePlacement = async () => {
              try {
                const st = await this.elementState(resolvedEl.name, { physX: clickPhysX, physY: clickPhysY })
                if (!st.found || (st.matches ?? 0) > 1) {
                  probeResult.refused = st.found
                    ? `click: element «${resolvedEl.name}» is ambiguous in its window right now; nothing was clicked. Re-observe with get_app_state or inspect_ui and act on an element index. ${cuaErrorLine('AMBIGUOUS_APP', false)}`
                    : `click: element «${resolvedEl.name}» no longer exists in its window; nothing was clicked at the stale scanned position. Re-observe with get_app_state or inspect_ui. ${cuaErrorLine('ELEMENT_UNAVAILABLE', false)}`
                  return
                }
                if (st.element && typeof st.element.cx === 'number' && typeof st.element.cy === 'number') {
                  const onPrimary =
                    resolvedEl.physCx >= this.originPhysX &&
                    resolvedEl.physCx <= this.originPhysX + this.state.screenWidth - 1 &&
                    resolvedEl.physCy >= this.originPhysY &&
                    resolvedEl.physCy <= this.originPhysY + this.state.screenHeight - 1
                  if (onPrimary) {
                    const refreshed = this.toPhysical(st.element.cx, st.element.cy)
                    clickPhysX = refreshed.physX
                    clickPhysY = refreshed.physY
                  }
                }
              } catch (error) {
                probeResult.refused = String(error) + ' ' + cuaErrorLine('ELEMENT_UNAVAILABLE', false)
              }
            }
            await this.foregroundKeyed(resolvedEl.hwnd, 'click', probePlacement)
            if (probeResult.refused) {
              const shot = await this.capturedShot(false, capture)
              return { summary: probeResult.refused, shot }
            }
          }
          const fgClick = await foregroundClickAt(clickPhysX, clickPhysY, button, count, resolvedEl.hwnd || null)
          const shot = await this.shotAfterAction(capture)
          if (!fgClick.placed) {
            recordTrace(`تعذّر وضع المؤشر عند العنصر «${resolvedEl.name}» — لم يُنفَّذ النقر`, null, input.pose ?? 'pointer', { verified: false })
            return { summary: `click: could not place the system cursor at element «${resolvedEl.name}» (${resolvedEl.logCx}, ${resolvedEl.logCy}), so nothing was clicked — the user may be moving the mouse right now. delivery=${JSON.stringify(fgClick.delivery)} ${cuaErrorLine('ELEMENT_UNAVAILABLE', false)}`, shot }
          }
          floatingHud.emitTouch(execId)
          recordTrace(`نقر فيزيائي عند عنصر «${resolvedEl.name}»`, null, input.pose ?? 'pointer', { point })
          const base = `نُقر (${button} ×${count}) عند العنصر «${resolvedEl.name}» [${resolvedEl.role}] عند (${resolvedEl.logCx}, ${resolvedEl.logCy}) عبر foreground SendInput.${fgClick.interfered ? ' ⚠ حرّك المستخدم الماوس أثناء النقر فقد يخطئ الموضع.' : ''} delivery=${JSON.stringify(fgClick.delivery)}`
          return { summary: await this.appendReturnState(base, input), shot }
        }
        const pressed = await pressElementLadder(resolvedEl, count, button)
        const shot = await this.shotAfterAction(capture)
        if (!pressed.ok) {
          const code = pressed.outcome === 'timeout' ? 'TIMEOUT' : pressed.outcome === 'notfound' ? 'ELEMENT_UNAVAILABLE' : 'ACTION_UNAVAILABLE'
          return {
            summary: `click (a11y) على «${resolvedEl.name}»: تعذّر التفعيل عبر أي نمط UIA (outcome=${pressed.outcome}). delivery=${JSON.stringify(pressed.delivery)} ${cuaErrorLine(code, pressed.outcome === 'timeout' ? 'unknown' : false)}`,
            shot
          }
        }
        floatingHud.emitTouch(execId)
        recordTrace(`تفعيل العنصر «${resolvedEl.name}» عبر UIA دون مؤشر النظام`, null, input.pose ?? 'pointer', { method: 'uia-invoke', usesSystemCursor: false, point })
        const base = `فُعّل العنصر «${resolvedEl.name}» [${resolvedEl.role}] عند (${resolvedEl.logCx}, ${resolvedEl.logCy}) عبر مسار AX دون مؤشر النظام. delivery=${JSON.stringify(pressed.delivery)}`
        return { summary: await this.appendReturnState(base, input), shot }
      }
      if (clickKinds.has(kind) && precise && !input.modifiers && strategy !== 'a11y') {
        const button =
          kind === 'right_click' ? 'right' : kind === 'middle_click' ? 'middle' : 'left'
        const count = kind === 'double_click' ? 2 : kind === 'triple_click' ? 3 : 1
        const physX = target ? target.physX : -1
        const physY = target ? target.physY : -1
        if (physX >= 0 && physY >= 0) {
          const ctx0 = await this.windowContext(precise.hwnd)
          if (strategy === 'event' && ctx0 && !ctx0.focused) {
            const shot = await this.capturedShot(false, capture)
            return {
              summary: `click: strategy=event requires the target window in the foreground; nothing was sent. Use strategy=a11y on an element index, or retry with strategy=auto to activate the window first. ${cuaErrorLine('FOREGROUND_REQUIRED', false)}`,
              shot
            }
          }
          if (!input.fast) {
            await sleep(glideMs, signal)
            this.assertControl(actionEpoch, signal)
          }
          const classified = await this.classifyWindow(precise.hwnd, 'mouse_click')
          let delivery: DeliveryReceipt | null = null
          const plainSingle = (button === 'left' || button === 'middle') && count === 1
          const foregroundReturn = async (reason: string) => {
            delivery = appendAttempt(delivery, { path: 'foreground_send_input', dispatch_status: 'not_sent', reason })
            const fgClick = await foregroundClickAt(physX, physY, button, count, precise?.hwnd ?? null)
            const shot = await this.shotAfterAction(capture)
            if (!fgClick.placed) {
              delivery = appendAttempt(delivery, { path: 'foreground_send_input', dispatch_status: 'not_sent', reason: 'unplaced' })
              return {
                summary: `click: could not place the system cursor at (${target?.clampedX}, ${target?.clampedY}), so nothing was clicked — the user may be moving the mouse right now. delivery=${JSON.stringify(finalizeDelivery(delivery))} ${cuaErrorLine('ELEMENT_UNAVAILABLE', false)}`,
                shot
              }
            }
            delivery = appendAttempt(delivery, { path: 'foreground_send_input', dispatch_status: 'sent' })
            floatingHud.emitTouch(execId)
            this.state.stats = { ...this.state.stats, clicks: this.state.stats.clicks + count }
            const base = `نُقر (${button} ×${count}) عند (${target?.clampedX}, ${target?.clampedY}) عبر foreground SendInput (نافذة pid ${precise?.pid}).${fgClick.interfered ? ' ⚠ حرّك المستخدم الماوس أثناء النقر فقد يخطئ الموضع.' : ''} delivery=${JSON.stringify(finalizeDelivery(delivery))}`
            return { summary: await this.appendReturnState(base, input), shot }
          }
          const host = classified.host
          if (host === 'winui3_exempt' && (button !== 'left' || count > 1)) {
            delivery = appendAttempt(delivery, { path: 'post_message', dispatch_status: 'not_sent', reason: 'background_gesture_unreachable' })
            return await foregroundReturn('prefers_foreground')
          }
          if (host === 'embedded_chromium_wpf' && button === 'right') {
            delivery = appendAttempt(delivery, { path: 'post_message', dispatch_status: 'not_sent', reason: 'background_gesture_unreachable' })
            return await foregroundReturn('prefers_foreground')
          }
          if (strategy === 'event') {
            return await foregroundReturn('explicit_event')
          }
          const postClickAttempt = async (): Promise<'sent' | 'failed' | 'possibly'> => {
            delivery = appendAttempt(delivery, { path: 'post_message', dispatch_status: 'not_sent', reason: 'entry' })
            try {
              const res = await win32Worker.call<{ result?: { ok?: boolean; error?: string } | string }>(
                'postClick',
                { hwnd: precise?.hwnd, x: physX, y: physY, button, count },
                8000
              )
              const parsed = res?.result ? this.parseWorkerResult<{ ok?: boolean; error?: string }>(res.result) : null
              if (parsed?.ok) {
                delivery = appendAttempt(delivery, { path: 'post_message', dispatch_status: 'sent' })
                return 'sent'
              }
              const err = parsed?.error ?? 'failed'
              if (err.startsWith('possibly')) {
                delivery = appendAttempt(delivery, { path: 'post_message', dispatch_status: 'possibly_sent', reason: err })
                return 'possibly'
              }
              delivery = appendAttempt(delivery, { path: 'post_message', dispatch_status: 'not_sent', reason: err })
              return 'failed'
            } catch {
              delivery = appendAttempt(delivery, { path: 'post_message', dispatch_status: 'possibly_sent', reason: 'threw' })
              return 'possibly'
            }
          }
          if (host === 'chromium' && button === 'left' && count === 1) {
            const posted = await postClickAttempt()
            if (posted === 'sent') {
              const shot = await this.shotAfterAction(capture)
              floatingHud.emitTouch(execId)
              this.state.stats = { ...this.state.stats, clicks: this.state.stats.clicks + 1 }
              const base = `نُقر أيسر عند (${target?.clampedX}, ${target?.clampedY}) عبر PostMessage في الخلفية دون سرقة التركيز. delivery=${JSON.stringify(finalizeDelivery(delivery))}`
              return { summary: await this.appendReturnState(base, input), shot }
            }
            if (posted === 'possibly') {
              const shot = await this.shotAfterAction(capture)
              return {
                summary: `click possibly landed via background delivery; do not replay. Re-observe before retrying. delivery=${JSON.stringify(finalizeDelivery(delivery))} ${cuaErrorLine('ELEMENT_UNAVAILABLE', true)}`,
                shot
              }
            }
            return await foregroundReturn('post_message_failed')
          }
          if (plainSingle) {
            delivery = appendAttempt(delivery, { path: 'ax', dispatch_status: 'not_sent', reason: 'hit_test_entry' })
            let hitResult = 'miss'
            try {
              const res = await win32Worker.call<{ result?: { result?: string } | string }>('hitTestInvoke', { x: physX, y: physY }, 8000)
              hitResult = res?.result ? (this.parseWorkerResult<{ result?: string }>(res.result).result ?? 'miss') : 'miss'
            } catch {
              hitResult = 'possibly_sent'
            }
            if (hitResult === 'invoked') {
              delivery = appendAttempt(delivery, { path: 'ax', dispatch_status: 'sent' })
              const shot = await this.shotAfterAction(capture)
              floatingHud.emitTouch(execId)
              this.state.stats = { ...this.state.stats, clicks: this.state.stats.clicks + 1 }
              const base = `نُقر عند (${target?.clampedX}, ${target?.clampedY}) عبر AX hit-test invoke دون مؤشر النظام. delivery=${JSON.stringify(finalizeDelivery(delivery))}`
              return { summary: await this.appendReturnState(base, input), shot }
            }
            if (hitResult === 'miss') {
              delivery = appendAttempt(delivery, { path: 'ax', dispatch_status: 'not_sent', reason: 'miss' })
            } else {
              const possibly = hitResult === 'timeout' || hitResult === 'possibly_sent'
              delivery = appendAttempt(delivery, { path: 'ax', dispatch_status: possibly ? 'possibly_sent' : 'not_sent', reason: hitResult })
              const shot = await this.shotAfterAction(capture)
              return {
                summary: `click: the accessibility hit-test could not complete (${hitResult}); action_sent=${possibly ? 'possibly' : 'false'}. Retry after the current job settles or re-observe the target. delivery=${JSON.stringify(finalizeDelivery(delivery))} ${cuaErrorLine('ELEMENT_UNAVAILABLE', possibly ? true : false)}`,
                shot
              }
            }
          }
          if (classified.delivery === 'dropped') {
            delivery = appendAttempt(delivery, { path: 'post_message', dispatch_status: 'not_sent', reason: `droppable_${host}` })
            return await foregroundReturn('droppable_host')
          }
          const posted2 = await postClickAttempt()
          if (posted2 === 'sent') {
            const shot = await this.shotAfterAction(capture)
            floatingHud.emitTouch(execId)
            this.state.stats = { ...this.state.stats, clicks: this.state.stats.clicks + count }
            const base = `نُقر (${button} ×${count}) عند (${target?.clampedX}, ${target?.clampedY}) عبر PostMessage في الخلفية دون سرقة التركيز. delivery=${JSON.stringify(finalizeDelivery(delivery))}`
            return { summary: await this.appendReturnState(base, input), shot }
          }
          if (posted2 === 'possibly') {
            const shot = await this.shotAfterAction(capture)
            return {
              summary: `click possibly landed via background delivery; do not replay. Re-observe before retrying. delivery=${JSON.stringify(finalizeDelivery(delivery))} ${cuaErrorLine('ELEMENT_UNAVAILABLE', true)}`,
              shot
            }
          }
          return await foregroundReturn('post_message_failed')
        }
      }
      if (kind === 'scroll' && hasElementAddress) {
        const resolvedEl = await this.resolveElementForInput(input)
        if ('error' in resolvedEl) {
          const shot = await this.capturedShot(false, capture)
          return { summary: resolvedEl.error, shot }
        }
        precise = { hwnd: resolvedEl.hwnd, pid: resolvedEl.pid }
        if (strategy === 'event') {
          const ctx = await this.windowContext(resolvedEl.hwnd)
          if (resolvedEl.hwnd > 0 && ctx && !ctx.focused) {
            const shot = await this.capturedShot(false, capture)
            return {
              summary: `scroll: strategy=event requires the target window in the foreground; nothing was sent. ${cuaErrorLine('FOREGROUND_REQUIRED', false)}`,
              shot
            }
          }
        } else {
          const amtVerdict = validateScrollAmount(input.amount)
          if (!amtVerdict.ok) {
            const shot = await this.capturedShot(false, capture)
            return { summary: `${amtVerdict.error} ${cuaErrorLine('PERMISSION_DENIED', false)}`, shot }
          }
          const dir = input.direction ?? 'down'
          const res = await uiWorker.call<{ result?: { status?: string } | string }>(
            'elementScroll',
            { hwnd: resolvedEl.hwnd, role: resolvedEl.role, name: resolvedEl.name, cx: resolvedEl.physCx, cy: resolvedEl.physCy, direction: dir, amount: Math.max(1, amtVerdict.amount) },
            8000
          )
          const parsed = res?.result ? this.parseWorkerResult<{ status?: string }>(res.result) : null
          const shot = await this.shotAfterAction(capture)
          if (parsed?.status !== 'scrolled') {
            return {
              summary: `element_scroll: no scrollable container in the element's ancestor chain (or the axis is not scrollable). action_sent=false. Use strategy=event for a raw coordinate scroll, or target an element inside a scrollable list. ${cuaErrorLine('ACTION_UNAVAILABLE', false)}`,
              shot
            }
          }
          floatingHud.emitTouch(execId)
          const base = `مُرّر داخل عنصر «${resolvedEl.name}» بالاتجاه ${dir} عبر ScrollItemPattern دون مؤشر النظام.`
          return { summary: await this.appendReturnState(base, input), shot }
        }
      } else if (kind === 'scroll' && precise && strategy === 'auto') {
        const classified = await this.classifyWindow(precise.hwnd, 'mouse_scroll')
        if (classified.host === 'wpf' || classified.host === 'winui3_exempt') {
          const dir = input.direction ?? 'down'
          const amt = Math.max(1, Math.min(60, Number(input.amount) || 3))
          const pages = Math.max(1, Math.round(amt / 3))
          const px = target ? target.physX : -1
          const py = target ? target.physY : -1
          const res = await win32Worker.call<{ result?: { ok?: boolean; error?: string } | string }>(
            'postScroll',
            { hwnd: precise.hwnd, direction: dir, pages, x: px, y: py },
            8000
          ).catch(() => null)
          const parsed = res?.result ? this.parseWorkerResult<{ ok?: boolean; error?: string }>(res.result) : null
          if (parsed?.ok) {
            const shot = await this.shotAfterAction(capture)
            floatingHud.emitTouch(execId)
            let delivery = appendAttempt(null, { path: 'post_message', dispatch_status: 'not_sent', reason: 'entry' })
            delivery = appendAttempt(delivery, { path: 'post_message', dispatch_status: 'sent' })
            const base = `مُرّر بالاتجاه ${dir} (${amt}) عبر PostMessage في الخلفية. delivery=${JSON.stringify(finalizeDelivery(delivery))}`
            return { summary: await this.appendReturnState(base, input), shot }
          }
        }
      } else if (kind === 'scroll' && precise && strategy === 'event') {
        const ctx = await this.windowContext(precise.hwnd)
        if (!ctx?.focused) {
          const shot = await this.capturedShot(false, capture)
          return {
            summary: `scroll: strategy=event requires the target window in the foreground; nothing was sent. ${cuaErrorLine('FOREGROUND_REQUIRED', false)}`,
            shot
          }
        }
      }
      if ((kind === 'left_click_drag' || kind === 'drag') && precise && strategy === 'auto' && !input.modifiers) {
        const classified = await this.classifyWindow(precise.hwnd, 'mouse_move')
        const dropped = classified.delivery === 'dropped' || classified.host === 'winui3_exempt' || classified.host === 'wpf' || classified.host === 'vcl'
        if (!dropped && target) {
          const endPhys = { x: target.physX, y: target.physY }
          const startPhys = startTarget
            ? { x: startTarget.physX, y: startTarget.physY }
            : frame && Array.isArray(input.path) && input.path.length >= 2
              ? (() => { const p = this.mapFramePoint(frame, Number(input.path?.[0]?.[0]), Number(input.path?.[0]?.[1])); return { x: p.physX, y: p.physY } })()
              : (() => { const hp = this.toPhysical(this.state.hand.x, this.state.hand.y); return { x: hp.physX, y: hp.physY } })()
          if (frame || startTarget || Array.isArray(input.path)) {
            const res = await win32Worker.call<{ result?: { ok?: boolean } | string }>(
              'postDrag',
              { hwnd: precise.hwnd, x1: startPhys.x, y1: startPhys.y, x2: endPhys.x, y2: endPhys.y },
              8000
            ).catch(() => null)
            const parsed = res?.result ? this.parseWorkerResult<{ ok?: boolean }>(res.result) : null
            if (parsed?.ok) {
              const shot = await this.shotAfterAction(capture)
              floatingHud.emitTouch(execId)
              let delivery = appendAttempt(null, { path: 'post_message', dispatch_status: 'not_sent', reason: 'entry' })
              delivery = appendAttempt(delivery, { path: 'post_message', dispatch_status: 'sent' })
              const base = `سُحب في الخلفية عبر PostMessage من (${startPhys.x}, ${startPhys.y}) إلى (${endPhys.x}, ${endPhys.y}) دون سرقة التركيز. delivery=${JSON.stringify(finalizeDelivery(delivery))}`
              return { summary: await this.appendReturnState(base, input), shot }
            }
          }
        }
      } else if ((kind === 'left_click_drag' || kind === 'drag') && precise && strategy === 'event') {
        const ctx = await this.windowContext(precise.hwnd)
        if (ctx && !ctx.focused) {
          const shot = await this.capturedShot(false, capture)
          return {
            summary: `drag: strategy=event requires the target window in the foreground; nothing was sent. ${cuaErrorLine('FOREGROUND_REQUIRED', false)}`,
            shot
          }
        }
      }
      const KEY_VOCAB = new Set([
        ...BROKER_KEY_CHORD_KEYS,
        'win', 'super', 'meta', 'cmd', 'command', 'ctrl', 'control', 'alt', 'shift', 'menu', 'return', 'enter', 'kp_enter', 'esc', 'escape', 'tab', 'space', ' ', 'backspace', 'delete', 'del', 'home', 'end', 'pageup', 'pagedown', 'prior', 'next', 'up', 'down', 'left', 'right', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'plus', 'minus', '=', '-', '.', ',', '/', '\\', ';', "'", '[', ']', '`', '*'
      ])
      if ((kind === 'key' || kind === 'hold_key') && (input.key || input.text)) {
        const rawChord = String(input.key ?? input.text ?? '')
        const normalizedChord = normalizeKeyChord(rawChord, 'win32')
        const tokens = normalizedChord.split('+').map((t) => t.trim().toLowerCase()).filter(Boolean)
        const unknownTok = tokens.find((t) => !KEY_VOCAB.has(t) && !/^[a-z0-9]$/i.test(t) && !/^f\d{1,2}$/i.test(t))
        if (unknownTok) {
          const shot = await this.capturedShot(false, capture)
          return {
            summary: `key contains unsupported key token '${unknownTok}'. action_sent=false. ${cuaErrorLine('PERMISSION_DENIED', false)}`,
            shot
          }
        }
        const validated = validateKeyChord(normalizedChord, kind)
        if (!validated.ok) {
          const shot = await this.capturedShot(false, capture)
          return { summary: `${validated.error ?? 'invalid key chord'} ${cuaErrorLine('PERMISSION_DENIED', false)}`, shot }
        }
        input.key = normalizedChord
        if (precise && strategy === 'event') {
          const ctxEv = await this.windowContext(precise.hwnd)
          if (ctxEv && !ctxEv.focused) {
            const shot = await this.capturedShot(false, capture)
            return { summary: `key: strategy=event requires the target window in the foreground; nothing was sent. ${cuaErrorLine('FOREGROUND_REQUIRED', false)}`, shot }
          }
        }
        if (precise && strategy !== 'event') {
          const repeats = Math.max(1, Math.min(20, Math.round(Number(input.repeat ?? 1)) || 1))
          const single = tokens.length === 1 && kind === 'key'
          if (single) {
            const tok = tokens[0]
            let postedCount = 0
            let delivery: DeliveryReceipt | null = appendAttempt(null, { path: 'post_message', dispatch_status: 'not_sent', reason: 'entry' })
            try {
              for (let r = 0; r < repeats; r++) {
                const res = await win32Worker.call<{ result?: { ok?: boolean; error?: string } | string }>(
                  'postKey',
                  { hwnd: precise.hwnd, key: tok },
                  8000
                )
                const parsed = res?.result ? this.parseWorkerResult<{ ok?: boolean; error?: string }>(res.result) : null
                if (!parsed?.ok) break
                postedCount++
                if (r + 1 < repeats) await sleep(Math.min(5000, Number(input.repeat_gap_ms ?? 120) || 120), signal)
              }
            } catch {}
            if (postedCount > 0) {
              delivery = appendAttempt(delivery, { path: 'post_message', dispatch_status: 'sent' })
              const shot = await this.shotAfterAction(capture)
              recordTrace(`مفتاح ${tok} ×${postedCount} عبر PostMessage في الخلفية`, null, input.pose ?? 'keyboard')
              const base = `ضُغط المفتاح «${tok}»${postedCount > 1 ? ` ×${postedCount}` : ''}${postedCount < repeats ? ` (وصل ${postedCount} من ${repeats} — توقف الإرسال الخلفي قبل إكمال التكرارات)` : ''} عبر PostMessage إلى نافذة pid ${precise.pid} دون سرقة التركيز. delivery=${JSON.stringify(finalizeDelivery(delivery))}`
              return { summary: await this.appendReturnState(base, input), shot }
            }
            delivery = appendAttempt(delivery, { path: 'post_message', dispatch_status: 'not_sent', reason: 'post_key_failed' })
          }
          const holdMs =
            kind === 'hold_key'
              ? Math.min(5000, Math.max(80, Number(input.duration || 0.5) * (Number(input.duration) < 20 ? 1000 : 1)))
              : 25
          let delivery2: DeliveryReceipt | null = appendAttempt(null, { path: 'foreground_send_input', dispatch_status: 'not_sent', reason: tokens.length > 1 ? 'chord_key_state_unreachable' : 'post_message_failed' })
          await this.foregroundKeyed(precise.hwnd, kind, async () => {
            for (let r = 0; r < repeats; r++) {
              await win32Worker.call('key', { key: normalizedChord, holdMs })
              if (r + 1 < repeats) await sleep(Math.min(5000, Number(input.repeat_gap_ms ?? 120) || 120), signal)
            }
            if (input.text && input.key && String(input.text).trim() && input.text !== rawChord) {
              await sleep(40, signal)
              await this.workerType(String(input.text), !!input.clear)
              if (input.submit) await win32Worker.call('key', { key: 'Return', holdMs: 25 })
            } else if (input.submit && !/^(return|enter)$/i.test(tokens[tokens.length - 1] ?? '')) {
              await win32Worker.call('key', { key: 'Return', holdMs: 25 })
            }
          })
          delivery2 = appendAttempt(delivery2, { path: 'foreground_send_input', dispatch_status: 'sent' })
          const shot = await this.shotAfterAction(capture)
          recordTrace(`مفتاح ${normalizedChord}`, null, input.pose ?? 'keyboard')
          const base = `ضُغط «${normalizedChord}»${repeats > 1 ? ` ×${repeats}` : ''} في الأمامية بعد تفعيل نافذة pid ${precise.pid} ثم استُعيد التركيز السابق. delivery=${JSON.stringify(finalizeDelivery(delivery2))}`
          return { summary: await this.appendReturnState(base, input), shot }
        }
      }
      if (kind === 'type' && input.text && (hasElementAddress || (precise && input.target))) {
        const txt = String(input.text)
        const textVerdict = validateSyntheticText(txt, 'type')
        const resolvedEl = await this.resolveElementForInput(input)
        if ('error' in resolvedEl) throw new Error(resolvedEl.error)
        if (!resolvedEl.hwnd || (precise && precise.hwnd !== resolvedEl.hwnd)) {
          throw new Error('Input field is not bound to the requested window. ' + cuaErrorLine('STALE_STATE', false))
        }
        precise = { hwnd: resolvedEl.hwnd, pid: resolvedEl.pid }
        if (strategy === 'event' && !(await this.windowContext(precise.hwnd))?.focused) {
          throw new Error('Input window is not focused. ' + cuaErrorLine('FOREGROUND_REQUIRED', false))
        }
        const classifiedType = await this.classifyWindow(precise.hwnd, 'text_input')
        const droppedType = classifiedType.delivery === 'dropped' || classifiedType.host === 'winui3_exempt'
        if (strategy !== 'event' && resolvedEl.focused && !droppedType && !input.clear && !input.submit && textVerdict.ok && txt.length <= 1024) {
          let beforeValue: string | null = resolvedEl.value
          if (typeof beforeValue !== 'string') {
            try {
              const resV = await uiWorker.call<{ result?: { found?: boolean; value?: string | null } | string }>(
                'elementValue',
                { hwnd: resolvedEl.hwnd, role: resolvedEl.role, name: resolvedEl.name, cx: resolvedEl.physCx, cy: resolvedEl.physCy },
                8000
              )
              const pv = resV?.result ? this.parseWorkerResult<{ found?: boolean; value?: string | null }>(resV.result) : null
              beforeValue = typeof pv?.value === 'string' ? pv.value : null
            } catch {}
          }
          floatingHud.trackToPhysical(resolvedEl.physCx, resolvedEl.physCy, this.state.screenWidth, this.state.screenHeight, input.fast ? 80 : 140, input.pose ?? 'keyboard', kind)
          if (!input.fast) await sleep(GLIDE_MIN_MS, signal)
          this.assertControl(actionEpoch, signal)
          const res = await win32Worker.call<{ result?: { ok?: boolean; error?: string } | string }>(
            'postChar',
            { hwnd: precise.hwnd, text: txt },
            Math.max(8000, txt.length * 20 + 4000)
          )
          const parsed = res?.result ? this.parseWorkerResult<{ ok?: boolean; error?: string }>(res.result) : null
          if (parsed?.ok) {
            await sleep(120, signal)
            let afterValue: string | null = null
            try {
              const resV2 = await uiWorker.call<{ result?: { found?: boolean; value?: string | null } | string }>(
                'elementValue',
                { hwnd: resolvedEl.hwnd, role: resolvedEl.role, name: resolvedEl.name, cx: resolvedEl.physCx, cy: resolvedEl.physCy },
                8000
              )
              const pv2 = resV2?.result ? this.parseWorkerResult<{ found?: boolean; value?: string | null }>(resV2.result) : null
              afterValue = typeof pv2?.value === 'string' ? pv2.value : null
            } catch {}
            const verdict = classifyInsertionReadback(beforeValue, afterValue, txt)
            if (verdict.verify === 'changed_contains') {
              const shot = await this.shotAfterAction(capture)
              floatingHud.emitTouch(execId)
              this.state.stats = { ...this.state.stats, chars: this.state.stats.chars + txt.length }
              let delivery = appendAttempt(null, { path: 'post_message', dispatch_status: 'not_sent', reason: 'entry' })
              delivery = appendAttempt(delivery, { path: 'post_message', dispatch_status: 'sent', reason: `readback_${verdict.verify}` })
              const fin = finalizeDelivery(delivery) as DeliveryReceipt
              fin.effect = verdict.effect
              fin.readback = { verify: verdict.verify }
              const base = `كُتب «${txt.slice(0, 60)}» في العنصر «${resolvedEl.name}» عبر إدراج خلفي موثّق بالقراءة اللاحقة دون سرقة التركيز. delivery=${JSON.stringify(fin)}`
              return { summary: await this.appendReturnState(base, input), shot }
            }
          }
          const shot = await this.shotAfterAction(capture)
          return {
            summary: 'Background typing was not confirmed. No duplicate input was sent. ' + cuaErrorLine('INPUT_UNCONFIRMED', 'unknown'),
            shot
          }
        }
        if (!textVerdict.ok && !textVerdict.error?.includes('exceeds')) {
          const shot = await this.shotAfterAction(capture)
          return {
            summary: `type: ${textVerdict.error ?? 'invalid synthetic text'} nothing was typed. ${cuaErrorLine('INVALID_APP', false)}`,
            shot
          }
        }
        {
          await this.foregroundKeyed(precise.hwnd, 'type', async () => {
            await this.focusSignature(resolvedEl.hwnd, resolvedEl.role, resolvedEl.name, resolvedEl.physCx, resolvedEl.physCy)
            this.assertControl(actionEpoch, signal)
            await this.workerType(txt, !!input.clear)
            if (input.submit) await win32Worker.call('key', { key: 'Return', holdMs: 25 })
          })
          const shot = await this.shotAfterAction(capture)
          floatingHud.emitTouch(execId)
          this.state.stats = { ...this.state.stats, chars: this.state.stats.chars + txt.length }
          let delivery = appendAttempt(null, { path: 'post_message', dispatch_status: 'not_sent', reason: droppedType ? `droppable_${classifiedType.host}` : 'requires_focus' })
          delivery = appendAttempt(delivery, { path: 'foreground_send_input', dispatch_status: 'sent' })
          const base = `كُتب «${txt.slice(0, 60)}» في العنصر «${resolvedEl.name}» بعد تفعيل نافذته ثم استُعيد التركيز السابق. delivery=${JSON.stringify(finalizeDelivery(delivery))}`
          return { summary: await this.appendReturnState(base, input), shot }
        }
      } else if (kind === 'type' && input.text && precise && strategy === 'event') {
        const ctx = await this.windowContext(precise.hwnd)
        if (ctx && !ctx.focused) {
          const shot = await this.capturedShot(false, capture)
          return {
            summary: `type: strategy=event requires the target window in the foreground; nothing was sent. ${cuaErrorLine('FOREGROUND_REQUIRED', false)}`,
            shot
          }
        }
      }
    }

    const glideSyncKinds = new Set(['left_click', 'click', 'double_click', 'triple_click', 'right_click', 'middle_click', 'repeat_click', 'left_mouse_down', 'left_mouse_up', 'scroll', 'type'])
    if (target && glideMs > 0 && !input.fast && (glideSyncKinds.has(kind) || (kind === 'mouse_move' && !this.leftButtonDown))) {
      await sleep(glideSyncMs > 0 ? glideSyncMs : glideMs, signal)
    }
    this.assertControl(actionEpoch, signal)

    let summary = ''
    let lastHit: Win32HitResult | null = null
    let reuseLastShot = false
    let incomplete = false
    let interferedNote = ''

    switch (kind) {
      case 'screenshot': {
        if (Array.isArray(input.regions) && input.regions.length >= 2) {
          const multi = await this.zoomRegionsShot(input.regions)
          recordTrace('لقطة متعددة المناطق', null, 'camera', { method: 'none', usesSystemCursor: false })
          return { summary: multi.note, shot: multi.image }
        }
        const shot = await this.screenshot(true)
        recordTrace('لقطة شاشة', null, 'camera', { method: 'none', usesSystemCursor: false })
        return {
          summary: `لقطة شاشة (${shot.width}×${shot.height}) | مؤشر النظام: (${shot.cursorX}, ${shot.cursorY}) (الصليب الأحمر/السماوي) | يد الروبوت: (${shot.handX}, ${shot.handY}) (المربع الوردي) | النافذة النشطة: «${activeWindowLabel(shot.activeTitle, this.state.activeWindowProcess)}»${shot.blank ? ' [screenshot_blank] the captured raster was blank; inspect_ui still works on this window.' : ''}`,
          shot
        }
      }

      case 'zoom': {
        if (Array.isArray(input.regions) && input.regions.length >= 2) {
          const multi = await this.zoomRegionsShot(input.regions)
          recordTrace('تكبير متعدد المناطق', null, 'search')
          return { summary: multi.note, shot: multi.image }
        }
        const shot = await this.zoomShot(input.region)
        recordTrace('تكبير منطقة', null, 'search')
        return { summary: shot.note, shot: shot.image }
      }

      case 'cursor_position': {
        const c = await win32Worker.call<any>('cursor')
        this.applyScreenSize(c.screenW || this.state.screenWidth, c.screenH || this.state.screenHeight)
        this.syncOriginPhys()
        const logPos = this.toLogical(c.x, c.y)
        this.state.cursor = logPos
        this.state.activeWindowTitle = String(c.activeTitle || '')
        this.state.activeWindowProcess = String(c.activeProc || '')
        recordTrace('قراءة موقع المؤشر', null, ROBOT_ACTION_POSE[kind] ?? 'pointer', { method: 'none', usesSystemCursor: false })
        const shot = await this.capturedShot(false, capture)
        return {
          summary: `موقع المؤشر الحالي: (${logPos.x}, ${logPos.y}) | يد الروبوت عند (${this.state.hand.x}, ${this.state.hand.y}) ولم تتغير بهذا الاستعلام | النافذة النشطة: «${this.state.activeWindowTitle || 'سطح المكتب'}»${this.state.activeWindowProcess ? ` (${this.state.activeWindowProcess})` : ''}`,
          shot
        }
      }

      case 'move_sequence': {
        const pts = (input.path ?? [])
          .filter((p) => Array.isArray(p) && p.length >= 2 && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1])))
          .slice(0, 24)
        if (!pts.length) throw new Error('أمر move_sequence يتطلب path: [[x,y],...] بنقطة واحدة على الأقل.')
        const dwell = Math.max(0, Math.min(5000, Number(input.repeat_gap_ms ?? input.delay_ms ?? 120) || 0))
        let lastT: ReturnType<DesktopController['toPhysical']> | null = null
        let seqHit: Win32HitResult | null = null
        let seqDone = 0
        let seqInterfered = false
        for (let i = 0; i < pts.length; i++) {
          this.assertControl(actionEpoch, signal)
          const t = this.toPhysical(Number(pts[i][0]), Number(pts[i][1]))
          const dur = input.fast ? 60 : virtualGlideMs(this.state.hand.x, this.state.hand.y, t.clampedX, t.clampedY)
          floatingHud.trackToPhysical(t.physX, t.physY, this.state.screenWidth, this.state.screenHeight, Math.max(80, dur), input.pose ?? '', kind)
          this.setHand(t.clampedX, t.clampedY, t.nx, t.ny, this.leftButtonDown ? 'physical' : 'virtual', this.leftButtonDown)
          if (this.leftButtonDown) {
            const res = await win32Worker.call<{ hit?: Win32HitResult | null; placed?: boolean; interfered?: boolean; aborted?: boolean }>('move', {
              x: t.physX,
              y: t.physY,
              durationMs: input.fast ? 60 : dur,
              straight: true
            })
            seqHit = res?.hit ?? seqHit
            syncCursorFrom(res)
            lastT = t
            if (res?.interfered === true || res?.aborted === true) {
              seqInterfered = true
              break
            }
            seqDone++
          } else if (i < pts.length - 1) {
            await sleep(input.fast ? dwell : Math.max(dwell, Math.round(dur * 0.6)), signal)
            lastT = t
            seqDone++
          } else {
            lastT = t
            seqDone++
          }
        }
        if (seqInterfered) {
          await this.releaseHeldButtons()
          interferedNote = ` ⚠ حرّك المستخدم الماوس أثناء التسلسل فتوقف عند النقطة ${seqDone + 1} من ${pts.length} وحُرّر الزر؛ مؤشر النظام بقي حيث وضعه المستخدم.`
        }
        if (lastT) {
          floatingHud.emitTouch(execId)
          recordTrace(`تحريك الروبوت عبر ${pts.length} نقاط بفاصل ${dwell}ms`, seqHit, undefined, {
            method: this.leftButtonDown ? 'physical' : 'none',
            usesSystemCursor: this.leftButtonDown,
            point: { x: lastT.clampedX, y: lastT.clampedY, nx: lastT.nx, ny: lastT.ny },
            source: this.leftButtonDown ? 'physical' : 'virtual'
          })
        }
        if (!this.leftButtonDown) reuseLastShot = true
        summary = `تحرّك الروبوت عبر ${pts.length} نقاط متتابعة في طلب واحد بفاصل ${dwell}ms: ${pts.map((p) => `[${Math.round(Number(p[0]))},${Math.round(Number(p[1]))}]`).join(' ← ')}${this.leftButtonDown ? '' : ' — مؤشر نظام المستخدم لم يتحرك'}`
        break
      }

      case 'click_sequence': {
        const pts = (input.path ?? [])
          .filter((p) => Array.isArray(p) && p.length >= 2 && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1])))
          .slice(0, 24)
        if (!pts.length) throw new Error('أمر click_sequence يتطلب path: [[x,y],...] بنقطة واحدة على الأقل.')
        const gap = Math.max(0, Math.min(5000, Number(input.repeat_gap_ms ?? input.delay_ms ?? 250) || 0))
        let lastT: ReturnType<DesktopController['toPhysical']> | null = null
        let seqClicked = 0
        let seqStopped = false
        for (let i = 0; i < pts.length; i++) {
          this.assertControl(actionEpoch, signal)
          const t = this.toPhysical(Number(pts[i][0]), Number(pts[i][1]))
          const dur = input.fast ? 60 : virtualGlideMs(this.state.hand.x, this.state.hand.y, t.clampedX, t.clampedY)
          floatingHud.trackToPhysical(t.physX, t.physY, this.state.screenWidth, this.state.screenHeight, Math.max(80, dur), input.pose ?? '', kind)
          this.setHand(t.clampedX, t.clampedY, t.nx, t.ny, 'virtual', false)
          if (!input.fast) await sleep(dur, signal)
          this.assertControl(actionEpoch, signal)
          const res = await win32Worker.call<{ hit?: Win32HitResult | null; placed?: boolean; interfered?: boolean }>('click', {
            button: 'left',
            x: t.physX,
            y: t.physY,
            count: 1,
            moveMs: 0
          })
          if (i === 0) lastHit = res?.hit ?? null
          syncCursorFrom(res)
          lastT = t
          if (res?.placed === false) {
            interferedNote = ` ⚠ تعذّر وضع المؤشر عند النقطة ${i + 1} — توقف التسلسل بعد ${seqClicked} من ${pts.length} نقرات ولم تُنفَّذ البقية.`
            seqStopped = true
            break
          }
          seqClicked++
          if (res?.interfered === true) {
            interferedNote = ` ⚠ حرّك المستخدم الماوس أثناء التسلسل — توقف بعد ${seqClicked} من ${pts.length} نقرات وبقي المؤشر حيث وضعه المستخدم.`
            seqStopped = true
            break
          }
          if (i + 1 < pts.length && gap > 0) await sleep(gap, signal)
        }
        if (lastT) {
          floatingHud.emitTouch(execId)
          recordTrace(`نقر أيسر متتابع عند ${pts.length} نقاط بفاصل ${gap}ms`, lastHit, undefined, {
            method: 'physical',
            usesSystemCursor: true,
            point: { x: lastT.clampedX, y: lastT.clampedY, nx: lastT.nx, ny: lastT.ny },
            source: 'physical'
          })
        }
        this.state.stats = { ...this.state.stats, clicks: this.state.stats.clicks + seqClicked }
        incomplete = seqStopped
        summary = seqStopped
          ? `بدأ النقر الأيسر المتتابع وتوقف بعد ${seqClicked} من ${pts.length} نقاط بفاصل ${gap}ms: ${pts.map((p) => `[${Math.round(Number(p[0]))},${Math.round(Number(p[1]))}]`).join(' ← ')}`
          : `نُقر بالزر الأيسر عند ${pts.length} نقاط متتابعة في طلب واحد بفاصل ${gap}ms: ${pts.map((p) => `[${Math.round(Number(p[0]))},${Math.round(Number(p[1]))}]`).join(' ← ')}`
        break
      }

      case 'mouse_move': {
        if (!target) throw new Error('أمر mouse_move يتطلب إحداثيات (x, y) أو coordinate: [x, y] أو target.')
        if (this.leftButtonDown) {
          const res = await win32Worker.call<{ hit?: Win32HitResult | null; placed?: boolean; interfered?: boolean; aborted?: boolean }>('move', {
            x: target.physX,
            y: target.physY,
            durationMs: glideMs, straight: true
          })
          lastHit = res?.hit ?? null
          syncCursorFrom(res)
          if (res?.interfered === true || res?.aborted === true) {
            await this.releaseHeldButtons()
            recordTrace(`توقف تحريك المؤشر أثناء السحب — استلم المستخدم الماوس`, lastHit, undefined, {
              method: 'physical',
              usesSystemCursor: true,
              verified: false,
              point: { x: target.clampedX, y: target.clampedY, nx: target.nx, ny: target.ny },
              source: 'physical'
            })
            summary = `توقف المؤشر أثناء السحب قبل الوصول إلى (${target.clampedX}, ${target.clampedY}) لأن المستخدم حرّك ماوسه — حُرّر الزر وبقي المؤشر حيث وضعه المستخدم${targetMatchedInfo}`
          } else {
            floatingHud.emitTouch(execId)
            recordTrace(`تحريك المؤشر أثناء السحب إلى (${target.clampedX}, ${target.clampedY})`, lastHit, undefined, {
              method: 'physical',
              usesSystemCursor: true,
              point: { x: target.clampedX, y: target.clampedY, nx: target.nx, ny: target.ny },
              source: 'physical'
            })
            summary = `تحرّك المؤشر الفيزيائي أثناء الضغط المستمر إلى (${target.clampedX}, ${target.clampedY})${targetMatchedInfo}`
          }
        } else {
          recordTrace(`تحريك يد الروبوت إلى (${target.clampedX}, ${target.clampedY})`, null, undefined, {
            method: 'none',
            usesSystemCursor: false,
            point: { x: target.clampedX, y: target.clampedY, nx: target.nx, ny: target.ny },
            source: 'virtual'
          })
          reuseLastShot = true
          summary = `تحرّكت يد الروبوت (مؤشر التحكم) إلى (${target.clampedX}, ${target.clampedY})${targetMatchedInfo} — مؤشر نظام المستخدم لم يتحرك`
        }
        break
      }

      case 'left_click':
      case 'click': {
        const px = target ? target.physX : -1
        const py = target ? target.physY : -1
        const res = await win32Worker.call<{ hit?: Win32HitResult | null; placed?: boolean; interfered?: boolean }>('click', {
          button: 'left',
          x: px,
          y: py,
          count: 1,
          moveMs: 0
        })
        lastHit = res?.hit ?? null
        syncCursorFrom(res)
        if (res?.placed === false) {
          recordTrace(`تعذّر وضع المؤشر عند (${target?.clampedX ?? ''},${target?.clampedY ?? ''}) — لم يُنفَّذ النقر ولا الكتابة التابعة`, lastHit, undefined, { verified: false })
          summary = `تعذّر وضع مؤشر النظام عند (${target?.clampedX ?? this.state.cursor.x}, ${target?.clampedY ?? this.state.cursor.y}) — لم يُنفَّذ النقر (ربما يحرّك المستخدم الماوس الآن) ولم تُكتب أي كلمة تابعة.`
          break
        }
        if (res?.interfered === true) interferedNote = ' ⚠ حرّك المستخدم الماوس أثناء النقر فقد يخطئ الموضع — افحص اللقطة قبل الكتابة التابعة.'
        floatingHud.emitTouch(execId)
        this.state.stats = { ...this.state.stats, clicks: this.state.stats.clicks + 1 }
        if (!interferedNote && input.text != null && String(input.text).length > 0) {
          const txt = String(input.text)
          await sleep(35, signal)
          this.assertControl(actionEpoch, signal)
          await this.assertForegroundStable()
          await this.workerType(txt, !!input.clear)
          if (input.submit) {
            await sleep(25, signal)
            await win32Worker.call('key', { key: 'Return', holdMs: 25 })
          }
          this.state.stats = { ...this.state.stats, chars: this.state.stats.chars + txt.length }
          recordTrace(
            `نقر (${target?.clampedX ?? ''},${target?.clampedY ?? ''}) + كتابة «${txt.slice(0, 35)}»`,
            lastHit
          )
          summary = `نُقر عند (${target?.clampedX ?? this.state.cursor.x}, ${target?.clampedY ?? this.state.cursor.y})${targetMatchedInfo} وكُتب «${txt.slice(0, 50)}»${input.submit ? ' + Enter' : ''}`
        } else {
          recordTrace(
            target ? `نقر أيسر عند (${target.clampedX}, ${target.clampedY})` : 'نقر أيسر في الموضع الحالي',
            lastHit
          )
          summary = target
            ? `نُقر بالزر الأيسر عند (${target.clampedX}, ${target.clampedY})${targetMatchedInfo}`
            : 'نُقر بالزر الأيسر'
        }
        break
      }

      case 'double_click': {
        const px = target ? target.physX : -1
        const py = target ? target.physY : -1
        const res = await win32Worker.call<{ hit?: Win32HitResult | null; placed?: boolean; interfered?: boolean }>('click', {
          button: 'left',
          x: px,
          y: py,
          count: 2,
          moveMs: 0
        })
        lastHit = res?.hit ?? null
        syncCursorFrom(res)
        if (res?.placed === false) {
          recordTrace(target ? `تعذّر وضع المؤشر عند (${target.clampedX}, ${target.clampedY}) — لم يُنفَّذ النقر المزدوج` : 'تعذّر النقر المزدوج', lastHit, undefined, { verified: false })
          summary = `تعذّر وضع مؤشر النظام عند (${target?.clampedX ?? this.state.cursor.x}, ${target?.clampedY ?? this.state.cursor.y}) — لم يُنفَّذ النقر المزدوج (ربما يحرّك المستخدم الماوس الآن).`
          break
        }
        if (res?.interfered === true) interferedNote = ' ⚠ حرّك المستخدم الماوس أثناء النقر المزدوج فقد يخطئ الموضع.'
        floatingHud.emitTouch(execId)
        recordTrace(target ? `نقر مزدوج عند (${target.clampedX}, ${target.clampedY})` : 'نقر مزدوج', lastHit)
        this.state.stats = { ...this.state.stats, clicks: this.state.stats.clicks + 2 }
        summary = target
          ? `نُقر نقراً مزدوجاً عند (${target.clampedX}, ${target.clampedY})${targetMatchedInfo}`
          : 'نُقر نقراً مزدوجاً'
        break
      }

      case 'triple_click': {
        const px = target ? target.physX : -1
        const py = target ? target.physY : -1
        const res = await win32Worker.call<{ hit?: Win32HitResult | null; placed?: boolean; interfered?: boolean }>('click', {
          button: 'left',
          x: px,
          y: py,
          count: 3,
          moveMs: 0
        })
        lastHit = res?.hit ?? null
        syncCursorFrom(res)
        if (res?.placed === false) {
          recordTrace(target ? `تعذّر وضع المؤشر عند (${target.clampedX}, ${target.clampedY}) — لم يُنفَّذ النقر الثلاثي ولا الكتابة التابعة` : 'تعذّر النقر الثلاثي', lastHit, undefined, { verified: false })
          summary = `تعذّر وضع مؤشر النظام عند (${target?.clampedX ?? this.state.cursor.x}, ${target?.clampedY ?? this.state.cursor.y}) — لم يُنفَّذ النقر الثلاثي (ربما يحرّك المستخدم الماوس الآن) ولم تُكتب أي كلمة تابعة.`
          break
        }
        if (res?.interfered === true) interferedNote = ' ⚠ حرّك المستخدم الماوس أثناء النقر الثلاثي فقد يخطئ الموضع — افحص اللقطة قبل الكتابة التابعة.'
        floatingHud.emitTouch(execId)
        recordTrace(target ? `نقر ثلاثي عند (${target.clampedX}, ${target.clampedY})` : 'نقر ثلاثي', lastHit)
        this.state.stats = { ...this.state.stats, clicks: this.state.stats.clicks + 3 }
        if (!interferedNote && input.text != null && String(input.text).length > 0) {
          const txt = String(input.text)
          await sleep(25, signal)
          this.assertControl(actionEpoch, signal)
          await this.assertForegroundStable()
          await this.workerType(txt, false)
          if (input.submit) {
            await sleep(25, signal)
            await win32Worker.call('key', { key: 'Return', holdMs: 25 })
          }
          this.state.stats = { ...this.state.stats, chars: this.state.stats.chars + txt.length }
          summary = `نُقر ثلاثياً عند (${target?.clampedX ?? this.state.cursor.x}, ${target?.clampedY ?? this.state.cursor.y}) واستُبدل النص بـ «${txt.slice(0, 50)}»${input.submit ? ' + Enter' : ''}`
        } else {
          summary = target
            ? `نُقر نقراً ثلاثياً عند (${target.clampedX}, ${target.clampedY})${targetMatchedInfo}`
            : 'نُقر نقراً ثلاثياً'
        }
        break
      }

      case 'right_click': {
        const px = target ? target.physX : -1
        const py = target ? target.physY : -1
        const res = await win32Worker.call<{ hit?: Win32HitResult | null; placed?: boolean; interfered?: boolean }>('click', {
          button: 'right',
          x: px,
          y: py,
          count: 1,
          moveMs: 0
        })
        lastHit = res?.hit ?? null
        syncCursorFrom(res)
        if (res?.placed === false) {
          recordTrace(target ? `تعذّر وضع المؤشر عند (${target.clampedX}, ${target.clampedY}) — لم يُنفَّذ النقر الأيمن` : 'تعذّر النقر الأيمن', lastHit, undefined, { verified: false })
          summary = `تعذّر وضع مؤشر النظام عند (${target?.clampedX ?? this.state.cursor.x}, ${target?.clampedY ?? this.state.cursor.y}) — لم يُنفَّذ النقر الأيمن (ربما يحرّك المستخدم الماوس الآن).`
          break
        }
        if (res?.interfered === true) interferedNote = ' ⚠ حرّك المستخدم الماوس أثناء النقر الأيمن فقد يخطئ الموضع.'
        floatingHud.emitTouch(execId)
        recordTrace(target ? `نقر أيمن عند (${target.clampedX}, ${target.clampedY})` : 'نقر أيمن', lastHit)
        this.state.stats = { ...this.state.stats, clicks: this.state.stats.clicks + 1 }
        summary = target
          ? `نُقر بالزر الأيمن عند (${target.clampedX}, ${target.clampedY})${targetMatchedInfo}`
          : 'نُقر بالزر الأيمن'
        break
      }

      case 'middle_click': {
        const px = target ? target.physX : -1
        const py = target ? target.physY : -1
        const res = await win32Worker.call<{ hit?: Win32HitResult | null; placed?: boolean; interfered?: boolean }>('click', {
          button: 'middle',
          x: px,
          y: py,
          count: 1,
          moveMs: 0
        })
        lastHit = res?.hit ?? null
        syncCursorFrom(res)
        if (res?.placed === false) {
          recordTrace(target ? `تعذّر وضع المؤشر عند (${target.clampedX}, ${target.clampedY}) — لم يُنفَّذ النقر الأوسط` : 'تعذّر النقر الأوسط', lastHit, undefined, { verified: false })
          summary = `تعذّر وضع مؤشر النظام عند (${target?.clampedX ?? this.state.cursor.x}, ${target?.clampedY ?? this.state.cursor.y}) — لم يُنفَّذ النقر الأوسط (ربما يحرّك المستخدم الماوس الآن).`
          break
        }
        if (res?.interfered === true) interferedNote = ' ⚠ حرّك المستخدم الماوس أثناء النقر الأوسط فقد يخطئ الموضع.'
        floatingHud.emitTouch(execId)
        recordTrace(target ? `نقر أوسط عند (${target.clampedX}, ${target.clampedY})` : 'نقر أوسط', lastHit)
        this.state.stats = { ...this.state.stats, clicks: this.state.stats.clicks + 1 }
        summary = target
          ? `نُقر بالزر الأوسط عند (${target.clampedX}, ${target.clampedY})${targetMatchedInfo}`
          : 'نُقر بالزر الأوسط'
        break
      }

      case 'repeat_click': {
        if (!target) throw new Error('أمر repeat_click يتطلب إحداثيات (x, y) أو coordinate: [x, y] أو target.')
        const n = Math.max(1, Math.min(20, Math.round(Number(input.repeat ?? input.amount ?? 3)) || 3))
        const iv = Math.max(0, Math.min(5000, Number(input.repeat_gap_ms ?? input.delay_ms ?? 300) || 0))
        let repDone = 0
        let repStopped = false
        for (let i = 0; i < n; i++) {
          this.assertControl(actionEpoch, signal)
          const res = await win32Worker.call<{ hit?: Win32HitResult | null; placed?: boolean; interfered?: boolean }>('click', {
            button: 'left',
            x: target.physX,
            y: target.physY,
            count: 1,
            moveMs: 0
          })
          if (i === 0) lastHit = res?.hit ?? null
          syncCursorFrom(res)
          if (res?.placed === false) {
            interferedNote = ` ⚠ تعذّر وضع المؤشر عند المحاولة ${i + 1} — توقف النقر المتكرر بعد ${repDone} من ${n}.`
            repStopped = true
            break
          }
          repDone++
          if (res?.interfered === true) {
            interferedNote = ` ⚠ حرّك المستخدم الماوس أثناء النقر المتكرر — توقف بعد ${repDone} من ${n} وبقي المؤشر حيث وضعه المستخدم.`
            repStopped = true
            break
          }
          if (i + 1 < n && iv > 0) await sleep(iv, signal)
        }
        if (repDone > 0) floatingHud.emitTouch(execId)
        recordTrace(`نقر أيسر مكرر ${repDone} مرة عند (${target.clampedX}, ${target.clampedY}) بفاصل ${iv}ms`, lastHit, undefined, repStopped ? { verified: false } : undefined)
        this.state.stats = { ...this.state.stats, clicks: this.state.stats.clicks + repDone }
        summary = repStopped
          ? `بدأ النقر الأيسر المتكرر عند (${target.clampedX}, ${target.clampedY})${targetMatchedInfo} وتوقف بعد ${repDone} من ${n} نقرات بفاصل ${iv}ms`
          : `نُقر بالزر الأيسر ${n} مرة عند (${target.clampedX}, ${target.clampedY})${targetMatchedInfo} بفاصل ${iv}ms بين النقرات`
        break
      }

      case 'left_mouse_down': {
        const px = target ? target.physX : -1
        const py = target ? target.physY : -1
        if (px >= 0) this.parkedUserPhys = await this.currentSystemPhys()
        this.leftButtonDown = true
        const downRes = await win32Worker.call<{ placed?: boolean; interfered?: boolean }>('mouseButton', { button: 'left', down: true, x: px, y: py, moveMs: 0 })
        if (downRes?.placed === false) {
          this.leftButtonDown = false
          this.parkedUserPhys = null
          recordTrace('تعذّر ضغط الزر — لم يُوضَع المؤشر عند الهدف', lastHit, undefined, { verified: false })
          summary = `لم يُضغط زر الماوس الأيسر — تعذّر وضع المؤشر عند (${target?.clampedX ?? this.state.cursor.x}, ${target?.clampedY ?? this.state.cursor.y}) (ربما يحرّك المستخدم الماوس الآن).`
          break
        }
        if (downRes?.interfered === true) {
          await this.releaseHeldButtons()
          recordTrace('ضُغط الزر ثم حُرّر فوراً لأن المستخدم حرّك ماوسه', lastHit, undefined, { verified: false })
          summary = 'ضُغط زر الماوس الأيسر ثم حُرّر فوراً لأن المستخدم حرّك ماوسه أثناء الضغط — بقي المؤشر حيث وضعه المستخدم ولم يبدأ سحب.'
          break
        }
        floatingHud.emitTouch(execId)
        recordTrace('ضغط زر الماوس الأيسر باستمرار')
        summary = 'ضُغط زر الماوس الأيسر للأسفل — مؤشر نظام المستخدم محفوظ في مكانه وسيُعاد إليه عند الإفلات'
        break
      }

      case 'left_mouse_up': {
        const px = target ? target.physX : -1
        const py = target ? target.physY : -1
        const upRes = await win32Worker.call<{ interfered?: boolean; restored?: boolean }>('mouseButton', {
          button: 'left',
          down: false,
          x: px,
          y: py,
          moveMs: 0,
          restoreX: this.parkedUserPhys?.x ?? -1,
          restoreY: this.parkedUserPhys?.y ?? -1
        })
        this.parkedUserPhys = null
        floatingHud.emitTouch(execId)
        this.leftButtonDown = false
        recordTrace('إفلات زر الماوس الأيسر')
        summary = upRes?.interfered === true
          ? 'أُفلت زر الماوس الأيسر أثناء تحريك المستخدم ماوسه — بقي المؤشر حيث وضعه المستخدم ولم يُعَد إلى مكانه السابق'
          : 'أُفلت زر الماوس الأيسر وأُعيد مؤشر نظام المستخدم إلى مكانه'
        break
      }

      case 'left_click_drag':
      case 'drag': {
        if (!target && Array.isArray(input.path) && input.path.length >= 2) {
          const lastP = input.path[input.path.length - 1]
          target = this.toPhysical(Number(lastP?.[0]), Number(lastP?.[1]))
        }
        if (!target) throw new Error('أمر left_click_drag يتطلب إحداثيات النهاية (x, y) أو coordinate: [x, y] أو path من نقطتين على الأقل [[x,y],...].')
        const dragMsTotal = input.fast ? 260 : startTarget ? 520 : 380
        let startPhys: { x: number; y: number }
        let dragStartLogical: { x: number; y: number } | null = null
        const epoch = this.inputEpoch
        let cancelled = false
        const pathPhys =
          Array.isArray(input.path) && input.path.length >= 2
            ? input.path
                .slice(0, 12)
                .map((p) => {
                  const q = this.toPhysical(Number(p?.[0]), Number(p?.[1]))
                  return { x: q.physX, y: q.physY }
                })
                .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y))
            : null
        if (pathPhys && pathPhys.length >= 2) {
          startPhys = { x: pathPhys[0].x, y: pathPhys[0].y }
          const segDur = Math.max(60, Math.round(dragMsTotal / (pathPhys.length - 1)))
          floatingHud.trackPathToPhysical(
            pathPhys,
            [input.fast ? 80 : glideMs, ...Array.from({ length: pathPhys.length - 1 }, () => segDur)],
            this.state.screenWidth,
            this.state.screenHeight,
            pendingPose ?? input.pose ?? '',
            kind
          )
          if (!input.fast) {
            await sleep(glideMs, signal).catch(() => {
              cancelled = true
            })
          }
        } else if (startTarget) {
          startPhys = { x: startTarget.physX, y: startTarget.physY }
          floatingHud.trackPathToPhysical(
            [
              { x: startPhys.x, y: startPhys.y },
              { x: target.physX, y: target.physY }
            ],
            [input.fast ? 80 : glideMs, dragMsTotal],
            this.state.screenWidth,
            this.state.screenHeight,
            pendingPose ?? input.pose ?? '',
            kind
          )
          if (!input.fast) {
            await sleep(glideMs, signal).catch(() => {
              cancelled = true
            })
          }
        } else {
          const hp = this.toPhysical(this.state.hand.x, this.state.hand.y)
          dragStartLogical = { x: hp.clampedX, y: hp.clampedY }
          startPhys = { x: hp.physX, y: hp.physY }
          floatingHud.trackToPhysical(target.physX, target.physY, this.state.screenWidth, this.state.screenHeight, dragMsTotal, pendingPose ?? input.pose ?? '', kind)
        }
        if (signal?.aborted || epoch !== this.inputEpoch || this.state.status === 'paused' || this.state.status === 'takeover') cancelled = true
        let parkedDrag: { x: number; y: number } | null = null
        if (!cancelled) {
          parkedDrag = await this.currentSystemPhys()
          if (signal?.aborted || epoch !== this.inputEpoch || this.state.status === 'paused' || this.state.status === 'takeover') cancelled = true
        }
        let dragRes: { placed?: boolean; interfered?: boolean; aborted?: boolean } | null = null
        if (!cancelled) {
          const parked = parkedDrag
          this.parkedUserPhys = parked
          this.leftButtonDown = true
          try {
            const res =
              pathPhys && pathPhys.length >= 2
                ? await win32Worker.call<any>(
                    'dragPathPoints',
                    {
                      xs: pathPhys.map((p) => p.x),
                      ys: pathPhys.map((p) => p.y),
                      durMs: dragMsTotal,
                      restoreX: parked?.x ?? -1,
                      restoreY: parked?.y ?? -1
                    },
                    dragMsTotal + 6000
                  )
                : await win32Worker.call<any>(
                    'dragPath',
                    {
                      x1: startPhys.x,
                      y1: startPhys.y,
                      x2: target.physX,
                      y2: target.physY,
                      durMs: dragMsTotal,
                      restoreX: parked?.x ?? -1,
                      restoreY: parked?.y ?? -1
                    },
                    dragMsTotal + 6000
                  )
            lastHit = res?.hit ?? null
            dragRes = res
            syncCursorFrom(res)
          } catch (e) {
            if (signal?.aborted || epoch !== this.inputEpoch || this.state.status === 'paused' || this.state.status === 'takeover') cancelled = true
            else {
              await win32Worker
                .call('mouseButton', {
                  button: 'left',
                  down: false,
                  x: -1,
                  y: -1,
                  restoreX: parked?.x ?? -1,
                  restoreY: parked?.y ?? -1
                })
                .catch(() => {})
              throw e
            }
          }
        }
        this.leftButtonDown = false
        this.parkedUserPhys = null
        if (dragRes?.interfered === true || dragRes?.aborted === true) cancelled = true
        if (!cancelled && dragRes?.placed === false) {
          recordTrace(`تعذّر بدء السحب — لم يُوضَع المؤشر عند نقطة البداية`, lastHit, undefined, { verified: false })
          summary = `لم يبدأ السحب — تعذّر وضع المؤشر عند نقطة البداية (${target.clampedX}, ${target.clampedY}) (ربما يحرّك المستخدم الماوس الآن).`
          break
        }
        if (cancelled) {
          floatingHud.cancelTracking()
          recordTrace(`أُلغي السحب قبل اكتماله وحُرّر زر الماوس الأيسر`, null, undefined, { verified: false })
          summary = `توقف السحب قبل اكتماله (استلم المستخدم التحكم أو أُوقف الإجراء) وحُرّر زر الماوس؛ مؤشر نظام المستخدم عند (${this.state.cursor.x}, ${this.state.cursor.y}). افحص اللقطة قبل أي سحب جديد.`
          break
        }
        floatingHud.emitTouch(execId)
        recordTrace(`سحب إلى (${target.clampedX}, ${target.clampedY})`)
        this.state.stats = { ...this.state.stats, clicks: this.state.stats.clicks + 1 }
        summary = pathPhys && pathPhys.length >= 2 && Array.isArray(input.path)
          ? `سُحب المسار الكامل عبر ${Math.min(input.path.length, 12)} نقطة: ${input.path.slice(0, 12).map((p) => `(${Math.round(Number(p?.[0]))}, ${Math.round(Number(p?.[1]))})`).join(' ← ')} — أُعيد مؤشر نظام المستخدم إلى مكانه بعد الإفلات`
          : startTarget
          ? `سُحب من (${startTarget.clampedX}, ${startTarget.clampedY}) إلى (${target.clampedX}, ${target.clampedY}) — أُعيد مؤشر نظام المستخدم إلى مكانه بعد الإفلات`
          : `سُحب من (${dragStartLogical?.x ?? target.clampedX}, ${dragStartLogical?.y ?? target.clampedY}) إلى (${target.clampedX}, ${target.clampedY}) — أُعيد مؤشر نظام المستخدم إلى مكانه بعد الإفلات`
        break
      }

      case 'type': {
        const txt = String(input.text ?? '')
        if (!txt) throw new Error('أمر type يتطلب حقل text غير فارغ.')
        windowNote += await this.dialogNotice()
        if (target) {
          let focused = false
          if (input.target) focused = await this.focusUiTarget(String(input.target))
          if (focused) {
            windowNote += ' [🔒 تركيز مباشر على الحقل — دون تحريك مؤشر النظام]'
            recordTrace('توجّه إلى الحقل بتركيز مباشر قبل الكتابة', null, 'pointer', { usesSystemCursor: false, method: 'none' })
          } else {
            recordTrace(`توجه إلى الحقل قبل الكتابة`, null, 'pointer', { usesSystemCursor: true, method: 'physical' })
            const res = await win32Worker.call<{ hit?: Win32HitResult | null; placed?: boolean; interfered?: boolean }>('click', {
              button: 'left',
              x: target.physX,
              y: target.physY,
              count: 1,
              moveMs: 0
            })
            lastHit = res?.hit ?? null
            syncCursorFrom(res)
            if (res?.placed === false) {
              throw new Error(`تعذّر التركيز بالنقر على الحقل عند (${target.clampedX}, ${target.clampedY}) — لم يُوضَع المؤشر هناك (ربما يحرّك المستخدم الماوس الآن)، لذلك لم يُكتب شيء حتى لا يذهب النص إلى مكان خاطئ.`)
            }
            if (res?.interfered === true) throw new Error('تحرّك الماوس أثناء تحديد الحقل. لم تُرسل الكتابة.')
            floatingHud.emitTouch(execId)
            this.state.stats = { ...this.state.stats, clicks: this.state.stats.clicks + 1 }
            await sleep(35, signal)
            if (input.target) {
              const focusedAfterClick = await this.focusUiTarget(String(input.target))
              if (focusedAfterClick) windowNote += ' [🔒 تركيز مباشر على الحقل بعد النقر]'
            }
          }
          this.setPose(ROBOT_ACTION_POSE[kind] ?? 'keyboard', kind, { hasTarget: false })
        }
        this.assertControl(actionEpoch, signal)
        await this.assertForegroundStable()
        await this.workerType(txt, !!input.clear)
        if (input.submit) {
          await sleep(25, signal)
          await win32Worker.call('key', { key: 'Return', holdMs: 25 })
        }
        this.state.stats = { ...this.state.stats, chars: this.state.stats.chars + txt.length }
        recordTrace(`كتابة: «${txt.slice(0, 40)}»`, lastHit)
        summary = `كُتب النص «${txt.slice(0, 60)}»${targetMatchedInfo}${windowNote}${input.clear ? ' (بعد مسح الحقل)' : ''}${input.submit ? ' + Enter' : ''}`
        break
      }

      case 'key':
      case 'hold_key': {
        const k = String(input.key ?? input.text ?? '').trim()
        if (!k) throw new Error('أمر key يتطلب اسم المفتاح في حقل key أو text (مثال: "Return" أو "ctrl+l").')
        const holdMs =
          kind === 'hold_key'
            ? Math.min(5000, Math.max(80, Number(input.duration || 0.5) * (Number(input.duration) < 20 ? 1000 : 1)))
            : 25
        windowNote += await this.dialogNotice()
        this.assertControl(actionEpoch, signal)
        await this.assertForegroundStable()
        await win32Worker.call('key', { key: k, holdMs })
        if (input.key && input.text && String(input.text).trim() && input.text !== input.key) {
          const txt = String(input.text)
          await sleep(40, signal)
          this.assertControl(actionEpoch, signal)
          await this.assertForegroundStable()
          await this.workerType(txt, !!input.clear)
          if (input.submit) {
            await sleep(25, signal)
            await win32Worker.call('key', { key: 'Return', holdMs: 25 })
          }
          this.state.stats = { ...this.state.stats, chars: this.state.stats.chars + txt.length }
          recordTrace(`مفتاح ${k} + كتابة «${txt.slice(0, 35)}»`)
          summary = `ضُغط «${k}» ثم كُتب «${txt.slice(0, 50)}»${windowNote}${input.submit ? ' + Enter' : ''}`
        } else {
          if (input.submit && k.toLowerCase() !== 'return' && k.toLowerCase() !== 'enter') {
            await sleep(25, signal)
            await win32Worker.call('key', { key: 'Return', holdMs: 25 })
          }
          recordTrace(`مفتاح: ${k}`)
          summary = `ضُغط المفتاح «${k}»${windowNote}${input.submit ? ' + Enter' : ''}`
        }
        break
      }

      case 'scroll': {
        const dir = input.direction ?? 'down'
        const amtVerdict = validateScrollAmount(input.amount)
        if (!amtVerdict.ok) {
          throw new Error(`scroll amount invalid: ${amtVerdict.error} nothing was sent. action_sent=false ${cuaErrorLine('INVALID_APP', false)}`)
        }
        const amt = Math.max(1, amtVerdict.amount)
        const px = target ? target.physX : -1
        const py = target ? target.physY : -1
        const scrRes = await win32Worker.call<{ placed?: boolean; interfered?: boolean }>('scroll', { direction: dir, amount: amt, x: px, y: py, moveMs: 0 })
        if (scrRes?.placed === false) {
          recordTrace(`تعذّر التمرير — لم يُوضَع المؤشر عند (${target?.clampedX ?? ''},${target?.clampedY ?? ''})`, lastHit, undefined, { verified: false })
          summary = `لم يُمرَّر — تعذّر وضع مؤشر النظام عند (${target?.clampedX ?? this.state.cursor.x}, ${target?.clampedY ?? this.state.cursor.y}) (ربما يحرّك المستخدم الماوس الآن).`
          break
        }
        if (scrRes?.interfered === true) interferedNote = ' ⚠ حرّك المستخدم الماوس أثناء التمرير فقد يكون التمرير وقع في موضع مختلف.'
        if (target) floatingHud.emitTouch(execId)
        recordTrace(`تمرير ${dir} (${amt})`)
        summary = `مُرّر بالاتجاه ${dir} بمقدار ${amt}`
        break
      }

      case 'wait': {
        const rawDur = Number(input.duration ?? 1)
        const waitMs = Math.min(60000, Math.max(100, rawDur <= 60 ? rawDur * 1000 : rawDur))
        recordTrace(`انتظار ${Math.round(waitMs / 100) / 10} ثانية`)
        await sleep(waitMs, signal)
        summary = `انتظر ${Math.round(waitMs / 100) / 10} ثانية`
        break
      }

      default:
        throw new Error(
          `نوع العملية غير معروف: "${kind}". القيم المدعومة: screenshot, inspect_ui, zoom, invoke_element, set_value, wait_for, left_click, double_click, triple_click, right_click, middle_click, repeat_click, move_sequence, click_sequence, mouse_move, left_click_drag, drag, left_mouse_down, left_mouse_up, type, key, hold_key, scroll, wait, cursor_position, batch, clipboard_read, clipboard_write.`
        )
    }

    execMs = Math.max(0, Date.now() - actionStartMs - findMs)
    const settleMs = capture && !input.fast && kind !== 'wait' && !(kind === 'mouse_move' && !this.leftButtonDown) ? (kind === 'type' || kind === 'key' ? 75 : 60) : 0
    if (settleMs) await sleep(settleMs, signal)
    const shotStartMs = Date.now()
    const shot = reuseLastShot && !capture && this.lastShot ? this.lastShot : await this.shotAfterAction(capture)
    const shotMs = Date.now() - shotStartMs
    const totalMs = Date.now() - actionStartMs

    const delta = capture ? compareFingerprints(beforeFp, this.frameFp) : { changed: true, mad: 0, changedCells: 0 }
    const cycle = this.cycleGuard.observe(kind, delta.changed, { x: target?.clampedX, y: target?.clampedY, sig })

    const lastTrace = this.state.lastAction
    if (lastTrace) {
      lastTrace.changedScreen = capture ? delta.changed : undefined
      lastTrace.ms = totalMs
      lastTrace.timings = { findMs, execMs, settleMs, shotMs, totalMs }
      if (capture && lastTrace.method === 'physical' && POINTER_ACTIONS.has(kind)) lastTrace.verified = delta.changed
    }
    const stuckEligible = POINTER_ACTIONS.has(kind) ? 1 : 3
    const stuck: ComputerStuckState | null =
      !delta.changed && cycle.unchangedRepeats >= stuckEligible
        ? {
            kind,
            x: target?.clampedX,
            y: target?.clampedY,
            repeats: cycle.unchangedRepeats,
            since: this.state.stuck?.since ?? Date.now()
          }
        : null
    this.state = {
      ...this.state,
      lastActions: lastTrace ? [lastTrace, ...this.state.lastActions].slice(0, 6) : this.state.lastActions,
      stuck
    }
    this.broadcast()

    const hitNote =
      lastHit && (lastHit.name || lastHit.role)
        ? ` | النافذة تحت المؤشر: [${lastHit.role}${lastHit.name ? ` «${lastHit.name.slice(0, 45)}»` : ''}]`
        : ''
    const changeNote = delta.changed ? '' : ' | بلا تغيير مرئي على الشاشة'
    const hint = cycle.hint ? `\n${cycle.hint}` : ''
    const effectEvidence =
      capture && !delta.changed && POINTER_ACTIONS.has(kind)
        ? '\n[effect_evidence unchanged] the action was accepted but the screen is byte-identical since the previous observation — do not repeat the same coordinate; act on an element index or drive the app from the keyboard.'
        : ''
    const blankNote = shot.blank ? '\n[screenshot_blank] the captured raster was blank; the accessibility tree still works — act on element indices.' : ''
    const finalSummary = await this.appendReturnState(
      `${summary}${interferedNote}${hitNote}${changeNote} | لقطة: (${shot.width}×${shot.height}) | مؤشر النظام: (${shot.cursorX}, ${shot.cursorY}) | يد الروبوت: (${shot.handX}, ${shot.handY}) | ` +
        `النافذة النشطة: «${activeWindowLabel(shot.activeTitle, this.state.activeWindowProcess)}»${this.state.activeWindowProcess && shot.activeTitle ? ` (${this.state.activeWindowProcess})` : ''} | ⏱ إيجاد=${findMs}ms تنفيذ=${execMs}ms انتظار=${settleMs}ms لقطة=${shotMs}ms إجمالي=${totalMs}ms${hint}${effectEvidence}${blankNote}`,
      input
    )
    return {
      summary: incomplete || lastTrace?.verified === false || interferedNote
        ? finalSummary + ' ' + cuaErrorLine('INPUT_INCOMPLETE', 'unknown')
        : finalSummary,
      shot
    }
  }

  async listWindows(): Promise<Win32WindowInfo[]> {
    const res = await win32Worker.call<{ windows: Win32WindowInfo[] }>('windows')
    return Array.isArray(res.windows) ? res.windows : []
  }

  async focusWindow(query: string, maximize = false, minimizeStudioFirst = true, exactProcess = false): Promise<Win32FocusResult> {
    if (minimizeStudioFirst) this.minimizeStudio()
    const res = await win32Worker.call<{
      ok: boolean
      found: boolean
      focused: boolean
      activeTitle: string
      activeProc: string
    }>('focusWindow', { query, maximize, exactProcess })
    const result: Win32FocusResult = {
      ok: !!res.focused,
      found: !!res.found,
      focused: !!res.focused,
      activeTitle: String(res.activeTitle || ''),
      activeProc: String(res.activeProc || '')
    }
    this.state.activeWindowTitle = result.activeTitle
    this.state.activeWindowProcess = result.activeProc
    this.broadcast()
    return result
  }

  async ensureWindowFocus(query: string, maximize = false, attempts = 3, gapMs = 450): Promise<Win32FocusResult> {
    let last: Win32FocusResult = { ok: false, found: false, focused: false, activeTitle: '', activeProc: '' }
    for (let i = 0; i < Math.max(1, attempts); i++) {
      last = await this.focusWindow(query, maximize, false)
      if (last.ok) return last
      if (i + 1 < Math.max(1, attempts)) await sleep(gapMs)
    }
    return last
  }

  async openApp(
    appName: string,
    args: string[],
    maximize: boolean,
    minimizeStudio: boolean
  ): Promise<{ ok: false; message: string } | { ok: true; message: string; focus: Win32FocusResult }> {
    const query = appQueryHint(appName)
    if (minimizeStudio) this.minimizeStudio()
    if (!args.length && !/^[a-z][a-z0-9+.-]+:/iu.test(query)) {
      const existing = await this.focusWindow(query, maximize, false, true)
      if (existing.ok) return { ok: true, message: `تم التركيز على نافذة مفتوحة: «${existing.activeTitle}»`, focus: existing }
    }
    const launched = await launchApplication(appName, args)
    if (!launched.ok) return { ok: false, message: launched.message }
    const focus = await this.ensureWindowFocus(query, maximize)
    const detail = focus.ok
      ? `تم التركيز الموثّق على «${focus.activeTitle}»`
      : focus.found
        ? `وُجدت نافذة «${appName}» وتعذّر تأكيد تركيزها. النافذة النشطة: «${focus.activeTitle}».`
        : `لم تظهر بعد نافذة تطابق «${appName}». النافذة النشطة: «${focus.activeTitle}».`
    return { ok: true, message: `${launched.message}. ${detail}`, focus }
  }

  snapshot(): ComputerState {
    return { ...this.state, ownerSessionId: this.ownerSessionId }
  }

  broadcast() {
    const now = Date.now()
    if (now - this.lastBroadcastAt >= 16) {
      this.lastBroadcastAt = now
      this.broadcastNow()
      return
    }
    if (!this.broadcastTimer) {
      this.broadcastTimer = setTimeout(() => {
        this.broadcastTimer = null
        this.lastBroadcastAt = Date.now()
        this.broadcastNow()
      }, Math.max(1, 16 - (now - this.lastBroadcastAt)))
    }
  }

  private broadcastNow() {
    const state = this.snapshot()
    send('computer:state', state)
    floatingHud.update(state, this.ownerSessionId !== null && this.engaged)
  }

  shutdown() {
    this.armKillSwitch(false)
    this.stopTicker()
    if (this.broadcastTimer) clearTimeout(this.broadcastTimer)
    this.broadcastTimer = null
    this.releasePauseWaiters()
    screenStream.stop()
    floatingHud.destroy()
    void this.releaseHeldButtons().finally(() => {
      win32Worker.destroy()
      uiWorker.destroy()
    })
  }
}

export const desktopController = new DesktopController()
