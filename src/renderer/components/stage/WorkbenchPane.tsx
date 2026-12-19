import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { Clapperboard, Gamepad2, Globe, Smartphone, Camera } from 'lucide-react'
import { useStore, type WorkbenchMode as Mode } from '@/lib/store'
import { L, useLang } from '@/lib/i18n'
import MontagePane from '@/components/stage/MontagePane'
import ImagePane from '@/components/stage/ImagePane'
import GamePane from '@/components/stage/GamePane'
import SitePane from '@/components/stage/SitePane'
import AppPane from '@/components/stage/AppPane'
import WorkshopStart from '@/components/stage/WorkshopStart'

const MODE_OF_SKILL: Record<string, Mode> = {
  'game-3d-pro': 'game',
  'interactive-website': 'site',
  'app-builder': 'app',
  'video-montage-pro': 'montage',
  'image-studio-pro': 'image'
}

const MODES = ['game', 'site', 'app', 'montage', 'image'] as Mode[]

function storedMode(): Mode {
  try {
    const v = localStorage.getItem('nt.workbench')
    return MODES.includes(v as Mode) ? (v as Mode) : 'game'
  } catch {
    return 'game'
  }
}

export default function WorkbenchPane({ active = true, tourMode }: { active?: boolean; tourMode?: Mode }) {
  const { lang } = useLang()
  const sessionId = useStore(s => s.sessionId)
  const skillId = useStore((s) => s.activeSkills.findLast((x) => MODE_OF_SKILL[x.id])?.id)
  const wanted = useStore((s) => s.workbench)
  const [currentMode, setMode] = useState<Mode>(storedMode)
  const mode = tourMode ?? currentMode
  const fresh = useStore((s) => s.items.length === 0 && !s.project)
  const bar = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const mapped = skillId ? MODE_OF_SKILL[skillId] : undefined
    if (mapped) {
      setMode(mapped)
      try { localStorage.setItem('nt.workbench', mapped) } catch {}
    }
  }, [skillId])

  useEffect(() => {
    if (!wanted) return
    setMode(wanted)
    try { localStorage.setItem('nt.workbench', wanted) } catch {}
  }, [wanted])

  const pickMode = (m: Mode) => {
    setMode(m)
    try { localStorage.setItem('nt.workbench', m) } catch {}
    const st = useStore.getState()
    const current = st.activeSkills.findLast((x) => MODE_OF_SKILL[x.id])?.id
    if (!current || MODE_OF_SKILL[current] === m) return
    const next = st.skills.find((x) => MODE_OF_SKILL[x.id] === m)
    if (next) st.switchSkill(next, Object.keys(MODE_OF_SKILL))
  }

  const onModeKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const i = MODES.indexOf(mode)
    if (i < 0) return
    const rtl = getComputedStyle(e.currentTarget).direction === 'rtl'
    const nextKey = rtl ? 'ArrowLeft' : 'ArrowRight'
    const prevKey = rtl ? 'ArrowRight' : 'ArrowLeft'
    const next = e.key === 'Home' ? 0
      : e.key === 'End' ? MODES.length - 1
        : e.key === nextKey ? (i + 1) % MODES.length
          : e.key === prevKey ? (i - 1 + MODES.length) % MODES.length
            : -1
    if (next < 0) return
    e.preventDefault()
    pickMode(MODES[next])
    bar.current?.querySelector<HTMLButtonElement>(`#wb-tab-${MODES[next]}`)?.focus()
  }

  return (
    <div className="wb-root">
      <div ref={bar} className="wb-modes" role="tablist" aria-label={L(lang, 'أوضاع بيئة العمل', 'Workbench modes')} onKeyDown={onModeKey}>
        <button type="button" id="wb-tab-game" data-tour="workshop-game" role="tab" aria-selected={mode === 'game'} aria-controls="wb-panel-game" tabIndex={mode === 'game' ? 0 : -1} className="wb-mode" data-active={mode === 'game'} onClick={() => pickMode('game')}>
          <Gamepad2 size={14} /> {L(lang, 'لعبة', 'Game')}
        </button>
        <button type="button" id="wb-tab-site" data-tour="workshop-site" role="tab" aria-selected={mode === 'site'} aria-controls="wb-panel-site" tabIndex={mode === 'site' ? 0 : -1} className="wb-mode" data-active={mode === 'site'} onClick={() => pickMode('site')}>
          <Globe size={14} /> {L(lang, 'موقع', 'Website')}
        </button>
        <button type="button" id="wb-tab-app" data-tour="workshop-app" role="tab" aria-selected={mode === 'app'} aria-controls="wb-panel-app" tabIndex={mode === 'app' ? 0 : -1} className="wb-mode" data-active={mode === 'app'} onClick={() => pickMode('app')}>
          <Smartphone size={14} /> {L(lang, 'تطبيق', 'App')}
        </button>
        <button type="button" id="wb-tab-montage" data-tour="workshop-montage" role="tab" aria-selected={mode === 'montage'} aria-controls="wb-panel-montage" tabIndex={mode === 'montage' ? 0 : -1} className="wb-mode" data-active={mode === 'montage'} onClick={() => pickMode('montage')}>
          <Clapperboard size={14} /> {L(lang, 'مونتاج', 'Montage')}
        </button>
        <button type="button" id="wb-tab-image" data-tour="workshop-image" role="tab" aria-selected={mode === 'image'} aria-controls="wb-panel-image" tabIndex={mode === 'image' ? 0 : -1} className="wb-mode" data-active={mode === 'image'} onClick={() => pickMode('image')}>
          <Camera size={14} /> {L(lang, 'صور', 'Images')}
        </button>
      </div>

      {fresh && mode !== 'montage' && <WorkshopStart kind={mode} />}
      {!fresh && !sessionId && mode !== 'site' && <p className="t-xs text-mute">{L(lang, 'افتح جلسة لبدء التحرير', 'Open a session to start editing')}</p>}
      {!fresh && sessionId && mode === 'game' && <div id="wb-panel-game" role="tabpanel" aria-labelledby="wb-tab-game" tabIndex={0} className="flex min-h-0 flex-1 flex-col"><GamePane key={sessionId} active={active} /></div>}
      {!fresh && mode === 'site' && <div id="wb-panel-site" role="tabpanel" aria-labelledby="wb-tab-site" tabIndex={0} className="flex min-h-0 flex-1 flex-col"><SitePane active={active} /></div>}
      {!fresh && sessionId && mode === 'app' && <div id="wb-panel-app" role="tabpanel" aria-labelledby="wb-tab-app" tabIndex={0} className="flex min-h-0 flex-1 flex-col"><AppPane key={sessionId} active={active} /></div>}
      {sessionId && mode === 'montage' && <div id="wb-panel-montage" role="tabpanel" aria-labelledby="wb-tab-montage" tabIndex={0} className="flex min-h-0 flex-1 flex-col"><MontagePane key={sessionId} active={active} /></div>}
      {!fresh && sessionId && mode === 'image' && <div id="wb-panel-image" role="tabpanel" aria-labelledby="wb-tab-image" tabIndex={0} className="flex min-h-0 flex-1 flex-col"><ImagePane key={sessionId} active={active} /></div>}
    </div>
  )
}
