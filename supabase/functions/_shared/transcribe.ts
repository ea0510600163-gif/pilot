import { voicePriceBasisPoints } from './voices.ts'

export const transcribeMaxBytes = 2 * 1024 * 1024
export const transcribeMaxMs = 60_000
export const transcribeDailyMs = 2 * 60 * 60 * 1000
export const transcribeToleranceMs = 1000
export const transcribeMinuteLimit = 40
export const transcribePriceBasisPoints = voicePriceBasisPoints

export interface TranscribeTariff {
  tariff: string
  model: string
  hourNanoUsd: number
  minMs: number
  stepMs: number
}

export function transcribeTariff(get: (name: string) => string | undefined): TranscribeTariff | null {
  const tariff = get('TRANSCRIBE_TARIFF')?.trim() ?? ''
  const model = get('TRANSCRIBE_MODEL')?.trim() || 'scribe_v2'
  const [hourNanoUsd, minMs, stepMs] = ['TRANSCRIBE_HOUR_NANO_USD', 'TRANSCRIBE_MIN_MS', 'TRANSCRIBE_STEP_MS'].map((name) => Number(get(name)?.trim() || NaN))
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(tariff) || !/^[a-z0-9_]{1,40}$/.test(model)) return null
  if (!Number.isSafeInteger(hourNanoUsd) || hourNanoUsd <= 0 || !Number.isSafeInteger(minMs) || minMs < 0 || !Number.isSafeInteger(stepMs) || stepMs < 1) return null
  if (get('TRANSCRIBE_VERIFIED_TARIFF') !== [tariff, model, hourNanoUsd, minMs, stepMs].join(':')) return null
  return { tariff, model, hourNanoUsd, minMs, stepMs }
}

export function billedMs(audioMs: number, rule: Pick<TranscribeTariff, 'minMs' | 'stepMs'>): number {
  if (!(audioMs > 0 && Number.isFinite(audioMs))) throw new Error('invalid_duration')
  return Math.ceil(Math.max(audioMs, rule.minMs) / rule.stepMs) * rule.stepMs
}

const OPUS_SAMPLES = [480, 960, 1920, 2880]
const CELT_SAMPLES = [120, 240, 480, 960]

function opusPacketSamples(packet: Uint8Array): number | null {
  if (!packet.length) return null
  const config = packet[0] >> 3
  const size = config < 12 ? OPUS_SAMPLES[config % 4] : config < 16 ? OPUS_SAMPLES[config % 2] : CELT_SAMPLES[config % 4]
  const code = packet[0] & 3
  const frames = code === 0 ? 1 : code < 3 ? 2 : packet.length > 1 ? packet[1] & 0x3f : 0
  const samples = frames * size
  return frames > 0 && samples <= 5760 ? samples : null
}

function vint(data: Uint8Array, at: number, keepMarker: boolean): { value: number; length: number; unknown: boolean } | null {
  const first = data[at]
  if (first === undefined || first === 0) return null
  const length = Math.clz32(first) - 23
  if (length > 8 || at + length > data.length) return null
  let value = keepMarker ? first : first & (0xff >> length)
  let ones = value === (0xff >> length)
  for (let i = 1; i < length; i++) {
    value = value * 256 + data[at + i]
    ones &&= data[at + i] === 0xff
  }
  return { value, length, unknown: !keepMarker && ones }
}

const WEBM_MASTERS = new Set([0x18538067, 0x1f43b675, 0xa0, 0x1654ae6b, 0xae, 0x1549a966])

function uint(data: Uint8Array, at: number, size: number): number {
  let value = 0
  for (let i = 0; i < size; i++) value = value * 256 + data[at + i]
  return value
}

function webmOpusMs(data: Uint8Array): number | null {
  let at = 0
  let samples = 0
  let codec = ''
  let tracks = 0
  let scale = 1_000_000
  let cluster = 0
  let declared = 0
  let end = 0
  while (at < data.length) {
    const id = vint(data, at, true)
    if (!id) return null
    const size = vint(data, at + id.length, false)
    if (!size) return null
    const body = at + id.length + size.length
    if (WEBM_MASTERS.has(id.value)) {
      if (id.value === 0xae) tracks++
      at = body
      continue
    }
    if (size.unknown || body + size.value > data.length) return null
    if (id.value === 0x86) codec = new TextDecoder().decode(data.subarray(body, body + size.value))
    if (id.value === 0x2ad7b1) scale = uint(data, body, size.value)
    if (id.value === 0xe7) cluster = uint(data, body, size.value)
    if (id.value === 0x4489 && (size.value === 4 || size.value === 8)) {
      const view = new DataView(data.buffer, data.byteOffset + body, size.value)
      declared = size.value === 4 ? view.getFloat32(0) : view.getFloat64(0)
    }
    if (id.value === 0xa3 || id.value === 0xa1) {
      const track = vint(data, body, false)
      if (!track) return null
      const flags = data[body + track.length + 2]
      if (flags === undefined || flags & 0x06) return null
      const n = opusPacketSamples(data.subarray(body + track.length + 3, body + size.value))
      if (n === null) return null
      samples += n
      const relative = new DataView(data.buffer, data.byteOffset + body + track.length, 2).getInt16(0)
      end = Math.max(end, ((cluster + relative) * scale) / 1e6 + n / 48)
    }
    at = body + size.value
  }
  if (codec !== 'A_OPUS' || tracks !== 1 || !(scale > 0) || !Number.isFinite(declared) || declared < 0) return null
  return Math.max(samples / 48, end, (declared * scale) / 1e6)
}

function oggOpusMs(data: Uint8Array): number | null {
  const packets: Uint8Array[] = []
  let pending: number[] = []
  let serial: number | null = null
  let granule = 0
  let at = 0
  while (at < data.length) {
    if (at + 27 > data.length || data[at] !== 0x4f || data[at + 1] !== 0x67 || data[at + 2] !== 0x67 || data[at + 3] !== 0x53 || data[at + 4] !== 0) return null
    const view = new DataView(data.buffer, data.byteOffset + at, 27)
    const pageSerial = view.getUint32(14, true)
    if (serial === null) serial = pageSerial
    if (pageSerial !== serial) return null
    const position = view.getBigUint64(6, true)
    if (position !== 0xffffffffffffffffn) {
      if (position > BigInt(Number.MAX_SAFE_INTEGER)) return null
      granule = Math.max(granule, Number(position))
    }
    const count = data[at + 26]
    let body = at + 27 + count
    if (body > data.length) return null
    for (let i = 0; i < count; i++) {
      const lace = data[at + 27 + i]
      if (body + lace > data.length) return null
      for (let k = 0; k < lace; k++) pending.push(data[body + k])
      body += lace
      if (lace < 255) {
        packets.push(Uint8Array.from(pending))
        pending = []
      }
    }
    at = body
  }
  const ascii = (p: Uint8Array) => new TextDecoder().decode(p.subarray(0, 8))
  if (pending.length || packets.length < 2 || ascii(packets[0]) !== 'OpusHead' || ascii(packets[1]) !== 'OpusTags') return null
  let samples = 0
  for (const packet of packets.slice(2)) {
    const n = opusPacketSamples(packet)
    if (n === null) return null
    samples += n
  }
  return Math.max(samples, granule) / 48
}

export function opusDurationMs(data: Uint8Array): number | null {
  const webm = data.length >= 4 && data[0] === 0x1a && data[1] === 0x45 && data[2] === 0xdf && data[3] === 0xa3
  const ms = webm ? webmOpusMs(data) : oggOpusMs(data)
  return ms && ms > 0 && Number.isFinite(ms) ? Math.ceil(ms) : null
}
