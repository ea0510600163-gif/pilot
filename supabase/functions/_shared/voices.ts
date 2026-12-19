export const voiceModel = 'eleven_v4_turbo'
export const voicePriceBasisPoints = 12500

export const voices = [
  ['noura', 'rW7uwwRaxyvZHzBOTZYF', 'نورة', 'Noura', 'ar', 'سعودي · إعلاني', 'Saudi · Commercial'],
  ['nasser', 'cFUFIbKkO2iZFwS8cRnY', 'ناصر', 'Nasser', 'ar', 'سعودي · احترافي', 'Saudi · Professional'],
  ['maryam', 'aMmeBf0lzDYlouyfqNjh', 'مريم', 'Maryam', 'ar', 'سعودي · هادئ', 'Saudi · Calm'],
  ['jumana', '4uJbyDJGijiDphW2T3vP', 'جمانة', 'Jumana', 'ar', 'حجازي · دافئ', 'Hijazi · Warm'],
  ['khalifa', 'pu898dCezKb5nwKM5RJV', 'خليفة', 'Khalifa', 'ar', 'إماراتي · خليجي', 'Emirati · Gulf'],
  ['adam', 'OFHP1Qg30FPoNfkUFFlA', 'آدم', 'Adam', 'ar', 'مصري · عميق', 'Egyptian · Deep'],
  ['mazen', 'rPNcQ53R703tTmtue1AT', 'مازن', 'Mazen', 'ar', 'فصحى · رسمي', 'Modern Standard Arabic · Formal'],
  ['emma', 'D4Tbiyg7vzEFgt2YveGl', 'إيما', 'Emma', 'en', 'أمريكي · ودود', 'American · Warm'],
  ['george', 'JBFqnCBsd6RMkjVDRZzb', 'جورج', 'George', 'en', 'بريطاني · قصصي', 'British · Storytelling'],
  ['sarah', 'EXAVITQu4vr4xnSDxMaL', 'سارة', 'Sarah', 'en', 'أمريكي · واثق', 'American · Confident']
].map(([id, provider, ar, en, language, styleAr, styleEn]) => ({ id, provider, ar, en, language, styleAr, styleEn }))

export interface VoiceInput {
  voice: string
  text: string
  speed?: number
  take?: string
}

export interface VoicePrice {
  mode: 'test' | 'calibration' | 'production'
  quote: string
  credits: number
  available: number
  cached: boolean
  units: number
}

export interface VoiceClip {
  id: string
  voice: string
  src: string
  duration: number
  charged: number
  units: number
  credits: number
  cached: boolean
  mode: VoicePrice['mode']
}

export function validateVoice(input: VoiceInput) {
  if (!voices.some((v) => v.id === input.voice)) throw new Error('invalid_voice')
  if (typeof input.text !== 'string' || !input.text.trim() || Array.from(input.text).length > 2500)
    throw new Error('invalid_text')
  if (input.take !== undefined && (typeof input.take !== 'string' || !/^[-a-zA-Z0-9_]{1,64}$/.test(input.take)))
    throw new Error('invalid_take')
  const speed = input.speed ?? 1
  if (typeof speed !== 'number' || !(speed >= 0.7 && speed <= 1.2)) throw new Error('invalid_speed')
  return { voice: input.voice, text: input.text, speed, take: input.take ?? 'original' }
}

export function voiceCost(units: number, unitNanoUsd: number, creditNanoUsd: number) {
  if (![units, unitNanoUsd, creditNanoUsd].every((v) => Number.isSafeInteger(v) && v > 0)) throw new Error('invalid_rate')
  const nanos = BigInt(units) * BigInt(unitNanoUsd)
  const rate = BigInt(creditNanoUsd)
  const denominator = rate * 10n
  const milli = Number((nanos * BigInt(voicePriceBasisPoints) + denominator - 1n) / denominator)
  if (!Number.isSafeInteger(milli) || milli > 2147483647000) throw new Error('cost_overflow')
  return { milli, usd: Number(nanos) / 1e9, reserve: Math.ceil(milli / 1000) }
}
