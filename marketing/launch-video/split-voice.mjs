import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const [, , input, outDir, planArg] = process.argv
const FF = fileURLToPath(new URL('../../node_modules/@ffmpeg-installer/win32-x64/ffmpeg.exe', import.meta.url))
const PLAN = planArg ? JSON.parse(planArg) : [['start', 6, 1], ['done', 6, 1], ['ask', 6, 1], ['error', 5, 1], ['paused', 5, 1], ['takeover', 5, 1]]
const total = PLAN.reduce((n, [, c]) => n + c, 0)

function silences(noiseDb, minDur) {
  const log = spawnSync(FF, ['-i', input, '-af', `silencedetect=noise=${noiseDb}dB:d=${minDur}`, '-f', 'null', '-'], { encoding: "utf8" }).stderr
  const starts = [...log.matchAll(/silence_start: ([\d.]+)/g)].map((m) => +m[1])
  const ends = [...log.matchAll(/silence_end: ([\d.]+)/g)].map((m) => +m[1])
  return starts.map((s, i) => [s, ends[i]]).filter(([, e]) => e !== undefined)
}

function stderrOf(args) {
  return spawnSync(FF, args, { encoding: "utf8" }).stderr
}

const duration = +/Duration: (\d+):(\d+):([\d.]+)/.exec(stderrOf(['-i', input])).slice(1).reduce((a, v) => a * 60 + +v, 0)

let gaps = []
for (const d of [0.7, 0.6, 0.5, 0.45, 0.4, 0.35, 0.3]) {
  gaps = silences(-38, d).filter(([s, e]) => s > 0.05 && e < duration - 0.05)
  if (gaps.length >= total - 1) break
}
if (gaps.length < total - 1) throw new Error(`found ${gaps.length + 1} phrases, expected ${total}`)
gaps = gaps.sort((a, b) => (b[1] - b[0]) - (a[1] - a[0])).slice(0, total - 1).sort((a, b) => a[0] - b[0])

const cuts = [0, ...gaps.map(([s, e]) => (s + e) / 2), duration]
mkdirSync(outDir, { recursive: true })
let k = 0
for (const [event, count, first] of PLAN) {
  for (let i = first; i < first + count; i++, k++) {
    const out = `${outDir}/${event}-${i}.mp3`
    execFileSync(FF, ['-y', '-v', 'error', '-ss', String(cuts[k]), '-to', String(cuts[k + 1]), '-i', input, '-af', 'silenceremove=start_periods=1:start_threshold=-45dB:stop_periods=-1:stop_threshold=-45dB:stop_duration=0.25,afade=t=in:d=0.02', '-ar', '44100', '-b:a', '128k', out])
    console.log(out, (cuts[k + 1] - cuts[k]).toFixed(2))
  }
}
