import type { MontageGeneratedMusic } from './montage'

export interface ResolvedMusicSpec {
  bpm: number
  rootMidi: number
  mode: 'major' | 'minor' | 'dorian'
  seed: number
  style: 'calm' | 'drive' | 'cinematic'
}

const NOTE_SEMITONE: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }

export function resolveMusicSpec(spec: MontageGeneratedMusic | undefined): ResolvedMusicSpec {
  const s = spec ?? {}
  const bpm = typeof s.bpm === 'number' && Number.isFinite(s.bpm) ? Math.min(300, Math.max(30, s.bpm)) : 92
  let rootMidi = 57
  if (typeof s.root === 'number' && Number.isFinite(s.root)) rootMidi = Math.round(Math.min(127, Math.max(0, s.root)))
  else if (typeof s.root === 'string') {
    const m = /^([A-Ga-g])([#b]?)$/.exec(s.root.trim())
    if (m) {
      let semi = NOTE_SEMITONE[m[1].toUpperCase()]
      if (m[2] === '#') semi += 1
      if (m[2] === 'b') semi -= 1
      rootMidi = 57 + (((semi - 9) % 12) + 12) % 12
    }
  }
  const mode = s.mode === 'major' || s.mode === 'dorian' ? s.mode : 'minor'
  const style = s.style === 'drive' || s.style === 'cinematic' ? s.style : 'calm'
  const seed = typeof s.seed === 'number' && Number.isFinite(s.seed) ? Math.trunc(s.seed) : 7
  return { bpm, rootMidi, mode, seed, style }
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0 || 1
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const midiHz = (m: number): number => 440 * Math.pow(2, (m - 69) / 12)

interface ChordDef { rootOffset: number; tones: number[] }

function progression(mode: ResolvedMusicSpec['mode']): ChordDef[] {
  const maj = [0, 4, 7]
  const min = [0, 3, 7]
  if (mode === 'major') return [
    { rootOffset: 0, tones: maj }, { rootOffset: 7, tones: maj },
    { rootOffset: 9, tones: min }, { rootOffset: 5, tones: maj }
  ]
  if (mode === 'dorian') return [
    { rootOffset: 0, tones: min }, { rootOffset: 10, tones: maj },
    { rootOffset: 5, tones: maj }, { rootOffset: 0, tones: min }
  ]
  return [
    { rootOffset: 0, tones: min }, { rootOffset: 8, tones: maj },
    { rootOffset: 3, tones: maj }, { rootOffset: 10, tones: maj }
  ]
}

function scaleSemitones(mode: ResolvedMusicSpec['mode']): number[] {
  if (mode === 'major') return [0, 2, 4, 5, 7, 9, 11]
  if (mode === 'dorian') return [0, 2, 3, 5, 7, 9, 10]
  return [0, 2, 3, 5, 7, 8, 10]
}

export function encodeWav16(samplesL: Float32Array, samplesR: Float32Array, sampleRate: number): Uint8Array {
  const n = Math.min(samplesL.length, samplesR.length)
  const buf = new ArrayBuffer(44 + n * 4)
  const v = new DataView(buf)
  const wstr = (off: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i)) }
  wstr(0, 'RIFF'); v.setUint32(4, 36 + n * 4, true); wstr(8, 'WAVE'); wstr(12, 'fmt ')
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true)
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 4, true)
  v.setUint16(32, 4, true); v.setUint16(34, 16, true)
  wstr(36, 'data'); v.setUint32(40, n * 4, true)
  for (let i = 0; i < n; i++) {
    const l = Math.max(-1, Math.min(1, samplesL[i]))
    const r = Math.max(-1, Math.min(1, samplesR[i]))
    v.setInt16(44 + i * 4, Math.round(l * 32767), true)
    v.setInt16(44 + i * 4 + 2, Math.round(r * 32767), true)
  }
  return new Uint8Array(buf)
}

export function generateMusicWav(spec: MontageGeneratedMusic | undefined, durationSec: number): Uint8Array {
  const r = resolveMusicSpec(spec)
  const dur = Number.isFinite(durationSec) ? Math.min(3600, Math.max(0, durationSec)) : 0
  const sampleRate = 44100
  const totalSamples = Math.max(sampleRate, Math.floor(dur * sampleRate))
  const L = new Float32Array(totalSamples)
  const R = new Float32Array(totalSamples)
  const rng = mulberry32(r.seed * 2654435761 + r.bpm * 97 + r.rootMidi * 131)
  const beatSec = 60 / r.bpm
  const barSec = beatSec * 4
  const chords = progression(r.mode)
  const scale = scaleSemitones(r.mode)
  const style = r.style

  const addTone = (startSec: number, durSec: number, freq: number, gain: number, kind: 'sine' | 'tri' | 'pad', pan = 0, decayPow = 1) => {
    const s0 = Math.floor(startSec * sampleRate)
    const s1 = Math.min(totalSamples, Math.floor((startSec + durSec) * sampleRate))
    if (s1 <= s0 || s0 >= totalSamples) return
    const gl = gain * (1 - Math.max(-0.8, Math.min(0.8, pan)) * 0.5)
    const gr = gain * (1 + Math.max(-0.8, Math.min(0.8, pan)) * 0.5)
    for (let i = s0; i < s1; i++) {
      const lt = (i - s0) / sampleRate
      const u = (i - s0) / Math.max(1, s1 - s0)
      const attack = kind === 'pad' ? Math.min(1, lt / 0.4) : Math.min(1, lt / 0.01)
      const rel = kind === 'pad' ? Math.min(1, (durSec - lt) / 0.5) : 1
      const env = attack * rel * Math.pow(1 - u, decayPow) * (kind === 'pad' ? 1 : 1 - u * 0.3)
      const ph = lt * freq * Math.PI * 2
      let s = Math.sin(ph)
      if (kind === 'tri') s = Math.sin(ph) + 0.25 * Math.sin(ph * 3) + 0.08 * Math.sin(ph * 5)
      if (kind === 'pad') s = Math.sin(ph) + 0.35 * Math.sin(ph * 2.001) + 0.15 * Math.sin(ph * 3)
      L[i] += s * env * gl
      R[i] += s * env * gr
    }
  }
  const addNoise = (startSec: number, durSec: number, gain: number, sweepDown: boolean) => {
    const s0 = Math.floor(startSec * sampleRate)
    const s1 = Math.min(totalSamples, Math.floor((startSec + durSec) * sampleRate))
    if (s1 <= s0 || s0 >= totalSamples) return
    let prev = 0
    for (let i = s0; i < s1; i++) {
      const u = (i - s0) / Math.max(1, s1 - s0)
      const white = rng() * 2 - 1
      const smooth = sweepDown ? prev + (white - prev) * (0.5 - u * 0.35) : white
      prev = smooth
      const env = (1 - u) * (sweepDown ? 1 : 0.7)
      L[i] += smooth * env * gain
      R[i] += smooth * env * gain * 0.9
    }
  }
  const addKick = (startSec: number, gain: number) => {
    const dur = 0.18
    const s0 = Math.floor(startSec * sampleRate)
    const s1 = Math.min(totalSamples, Math.floor((startSec + dur) * sampleRate))
    for (let i = s0; i < s1; i++) {
      const lt = (i - s0) / sampleRate
      const f = 130 * Math.exp(-lt * 22) + 38
      const env = Math.exp(-lt * 18)
      const s = Math.sin(lt * f * Math.PI * 2) * env * gain
      L[i] += s; R[i] += s
    }
  }

  let melodyDeg = 4
  const totalBars = Math.ceil(dur / barSec) + 1
  for (let bar = 0; bar < totalBars; bar++) {
    const barStart = bar * barSec
    if (barStart >= dur) break
    const chord = chords[bar % chords.length]
    const chordRoot = r.rootMidi + chord.rootOffset
    for (const tone of chord.tones) {
      addTone(barStart, barSec * 1.05, midiHz(chordRoot + 12 + tone), style === 'calm' ? 0.055 : 0.075, 'pad', tone === 0 ? 0 : (tone - 3.5) * 0.12)
    }
    addTone(barStart, barSec, midiHz(chordRoot), 0.16, 'sine')
    const bassSteps = style === 'calm' ? 4 : 8
    for (let st = 0; st < bassSteps; st++) {
      const t = barStart + (st / bassSteps) * barSec
      if (t >= dur) break
      const accent = st % 2 === 0 ? 1 : 0.65
      addTone(t, beatSec * 0.9, midiHz(chordRoot - 12), 0.22 * accent, 'sine')
    }
    const melEvery = style === 'calm' ? beatSec : beatSec / 2
    const melSteps = Math.floor(barSec / melEvery)
    for (let st = 0; st < melSteps; st++) {
      const t = barStart + st * melEvery
      if (t >= dur) break
      const onChordTone = st === 0
      const step = Math.round((rng() - 0.5) * 4)
      melodyDeg = Math.max(0, Math.min(scale.length * 2 - 1, melodyDeg + (step === 0 ? (rng() > 0.5 ? 1 : -1) : step)))
      if (!onChordTone && rng() < (style === 'calm' ? 0.3 : 0.18)) continue
      const deg = melodyDeg % scale.length
      const oct = Math.floor(melodyDeg / scale.length)
      const semi = scale[deg] + oct * 12
      const base = onChordTone ? chordRoot + 24 + chord.tones[Math.floor(rng() * chord.tones.length)] : r.rootMidi + 24 + semi
      addTone(t, melEvery * 1.8, midiHz(base), style === 'cinematic' ? 0.13 : 0.11, 'tri', (rng() - 0.5) * 0.4, 1.4)
    }
    if (style === 'drive') {
      for (let st = 0; st < 16; st++) {
        const t = barStart + (st / 16) * barSec
        if (t >= dur) break
        const tone = chord.tones[st % chord.tones.length]
        addTone(t, beatSec * 0.45, midiHz(chordRoot + 24 + tone), 0.045, 'tri', ((st % 4) - 1.5) * 0.18, 2)
      }
      for (let b = 0; b < 4; b++) addKick(barStart + b * beatSec, 0.5)
      addNoise(barStart + beatSec, 0.16, 0.16, true)
      addNoise(barStart + beatSec * 3, 0.16, 0.16, true)
      for (let b = 0; b < 8; b++) addNoise(barStart + b * beatSec * 0.5 + beatSec * 0.25, 0.05, 0.05, false)
    } else if (style === 'cinematic') {
      addKick(barStart, 0.32)
      addKick(barStart + beatSec * 2, 0.26)
      addTone(barStart, beatSec * 1.8, midiHz(chordRoot + 24 + chord.tones[0]), 0.1, 'tri', -0.2, 1.2)
      addTone(barStart + beatSec * 2, beatSec * 1.8, midiHz(chordRoot + 24 + chord.tones[2]), 0.09, 'tri', 0.2, 1.2)
    }
  }

  let peak = 0
  for (let i = 0; i < totalSamples; i++) {
    L[i] = Math.tanh(L[i] * 1.4)
    R[i] = Math.tanh(R[i] * 1.4)
    const p = Math.max(Math.abs(L[i]), Math.abs(R[i]))
    if (p > peak) peak = p
  }
  const norm = peak > 0.85 ? 0.85 / peak : 1
  const fadeInSamples = Math.floor(0.3 * sampleRate)
  const fadeOutSamples = Math.floor(Math.min(1.2, dur * 0.15) * sampleRate)
  for (let i = 0; i < totalSamples; i++) {
    let g = norm
    if (i < fadeInSamples) g *= i / fadeInSamples
    const fromEnd = totalSamples - i
    if (fromEnd < fadeOutSamples) g *= Math.max(0, fromEnd / fadeOutSamples)
    L[i] *= g; R[i] *= g
  }
  return encodeWav16(L, R, sampleRate)
}
