import type { Lang, RobotVoiceEvent as VoiceEvent } from '@shared/types'

const FILES = import.meta.glob('../assets/voice/*/*.mp3', { eager: true, query: '?url', import: 'default' }) as Record<string, string>
const URGENT: ReadonlySet<VoiceEvent> = new Set(['ask', 'error'])
const COOLDOWN_MS: Record<VoiceEvent, number> = { start: 60_000, working: 14_000, done: 20_000, ask: 8_000, error: 20_000, paused: 15_000, takeover: 15_000 }
const GAP_MS = 2500
const VOLUME = 0.7

function variants(lang: Lang, event: VoiceEvent): string[] {
  const prefix = `../assets/voice/${lang}/${event}-`
  return Object.keys(FILES).filter((path) => path.startsWith(prefix)).sort().map((path) => FILES[path])
}

let current: HTMLAudioElement | null = null
let endedAt = 0
const lastAt = new Map<VoiceEvent, number>()
const lastUrl = new Map<VoiceEvent, string>()

export function speak(event: VoiceEvent, lang: Lang): void {
  const now = Date.now()
  if (now - (lastAt.get(event) ?? -Infinity) < COOLDOWN_MS[event]) return
  const urgent = URGENT.has(event)
  if (current && !current.ended && !current.paused) {
    if (!urgent) return
    current.pause()
  } else if (!urgent && now - endedAt < GAP_MS) return
  const options = variants(lang, event)
  if (!options.length) return
  const fresh = options.filter((url) => url !== lastUrl.get(event))
  const pool = fresh.length ? fresh : options
  const url = pool[Math.floor(Math.random() * pool.length)]
  const audio = new Audio(url)
  audio.volume = VOLUME
  audio.onended = () => {
    endedAt = Date.now()
    if (current === audio) current = null
  }
  current = audio
  lastAt.set(event, now)
  lastUrl.set(event, url)
  void audio.play().catch((error: unknown) => {
    console.warn('robot voice playback failed', error)
    if (current === audio) current = null
  })
}
