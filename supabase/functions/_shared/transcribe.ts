import { voicePriceBasisPoints } from './voices.ts'

export const transcribeModel = 'scribe_v2'
export const transcribeMaxBytes = 4 * 1024 * 1024
export const transcribeMinBytesPerSecond = 2000
export const transcribeMinuteLimit = 40
export const transcribeAudioTypes = ['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg', 'audio/wav']

export function transcribeBoundSeconds(bytes: number): number {
  if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes > transcribeMaxBytes) throw new Error('invalid_size')
  return Math.max(1, Math.ceil(bytes / transcribeMinBytesPerSecond))
}

export function transcribeMillicredits(seconds: number, usdPerHour: number, creditUsd: number): number {
  if (!(seconds > 0 && Number.isFinite(seconds)) || !(usdPerHour > 0 && Number.isFinite(usdPerHour)) || !(creditUsd > 0 && Number.isFinite(creditUsd)))
    throw new Error('invalid_rate')
  const milli = Math.ceil(((seconds * usdPerHour) / 3600) * (voicePriceBasisPoints / 10000) / creditUsd * 1000)
  if (!Number.isSafeInteger(milli)) throw new Error('cost_overflow')
  return milli
}

export function transcribeLanguage(value: unknown): 'ar' | 'en' | null {
  return value === 'ar' || value === 'en' ? value : null
}

export function transcribedSeconds(result: { audio_duration_secs?: unknown; words?: unknown }, bound: number): number {
  const reported = Number(result.audio_duration_secs)
  if (reported > 0 && Number.isFinite(reported)) return reported
  const ends = Array.isArray(result.words) ? result.words.map((w) => Number((w as { end?: unknown })?.end)).filter((n) => n > 0 && Number.isFinite(n)) : []
  return ends.length ? Math.max(...ends) : bound
}
