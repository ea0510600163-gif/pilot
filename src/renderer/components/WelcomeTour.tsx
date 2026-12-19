import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, ArrowRight, Pause, Play, RotateCcw, Volume2, VolumeX, X } from 'lucide-react'
import { robotContact } from '@shared/robotContact'
import { L, useLang } from '@/lib/i18n'
import { useOverlayHold } from '@/lib/overlay'
import { ROBOT_POSE_IMAGES } from '@/lib/robotPoses'
import { stopVoice } from '@/lib/robotVoice'
import type { tourGuide } from '@/lib/welcomeTour'
import { trapDialogFocus } from './ConfirmDialog'

const AUDIO = import.meta.glob('../assets/tour/*/*.mp3', { eager: true, query: '?url', import: 'default' }) as Record<string, string>
const MENUS = ['add', 'model', 'permission'] as const
const TRAVEL_TIME = 620
const TIP = robotContact('pointer')
const WIDTH = 124

function visible(elements: Iterable<HTMLElement>) {
  return Array.from(elements).find((el) => el.getClientRects().length > 0)
}

function anchor(name: string) {
  return visible(document.querySelectorAll<HTMLElement>(`[data-tour="${name}"]`))
}

function press(name: string) {
  const button = anchor(name)
  if (button instanceof HTMLButtonElement && button.hasAttribute('data-tour-press')) button.click()
}

function toggleMenu(name: typeof MENUS[number], open: boolean) {
  const button = anchor(name)
  if (button && (button.getAttribute('aria-expanded') === 'true') !== open) press(name)
}

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(min, max), Math.max(min, value))
}

interface Frame {
  x: number
  y: number
  width: number
  height: number
  viewportWidth: number
  viewportHeight: number
}

function measure(element: HTMLElement | undefined): Frame | null {
  if (!element) return null
  const rect = element.getBoundingClientRect()
  const x = Math.round(Math.max(rect.left, 0))
  const y = Math.round(Math.max(rect.top, 0))
  const width = Math.round(Math.min(rect.right, innerWidth) - x)
  const height = Math.round(Math.min(rect.bottom, innerHeight) - y)
  if (width <= 0 || height <= 0) return null
  return { x, y, width, height, viewportWidth: innerWidth, viewportHeight: innerHeight }
}

export default function WelcomeTour({ guide, onClose, voiceEnabled }: { guide: ReturnType<typeof tourGuide>; onClose: () => void; voiceEnabled: boolean }) {
  const { lang } = useLang()
  const [index, setIndex] = useState(0)
  const [frame, setFrame] = useState<Frame | null>(null)
  const [arrived, setArrived] = useState(false)
  const [tap, setTap] = useState<Frame | null>(null)
  const [playing, setPlaying] = useState(false)
  const [auto, setAuto] = useState(true)
  const [muted, setMuted] = useState(!voiceEnabled)
  const [audioFailed, setAudioFailed] = useState(false)
  const panel = useRef<HTMLElement>(null)
  const audio = useRef<HTMLAudioElement>(null)
  const title = useId()
  const captions = useId()
  const step = guide.steps[index]
  const last = index === guide.steps.length - 1
  const locale = lang === 'ar' ? 0 : 1
  const label = (ar: string, en: string) => L(lang, ar, en)
  const url = AUDIO[`../assets/tour/${lang}/${step.id}.mp3`]
  const close = useRef(onClose)
  close.current = onClose
  useOverlayHold()

  useEffect(() => {
    stopVoice()
    const previous = document.activeElement
    panel.current?.focus({ preventScroll: true })
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopImmediatePropagation()
        close.current()
      } else if (event.key === 'Tab' && panel.current) {
        trapDialogFocus(panel.current, event)
      }
    }
    window.addEventListener('keydown', keyboard, true)
    return () => {
      window.removeEventListener('keydown', keyboard, true)
      for (const menu of MENUS) toggleMenu(menu, false)
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true })
    }
  }, [])

  useEffect(() => {
    setArrived(false)
    setTap(null)
    setAudioFailed(false)
    let raf = 0
    let firstFrame = true
    let tracked = ''
    let scrolled: HTMLElement | undefined
    let landing = false
    let beat = 0
    let destination = step.target
    for (const menu of MENUS) if (menu !== step.menu) toggleMenu(menu, false)
    if (step.menu && step.press !== step.menu) toggleMenu(step.menu, true)
    const track = () => {
      if (firstFrame && step.view === 'main') press('add-back')
      const el = anchor(destination) ?? anchor(step.target) ?? (step.menu ? anchor(step.menu) : undefined) ?? anchor(guide.fallback)
      if (el && el !== scrolled) {
        el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
        scrolled = el
      }
      firstFrame = false
      const next = measure(el)
      const key = next ? Object.values(next).join(',') : ''
      if (key !== tracked) {
        tracked = key
        setFrame(next)
      }
      if (!landing) {
        landing = true
        beat = window.setTimeout(() => {
          if (step.press && anchor(step.press)) {
            setTap(measure(anchor(step.press)))
            if (step.press === step.menu) toggleMenu(step.press, true)
            else press(step.press)
            destination = `${step.menu}-panel`
            panel.current?.focus({ preventScroll: true })
          }
          setArrived(true)
        }, matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : TRAVEL_TIME)
      }
      raf = requestAnimationFrame(track)
    }
    raf = requestAnimationFrame(track)
    return () => {
      cancelAnimationFrame(raf)
      clearTimeout(beat)
    }
  }, [guide.fallback, step])

  useEffect(() => {
    const clip = audio.current
    if (!clip || !url) return
    let active = true
    if (arrived && auto) void clip.play().catch(() => { if (active) setAudioFailed(true) })
    return () => {
      active = false
      clip.pause()
    }
  }, [arrived, auto, url])

  const move = (target: number) => {
    audio.current?.pause()
    setPlaying(false)
    setArrived(false)
    setTap(null)
    setIndex(target)
  }

  const replay = () => {
    const clip = audio.current
    if (!clip) return
    clip.currentTime = 0
    setMuted(false)
    void clip.play().catch(() => setAudioFailed(true))
  }

  const Next = lang === 'ar' ? ArrowLeft : ArrowRight
  const Back = lang === 'ar' ? ArrowRight : ArrowLeft
  const cx = frame ? frame.x + frame.width / 2 : innerWidth / 2
  const cy = frame ? frame.y + frame.height / 2 : innerHeight / 2
  const flipped = cx > innerWidth / 2
  const scale = WIDTH / 150
  const pose = index === 0 ? 'hero' : last ? 'done' : 'pointer'
  const approachX = pose === 'pointer' ? (TIP?.x ?? 0) * scale : -WIDTH * 0.75
  const pointX = frame && frame.width > WIDTH ? frame.x + (flipped ? 0 : frame.width) : cx
  const bodyX = clamp(pointX - approachX * (flipped ? -1 : 1), WIDTH / 2, innerWidth - WIDTH / 2)
  const bodyY = clamp(cy - (TIP?.y ?? 0) * scale, WIDTH / 2, innerHeight - WIDTH / 2)
  const showControlsAbove = cy > innerHeight * 0.55

  return createPortal(
    <div className="welcome-tour no-drag" data-target={step.target} onMouseDown={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}>
      {frame ? <div className="welcome-spotlight" style={{ left: frame.x, top: frame.y, width: frame.width, height: frame.height }} aria-hidden="true" /> : <div className="welcome-dim" aria-hidden="true" />}
      {tap && <div className="welcome-tap" style={{ left: tap.x + tap.width / 2, top: tap.y + tap.height / 2 }} aria-hidden="true" />}
      <div className="welcome-robot" data-talking={playing && !muted} style={{ left: bodyX, top: bodyY, width: WIDTH }} aria-hidden="true">
        <img src={ROBOT_POSE_IMAGES[pose]} data-flipped={flipped && pose === 'pointer'} alt="" draggable={false} />
      </div>
      <section
        ref={panel}
        className="welcome-card"
        data-above={showControlsAbove}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title}
        aria-describedby={captions}
      >
        <div className="welcome-card-head">
          <span className="welcome-meter" dir="ltr">{index + 1} / {guide.steps.length}</span>
          <span className="welcome-progress" aria-hidden="true"><span style={{ width: `${(index + 1) / guide.steps.length * 100}%` }} /></span>
          <button type="button" className="icon-btn" aria-label={label('إنهاء الجولة', 'End tour')} title={label('إنهاء الجولة', 'End tour')} onClick={onClose}><X size={17} /></button>
        </div>
        <div aria-live={playing && !muted ? 'off' : 'polite'}>
          <h2 id={title}>{step.title[locale]}</h2>
          <p id={captions}>{step.narration[locale]}</p>
        </div>
        {audioFailed && <p className="welcome-audio-status" role="status">{label('تعذّر تشغيل المقطع الصوتي. اضغط إعادة الصوت للمحاولة.', 'Could not play this clip. Use Replay audio to try again.')}</p>}
        <audio
          key={`${lang}-${step.id}`}
          ref={audio}
          src={url}
          muted={muted}
          preload="auto"
          onPlay={() => { setAudioFailed(false); setPlaying(true) }}
          onPause={() => setPlaying(false)}
          onError={() => setAudioFailed(true)}
          onEnded={() => {
            setPlaying(false)
            if (auto && !last) move(index + 1)
          }}
        />
        <div className="welcome-controls">
          <button type="button" className="icon-btn" aria-label={auto ? label('إيقاف الجولة مؤقتًا', 'Pause tour') : label('استئناف الجولة', 'Resume tour')} title={auto ? label('إيقاف الجولة مؤقتًا', 'Pause tour') : label('استئناف الجولة', 'Resume tour')} onClick={() => setAuto(!auto)} disabled={!url}>{auto ? <Pause size={16} /> : <Play size={16} />}</button>
          <button type="button" className="icon-btn" aria-label={label('أعد الصوت', 'Replay audio')} title={label('أعد الصوت', 'Replay audio')} onClick={replay} disabled={!url}><RotateCcw size={16} /></button>
          <button type="button" className="icon-btn" aria-label={muted ? label('تشغيل الصوت', 'Turn sound on') : label('كتم الصوت', 'Mute sound')} title={muted ? label('تشغيل الصوت', 'Turn sound on') : label('كتم الصوت', 'Mute sound')} onClick={() => setMuted(!muted)} disabled={!url}>{muted ? <VolumeX size={16} /> : <Volume2 size={16} />}</button>
          <span className="flex-1" />
          <button type="button" className="icon-btn" aria-label={label('الخطوة السابقة', 'Previous step')} title={label('الخطوة السابقة', 'Previous step')} onClick={() => move(index - 1)} disabled={index === 0}><Back size={16} /></button>
          <button type="button" className="btn btn-brass" onClick={last ? onClose : () => move(index + 1)}>{last ? label('إنهاء', 'Finish') : label('التالي', 'Next')} {!last && <Next size={15} />}</button>
        </div>
      </section>
    </div>,
    document.body
  )
}
