import { BrowserWindow, screen, systemPreferences } from 'electron'
import { release } from 'node:os'
import { join } from 'path'
import type { AgentEvent, ComputerControlAction, ComputerState, HudMotion, HudPayload, Lang, RobotVoiceEvent } from '@shared/types'
import { getSession } from '../agent/session'
import { getWindow, send } from '../bus'
import { log } from '../logger'
import { HudConversation } from './hudConversation'
import { clamp, entryPoint, flightPoint, hudLayout, hudShouldShow, hudTipOffset, hudTrackingPose, resolveContact, studioPetArea, studioPetPosition, studioPetAnchor, HUD_LINGER_MS, PET_HEIGHT, PET_WIDTH, type HudPoint } from './hudRules'

const WINDOWS_CAPTURE_EXCLUSION_BUILD = 19041
const ENTRY_MS = 1450
const TICK_MS = 16
const CURSOR_POLL_MS = 120
const START_VOICE_WAIT_MS = 2000
const MID_TASK_VOICE_AFTER_MS = { working: 50_000, looking: 25_000 } as const

class FloatingHudManager {
  private win: BrowserWindow | null = null
  private edge: BrowserWindow | null = null
  private edgeReady = false
  private ready = false
  private controlling = false
  private lingerUntil = 0
  private lingerTimer: ReturnType<typeof setTimeout> | null = null
  private visible = false
  private docked = false
  private tourActive = false
  private studioAnchor: HudPoint = { x: 1, y: .34 }
  private settleTimer: ReturnType<typeof setTimeout> | null = null
  private killKey = ''
  private focus: HudPayload['focus'] = null
  private focusSeq = 0
  private hiddenTimer: ReturnType<typeof setTimeout> | null = null
  private timer: ReturnType<typeof setInterval> | null = null
  private cursorTimer: ReturnType<typeof setInterval> | null = null
  private cursorNear = false
  private entryAt = 0
  private animKind: 'track' | 'entry' | null = null
  private animFrom: HudPoint = { x: 0, y: 0 }
  private animTo: HudPoint = { x: 0, y: 0 }
  private animStart = 0
  private animDur = 0
  private animPath: HudPoint[] | null = null
  private animPathCum: number[] = []
  private animPathTotal = 0
  private arc = 0
  private originPhysX = 0
  private originPhysY = 0
  private trackGen = 0
  private hover = false
  private expanded = false
  private drag: HudPoint | null = null
  private home: HudPoint | null = null
  private position: HudPoint | null = null
  private work: Electron.Rectangle | null = null
  private frame: Electron.Rectangle | null = null
  private motion: HudMotion = { centerX: PET_WIDTH / 2, panelBelow: false, lean: 0, speed: 0, look: { x: 0, y: 0 }, face: 1 }
  private contactFlipped = false
  private pendingTouch: { gen: number; id: string; verified?: boolean } | null = null
  private panelHeight = 0
  private state: ComputerState | null = null
  private chat = new HudConversation()
  private lang: Lang = 'ar'
  private voice = true
  private voiceRunStartedAt = 0
  private voicePlaybackId = 0
  private pendingVoice: { id: number; finish: (playing: boolean) => void } | null = null
  private handler?: (action: ComputerControlAction) => void
  private previous = ''

  setPrimaryOriginPhys(x: number, y: number) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    const nx = Math.round(x)
    const ny = Math.round(y)
    if (nx === this.originPhysX && ny === this.originPhysY) return
    this.originPhysX = nx
    this.originPhysY = ny
  }

  setKillKey(key: string) {
    if (this.killKey === key) return
    this.killKey = key
    this.push()
  }

  setCommandHandler(handler: (action: ComputerControlAction) => void) { this.handler = handler }
  command(action: ComputerControlAction) { this.handler?.(action) }
  owns(contents: Electron.WebContents) { return this.liveWin()?.webContents === contents }

  private liveWin(): BrowserWindow | null {
    return this.win && !this.win.isDestroyed() ? this.win : null
  }

  setLanguage(lang: Lang) {
    this.lang = lang
    this.push()
  }

  setVoice(on: boolean) {
    this.voice = on
    this.push()
  }

  announce(event: RobotVoiceEvent): Promise<void> | undefined {
    const now = Date.now()
    if (event === 'start') this.voiceRunStartedAt = now
    else if ((event === 'working' || event === 'looking') && now - this.voiceRunStartedAt < MID_TASK_VOICE_AFTER_MS[event]) return
    if (!this.voice) return
    if (event !== 'start') {
      send('computer:voice', { event, lang: this.lang })
      return
    }
    const win = getWindow()
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return
    this.pendingVoice?.finish(false)
    const playbackId = ++this.voicePlaybackId
    return new Promise<void>((resolve) => {
      const finish = (playing: boolean) => {
        clearTimeout(timer)
        this.pendingVoice = null
        if (!playing) log.warn('لم يؤكد مشغّل الصوت بدء صوت التحكم')
        resolve()
      }
      const timer = setTimeout(() => finish(false), START_VOICE_WAIT_MS)
      this.pendingVoice = { id: playbackId, finish }
      send('computer:voice', { event, lang: this.lang, playbackId })
    })
  }

  voiceStarted(playbackId: number, playing: boolean) {
    if (this.pendingVoice?.id === playbackId) this.pendingVoice.finish(playing)
  }

  clearConversation() {
    this.chat.clear()
    this.applyHitTest()
    this.push()
  }

  dropSession(id: string) {
    if (id && this.chat.sessionId === id) this.clearConversation()
  }

  selectSession(id: string) {
    if (!id || this.state?.ownerSessionId || this.chat.ask || this.chat.isRunning) return
    this.chat.select(id)
    this.applyHitTest()
    this.push()
  }

  onAgentEvent(event: AgentEvent) {
    const status = this.chat.status
    const asked = this.chat.ask?.[0]
    if (!this.chat.apply(event, this.state?.ownerSessionId, (id) => getSession(id)?.running === true)) return
    if (event.t === 'ask' && this.state?.ownerSessionId && this.chat.ask?.[0] !== asked) this.announce('ask')
    if (event.t === 'run_end') {
      if (this.settleTimer) clearTimeout(this.settleTimer)
      const turn = this.chat.turn
      this.settleTimer = setTimeout(() => {
        this.settleTimer = null
        if (turn === this.chat.turn && !this.chat.isRunning && !this.chat.ask) {
          this.chat.status = 'idle'
          this.push()
        }
      }, HUD_LINGER_MS)
    }
    if (status !== this.chat.status && this.cursorNear) this.applyHitTest()
    this.push()
  }

  private destination(): HudPoint {
    const work = this.work!
    return this.home ?? { x: work.x + work.width - PET_WIDTH / 2 - 12, y: work.y + work.height - PET_HEIGHT / 2 - 12 }
  }

  private hasEntered = false

  warm() {
    this.ensureWindow()
    this.ensureEdge()
  }

  private ensureWindow() {
    if (this.win && !this.win.isDestroyed()) return
    this.win = null
    this.work = screen.getPrimaryDisplay().workArea
    this.position = this.destination()
    const win = new BrowserWindow({
      ...hudLayout(this.work, this.position, 0).bounds,
      frame: false, transparent: true, resizable: false, minimizable: false, maximizable: false,
      fullscreenable: false, skipTaskbar: true, focusable: false, show: false, hasShadow: false,
      backgroundColor: '#00000000',
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'), sandbox: true, contextIsolation: true,
        nodeIntegration: false, autoplayPolicy: 'no-user-gesture-required'
      }
    })
    this.win = win
    this.harden(win)
    win.setIgnoreMouseEvents(true)
    const fit = () => {
      if (this.docked) return this.syncStudio()
      this.work = screen.getPrimaryDisplay().workArea
      this.place(this.position ?? this.destination())
    }
    screen.on('display-metrics-changed', fit)
    screen.on('display-removed', fit)
    screen.on('display-added', fit)
    win.on('closed', () => {
      screen.off('display-metrics-changed', fit)
      screen.off('display-removed', fit)
      screen.off('display-added', fit)
      if (this.win !== win) return
      this.win = null
      this.docked = false
      this.ready = false
      this.frame = null
      this.hover = false
      this.drag = null
      this.panelHeight = 0
      this.expanded = false
      this.hasEntered = false
      this.watchCursor(false)
      this.previous = ''
      this.stopMotion()
    })
    win.webContents.on('render-process-gone', () => {
      if (this.win !== win) return
      this.drag = null
      this.ready = false
      this.stopMotion()
      this.applyHitTest()
    })
    win.webContents.on('did-finish-load', () => {
      if (this.win !== win) return
      this.ready = true
      this.syncVisibility()
    })
    this.loadHud(win, '', 'تعذّر تحميل روبوت سطح المكتب')
  }

  private harden(win: BrowserWindow) {
    win.setAlwaysOnTop(true, 'screen-saver')
    if (process.platform === 'win32' && Number(release().split('.')[2]) >= WINDOWS_CAPTURE_EXCLUSION_BUILD) win.setContentProtection(true)
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (event) => event.preventDefault())
  }

  private loadHud(win: BrowserWindow, hash: string, failure: string) {
    const dev = process.env['ELECTRON_RENDERER_URL']
    const load = dev
      ? win.loadURL(new URL('/hud.html' + (hash ? '#' + hash : ''), dev).href)
      : win.loadFile(join(__dirname, '../renderer/hud.html'), hash ? { hash } : undefined)
    void load.catch((error) => {
      log.warn(failure, String(error))
      if (!win.isDestroyed()) win.destroy()
    })
  }

  private liveEdge(): BrowserWindow | null {
    return this.edge && !this.edge.isDestroyed() ? this.edge : null
  }

  private ensureEdge() {
    if (this.liveEdge()) return
    const win = new BrowserWindow({
      ...screen.getPrimaryDisplay().bounds,
      frame: false, transparent: true, resizable: false, minimizable: false, maximizable: false, movable: false,
      fullscreenable: false, skipTaskbar: true, focusable: false, show: false, hasShadow: false,
      backgroundColor: '#00000000',
      webPreferences: { preload: join(__dirname, '../preload/index.js'), sandbox: true, contextIsolation: true, nodeIntegration: false }
    })
    this.edge = win
    this.edgeReady = false
    this.harden(win)
    win.setIgnoreMouseEvents(true)
    const fit = () => {
      if (!win.isDestroyed()) win.setBounds(screen.getPrimaryDisplay().bounds)
    }
    screen.on('display-metrics-changed', fit)
    screen.on('display-removed', fit)
    screen.on('display-added', fit)
    win.on('closed', () => {
      screen.off('display-metrics-changed', fit)
      screen.off('display-removed', fit)
      screen.off('display-added', fit)
      if (this.edge !== win) return
      this.edge = null
      this.edgeReady = false
    })
    win.webContents.on('did-finish-load', () => {
      if (this.edge !== win) return
      this.edgeReady = true
      this.previous = ''
      this.syncVisibility()
    })
    this.loadHud(win, 'edge', 'تعذّر تحميل إطار التحكم')
  }

  update(state: ComputerState, controlling: boolean) {
    if (state.ownerSessionId && state.ownerSessionId !== this.chat.sessionId) {
      this.chat.select(state.ownerSessionId)
      this.applyHitTest()
    }
    if (controlling && !this.controlling) this.focus = null
    if (this.controlling && !controlling) this.lingerUntil = state.status === 'done' ? Date.now() + HUD_LINGER_MS : 0
    if (controlling) this.lingerUntil = 0
    this.controlling = controlling
    this.state = state
    this.visible = hudShouldShow(controlling, this.lingerUntil, Date.now())
    if (this.lingerTimer) clearTimeout(this.lingerTimer)
    this.lingerTimer = null
    if (this.visible && !controlling) {
      this.lingerTimer = setTimeout(() => {
        this.lingerTimer = null
        if (this.state) this.update(this.state, this.controlling)
      }, Math.max(1, this.lingerUntil - Date.now()))
    }
    if (this.visible) {
      this.ensureWindow()
      this.ensureEdge()
    }
    this.syncVisibility()
  }

  syncStudio() {
    if (!this.visible) this.syncVisibility()
  }

  setTourActive(active: boolean) {
    if (this.tourActive === active) return
    this.tourActive = active
    this.syncStudio()
  }

  private syncVisibility() {
    const edge = this.liveEdge()
    const win = this.liveWin()
    const desktop = this.visible && !this.hiddenTimer
    if (edge && this.edgeReady) {
      if (desktop && !edge.isVisible()) {
        edge.setBounds(screen.getPrimaryDisplay().bounds)
        edge.showInactive()
      }
      else if (!desktop && edge.isVisible()) edge.hide()
    }
    if (!win || !this.ready) return
    const host = getWindow()
    const studio = !this.visible && !this.tourActive && host && !host.isDestroyed() && host.isVisible() && !host.isMinimized() ? host : null
    if (this.hiddenTimer || (!desktop && !studio)) {
      if (win.isVisible()) win.hide()
      this.stopMotion()
      this.drag = null
      this.expanded = false
      this.hover = false
      this.watchCursor(false)
      win.setIgnoreMouseEvents(true)
      this.previous = ''
      return
    }
    const switched = this.docked !== !!studio
    if (switched) {
      this.docked = !!studio
      this.drag = null
      this.expanded = false
      this.hover = false
      this.cancelTracking()
      this.frame = null
      this.previous = ''
      if (studio) {
        win.setAlwaysOnTop(false)
        win.setParentWindow(studio)
      } else {
        win.setParentWindow(null)
        win.setAlwaysOnTop(true, 'screen-saver')
        this.work = screen.getPrimaryDisplay().workArea
      }
    }
    if (studio) {
      this.work = studioPetArea(studio.getContentBounds())
      this.place(studioPetPosition(this.work, this.studioAnchor))
    } else if (switched || !win.isVisible()) {
      this.beginEntry()
    }
    if (!win.isVisible()) win.showInactive()
    if (desktop) {
      edge?.moveTop()
      win.moveTop()
    }
    this.watchCursor(true)
    this.push()
  }

  private beginEntry() {
    if (this.entryAt || this.animKind === 'track') {
      this.startMotion()
      return
    }
    if (this.hasEntered) {
      if (this.work) this.place(this.destination(), this.position)
      return
    }
    this.hasEntered = true
    if (systemPreferences.getAnimationSettings().prefersReducedMotion) {
      this.place(this.destination())
      return
    }
    this.entryAt = performance.now()
    this.tick()
    if (this.entryAt) this.startMotion()
  }

  private tipPoint(physX: number, physY: number, physW: number, physH: number): HudPoint {
    const bounds = screen.getPrimaryDisplay().bounds
    const fx = clamp((physX - this.originPhysX) / Math.max(1, physW), 0, 1)
    const fy = clamp((physY - this.originPhysY) / Math.max(1, physH), 0, 1)
    return {
      x: bounds.x + fx * bounds.width,
      y: bounds.y + fy * bounds.height
    }
  }

  private resolveTip(physX: number, physY: number, physW: number, physH: number, pose: string, kind: string, from: HudPoint) {
    return resolveContact(this.tipPoint(physX, physY, physW, physH), from, hudTrackingPose(kind, pose), this.work ?? undefined)
  }

  trackToPhysical(physX: number, physY: number, physW: number, physH: number, durMs: number, pose: string, kind: string, touchId?: string, touchVerified?: boolean) {
    if (!this.work || ![physX, physY, physW, physH].every(Number.isFinite) || physW <= 0 || physH <= 0) return
    this.spotlight(physX, physY, physW, physH)
    if (this.expanded || this.drag) {
      if (touchId) this.emitTouch(touchId, touchVerified)
      return
    }
    const from = this.position ?? this.destination()
    this.trackGen++
    this.entryAt = 0
    this.animKind = 'track'
    this.animPath = null
    this.animPathCum = []
    this.animPathTotal = 0
    this.animFrom = from
    const resolved = this.resolveTip(physX, physY, physW, physH, pose, kind, from)
    this.contactFlipped = resolved.flipped
    this.pendingTouch = touchId ? { gen: this.trackGen, id: touchId, verified: touchVerified } : null
    this.animTo = resolved.center
    this.animStart = performance.now()
    this.animDur = systemPreferences.getAnimationSettings().prefersReducedMotion
      ? 1
      : Math.max(60, Math.min(1500, durMs || 200))
    this.arc = kind === 'scroll' || pose === 'pen' || kind === 'left_mouse_down' || kind === 'left_mouse_up'
      ? 0 : (this.trackGen % 3) - 1
    this.applyHitTest()
    this.startMotion()
    this.tick()
  }

  trackPathToPhysical(
    points: { x: number; y: number }[],
    dursMs: number[],
    physW: number,
    physH: number,
    pose: string,
    kind: string,
    touchId?: string,
    touchVerified?: boolean
  ) {
    if (!this.work || points.length < 1 || physW <= 0 || physH <= 0) return
    if (!points.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)) || !dursMs.every((d) => Number.isFinite(d))) return
    this.spotlight(points[points.length - 1].x, points[points.length - 1].y, physW, physH)
    if (this.expanded || this.drag) {
      if (touchId) this.emitTouch(touchId, touchVerified)
      return
    }
    const from = this.position ?? this.destination()
    this.trackGen++
    this.entryAt = 0
    this.animKind = 'track'
    const reduced = systemPreferences.getAnimationSettings().prefersReducedMotion
    const last = points[points.length - 1]
    const resolved = this.resolveTip(last.x, last.y, physW, physH, pose, kind, from)
    this.contactFlipped = resolved.flipped
    this.pendingTouch = touchId ? { gen: this.trackGen, id: touchId, verified: touchVerified } : null
    const trackPose = hudTrackingPose(kind, pose)
    const centers = points.map((p) => {
      const tip = this.tipPoint(p.x, p.y, physW, physH)
      const off = hudTipOffset(trackPose, resolved.flipped)
      return { x: tip.x - off.x, y: tip.y - off.y }
    })
    this.animPath = [from, ...centers]
    const segDurs = dursMs.map((d) => (reduced ? 1 : Math.max(60, Math.min(1500, d || 200))))
    while (segDurs.length < centers.length) segDurs.push(200)
    this.animPathCum = [0]
    for (const duration of segDurs.slice(0, centers.length)) {
      this.animPathCum.push(this.animPathCum[this.animPathCum.length - 1] + duration)
    }
    this.animPathTotal = this.animPathCum[this.animPathCum.length - 1]
    this.animFrom = from
    this.animTo = centers[centers.length - 1]
    this.animStart = performance.now()
    this.animDur = this.animPathTotal
    this.applyHitTest()
    this.startMotion()
    this.tick()
  }

  private spotlight(physX: number, physY: number, physW: number, physH: number) {
    const tip = this.tipPoint(physX, physY, physW, physH)
    const bounds = screen.getPrimaryDisplay().bounds
    this.focus = { x: Math.round(tip.x - bounds.x), y: Math.round(tip.y - bounds.y), id: ++this.focusSeq }
    this.push()
  }

  cancelTracking() {
    this.trackGen++
    this.animKind = null
    this.animPath = null
    this.animPathCum = []
    this.animPathTotal = 0
    this.pendingTouch = null
    this.contactFlipped = false
    this.motion = { ...this.motion, face: 1 }
    this.entryAt = 0
    this.applyHitTest()
    this.stopMotion()
  }

  emitTouch(execId: string, verified?: boolean) {
    if (!execId || !this.win || this.win.isDestroyed() || !this.ready || !this.visible) return
    if (this.animKind === 'track') {
      this.pendingTouch = { gen: this.trackGen, id: execId, verified }
      return
    }
    this.win.webContents.send('computer:hudMotion', { ...this.motion, touchId: execId, touchVerified: verified })
  }

  private startMotion() {
    if (!this.timer && this.ready && this.visible && !this.hiddenTimer) {
      this.timer = setInterval(() => this.tick(), TICK_MS)
    }
  }

  private stopMotion() {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.entryAt = 0
    this.animKind = null
    this.applyHitTest()
  }

  private tick() {
    if (!this.work || this.drag || this.expanded) {
      this.stopMotion()
      return
    }
    const previous = this.position
    if (this.animKind === 'track' && this.animDur > 0) {
      const gen = this.trackGen
      const elapsed = performance.now() - this.animStart
      let point = this.animTo
      const done = elapsed >= this.animDur
      if (this.animPath && this.animPath.length > 1 && this.animPathCum.length === this.animPath.length && this.animPathTotal > 0) {
        const dist = Math.min(elapsed, this.animPathTotal)
        let k = 0
        while (k < this.animPath.length - 2 && this.animPathCum[k + 1] < dist) k++
        const a = this.animPath[k]
        const b = this.animPath[k + 1]
        const segSpan = Math.max(1, this.animPathCum[k + 1] - this.animPathCum[k])
        const frac = clamp((dist - this.animPathCum[k]) / segSpan, 0, 1)
        point = a && b ? { x: a.x + (b.x - a.x) * frac, y: a.y + (b.y - a.y) * frac } : this.animPath[this.animPath.length - 1]
      } else {
        point = flightPoint(this.animFrom, this.animTo, elapsed / this.animDur, this.arc)
      }
      this.place(point, done ? null : previous, true)
      if (gen !== this.trackGen) return
      if (done) {
        const pending = this.pendingTouch
        this.pendingTouch = null
        this.hover = false
        this.animKind = null
        this.animPath = null
        this.stopMotion()
        this.applyHitTest()
        this.push()
        if (pending && pending.gen === this.trackGen) this.emitTouch(pending.id, pending.verified)
      }
      return
    }
    if (this.entryAt) {
      const progress = (performance.now() - this.entryAt) / ENTRY_MS
      const point = entryPoint(this.work, this.destination(), progress)
      if (progress >= 1) this.entryAt = 0
      this.place(point, this.entryAt ? previous : null)
      if (!this.entryAt) {
        this.hover = false
        this.animKind = null
        this.stopMotion()
        this.applyHitTest()
        this.push()
      }
      return
    }
    this.stopMotion()
  }

  private place(point: HudPoint, previous: HudPoint | null = null, reach = false) {
    if (!this.work || !this.win || this.win.isDestroyed()) return
    const laid = hudLayout(this.work, point, this.panelHeight, reach)
    const bounds = laid.bounds
    const centerX = laid.centerX
    const panelBelow = laid.panelBelow
    if (reach && !this.entryAt) {
      const bodyH = Math.min(PET_HEIGHT, this.work.height)
      const actualX = bounds.x + centerX
      const actualY = panelBelow ? bounds.y + bodyH / 2 : bounds.y + bounds.height - bodyH / 2
      const dx = Math.round(point.x - actualX)
      const dy = Math.round(point.y - actualY)
      if (dx !== 0 || dy !== 0) {
        bounds.x += dx
        bounds.y += dy
      }
    }
    if (this.entryAt) bounds.x += Math.round(Math.max(0, point.x - (this.work.x + this.work.width - PET_WIDTH / 2)))
    const dx = previous ? point.x - previous.x : 0
    const dy = previous ? point.y - previous.y : 0
    const next: HudMotion = {
      centerX, panelBelow, lean: Math.round(clamp(dx * 0.6, -16, 16) * 10) / 10,
      speed: Math.round(Math.min(1, Math.hypot(dx, dy) / 16) * 100) / 100,
      look: {
        x: Math.abs(dx) > 1 ? Math.sign(dx) : this.motion.look.x,
        y: Math.abs(dy) > 1 ? Math.sign(dy) : this.motion.look.y
      },
      face: reach && !this.entryAt ? (this.contactFlipped ? -1 : 1) : this.motion.face
    }
    this.position = point
    const old = this.frame
    if (!old || old.width !== bounds.width || old.height !== bounds.height) this.win.setBounds(bounds)
    else if (old.x !== bounds.x || old.y !== bounds.y) this.win.setPosition(bounds.x, bounds.y)
    this.frame = bounds
    if (next.centerX !== this.motion.centerX || next.panelBelow !== this.motion.panelBelow || next.lean !== this.motion.lean ||
        next.speed !== this.motion.speed || next.look.x !== this.motion.look.x || next.look.y !== this.motion.look.y ||
        next.face !== this.motion.face) {
      this.motion = next
      if (this.ready) this.win.webContents.send('computer:hudMotion', next)
    }
  }

  setPanelHeight(height: number) {
    if (!Number.isFinite(height)) return
    const next = clamp(Math.ceil(height / 8) * 8, 0, 320)
    if (next === this.panelHeight) return
    this.panelHeight = next
    if (this.position) this.place(this.position)
  }

  setExpanded(value: boolean) {
    if (typeof value !== 'boolean' || this.expanded === value) return
    this.expanded = value
    this.applyHitTest()
    if (value) this.stopMotion()
    this.push()
  }

  setInteractive(value: boolean) {
    if (typeof value !== 'boolean') return
    this.hover = value
    this.applyHitTest()
  }

  private applyHitTest() {
    if (!this.win || this.win.isDestroyed()) return
    const ignore = !this.drag && !this.expanded && (this.animKind === 'track' || !this.hover)
    const forward = ignore && this.cursorNear && this.animKind !== 'track' && (this.docked || this.chat.status !== 'acting')
    this.win.setIgnoreMouseEvents(ignore, forward ? { forward: true } : undefined)
  }

  private watchCursor(on: boolean) {
    if (on && !this.cursorTimer) {
      this.cursorTimer = setInterval(() => this.checkCursor(), CURSOR_POLL_MS)
      this.checkCursor()
      return
    }
    if (on || !this.cursorTimer) return
    clearInterval(this.cursorTimer)
    this.cursorTimer = null
    this.cursorNear = false
  }

  private checkCursor() {
    const frame = this.frame
    if (!frame) return
    const p = screen.getCursorScreenPoint()
    const near = p.x >= frame.x && p.x < frame.x + frame.width && p.y >= frame.y && p.y < frame.y + frame.height
    if (near === this.cursorNear) return
    this.cursorNear = near
    if (!near) this.hover = false
    this.applyHitTest()
  }

  dragStart(x: number, y: number) {
    if (!this.work || !this.frame || !Number.isFinite(x) || !Number.isFinite(y)) return
    this.stopMotion()
    const cx = this.frame.x + this.motion.centerX
    const cy = this.frame.y + PET_HEIGHT / 2 + (this.motion.panelBelow ? 0 : this.frame.height - PET_HEIGHT)
    this.drag = { x: x - cx, y: y - cy }
    this.applyHitTest()
    this.push()
  }

  dragMove(x: number, y: number) {
    if (!this.drag || !this.work || !Number.isFinite(x) || !Number.isFinite(y)) return
    const w = this.work
    const point = {
      x: clamp(x - this.drag.x, w.x + PET_WIDTH / 2, w.x + w.width - PET_WIDTH / 2),
      y: clamp(y - this.drag.y, w.y + PET_HEIGHT / 2, w.y + w.height - PET_HEIGHT / 2)
    }
    if (this.docked) this.studioAnchor = studioPetAnchor(w, point)
    else this.home = point
    this.place(point, this.position)
  }

  dragEnd() {
    this.drag = null
    this.applyHitTest()
    if (this.position) this.place(this.position)
  }

  hideTemporarily() {
    if (this.hiddenTimer) clearTimeout(this.hiddenTimer)
    this.hiddenTimer = setTimeout(() => {
      this.hiddenTimer = null
      this.syncVisibility()
    }, 60_000)
    this.syncVisibility()
  }

  payload(): HudPayload | null {
    if (!this.state) return null
    const { status, thought, lastAction, stuck, ownerSessionId } = this.state
    const ask = this.chat.ask
    const protectedStatus = status === 'paused' || status === 'takeover'
    const desktopToolNow = !this.chat.tool || this.chat.tool === 'computer' || this.chat.tool === 'progress'
    const showAction = this.visible && !!lastAction && desktopToolNow && !protectedStatus && this.chat.status === 'acting'
    return {
      status: protectedStatus ? status : ask ? 'waiting' : ownerSessionId && !this.chat.tool ? status : this.chat.status,
      thought: ownerSessionId || protectedStatus ? thought : '',
      activity: this.chat.activity, tool: this.chat.tool, toolId: this.chat.toolId,
      message: ask?.[1] ?? this.chat.message, turn: this.chat.turn, askId: ask?.[0] ?? '',
      stuck: !!stuck, lang: this.lang, voice: this.voice, expanded: this.expanded, desktopActive: !!ownerSessionId,
      windowTitle: this.state.activeWindowTitle ?? '',
      action: showAction
        ? {
            kind: lastAction.kind,
            pose: lastAction.pose ?? '',
            id: lastAction.execId ?? lastAction.id,
            method: lastAction.method,
            usesSystemCursor: lastAction.usesSystemCursor,
            verified: lastAction.verified
          }
        : null,
      enter: !!this.entryAt, killKey: this.killKey, focus: this.focus, ...this.motion
    }
  }

  private push() {
    if (!this.ready || (!this.visible && !this.docked) || this.hiddenTimer) return
    const payload = this.payload()
    if (!payload) return
    const key = JSON.stringify(payload)
    if (key === this.previous) return
    this.previous = key
    this.liveWin()?.webContents.send('computer:hud', payload)
    if (this.visible && this.edgeReady) this.liveEdge()?.webContents.send('computer:hud', payload)
  }

  destroy() {
    if (this.settleTimer) clearTimeout(this.settleTimer)
    this.settleTimer = null
    this.docked = false
    if (this.hiddenTimer) clearTimeout(this.hiddenTimer)
    if (this.lingerTimer) clearTimeout(this.lingerTimer)
    this.hiddenTimer = null
    this.lingerTimer = null
    this.stopMotion()
    this.watchCursor(false)
    const win = this.win
    const edge = this.edge
    this.win = null
    this.edge = null
    this.ready = false
    this.edgeReady = false
    win?.destroy()
    edge?.destroy()
  }
}

export const floatingHud = new FloatingHudManager()
