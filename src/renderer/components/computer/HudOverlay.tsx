import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { Bot, EyeOff, Hand, Maximize2, Pause, Play, Power, Settings, Square } from 'lucide-react'
import type { HudMotion, HudPayload, RobotPoseName } from '@shared/types'
import { robotContact } from '@shared/robotContact'
import { statusMeta } from '@/lib/computerUi'
import { L } from '@/lib/lang'
import { ROBOT_DIRECTIONAL, ROBOT_POSE_IMAGES, robotPose } from '@/lib/robotPoses'
import { toolMeta } from '@/lib/toolMeta'

const hud = window.nt.hud

function chime(question: boolean) {
  try {
    const audio = new AudioContext()
    if (audio.state === 'suspended') void audio.resume()
    const notes = question ? [622, 830] : [523, 659, 784]
    notes.forEach((hz, i) => {
      const osc = audio.createOscillator()
      const gain = audio.createGain()
      const at = audio.currentTime + i * 0.105
      osc.frequency.value = hz
      gain.gain.setValueAtTime(0.0001, at)
      gain.gain.exponentialRampToValueAtTime(0.055, at + 0.012)
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.22)
      osc.connect(gain).connect(audio.destination)
      osc.start(at)
      osc.stop(at + 0.23)
      if (i === notes.length - 1) osc.onended = () => { void audio.close() }
    })
  } catch {
    return
  }
}

function applyMotion(motion: HudMotion) {
  const root = document.documentElement
  root.dataset.panelBelow = String(motion.panelBelow)
  root.style.setProperty('--pet-center', motion.centerX + 'px')
  root.style.setProperty('--pet-lean', motion.lean + 'deg')
  root.style.setProperty('--pet-speed', String(motion.speed))
  root.style.setProperty('--pet-look-x', String(motion.look.x))
  root.style.setProperty('--pet-face', String(motion.face ?? (motion.look.x < 0 ? -1 : 1)))
}

export default function HudOverlay() {
  const [payload, setPayload] = useState<HudPayload | null>(null)
  const [touch, setTouch] = useState<{ id: string; verified?: boolean } | null>(null)
  const [armed, setArmed] = useState<'stop' | 'quit' | null>(null)
  const panel = useRef<HTMLDivElement>(null)
  const dragging = useRef(false)
  const dragFrame = useRef(0)
  const dragPending = useRef<{ x: number; y: number } | null>(null)
  const motionLive = useRef(false)
  const lastSignal = useRef<string | null>(null)
  const [shownPose, setShownPose] = useState<RobotPoseName>('hero')
  const [fadingPose, setFadingPose] = useState<RobotPoseName | null>(null)
  useEffect(() => {
    let live = true
    let received = false
    const apply = (value: HudPayload) => {
      if (!motionLive.current) applyMotion(value)
      document.documentElement.lang = value.lang
      document.documentElement.dir = value.lang === 'ar' ? 'rtl' : 'ltr'
      setPayload(value)
    }
    const applyTouchMotion = (value: HudMotion) => {
      motionLive.current = true
      applyMotion(value)
      if (value.touchId) setTouch({ id: value.touchId, verified: value.touchVerified })
    }
    const off = window.nt.on<HudPayload>('computer:hud', value => { received = true; apply(value) })
    const offMotion = window.nt.on<HudMotion>('computer:hudMotion', applyTouchMotion)
    void hud.payload().then(value => { if (live && !received && value) apply(value) }).catch(() => {
      window.setTimeout(() => {
        if (!live || received) return
        void hud.payload().then(value => { if (live && !received && value) apply(value) }).catch(() => undefined)
      }, 1000)
    })
    return () => { live = false; off(); offMotion() }
  }, [])
  const ready = !!payload
  useLayoutEffect(() => {
    const element = panel.current
    if (!element) return
    let lastH = -1
    const resize = () => {
      const h = element.offsetHeight
      if (h === lastH) return
      lastH = h
      void hud.setPanelHeight(h)
    }
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(element)
    return () => observer.disconnect()
  }, [ready])
  useEffect(() => {
    let hovered = false
    const hit = (next: boolean) => {
      if (next === hovered) return
      hovered = next
      void hud.setInteractive(next)
    }
    let raf = 0
    let pending: { x: number; y: number } | null = null
    const move = (e: MouseEvent) => {
      pending = { x: e.clientX, y: e.clientY }
      if (raf) return
      raf = window.requestAnimationFrame(() => {
        raf = 0
        if (!pending) return
        hit(dragging.current || !!document.elementFromPoint(pending.x, pending.y)?.closest('button, .pet-glass'))
      })
    }
    const leave = () => { if (!dragging.current) hit(false) }
    const release = () => {
      if (dragFrame.current) window.cancelAnimationFrame(dragFrame.current)
      dragFrame.current = 0
      dragPending.current = null
      if (dragging.current) { dragging.current = false; void hud.dragEnd() }
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('blur', release)
    document.addEventListener('mouseleave', leave)
    return () => {
      if (raf) window.cancelAnimationFrame(raf)
      window.removeEventListener('mousemove', move)
      window.removeEventListener('blur', release)
      document.removeEventListener('mouseleave', leave)
      release()
      hit(false)
    }
  }, [])
  const signal = payload?.askId || (payload?.status === 'done' ? 'done-' + payload.turn : '')
  useEffect(() => {
    if (lastSignal.current === null) { lastSignal.current = signal; return }
    if (signal && lastSignal.current !== signal && !payload?.voice) chime(!!payload?.askId)
    lastSignal.current = signal
  }, [signal, payload?.askId, payload?.voice])
  useEffect(() => {
    if (!armed) return
    const timer = window.setTimeout(() => setArmed(null), 3000)
    return () => window.clearTimeout(timer)
  }, [armed])
  useEffect(() => {
    if (!touch) return
    const timer = window.setTimeout(() => setTouch(null), 550)
    return () => window.clearTimeout(timer)
  }, [touch])

  const metaNow = payload?.tool ? toolMeta(payload.tool, {}, payload.lang) : null
  const pose: RobotPoseName = !payload
    ? 'hero'
    : payload.enter
      ? 'hero'
      : robotPose({
          status: payload.status,
          actionKind: ['computer', 'progress'].includes(payload.tool ?? '') || !payload.tool ? payload.action?.kind : payload.tool,
          actionPose: ['computer', 'progress'].includes(payload.tool ?? '') || !payload.tool ? payload.action?.pose : undefined,
          toolCat: metaNow?.cat
        })
  useEffect(() => {
    if (pose === shownPose) return
    setFadingPose(shownPose)
    setShownPose(pose)
    const timer = window.setTimeout(() => setFadingPose(null), 200)
    return () => window.clearTimeout(timer)
  }, [pose, shownPose])

  if (!payload) return null
  const { lang, status, action, expanded } = payload
  const t = (ar: string, en: string) => L(lang, ar, en)
  const statusLabel = statusMeta(status, lang).label
  const contact = robotContact(pose)
  const paused = status === 'paused'
  const takeover = status === 'takeover'
  const controls = [
    { action: paused ? 'resume' : 'pause', icon: paused ? Play : Pause, label: paused ? t('استئناف', 'Resume') : t('إيقاف مؤقت', 'Pause'), disabled: !payload.desktopActive || takeover },
    { action: takeover ? 'return' : 'takeover', icon: takeover ? Bot : Hand, label: takeover ? t('إعادة التحكم', 'Return control') : t('استلام التحكم', 'Take over'), disabled: !payload.desktopActive },
    { action: 'restore_studio', icon: Maximize2, label: t('فتح الاستوديو', 'Open Studio'), disabled: false },
    { action: 'stop', icon: Square, label: t('إيقاف', 'Stop'), disabled: !payload.desktopActive }
  ] as const
  const release = () => {
    if (dragFrame.current) window.cancelAnimationFrame(dragFrame.current)
    dragFrame.current = 0
    if (dragPending.current) {
      void hud.dragMove(dragPending.current.x, dragPending.current.y)
      dragPending.current = null
    }
    if (!dragging.current) return
    dragging.current = false
    void hud.dragEnd()
  }
  return <main className="desktop-pet" data-status={status} data-enter={payload.enter || undefined} data-pose={pose}>
    <div ref={panel} className="pet-panel">
      {expanded && <nav className="pet-glass pet-menu" aria-label={t('أدوات الروبوت', 'Robot controls')}>
        {controls.map(({ action: command, icon: Icon, label, disabled }) => {
          const armedStop = command === 'stop' && armed === 'stop'
          const btnLabel = armedStop ? t('اضغط مجدداً للإيقاف الفوري', 'Tap again to stop now') : label
          return <button key={command} disabled={disabled} title={btnLabel} aria-label={btnLabel}
            data-action={command} data-armed={armedStop || undefined} onClick={() => {
              if (command === 'stop' && armed !== 'stop') { setArmed('stop'); return }
              setArmed(null)
              void hud.control(command)
            }}><Icon /></button>
        })}
        <button className="pet-hide" title={t('إخفاء لدقيقة', 'Hide for a minute')} aria-label={t('إخفاء لدقيقة', 'Hide for a minute')} onClick={() => void hud.hide()}><EyeOff /></button>
        <button title={armed === 'quit' ? t('اضغط مجدداً لإنهاء التطبيق', 'Tap again to quit the app') : t('إنهاء التطبيق', 'Quit application')} aria-label={armed === 'quit' ? t('اضغط مجدداً لإنهاء التطبيق', 'Tap again to quit the app') : t('إنهاء التطبيق', 'Quit application')} data-armed={armed === 'quit' || undefined} onClick={() => {
          if (armed !== 'quit') { setArmed('quit'); return }
          setArmed(null)
          void hud.quit()
        }}><Power /></button>
      </nav>}
    </div>
    <div className="pet-body">
      <button className="pet-gear" aria-expanded={expanded} title={t('أدوات الروبوت', 'Robot controls')}
        aria-label={t('أدوات الروبوت', 'Robot controls')} onClick={() => void hud.setExpanded(!expanded)}><Settings /></button>
      <button className="pet-toggle" aria-label={t('اسحب الروبوت', 'Drag robot')} title={statusLabel}
        onPointerDown={e => {
          if (e.button !== 0) return
          dragging.current = true
          e.currentTarget.setPointerCapture(e.pointerId)
          void hud.dragStart(e.screenX, e.screenY)
        }}
        onPointerMove={e => {
          if (!dragging.current) return
          dragPending.current = { x: e.screenX, y: e.screenY }
          if (dragFrame.current) return
          dragFrame.current = window.requestAnimationFrame(() => {
            dragFrame.current = 0
            if (dragPending.current && dragging.current) void hud.dragMove(dragPending.current.x, dragPending.current.y)
            dragPending.current = null
          })
        }}
        onPointerUp={release} onLostPointerCapture={release} onPointerCancel={release}>
        <span className="pet-aura" />
        <span className="pet-reticle" />
        {action && <span key={action.id ?? `${action.kind}|${action.pose}`} className="pet-pulse" />}
        {touch && contact && (
          <span
            key={touch.id}
            className="pet-touch"
            style={{ '--tip-x': contact.x + 'px', '--tip-y': contact.y + 'px' } as CSSProperties}
            data-verified={touch.verified === false ? 'false' : touch.verified ? 'true' : undefined}
            onAnimationEnd={() => setTouch(null)}
          />
        )}
        {pose === 'camera' && <span key={`flash|${action?.kind}|${action?.pose}`} className="pet-flash" />}
        <span className="pet-underglow" />
        <span className="pet-sprite-wrap"><span className="pet-tilt">
          {fadingPose && <img className="pet-sprite pet-sprite-old" data-directional={ROBOT_DIRECTIONAL.has(fadingPose)} draggable={false} alt="" src={ROBOT_POSE_IMAGES[fadingPose]} />}
          <img className="pet-sprite" data-directional={ROBOT_DIRECTIONAL.has(shownPose)} draggable={false} alt="" src={ROBOT_POSE_IMAGES[shownPose]} />
        </span></span>
      </button>
    </div>
  </main>
}
