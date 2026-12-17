import type { Lang, RobotVoiceEvent as VoiceEvent } from '@shared/types'

const FILES = import.meta.glob('../assets/voice/*/*.mp3', { eager: true, query: '?url', import: 'default' }) as Record<string, string>
const URGENT: ReadonlySet<VoiceEvent> = new Set(['ask', 'error', 'done'])
const COOLDOWN_MS: Record<VoiceEvent, number> = { start: 60_000, working: 75_000, looking: 50_000, done: 20_000, ask: 8_000, error: 20_000, paused: 15_000, takeover: 15_000 }
const GAP_MS = 9000
const LINK_CUE_EVENTS: ReadonlySet<VoiceEvent> = new Set(['start', 'working', 'looking'])
const LINK_CUE_LEAD_MS = 190
let cueContext: AudioContext | null = null

function linkCue(): number {
  cueContext ??= new AudioContext()
  const ctx = cueContext
  void ctx.resume()
  const t = ctx.currentTime
  const gain = ctx.createGain()
  gain.gain.setValueAtTime(0.0001, t)
  gain.gain.exponentialRampToValueAtTime(0.05, t + 0.015)
  gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.17)
  const tone = ctx.createOscillator()
  tone.type = 'sine'
  tone.frequency.setValueAtTime(740, t)
  tone.frequency.exponentialRampToValueAtTime(1480, t + 0.08)
  tone.connect(gain).connect(ctx.destination)
  tone.start(t)
  tone.stop(t + 0.18)
  return LINK_CUE_LEAD_MS
}
const VOLUME = 0.7

interface Clip {
  url: string
  audio: HTMLAudioElement
  busy: boolean
}

const pool = new Map<string, Clip[]>()
let current: Clip | null = null
let endedAt = 0
const lastAt = new Map<VoiceEvent, number>()
const lastUrl = new Map<VoiceEvent, string>()

function variants(lang: Lang, event: VoiceEvent): string[] {
  const prefix = `../assets/voice/${lang}/${event}-`
  return Object.keys(FILES).filter((path) => path.startsWith(prefix)).sort().map((path) => FILES[path])
}

function makeClip(url: string): Clip {
  const audio = new Audio()
  audio.preload = 'auto'
  audio.volume = VOLUME
  audio.src = url
  return { url, audio, busy: false }
}

function clipsFor(url: string): Clip[] {
  let list = pool.get(url)
  if (!list) {
    list = [makeClip(url)]
    pool.set(url, list)
  }
  return list
}

export function warmVoice(lang: Lang): void {
  const prefix = `../assets/voice/${lang}/`
  for (const path of Object.keys(FILES)) {
    if (path.startsWith(prefix)) clipsFor(FILES[path])
  }
}

function stopCurrent(): void {
  if (!current) return
  current.audio.pause()
  try { current.audio.currentTime = 0 } catch {}
  current.busy = false
  current = null
}

export function speak(event: VoiceEvent, lang: Lang): void {
  const now = Date.now()
  if (now - (lastAt.get(event) ?? -Infinity) < COOLDOWN_MS[event]) return
  const urgent = URGENT.has(event)
  if (current && current.busy) {
    if (!urgent) return
    stopCurrent()
  } else if (!urgent && now - endedAt < GAP_MS) return
  const options = variants(lang, event)
  if (!options.length) return
  const fresh = options.filter((url) => url !== lastUrl.get(event))
  const urls = fresh.length ? fresh : options
  const url = urls[Math.floor(Math.random() * urls.length)]
  const list = clipsFor(url)
  let clip = list.find((item) => !item.busy)
  if (!clip) {
    clip = makeClip(url)
    list.push(clip)
  }
  clip.busy = true
  current = clip
  lastAt.set(event, now)
  lastUrl.set(event, url)
  const { audio } = clip
  try { audio.currentTime = 0 } catch {}
  audio.onended = () => {
    endedAt = Date.now()
    clip.busy = false
    if (current === clip) current = null
  }
  const play = () => {
    if (current !== clip) return
    void audio.play().catch((error: unknown) => {
      console.warn('robot voice playback failed', error)
      clip.busy = false
      if (current === clip) current = null
    })
  }
  if (LINK_CUE_EVENTS.has(event)) setTimeout(play, linkCue())
  else play()
}
