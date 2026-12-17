import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const [, , input, outDir, planArg, textsFile] = process.argv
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
if (textsFile) {
  const weights = readFileSync(textsFile, 'utf8').split('\n').filter(Boolean).map((l) => l.length)
  if (weights.length !== total) throw new Error(`texts file has ${weights.length} lines, expected ${total}`)
  const cand = silences(-38, 0.2).filter(([s, e]) => s > 0.05 && e < duration - 0.05).map(([s, e]) => ({ s, e, mid: (s + e) / 2 }))
  const sum = weights.reduce((a, b) => a + b, 0)
  const expected = []
  let acc = 0
  for (const w of weights.slice(0, -1)) {
    acc += w
    expected.push((acc / sum) * duration)
  }
  const INF = 1e18
  const cost = expected.map(() => cand.map(() => INF))
  const from = expected.map(() => cand.map(() => -1))
  cand.forEach((c, j) => (cost[0][j] = Math.abs(c.mid - expected[0])))
  for (let k = 1; k < expected.length; k++) {
    for (let j = 0; j < cand.length; j++) {
      for (let i = 0; i < j; i++) {
        const v = cost[k - 1][i] + Math.abs(cand[j].mid - expected[k])
        if (v < cost[k][j]) {
          cost[k][j] = v
          from[k][j] = i
        }
      }
    }
  }
  let j = cost[expected.length - 1].indexOf(Math.min(...cost[expected.length - 1]))
  const pick = []
  for (let k = expected.length - 1; k >= 0; k--) {
    pick.unshift(cand[j])
    j = from[k][j]
  }
  gaps = pick.map((c) => [c.s, c.e])
} else {
  for (const d of [0.7, 0.6, 0.5, 0.45, 0.4, 0.35, 0.3]) {
    gaps = silences(-38, d).filter(([s, e]) => s > 0.05 && e < duration - 0.05)
    if (gaps.length >= total - 1) break
  }
  if (gaps.length < total - 1) throw new Error(`found ${gaps.length + 1} phrases, expected ${total}`)
  gaps = gaps.sort((a, b) => (b[1] - b[0]) - (a[1] - a[0])).slice(0, total - 1).sort((a, b) => a[0] - b[0])
}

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
