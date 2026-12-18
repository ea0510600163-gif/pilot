import type { Lang, RobotVoiceEvent as VoiceEvent } from '@shared/types'

const FILES = import.meta.glob('../assets/voice/*/*.mp3', { eager: true, query: '?url', import: 'default' }) as Record<string, string>
const URGENT: ReadonlySet<VoiceEvent> = new Set(['ask', 'error', 'done', 'paused', 'takeover'])
const COOLDOWN_MS: Record<Exclude<VoiceEvent, 'start'>, number> = { working: 75_000, looking: 50_000, done: 20_000, ask: 8_000, error: 20_000, paused: 15_000, takeover: 15_000 }
const GAP_MS = 9000
const LINK_CUE_EVENTS: ReadonlySet<VoiceEvent> = new Set(['working', 'looking'])
const LINK_CUE_LEAD_MS = 190
let cueContext: AudioContext | null = null

function linkCue(): number {
  cueContext ??= new AudioContext()
  const ctx = cueContext
  void ctx.resume().catch((error: unknown) => console.warn('robot voice cue failed', error))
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
  audio: HTMLAudioElement
}

const pool = new Map<string, Clip>()
let lead: number | undefined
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
  return { audio }
}

function clipFor(url: string): Clip {
  const saved = pool.get(url)
  if (saved) return saved
  const clip = makeClip(url)
  pool.set(url, clip)
  return clip
}

export function warmVoice(lang: Lang): void {
  for (const event of ['start', 'ask', 'done'] as const) {
    const first = variants(lang, event)[0]
    if (first) clipFor(first)
  }
}

export function stopVoice(): void {
  window.clearTimeout(lead)
  if (!current) return
  current.audio.pause()
  current.audio.onended = null
  current = null
}

export async function speak(event: VoiceEvent, lang: Lang): Promise<boolean> {
  const now = Date.now()
  const start = event === 'start'
  const urgent = URGENT.has(event)
  if (!start && now - (lastAt.get(event) ?? -Infinity) < COOLDOWN_MS[event]) return false
  if (!start && !urgent && (current || now - endedAt < GAP_MS)) return false
  const options = variants(lang, event)
  if (!options.length) return false
  const fresh = options.filter((url) => url !== lastUrl.get(event))
  const urls = fresh.length ? fresh : options
  const url = start ? options[0] : urls[Math.floor(Math.random() * urls.length)]
  if (current) stopVoice()
  const clip = clipFor(url)
  current = clip
  const { audio } = clip
  audio.currentTime = 0
  audio.onended = () => {
    endedAt = Date.now()
    if (current === clip) current = null
  }
  const play = async () => {
    if (current !== clip) return false
    try {
      await audio.play()
      if (!start) {
        lastAt.set(event, now)
        lastUrl.set(event, url)
      }
      return true
    } catch (error) {
      console.warn('robot voice playback failed', error)
      if (current === clip) current = null
      return false
    }
  }
  if (LINK_CUE_EVENTS.has(event)) {
    lead = window.setTimeout(() => { void play() }, linkCue())
    return false
  }
  return play()
}
