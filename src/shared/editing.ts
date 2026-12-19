import { sceneStartTimes, type MontageScene, type MontageTimeline } from './montage'

export const movements = [
  'push',
  'pull',
  'panLeft',
  'panRight',
  'rise',
  'drop',
  'float',
  'orbit',
  'pulse',
  'pop',
  'drift',
  'still'
] as const
export const grades = {
  natural: [1, 1, 1, 0],
  cinema: [0.96, 1.17, 0.82, 0.1],
  vivid: [1.06, 1.09, 1.35, 0],
  noir: [1, 1.3, 0, 0],
  warm: [1.04, 1.06, 1.15, 0.26],
  soft: [1.12, 0.87, 0.94, 0.07]
}
export function movement(name: (typeof movements)[number], duration: number) {
  const p = (at: number, scale = 1, x = 0, y = 0, rotation = 0, opacity = 1) => ({
    at: at * duration,
    scale,
    x,
    y,
    rotation,
    opacity
  })
  switch (name) {
    case 'push':
      return [p(0), p(1, 1.16)]
    case 'pull':
      return [p(0, 1.16), p(1)]
    case 'panLeft':
      return [p(0, 1.22, 0.1), p(1, 1.22, -0.1)]
    case 'panRight':
      return [p(0, 1.22, -0.1), p(1, 1.22, 0.1)]
    case 'rise':
      return [p(0, 1, 0, 0.12, 0, 0), p(0.25)]
    case 'drop':
      return [p(0, 1, 0, -0.12, 0, 0), p(0.25)]
    case 'float':
      return [p(0, 1.1, 0, 0.03), p(0.5, 1.1, 0, -0.03), p(1, 1.1, 0, 0.03)]
    case 'orbit':
      return [p(0, 1.26, 0, 0, -4), p(1, 1.26, 0, 0, 4)]
    case 'pulse':
      return [p(0), p(0.5, 1.09), p(1)]
    case 'pop':
      return [p(0, 0.64, 0, 0, 0, 0), p(0.16, 1.08), p(0.26)]
    case 'drift':
      return [p(0, 1.18, -0.07, 0.06), p(1, 1.32, 0.09, -0.06)]
    case 'still':
      return []
  }
}

export function duckWindows(sc: MontageScene, tracks: MontageScene[]) {
  if (!sc.duck || sc.voice) return []
  const offset = sc.start ?? 0
  return tracks
    .filter((v) => v.voice && v.volume !== 0 && v.id !== sc.id)
    .map((v) => {
      const start = (v.start ?? 0) - offset
      return { from: Math.max(0, start), to: Math.min(sc.duration, start + v.duration) }
    })
    .filter((w) => w.to > w.from)
}

export function readCaptions(text: string) {
  const stamp = (s: string) =>
    s
      .replace(',', '.')
      .split(':')
      .reduce((sum, n) => sum * 60 + Number(n), 0)
  const parts = text
    .replace(/^\uFEFF/, '')
    .replace(/\r/g, '')
    .trim()
    .split(/\n[ \t]*\n+/)
  const cues: MontageScene[] = []
  for (const block of parts) {
    if (/^WEBVTT(?:\s|$)/.test(block)) continue
    const lines = block.split('\n')
    const index = lines.findIndex((line) => line.includes('-->'))
    const match = lines[index]?.match(/^\s*((?:\d+:)?\d{2}:\d{2}[.,]\d{3})\s+-->\s+((?:\d+:)?\d{2}:\d{2}[.,]\d{3})(?:\s|$)/)
    const body = lines
      .slice(index + 1)
      .join('\n')
      .replace(/<[^>]*>/g, '')
      .trim()
    if (!match || !body) throw Error('Invalid cue ' + (cues.length + 1))
    const start = stamp(match[1]),
      end = stamp(match[2])
    if (!(end > start && end <= 3600)) throw Error('Invalid timing ' + (cues.length + 1))
    cues.push({
      kind: 'text',
      id: crypto.randomUUID(),
      start,
      duration: end - start,
      text: body,
      background: '#111111cc',
      motion: [{ at: 0, x: 0, y: 0.31, rotation: 0, opacity: 1, scale: 1 }]
    })
  }
  if (!cues.length) throw Error('Empty captions')
  return cues
}

export function reviewEdit(tl: MontageTimeline) {
  const starts = sceneStartTimes(tl)
  const visuals = tl.scenes
    .flatMap((s, i) => (s.kind === 'audio' ? [] : [{ start: starts[i], end: starts[i] + s.duration }]))
    .sort((a, b) => a.start - b.start)
  const gaps: { from: number; to: number }[] = []
  let cursor = 0
  const end = tl.scenes.reduce((n, s, i) => Math.max(n, starts[i] + s.duration), 0)
  for (const v of [...visuals, { start: end, end }]) {
    if (v.start - cursor >= 1 / tl.fps) gaps.push({ from: cursor, to: v.start })
    cursor = Math.max(cursor, v.end)
  }
  const riskyText = tl.scenes
    .filter(
      (s) =>
        s.kind === 'text' &&
        (!s.text?.trim() ||
          s.motion?.some(
            (p) =>
              Math.abs(p.y) + ((s.fontSize ?? 72) * 1.35 * (s.text?.split('\n').length ?? 1) * p.scale) / (2 * tl.height) >
                0.48 || Math.abs(p.x) > 0.45
          ))
    )
    .map((s) => s.id)
  return { gaps, riskyText, duration: end }
}
