import {
  createReadStream,
  createWriteStream,
  existsSync,
  lstatSync,
  mkdirSync,
  realpathSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'fs'
import { createHash, randomBytes } from 'crypto'
import { tmpdir } from 'os'
import { basename, dirname, extname, join } from 'path'
import { Readable } from 'stream'
import { pipeline } from 'stream/promises'
import electronPkg from 'electron'
import {
  layers,
  sourceTime,
  type MontageFrameEncoding,
  type MontageScene,
  parseTimelineText,
  timelineDuration,
  type MontageTimeline
} from '../../shared/montage'
import { duckWindows, reviewEdit } from '../../shared/editing'
import { ACCOUNT_PUBLISHABLE_KEY, ACCOUNT_SERVICE_URL } from '../../shared/accountService'
import { copyFile } from 'fs/promises'
import { constants } from 'fs'
import { send } from '../bus'
import { log } from '../logger'
import { clip, exec, resolvePath, underDir } from '../util/index'
import { type Tool, fail, ok, schema } from './types'
import { decodeClip, exportThreads, firstFrameAt, startMontageProcess, writeVideoPacket, type MontageProcess } from './montageStream'

const INSTALL_HINT =
  'FFmpeg غير متاح. يُفترض أن يكون مدمجاً مع التطبيق (موارد التطبيق أو node_modules) — أعد تثبيت التطبيق، أو ثبّت FFmpeg على النظام عبر winget install Gyan.FFmpeg ثم أعد المحاولة. لا يُنزَّل أي شيء تلقائياً.'

function installerPkg(): string {
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64'
  if (process.platform === 'win32') return `win32-${arch}`
  if (process.platform === 'darwin') return `darwin-${arch}`
  return `linux-${arch}`
}

function exeName(name: string): string {
  return process.platform === 'win32' ? `${name}.exe` : name
}

type BinKind = 'ffmpeg' | 'ffprobe'

function bundledBin(name: BinKind): string | null {
  const scope = name === 'ffmpeg' ? '@ffmpeg-installer' : '@ffprobe-installer'
  const file = exeName(name)
  const candidates: string[] = []
  const envPath = String(process.env[name === 'ffmpeg' ? 'PILOT_FFMPEG_PATH' : 'PILOT_FFPROBE_PATH'] ?? '').trim()
  if (envPath) candidates.push(envPath)
  const resourcesPath = (process as { resourcesPath?: string }).resourcesPath
  if (resourcesPath) candidates.push(join(resourcesPath, 'ffmpeg', file))
  try {
    const appPath = (electronPkg as { app?: { getAppPath?: () => string } })?.app?.getAppPath?.()
    if (appPath) {
      candidates.push(join(appPath, 'node_modules', scope, installerPkg(), file))
      candidates.push(
        join(appPath.replace(/app\.asar(\.unpacked)?$/, 'app.asar.unpacked'), 'node_modules', scope, installerPkg(), file)
      )
    }
  } catch {}
  candidates.push(join(process.cwd(), 'node_modules', scope, installerPkg(), file))
  for (const c of candidates) {
    try {
      if (existsSync(c) && statSync(c).isFile()) return c
    } catch {}
  }
  return null
}

async function findFfmpeg(cwd: string): Promise<string | null> {
  const bundled = bundledBin('ffmpeg')
  if (bundled) return bundled
  const probe = await exec('ffmpeg', ['-version'], { cwd, timeout: 10000 })
  return probe.code === 0 ? 'ffmpeg' : null
}

async function findFfprobe(cwd: string, ffmpegBin: string | null): Promise<string | null> {
  const bundled = bundledBin('ffprobe')
  if (bundled) return bundled
  if (ffmpegBin && ffmpegBin !== 'ffmpeg') {
    const sibling = join(dirname(ffmpegBin), exeName('ffprobe'))
    try {
      if (statSync(sibling).isFile()) return sibling
    } catch {}
  }
  const probe = await exec('ffprobe', ['-version'], { cwd, timeout: 10000 })
  return probe.code === 0 ? 'ffprobe' : null
}

export function ffmpegResolution(): { ffmpeg: string | null; ffprobe: string | null } {
  return { ffmpeg: bundledBin('ffmpeg'), ffprobe: bundledBin('ffprobe') }
}

function fmtDuration(sec: number): string {
  if (!Number.isFinite(sec)) return 'غير معروف'
  const m = Math.floor(sec / 60)
  const s = sec - m * 60
  return m > 0 ? `${m}د ${s.toFixed(1)}ث (${sec.toFixed(2)}s)` : `${sec.toFixed(2)}s`
}

interface ProbeData {
  lines: string[]
  hasVideo: boolean
  hasAudio: boolean
  durationSec: number | null
}

async function probeMedia(cwd: string, abs: string): Promise<{ ok: true; data: ProbeData } | { ok: false; error: string }> {
  const bin = await findFfmpeg(cwd)
  if (!bin) return { ok: false, error: INSTALL_HINT }
  const ffprobe = await findFfprobe(cwd, bin)
  if (ffprobe) {
    const r = await exec(ffprobe, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', abs], { cwd, timeout: 60000 })
    if (r.code === 0) {
      try {
        const data = JSON.parse(r.stdout) as {
          format?: { duration?: string; size?: string; bit_rate?: string }
          streams?: Array<Record<string, unknown>>
        }
        const lines = [`الملف: ${abs}`]
        let durationSec: number | null = null
        if (data.format?.duration) {
          durationSec = Number(data.format.duration)
          lines.push(`المدة: ${fmtDuration(durationSec)}`)
        }
        if (data.format?.size) lines.push(`الحجم: ${(Number(data.format.size) / 1024 / 1024).toFixed(2)} MB`)
        let hasVideo = false
        let hasAudio = false
        for (const st of data.streams ?? []) {
          if (st.codec_type === 'video') {
            hasVideo = true
            if (durationSec === null && st.duration) durationSec = Number(st.duration)
            const fpsRaw = String(st.avg_frame_rate ?? st.r_frame_rate ?? '')
            const [n, d] = fpsRaw.split('/').map(Number)
            const fps = d ? (n / d).toFixed(2) : fpsRaw
            lines.push(`فيديو: ${String(st.codec_name)} ${String(st.width)}x${String(st.height)} @ ${fps}fps`)
          } else if (st.codec_type === 'audio') {
            hasAudio = true
            lines.push(`صوت: ${String(st.codec_name)} ${String(st.sample_rate)}Hz قنوات=${String(st.channels)}`)
          }
        }
        if (lines.length > 1) return { ok: true, data: { lines, hasVideo, hasAudio, durationSec } }
      } catch {}
    }
  }
  const r = await exec(bin, ['-i', abs], { cwd, timeout: 60000 })
  const text = `${r.stdout}\n${r.stderr}`
  const dur = /Duration:\s*([0-9:]+(?:\.[0-9]+)?)/.exec(text)?.[1]
  const secs = dur ? dur.split(':').reduce((a, p) => a * 60 + Number(p), 0) : NaN
  const streamLines = [...text.matchAll(/Stream .*$/gm)].map((m) => m[0].trim())
  if (!Number.isFinite(secs) && !streamLines.length) {
    return { ok: false, error: `تعذّر قراءة بيانات الوسائط من: ${abs}\n${clip(text, 1500)}` }
  }
  const lines = [`الملف: ${abs}`]
  if (Number.isFinite(secs)) lines.push(`المدة: ${fmtDuration(secs)}`)
  lines.push(...streamLines)
  return {
    ok: true,
    data: {
      lines,
      hasVideo: streamLines.some((l) => /:\s*Video:/.test(l)),
      hasAudio: streamLines.some((l) => /:\s*Audio:/.test(l)),
      durationSec: Number.isFinite(secs) ? secs : null
    }
  }
}

export const TIMELINE_REL = join('.agent', 'montage.json')

export function timelinePath(cwd: string): string {
  return join(cwd, TIMELINE_REL)
}

export function montageOutAbs(cwd: string): string | null {
  try {
    const target = timelinePath(cwd)
    if (!existsSync(target) || statSync(target).size > 20_000_000) return null
    const parsed = parseTimelineText(readFileSync(target, 'utf8'))
    if (!parsed.ok) return null
    const tl = parsed.value
    const codec = String(tl.render?.codec ?? 'h264')
    const outRaw = String(tl.render?.out ?? '').trim() || `out/montage${codec === 'vp8' || codec === 'vp9' ? '.webm' : '.mp4'}`
    const abs = resolvePath(cwd, outRaw)
    return underDir(cwd, abs) ? abs : null
  } catch {
    return null
  }
}

export function parseTimeline(content: string): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  const r = parseTimelineText(content)
  return r.ok ? { ok: true, value: r.value as unknown as Record<string, unknown> } : { ok: false, error: r.error }
}

export function writeTimelineFile(cwd: string, content: string): { ok: boolean; message: string } {
  const parsed = parseTimelineText(content)
  if (!parsed.ok) return { ok: false, message: `خط زمني غير صالح: ${parsed.error}` }
  const canonical = JSON.stringify(parsed.value, null, 2)
  const target = timelinePath(cwd)
  const tmp = `${target}.tmp-${process.pid}`
  try {
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(tmp, canonical, 'utf8')
    renameSync(tmp, target)
  } catch (e) {
    try {
      rmSync(tmp, { force: true })
    } catch {}
    return { ok: false, message: `تعذّر حفظ الخط الزمني في ${target}: ${(e as Error).message}` }
  }
  send('fs:changed', Date.now())
  const total = timelineDuration(parsed.value)
  return {
    ok: true,
    message: `حُفظ الخط الزمني في ${target} (${parsed.value.scenes.length} مشاهد، المجموع ${total.toFixed(1)}s)`
  }
}

interface LoudnessData {
  inputI: number
  inputTp: number
  inputLra: number
  inputThresh: number
  targetOffset: number
  normalizationType: string
}

function loudnormBlock(text: string): LoudnessData | null {
  const m = /\{[^{}]*"input_i"[^{}]*\}/s.exec(text)
  if (!m) return null
  try {
    const j = JSON.parse(m[0]) as Record<string, unknown>
    const num = (v: unknown): number => Number(v)
    const out: LoudnessData = {
      inputI: num(j.input_i),
      inputTp: num(j.input_tp),
      inputLra: num(j.input_lra),
      inputThresh: num(j.input_thresh),
      targetOffset: num(j.target_offset),
      normalizationType: String(j.normalization_type ?? '')
    }
    const inRange = (v: number, lo: number, hi: number): boolean => Number.isFinite(v) && v >= lo && v <= hi
    return inRange(out.inputI, -70, 10) &&
      inRange(out.inputTp, -70, 20) &&
      inRange(out.inputLra, 0, 60) &&
      inRange(out.inputThresh, -90, 20) &&
      inRange(out.targetOffset, -70, 70)
      ? out
      : null
  } catch {
    return null
  }
}

async function measureLoudness(
  cwd: string,
  bin: string,
  abs: string
): Promise<{ ok: true; data: LoudnessData; meanVolume: number | null; maxVolume: number | null } | { ok: false; error: string }> {
  const r = await exec(bin, ['-i', abs, '-vn', '-af', 'loudnorm=print_format=json,volumedetect', '-f', 'null', '-'], {
    cwd,
    timeout: 10 * 60_000,
    lowPriority: true
  })
  const vtext = `${r.stdout}\n${r.stderr}`
  if (r.code !== 0) return { ok: false, error: `فشل قياس الجهارة (exit ${r.code}) من: ${abs}\n${clip(vtext, 2000)}` }
  const data = loudnormBlock(vtext)
  if (!data) return { ok: false, error: `تعذّر قياس الجهارة من: ${abs}\n${clip(vtext, 2000)}` }
  const meanM = /mean_volume:\s*(-?[\d.]+) dB/.exec(vtext)
  const maxM = /max_volume:\s*(-?[\d.]+) dB/.exec(vtext)
  return {
    ok: true,
    data,
    meanVolume: meanM ? Number(meanM[1]) : null,
    maxVolume: maxM ? Number(maxM[1]) : null
  }
}

const composed = (v: number): string => String(Math.round(v * 100) / 100)

async function normalizeAudioFile(
  cwd: string,
  srcAbs: string,
  outAbs: string,
  targetLufs: number,
  truePeak: number
): Promise<{ ok: boolean; message: string }> {
  const bin = await findFfmpeg(cwd)
  if (!bin) return { ok: false, message: INSTALL_HINT }
  const probe = await probeMedia(cwd, srcAbs)
  if (!probe.ok) return { ok: false, message: probe.error }
  if (!probe.data.hasAudio) return { ok: false, message: `الملف بلا تدفق صوتي فلا شيء يُطبَّع: ${srcAbs}` }
  const ext = extname(outAbs).toLowerCase()
  const audioOnlyExts = ['.mp3', '.wav', '.m4a', '.aac', '.opus']
  const audioCodec =
    ext === '.mp3'
      ? 'libmp3lame'
      : ext === '.wav'
        ? 'pcm_s16le'
        : ext === '.webm'
          ? 'vorbis'
          : ext === '.opus'
            ? 'libopus'
            : 'aac'
  const measured = await measureLoudness(cwd, bin, srcAbs)
  if (!measured.ok) return { ok: false, message: measured.error }
  const m = measured.data
  const filter = `loudnorm=I=${composed(targetLufs)}:TP=${composed(truePeak)}:LRA=11:measured_I=${composed(m.inputI)}:measured_TP=${composed(m.inputTp)}:measured_LRA=${composed(m.inputLra)}:measured_thresh=${composed(m.inputThresh)}:offset=${composed(m.targetOffset)}:linear=true:print_format=json,aresample=48000`
  const args: string[] = ['-i', srcAbs]
  if (audioOnlyExts.includes(ext) || !probe.data.hasVideo) args.push('-vn')
  args.push('-af', filter)
  if (!audioOnlyExts.includes(ext) && probe.data.hasVideo) args.push('-c:v', 'copy')
  args.push('-c:a', audioCodec)
  if (ext !== '.wav' && ext !== '.mp3') args.push('-b:a', '192k')
  if (ext === '.mp4' || ext === '.mov' || ext === '.m4a') args.push('-movflags', '+faststart')
  const tmpOut = `${outAbs}.norm-tmp${ext}`
  args.push('-y', tmpOut)
  const r = await exec(bin, args, { cwd, timeout: 20 * 60_000 })
  const mode = loudnormBlock(`${r.stdout}\n${r.stderr}`)?.normalizationType ?? ''
  if (r.code !== 0 || !existsSync(tmpOut) || statSync(tmpOut).size === 0) {
    rmSync(tmpOut, { force: true })
    return {
      ok: false,
      message: `فشل التطبيع (exit ${r.code}) — لم يُستبدل ${outAbs}.\n${clip(`${r.stdout}\n${r.stderr}`, 4000)}`
    }
  }
  const after = await measureLoudness(cwd, bin, tmpOut)
  if (!after.ok) {
    rmSync(tmpOut, { force: true })
    return {
      ok: false,
      message: `طُبّع الصوت في ملف مؤقت لكن تعذّر قياسه لإثبات الجهارة، فلم يُستبدل ${outAbs}:\n${clip(after.error, 1200)}`
    }
  }
  try {
    renameSync(tmpOut, outAbs)
  } catch (e) {
    rmSync(tmpOut, { force: true })
    return { ok: false, message: `تعذّر نقل الناتج المُطبَّع إلى ${outAbs}: ${(e as Error).message}` }
  }
  const sizeMb = (statSync(outAbs).size / 1024 / 1024).toFixed(2)
  const lines = [
    `طُبّعت الجهارة: ${outAbs} (${sizeMb} MB)`,
    `قبل: ${m.inputI.toFixed(2)} LUFS، ذروة حقيقية ${m.inputTp.toFixed(2)} dBTP`,
    mode ? `نوع التطبيع في التمرير الثاني: ${mode}` : 'نوع التطبيع في التمرير الثاني: غير مقروء من مخرجات ffmpeg'
  ]
  const delta = after.data.inputI - targetLufs
  lines.push(
    `بعد (مقاس): ${after.data.inputI.toFixed(2)} LUFS، ذروة حقيقية ${after.data.inputTp.toFixed(2)} dBTP — الهدف ${composed(targetLufs)} LUFS (الانحراف ${delta >= 0 ? '+' : ''}${delta.toFixed(2)} LU، سقف الذروة ${composed(truePeak)} dBTP)`
  )
  if (Math.abs(delta) > 1 || after.data.inputTp > truePeak) {
    lines.push(`تحذير: القياس بعد الكتابة خارج الهدف رغم التطبيع — الناتج مكتوب بأرقامه أعلاه؛ أعد المحاولة أو راجع المصدر.`)
  }
  const probeOut = await probeMedia(cwd, outAbs)
  if (probeOut.ok) lines.push(...probeOut.data.lines)
  return { ok: true, message: lines.join('\n') }
}

const CODEC_EXTS: Record<string, string[]> = {
  h264: ['.mp4', '.mov', '.mkv'],
  h265: ['.mp4', '.mov'],
  vp8: ['.webm', '.mkv'],
  vp9: ['.webm', '.mkv']
}

const assetTokens = new Map<string, string>()
const tokenByPath = new Map<string, string>()
const ASSET_TOKEN_CAP = 2000

export function assetUrlFor(absPath: string): string {
  const existing = tokenByPath.get(absPath)
  if (existing) return `nt-asset://${existing}`
  const token = randomBytes(18).toString('hex')
  assetTokens.set(token, absPath)
  tokenByPath.set(absPath, token)
  while (assetTokens.size > ASSET_TOKEN_CAP) {
    const oldest = assetTokens.keys().next().value as string
    const oldPath = assetTokens.get(oldest)
    assetTokens.delete(oldest)
    if (oldPath && tokenByPath.get(oldPath) === oldest) tokenByPath.delete(oldPath)
  }
  return `nt-asset://${token}`
}

export function resolveAssetToken(token: string): string | null {
  return assetTokens.get(token) ?? null
}

const previewDirectory = join(tmpdir(), 'nt-studio-montage-preview-v1')
const previewJobs = new Map<string, Promise<string>>()
let previewQueue = Promise.resolve()

export function montagePreviewUrl(cwd: string, source: string): Promise<string> {
  const original = assetUrlFor(source)
  const stat = statSync(source)
  const key = createHash('sha256').update(JSON.stringify([source, stat.size, stat.mtimeMs])).digest('hex')
  const output = join(previewDirectory, `${key}.mp4`)
  if (existsSync(output)) return Promise.resolve(assetUrlFor(output))
  const current = previewJobs.get(key)
  if (current) return current
  const pending = previewQueue.then(async () => {
    const info = await probeMedia(cwd, source)
    if (!info.ok || !info.data.durationSec || info.data.durationSec > 300) return original
    const bin = await findFfmpeg(cwd)
    if (!bin) return original
    mkdirSync(previewDirectory, { recursive: true })
    const temporary = join(previewDirectory, `.${key}-${randomBytes(4).toString('hex')}.mp4`)
    try {
      const process = startMontageProcess(bin, cwd, [
        '-nostdin', '-y', '-threads', String(exportThreads), '-i', source, '-map', '0:v:0', '-map', '0:a:0?',
        '-filter_threads', '1', '-vf', "scale='min(iw,854)':'min(ih,480)':force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2",
        '-c:v', 'libx264', '-threads', String(exportThreads), '-preset', 'ultrafast', '-tune', 'fastdecode,zerolatency',
        '-crf', '22', '-force_key_frames', 'expr:gte(t,n_forced*0.25)', '-pix_fmt', 'yuv420p', '-vsync', '0',
        '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', '-t', String(info.data.durationSec), temporary
      ])
      process.child.stdin.end()
      process.child.stdout.resume()
      const deadline = setTimeout(() => process.child.kill(), 5 * 60_000)
      let result: Awaited<typeof process.done>
      try {
        result = await process.done
      } finally {
        clearTimeout(deadline)
      }
      if (result.code !== 0 || !existsSync(temporary) || !statSync(temporary).size)
        throw new Error(result.stderr || 'FFmpeg did not produce a preview video')
      renameSync(temporary, output)
      return assetUrlFor(output)
    } finally {
      rmSync(temporary, { force: true })
    }
  }).catch((error) => {
    log.warn('Montage preview video', error)
    return original
  }).finally(() => previewJobs.delete(key))
  previewJobs.set(key, pending)
  previewQueue = pending.then(() => undefined)
  return pending
}

const ASSET_MIME: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.opus': 'audio/opus',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json'
}

export const mediaExtensions = Object.keys(ASSET_MIME)
  .filter((ext) => !ext.startsWith('.gl'))
  .map((ext) => ext.slice(1))

function mediaFiles(cwd: string) {
  const dir = join(cwd, 'media')
  return existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true })
        .filter((f) => f.isFile() && mediaExtensions.includes(extname(f.name).slice(1).toLowerCase()))
        .map((f) => 'media/' + f.name)
    : []
}

export async function importMedia(cwd: string, files: string[]) {
  mkdirSync(join(cwd, 'media'), { recursive: true })
  const items: MontageScene[] = []
  const errors: string[] = []
  for (const file of files) {
    try {
      const ext = extname(file).toLowerCase()
      if (!mediaExtensions.includes(ext.slice(1))) throw new Error('Unsupported format')
      const probe = await probeMedia(cwd, file)
      if (!probe.ok) throw new Error(probe.error)
      const kind = ASSET_MIME[ext].split('/')[0]
      const duration = kind === 'image' ? 4 : probe.data.durationSec
      if (!duration || duration <= 0 || !(kind === 'audio' ? probe.data.hasAudio : probe.data.hasVideo))
        throw new Error('Invalid media')
      const id = randomBytes(6).toString('hex')
      let src = 'media/' + basename(file)
      if (existsSync(join(cwd, src))) src = 'media/' + id + '-' + basename(file)
      await copyFile(file, join(cwd, src), constants.COPYFILE_EXCL)
      items.push({ id, kind: kind === 'video' ? 'clip' : kind === 'audio' ? 'audio' : 'image', src, duration })
    } catch (error) {
      errors.push(basename(file) + ': ' + String(error))
    }
  }
  return { items, errors }
}

export function registerMontageAssetProtocol(): void {
  try {
    const electron = electronPkg as unknown as {
      protocol?: { handle?: (scheme: string, handler: (req: Request) => Promise<Response>) => void }
    }
    const proto = electron.protocol
    if (!proto?.handle) return
    proto.handle('nt-asset', async (req: Request) => {
      try {
        const url = new URL(req.url)
        const token = url.hostname + url.pathname
        const abs = resolveAssetToken(token) ?? resolveAssetToken(url.hostname)
        if (!abs || !existsSync(abs)) return new Response('not found', { status: 404 })
        const st = statSync(abs)
        if (!st.isFile()) return new Response('not found', { status: 404 })
        const mime = ASSET_MIME[extname(abs).toLowerCase()] ?? 'application/octet-stream'
        const range = req.headers.get('range')
        const m = range ? /bytes=(\d*)-(\d*)/.exec(range) : null
        if (m && (m[1] || m[2])) {
          let start = 0
          let end = st.size - 1
          if (!m[1] && m[2]) {
            const suffix = Number(m[2])
            if (!(suffix > 0)) return new Response('range not satisfiable', { status: 416 })
            start = Math.max(0, st.size - suffix)
          } else {
            start = Number(m[1])
            end = m[2] ? Math.min(Number(m[2]), st.size - 1) : st.size - 1
          }
          if (start > end || start >= st.size) return new Response('range not satisfiable', { status: 416 })
          const stream = Readable.toWeb(createReadStream(abs, { start, end })) as unknown as ReadableStream
          return new Response(stream, {
            status: 206,
            headers: {
              'Access-Control-Allow-Origin': '*',
              'Content-Type': mime,
              'Content-Length': String(end - start + 1),
              'Content-Range': `bytes ${start}-${end}/${st.size}`,
              'Accept-Ranges': 'bytes'
            }
          })
        }
        const stream = Readable.toWeb(createReadStream(abs)) as unknown as ReadableStream
        return new Response(stream, {
          status: 200,
          headers: {
            'Access-Control-Allow-Origin': '*',
            'Content-Type': mime,
            'Content-Length': String(st.size),
            'Accept-Ranges': 'bytes'
          }
        })
      } catch (e) {
        return new Response(`asset error: ${(e as Error).message}`, { status: 500 })
      }
    })
  } catch {}
}

interface ExportJob {
  jobId: string
  cwd: string
  timeline: MontageTimeline
  outAbs: string
  codec: string
  bin: string
  videoTemp: string
  muxTemp: string
  clips: Array<{ scene: MontageScene; first: number; end: number }>
  decoders: Map<string, ReturnType<typeof decodeClip>>
  processes: Set<MontageProcess>
  encoder?: MontageProcess
  encoding?: MontageFrameEncoding
  received: number
  lastRead: number
  reading: boolean
  writing: boolean
  finishing: boolean
  failure?: string
  tracks: MontageScene[]
  assets: Record<string, string>
  frameCount: number
  done: Promise<{ ok: boolean; message: string }>
  resolve: (r: { ok: boolean; message: string }) => void
}

const exportJobs = new Map<string, ExportJob>()
let jobSeq = 0
let activeExportJobId: string | null = null

function loadRenderableTimeline(cwd: string): { ok: true; tl: MontageTimeline; total: number } | { ok: false; message: string } {
  const target = timelinePath(cwd)
  if (!existsSync(target))
    return { ok: false, message: `لا يوجد خط زمني في ${target} — أنشئه بـ montage_timeline action=write أولاً.` }
  if (!statSync(target).isFile())
    return { ok: false, message: `الخط الزمني في ${target} ليس ملفاً منتظماً — أصلحه بـ montage_timeline action=write.` }
  if (statSync(target).size > 20_000_000)
    return { ok: false, message: `الخط الزمني ضخم جداً (${statSync(target).size} بايت) — الحد 20000000 بايت؛ قصّره قبل التصدير.` }
  const parsed = parseTimelineText(readFileSync(target, 'utf8'))
  if (!parsed.ok) return { ok: false, message: `الخط الزمني غير صالح: ${parsed.error}` }
  const tl = parsed.value
  if (!tl.scenes.length) return { ok: false, message: 'الخط الزمني بلا مشاهد — أضف مشهداً واحداً على الأقل قبل التصيير.' }
  const total = timelineDuration(tl)
  if (total <= 0) return { ok: false, message: 'المدة الكلية صفر — حدّد duration موجبة لمشهد واحد على الأقل.' }
  return { ok: true, tl, total }
}

function collectTimelineAssets(
  cwd: string,
  tl: MontageTimeline
): { ok: true; assets: Record<string, string> } | { ok: false; message: string } {
  const assets: Record<string, string> = {}
  for (const sc of tl.scenes) {
    if ((sc.kind === 'clip' || sc.kind === 'image') && sc.src) {
      const abs = resolvePath(cwd, sc.src)
      let assetIsFile = false
      try {
        assetIsFile = statSync(abs).isFile()
      } catch {}
      if (!assetIsFile) {
        return { ok: false, message: `أصل غير موجود للمشهد ${sc.id}: ${abs} — حدّد مساراً صحيحاً داخل المشروع أو خارجه كاملاً.` }
      }
      if (!(sc.src in assets)) assets[sc.src] = assetUrlFor(abs)
    }
  }
  return { ok: true, assets }
}

export async function prepareTimelineExport(
  cwd: string,
  opts: { out?: string; codec?: string; userChosen?: boolean }
): Promise<{ ok: true; job: ExportJob } | { ok: false; message: string }> {
  if (activeExportJobId) return { ok: false, message: 'تصدير آخر قيد التشغيل — انتظر اكتماله أو ألغه أولاً.' }
  const loaded = loadRenderableTimeline(cwd)
  if (!loaded.ok) return loaded
  const { tl, total } = loaded
  const frameCount = Math.ceil(total * tl.fps)
  if (frameCount > 36000) return { ok: false, message: `عدد الإطارات ${frameCount} يتجاوز الحد 36000 (قصّر المدة أو اخفض fps).` }
  const bin = await findFfmpeg(cwd)
  if (!bin) return { ok: false, message: INSTALL_HINT }
  const codecRaw = String(opts.codec ?? tl.render?.codec ?? '').trim()
  if (codecRaw && !Object.keys(CODEC_EXTS).includes(codecRaw))
    return { ok: false, message: `codec غير معروف: ${codecRaw} — المسموح: ${Object.keys(CODEC_EXTS).join(' | ')}` }
  const codec = codecRaw || 'h264'
  const outRaw =
    String(opts.out ?? tl.render?.out ?? '').trim() || `out/montage${codec === 'vp8' || codec === 'vp9' ? '.webm' : '.mp4'}`
  const outAbs = resolvePath(cwd, outRaw)
  const explicitlyChosen = opts.userChosen === true && String(opts.out ?? '').trim() !== ''
  if (!explicitlyChosen && !underDir(cwd, outAbs)) return { ok: false, message: `مسار الإخراج خارج المشروع: ${outAbs}` }
  const outExt = extname(outAbs).toLowerCase()
  if (!CODEC_EXTS[codec].includes(outExt)) {
    return {
      ok: false,
      message: `امتداد الإخراج ${outExt || '(بلا امتداد)'} لا يناسب codec=${codec} — امتدادات ${codec} المسموحة: ${CODEC_EXTS[codec].join(' | ')}`
    }
  }
  const collected = collectTimelineAssets(cwd, tl)
  if (!collected.ok) return collected
  const assets = collected.assets
  const tracks: MontageScene[] = []
  const probed = new Map<string, ProbeData>()
  for (const sc of layers(tl)) {
    if (!sc.src) continue
    const abs = resolvePath(cwd, sc.src)
    if (abs.toLowerCase() === outAbs.toLowerCase()) return { ok: false, message: 'Output would overwrite source: ' + abs }
    if (sc.kind !== 'clip' && sc.kind !== 'audio') continue
    let info = probed.get(abs)
    if (!info) {
      const result = await probeMedia(cwd, abs)
      if (!result.ok) return { ok: false, message: result.error }
      info = result.data
      probed.set(abs, info)
    }
    if (sc.kind === 'audio' && !info.hasAudio) return { ok: false, message: 'Missing audio: ' + abs }
    if (sc.kind === 'clip' && info.durationSec && sourceTime(sc, sc.duration) > info.durationSec + 0.05)
      return { ok: false, message: 'Clip exceeds source: ' + sc.id }
    if (info.hasAudio && sc.volume !== 0) tracks.push({ ...sc, src: abs })
  }
  jobSeq += 1
  const jobId = `job-${Date.now().toString(36)}-${jobSeq}-${randomBytes(4).toString('hex')}`
  if (activeExportJobId) return { ok: false, message: 'تصدير آخر قيد التشغيل — انتظر اكتماله أو ألغه أولاً.' }
  try {
    mkdirSync(dirname(outAbs), { recursive: true })
  } catch (e) {
    return { ok: false, message: `تعذّر تجهيز مجلدات التصدير: ${(e as Error).message}` }
  }
  let resolveFn: (r: { ok: boolean; message: string }) => void = () => undefined
  const done = new Promise<{ ok: boolean; message: string }>((res) => {
    resolveFn = res
  })
  const job: ExportJob = {
    jobId,
    cwd,
    timeline: tl,
    outAbs,
    codec,
    bin,
    videoTemp: join(dirname(outAbs), `.${jobId}-video${outExt}`),
    muxTemp: join(dirname(outAbs), `.${jobId}-mux${outExt}`),
    clips: layers(tl).filter((scene) => scene.kind === 'clip').map((scene) => ({
      scene,
      first: firstFrameAt(scene.start!, tl.fps),
      end: firstFrameAt(scene.start! + scene.duration, tl.fps)
    })),
    decoders: new Map(),
    processes: new Set(),
    received: 0,
    lastRead: -1,
    reading: false,
    writing: false,
    finishing: false,
    tracks,
    assets,
    frameCount,
    done,
    resolve: resolveFn
  }
  exportJobs.set(jobId, job)
  activeExportJobId = jobId
  return { ok: true, job }
}


function trackProcess(job: ExportJob, process: MontageProcess) {
  job.processes.add(process)
  void process.done.then(() => job.processes.delete(process))
  return process
}

export async function readExportClips(jobId: string, frame: number): Promise<Array<{ id: string; data: Uint8Array }>> {
  const job = exportJobs.get(jobId)
  if (!job || job.failure || job.finishing || job.reading || frame <= job.lastRead || frame >= job.frameCount)
    throw new Error('Invalid export frame request')
  job.reading = true
  try {
    const active = job.clips.filter(({ first, end }) => frame >= first && frame < end)
    const ids = new Set(active.map(({ scene }) => scene.id))
    for (const [id, decoder] of job.decoders) {
      if (ids.has(id)) continue
      decoder.child.kill()
      job.decoders.delete(id)
    }
    const packets = []
    for (const { scene, first, end } of active) {
      let decoder = job.decoders.get(scene.id)
      if (!decoder) {
        if (frame !== first) throw new Error('Skipped first frame of clip ' + scene.id)
        decoder = decodeClip(job.bin, job.cwd, job.timeline, scene, resolvePath(job.cwd, scene.src!), frame, end)
        trackProcess(job, decoder)
        job.decoders.set(scene.id, decoder)
      }
      if (decoder.next !== frame) throw new Error('Skipped source frame in clip ' + scene.id)
      const packet = await decoder.frames.next()
      if (packet.done) throw new Error('Source ended before frame ' + frame + ' of clip ' + scene.id)
      decoder.next++
      packets.push({ id: scene.id, data: new Uint8Array(packet.value) })
      if (decoder.next === end) {
        job.decoders.delete(scene.id)
        void decoder.frames.next().then(
          (last) => { if (!last.done) void failExportJob(jobId, 'FFmpeg returned extra frames for ' + scene.id) },
          (error) => { void failExportJob(jobId, String(error)) }
        )
      }
      if (job.failure) throw new Error(job.failure)
    }
    job.lastRead = frame
    return packets
  } finally {
    job.reading = false
  }
}

function startVideoEncoder(job: ExportJob, encoding: MontageFrameEncoding) {
  const fps = String(job.timeline.fps)
  const codec = job.codec
  if (encoding === 'h264') {
    const process = startMontageProcess(job.bin, job.cwd, [
      '-y', '-r', fps, '-f', 'h264', '-i', 'pipe:0', '-an', '-c:v', 'copy', '-movflags', '+faststart', job.videoTemp
    ])
    process.child.stdout.resume()
    return trackProcess(job, process)
  }
  const encoder = codec === 'h265' ? 'libx265' : codec === 'vp8' ? 'libvpx' : codec === 'vp9' ? 'libvpx-vp9' : 'libx264'
  const args = [
    '-y', '-threads', '1', '-f', 'image2pipe', '-framerate', fps, '-c:v', 'mjpeg', '-i', 'pipe:0',
    '-an', '-filter_threads', '1', '-vf', `scale=${job.timeline.width}:${job.timeline.height}`,
    '-c:v', encoder, '-pix_fmt', 'yuv420p', '-threads', String(exportThreads)
  ]
  if (codec === 'h264') args.push('-crf', '18', '-preset', 'veryfast')
  if (codec === 'h265') args.push('-crf', '22', '-preset', 'veryfast', '-tag:v', 'hvc1', '-x265-params', 'pools=' + exportThreads)
  if (codec === 'vp8' || codec === 'vp9') args.push('-b:v', '0', '-crf', codec === 'vp8' ? '30' : '24', '-deadline', 'good', '-cpu-used', '4')
  if (codec === 'h264' || codec === 'h265') args.push('-movflags', '+faststart')
  const process = startMontageProcess(job.bin, job.cwd, [...args, job.videoTemp])
  process.child.stdout.resume()
  return trackProcess(job, process)
}

export async function writeExportFrames(
  jobId: string,
  frames: Array<{ i: number; data: Uint8Array }>,
  encoding: MontageFrameEncoding = 'jpeg'
): Promise<{ ok: boolean; written: number; skipped: number }> {
  const job = exportJobs.get(jobId)
  const total = frames.length
  if (!job || job.failure || job.finishing || job.writing || !total || total > 64 || job.received + total > job.frameCount ||
      (encoding === 'h264' && job.codec !== 'h264') || (job.encoding && job.encoding !== encoding) ||
      frames.some(({ i, data }, index) => i !== job.received + index || !data.byteLength || data.byteLength > 16 * 1024 * 1024))
    return { ok: false, written: 0, skipped: total }
  job.writing = true
  let written = 0
  try {
    job.encoder ??= startVideoEncoder(job, encoding)
    job.encoding = encoding
    for (const { data } of frames) {
      await writeVideoPacket(job.encoder.child, data)
      written++
      job.received++
    }
    return { ok: true, written, skipped: 0 }
  } catch (error) {
    job.encoder?.child.stdin.end()
    const result = await job.encoder?.done
    await failExportJob(jobId, 'FFmpeg encode: ' + (result?.stderr || String(error)))
    return { ok: false, written, skipped: total - written }
  } finally {
    job.writing = false
  }
}

async function muxExportAudio(job: ExportJob) {
  const outExtLower = extname(job.outAbs).toLowerCase()
  const acodec = outExtLower === '.webm' ? 'libopus' : 'aac'
  const muxTmp = job.muxTemp
  const margs = ['-y', '-filter_complex_threads', '1', '-i', job.videoTemp]
  const filters = job.tracks.map((sc, i) => {
    const speed = sc.speed ?? 1
    margs.push('-ss', String(sc.trimStart ?? 0), '-t', String(sc.duration * speed), '-i', String(sc.src))
    const chain = ['asetpts=PTS-STARTPTS', 'aresample=48000']
    if (speed !== 1) chain.push('atempo=' + Math.sqrt(speed), 'atempo=' + Math.sqrt(speed))
    chain.push('atrim=duration=' + sc.duration, 'volume=' + (sc.volume ?? 1))
    const windows = duckWindows(sc, job.tracks)
    if (windows.length)
      chain.push("volume=0.25:enable='" + windows.map((w) => 'gte(t,' + w.from + ')*lt(t,' + w.to + ')').join('+') + "'")
    if (sc.fadeIn) chain.push('afade=t=in:d=' + sc.fadeIn)
    if (sc.fadeOut) chain.push('afade=t=out:st=' + Math.max(0, sc.duration - sc.fadeOut) + ':d=' + sc.fadeOut)
    const delay = Math.round((sc.start ?? 0) * 1000)
    chain.push('aformat=channel_layouts=stereo', 'adelay=' + delay + '|' + delay, 'apad')
    return '[' + (i + 1) + ':a:0]' + chain.join(',') + '[a' + i + ']'
  })
  const mix =
    job.tracks.map((_, i) => '[a' + i + ']').join('') + 'amix=inputs=' + filters.length + ',volume=' + filters.length + '[mix]'
  margs.push('-filter_complex', [...filters, mix].join(';'), '-map', '0:v:0', '-map', '[mix]', '-c:v', 'copy')
  margs.push('-c:a', acodec, '-b:a', '192k', '-ar', '48000', '-t', composed(Math.max(0.1, timelineDuration(job.timeline))))
  if (acodec === 'aac') margs.push('-movflags', '+faststart')
  margs.push(muxTmp)
  const process = trackProcess(job, startMontageProcess(job.bin, job.cwd, margs))
  process.child.stdin.end()
  process.child.stdout.resume()
  const result = await process.done
  if (result.code !== 0) throw new Error('FFmpeg audio mix: ' + result.stderr)
}

async function closeExportJob(job: ExportJob, result: { ok: boolean; message: string }) {
  if (!exportJobs.delete(job.jobId)) return
  try {
    const processes = [...job.processes]
    for (const { child } of processes) child.kill()
    await Promise.all(processes.map(({ done }) => done))
    for (const path of [job.videoTemp, job.muxTemp]) rmSync(path, { force: true })
  } catch (error) {
    result = { ...result, message: result.message + '\n' + String(error) }
  } finally {
    if (activeExportJobId === job.jobId) activeExportJobId = null
    job.resolve(result)
  }
}

export async function finishExportJob(jobId: string): Promise<{ ok: boolean; message: string }> {
  const job = exportJobs.get(jobId)
  if (!job || job.failure || job.finishing || job.writing)
    return { ok: false, message: 'Invalid export job' }
  job.finishing = true
  let result: { ok: boolean; message: string }
  try {
    if (!job.encoder || job.received !== job.frameCount)
      throw new Error('Incomplete export: ' + job.received + '/' + job.frameCount + ' frames')
    job.encoder.child.stdin.end()
    const encoded = await job.encoder.done
    if (encoded.code !== 0) throw new Error('FFmpeg encode: ' + encoded.stderr)
    if (job.failure) throw new Error(job.failure)
    if (job.tracks.length) await muxExportAudio(job)
    if (job.failure) throw new Error(job.failure)
    renameSync(job.tracks.length ? job.muxTemp : job.videoTemp, job.outAbs)
    result = await inspectExport(job)
  } catch (error) {
    result = { ok: false, message: job.failure ?? (error as Error).message }
  }
  await closeExportJob(job, result)
  return job.done
}

async function inspectExport(job: ExportJob): Promise<{ ok: boolean; message: string }> {
  const tl = job.timeline
  const lines: string[] = [job.outAbs]
  if (job.tracks.length) {
    const measured = await measureLoudness(job.cwd, job.bin, job.outAbs).catch(() => null)
    if (measured?.ok) {
      const d = measured.data
      lines.push(`الجهارة: ${d.inputI.toFixed(2)} LUFS، ذروة ${d.inputTp.toFixed(2)} dBTP`)
    } else {
      lines.push('[unverified] تعذّر قياس جهارة الناتج تلقائياً.')
    }
  }
  if (existsSync(job.outAbs)) {
    const st = statSync(job.outAbs)
    lines.push(
      `الناتج: ${job.outAbs} (${(st.size / 1024 / 1024).toFixed(2)} MB) — ${tl.width}x${tl.height} @ ${tl.fps}fps، ${job.frameCount} إطاراً`
    )
    const probe = await probeMedia(job.cwd, job.outAbs)
    if (probe.ok) lines.push(...probe.data.lines)
    else lines.push(`[unverified] تعذّر فحص الناتج: ${clip(probe.error, 600)}`)
    const message = lines.join('\n')
    return { ok: true, message }
  }
  const message = `انتهى التجميع دون ملف ناتج في: ${job.outAbs}`
  return { ok: false, message }
}


export async function failExportJob(jobId: string, message: string): Promise<void> {
  const job = exportJobs.get(jobId)
  if (!job || job.failure) return
  job.failure = message
  if (job.finishing) {
    for (const { child } of job.processes) child.kill()
    return
  }
  await closeExportJob(job, { ok: false, message })
}

export async function requestTimelineRender(
  cwd: string,
  opts: { out?: string; codec?: string; userChosen?: boolean },
  signal?: AbortSignal
): Promise<{ ok: boolean; message: string; out?: string }> {
  const prep = await prepareTimelineExport(cwd, opts)
  if (!prep.ok) return { ok: false, message: prep.message }
  const job = prep.job
  const onAbort = () => { void failExportJob(job.jobId, 'Export cancelled') }
  const timer = setTimeout(() => { void failExportJob(job.jobId, 'Export timed out after 30 minutes') }, 30 * 60_000)
  try {
    if (signal?.aborted) onAbort()
    else {
      signal?.addEventListener('abort', onAbort, { once: true })
      send('montage:exportJob', {
        jobId: job.jobId,
        timeline: job.timeline,
        codec: job.codec,
        assets: job.assets,
        frameCount: job.frameCount
      })
    }
    const result = await job.done
    return result.ok ? { ...result, out: job.outAbs } : result
  } catch (error) {
    await failExportJob(job.jobId, String(error))
    return job.done
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

interface TimelineFrameResult {
  scene: string
  data?: string
  error?: string
}

const framePending = new Map<string, { resolve: (r: TimelineFrameResult | null) => void; timer: ReturnType<typeof setTimeout> }>()

export function resolveTimelineFrame(requestId: string, result: TimelineFrameResult): boolean {
  const pending = framePending.get(requestId)
  if (!pending) return false
  framePending.delete(requestId)
  clearTimeout(pending.timer)
  pending.resolve(result)
  return true
}

async function requestTimelineFrame(
  cwd: string,
  at: number
): Promise<{ ok: true; data: string; scene: string } | { ok: false; message: string }> {
  const loaded = loadRenderableTimeline(cwd)
  if (!loaded.ok) return loaded
  const { tl, total } = loaded
  if (at > total) return { ok: false, message: `الوقت ${at}s يتجاوز مدة الخط الزمني (${total.toFixed(2)}s).` }
  const collected = collectTimelineAssets(cwd, tl)
  if (!collected.ok) return collected
  const requestId = randomBytes(9).toString('hex')
  const r = await new Promise<TimelineFrameResult | null>((res) => {
    const timer = setTimeout(() => {
      framePending.delete(requestId)
      res(null)
    }, 60000)
    framePending.set(requestId, { resolve: res, timer })
    send('montage:frameRequest', {
      requestId,
      timeline: tl,
      assets: collected.assets,
      at: Math.min(at, Math.max(0, total - 0.00001))
    })
  })
  if (!r)
    return {
      ok: false,
      message: `لم تُرجع الواجهة إطار الخط الزمني عند ${at}s خلال 60 ثانية — نافذة التطبيق مغلقة أو مشغولة بتصدير.`
    }
  if (r.error) return { ok: false, message: `المشهد ${r.scene} عند ${at}s فشل في التصيير: ${r.error}` }
  if (!r.data) return { ok: false, message: `أُرجع إطار فارغ للمشهد ${r.scene} عند ${at}s.` }
  return { ok: true, data: r.data, scene: r.scene }
}

interface StockVideo {
  id: number
  url: string
  width: number
  height: number
  duration: number
  size: number
  page: string
  author: string
  license: string
  alt: string
}

const STOCK_VIDEO_LIMIT = 80 * 1024 * 1024

async function saveStockVideo(cwd: string, dir: string, video: StockVideo, signal: AbortSignal) {
  const url = new URL(video.url)
  const page = new URL(video.page)
  if (url.origin !== 'https://cdn.pixabay.com' || !url.pathname.endsWith('.mp4') || page.origin !== 'https://pixabay.com' ||
      !Number.isSafeInteger(video.id) || video.id <= 0 || !Number.isSafeInteger(video.size) || video.size <= 0 || video.size > STOCK_VIDEO_LIMIT) {
    throw new Error('بيانات لقطة Pixabay غير صالحة.')
  }
  const filename = `pixabay-${video.id}.mp4`
  const dest = join(dir, filename)
  const tmp = `${dest}.${randomBytes(8).toString('hex')}.tmp`
  const metadata = `${dest}.json`
  const src = `media/${filename}`
  try {
    const reused = existsSync(dest)
    if (reused && !lstatSync(dest).isFile()) throw new Error('مسار الفيديو الموجود ليس ملفًا عاديًا.')
    if (!reused) {
      const response = await fetch(url, { redirect: 'error', signal })
      if (!response.ok || !response.body) throw new Error(`فشل تنزيل الفيديو (${response.status}).`)
      const length = Number(response.headers.get('content-length'))
      if (length > STOCK_VIDEO_LIMIT) {
        await response.body.cancel()
        throw new Error('حجم اللقطة يتجاوز الحد.')
      }
      await pipeline(Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]), async function* (chunks: AsyncIterable<Buffer>) {
        let bytes = 0
        for await (const chunk of chunks) {
          bytes += chunk.length
          if (bytes > STOCK_VIDEO_LIMIT) throw new Error('حجم اللقطة يتجاوز الحد.')
          yield chunk
        }
      }, createWriteStream(tmp, { flags: 'wx' }), { signal })
    }
    const probe = await probeMedia(cwd, reused ? dest : tmp)
    if (!probe.ok) throw new Error(probe.error)
    const duration = probe.data.durationSec
    if (!probe.data.hasVideo || !duration || !Number.isFinite(duration)) throw new Error('الملف لا يحتوي على فيديو قابل للمونتاج.')
    const result = { src, duration, width: video.width, height: video.height, author: video.author, license: video.license, page: video.page, description: video.alt, provider: 'pixabay' }
    signal.throwIfAborted()
    writeFileSync(`${tmp}.json`, JSON.stringify(result, null, 2), { flag: 'wx' })
    if (!reused) renameSync(tmp, dest)
    renameSync(`${tmp}.json`, metadata)
    return result
  } finally {
    rmSync(tmp, { force: true })
    rmSync(`${tmp}.json`, { force: true })
  }
}

export const montageTools: Tool[] = [
  {
    name: 'stock_videos',
    timeoutMs: 120_000,
    description: 'Searches real Pixabay stock footage for one scene and downloads the requested number of matches (default 1, maximum 3) into the project media/ folder. Orientation is optional and strict. Returns project-relative MP4 paths, actual durations, dimensions, creator, license and source page. Each path can be used as a clip src in montage_timeline. No Pilot credits charged. Requires a signed-in Pilot account.',
    schema: schema({
      query: { type: 'string', minLength: 2, maxLength: 100, description: 'Subject, action and details of one shot. Concise English keywords work well.' },
      count: { type: 'integer', minimum: 1, maximum: 3 },
      orientation: { type: 'string', enum: ['portrait', 'landscape', 'square'] }
    }, ['query']),
    async run(i, ctx) {
      const query = String(i.query ?? '').trim()
      if (query.length < 2) return fail('حدّد كلمات تصف اللقطة المطلوبة.')
      const { accountAccessToken } = await import('../account')
      const token = await accountAccessToken()
      if (!token) return fail('جلب لقطات Pixabay يحتاج تسجيل الدخول بحساب Pilot.')
      const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(105_000)])
      const response = await fetch(`${ACCOUNT_SERVICE_URL}/functions/v1/nt-photos`, {
        method: 'POST',
        headers: { apikey: ACCOUNT_PUBLISHABLE_KEY, authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'video', query, orientation: i.orientation, count: i.count ?? 1 }),
        signal
      })
      const data = await response.json() as { videos?: StockVideo[]; error?: string }
      if (!response.ok || !Array.isArray(data.videos)) return fail(`تعذّر البحث عن لقطات Pixabay (${response.status}${data.error ? ` · ${data.error}` : ''}).`)
      if (!data.videos.length) return ok(JSON.stringify({ clips: [], message: 'لا توجد لقطات مطابقة. يمكن تجربة كلمات أو اتجاه آخر.' }))
      const cwd = realpathSync(ctx.cwd())
      const dir = join(cwd, 'media')
      mkdirSync(dir, { recursive: true })
      if (!underDir(cwd, realpathSync(dir))) return fail('مجلد الوسائط يشير إلى مكان خارج المشروع.')
      const clips: Awaited<ReturnType<typeof saveStockVideo>>[] = []
      const failures: string[] = []
      for (const video of data.videos.slice(0, Number(i.count ?? 1))) {
        signal.throwIfAborted()
        try {
          clips.push(await saveStockVideo(cwd, dir, video, signal))
        } catch (error) {
          signal.throwIfAborted()
          failures.push(error instanceof Error ? error.message : String(error))
        }
      }
      if (!clips.length) return fail(`تعذّر حفظ لقطات Pixabay: ${failures.join(' | ')}`)
      send('fs:changed', Date.now())
      return ok(JSON.stringify({ clips, failures }))
    }
  },
  {
    name: 'montage_analyze',
    parallel: true,
    timeoutMs: 130000,
    description:
      'Analyze a local media segment for cuts, black intervals and silence. Returns source seconds and candidate shot midpoints for montage_frame inspection. Duration default 120s, max 600s.',
    schema: schema(
      {
        path: { type: 'string' },
        start: { type: 'number', minimum: 0 },
        duration: { type: 'number', minimum: 0.1, maximum: 600 },
        threshold: { type: 'number', minimum: 0.01, maximum: 1 }
      },
      ['path']
    ),
    async run(i, ctx) {
      const cwd = ctx.cwd()
      const abs = resolvePath(cwd, i.path)
      if (!existsSync(abs) || !statSync(abs).isFile()) return fail('Media file not found')
      const source = await probeMedia(cwd, abs)
      if (!source.ok) return fail(source.error)
      const bin = await findFfmpeg(cwd)
      if (!bin) return fail(INSTALL_HINT)
      const start = Number(i.start ?? 0),
        duration = Math.min(Number(i.duration ?? 120), (source.data.durationSec ?? Infinity) - start)
      if (!(duration > 0)) return fail('Start exceeds source duration')
      const args = ['-hide_banner', '-nostats', '-ss', String(start), '-i', abs, '-t', String(duration)]
      if (source.data.hasVideo)
        args.push(
          '-vf',
          "scale=320:-2,blackdetect=d=0.15:pix_th=0.1,select='gt(scene," + Number(i.threshold ?? 0.32) + ")',showinfo"
        )
      if (source.data.hasAudio) args.push('-af', 'silencedetect=noise=-38dB:d=0.35')
      const result = await exec(bin, [...args, '-f', 'null', '-'], { cwd, timeout: 110000 })
      if (result.code !== 0) return fail(result.stderr.slice(-600))
      const times = (key: string) =>
        Array.from(
          result.stderr.matchAll(new RegExp(key + ': *([-+]?[0-9.]+(?:e[-+]?[0-9]+)?)', 'gi')),
          (m) => +(Math.max(0,Math.min(duration,Number(m[1]))) + start).toFixed(4)
        ).filter(Number.isFinite)
      const cuts = times('pts_time').filter((n) => n > start && n < start + duration)
      const edges = [start, ...cuts, start + duration]
      const shots = edges.slice(1).map((to, k) => ({ from: edges[k], to, frame: (edges[k] + to) / 2 }))
      return ok(
        JSON.stringify({
          start,
          duration,
          shots,
          silenceStart: times('silence_start'),
          silenceEnd: times('silence_end'),
          blackStart: times('black_start'),
          blackEnd: times('black_end')
        })
      )
    }
  },
  {
    name: 'montage_probe',
    parallel: true,
    description:
      'Inspect a media file (video/audio/image) with ffprobe or ffmpeg: duration, resolution, fps, codecs, audio sample rate/channels, and file size. Read-only; use before cutting or composing to know the real source specs. Fails explicitly when the file is corrupt or FFmpeg is unavailable.',
    schema: schema({ path: { type: 'string', description: 'Media file path, absolute or relative to the project' } }, ['path']),
    async run(i, ctx) {
      const raw = String(i.path ?? '').trim()
      if (!raw) return fail('حدّد path: مسار ملف الوسائط.')
      const abs = resolvePath(ctx.cwd(), raw)
      if (!existsSync(abs) || !statSync(abs).isFile()) return fail(`الملف غير موجود أو ليس ملفاً منتظماً: ${abs}`)
      const r = await probeMedia(ctx.cwd(), abs)
      return r.ok ? ok(r.data.lines.join('\n')) : fail(r.error)
    }
  },
  {
    name: 'montage_frame',
    description:
      'Capture one still frame at a given second and return it as an image when the model supports vision. With path omitted (or set to the timeline .agent/montage.json) the frame is rendered live from the montage timeline by the same engine as the Montage pane and export — no export needed — and a scene that throws returns its scene id and exact error. With a video path the frame is extracted with ffmpeg. Frames are saved inside the project (.agent/frames by default).',
    schema: schema(
      {
        path: {
          type: 'string',
          description: 'Video file path, absolute or relative to the project; omit to render from the montage timeline'
        },
        at: { type: 'number', description: 'Timestamp in seconds to capture' },
        out: {
          type: 'string',
          description: 'Optional output image path (default .agent/frames/<name>-<at>s.jpg); extensions .jpg/.jpeg/.png/.webp'
        }
      },
      ['at']
    ),
    async run(i, ctx) {
      const raw = String(i.path ?? '').trim()
      const at = Number(i.at ?? NaN)
      if (!Number.isFinite(at) || at < 0) return fail('حدّد at (ثوانٍ ≥ 0).')
      if (!raw || resolvePath(ctx.cwd(), raw) === timelinePath(ctx.cwd())) {
        const r = await requestTimelineFrame(ctx.cwd(), at)
        if (!r.ok) return fail(r.message)
        const outAbs = resolvePath(ctx.cwd(), String(i.out ?? '').trim() || join('.agent', 'frames', `timeline-${at}s.jpg`))
        if (!underDir(ctx.cwd(), outAbs)) return fail(`مسار الإخراج خارج المشروع: ${outAbs}`)
        const buf = Buffer.from(r.data, 'base64')
        try {
          mkdirSync(dirname(outAbs), { recursive: true })
          writeFileSync(outAbs, buf)
        } catch (e) {
          return fail(`تعذّر حفظ الإطار في ${outAbs}: ${(e as Error).message}`)
        }
        const head = `صُيّر إطار الخط الزمني عند ${at}s (المشهد ${r.scene}) بلا أخطاء: ${outAbs}`
        return ctx.vision ? ok(head, [{ mediaType: 'image/jpeg', data: r.data }]) : ok(head)
      }
      const abs = resolvePath(ctx.cwd(), raw)
      if (!existsSync(abs) || !statSync(abs).isFile()) return fail(`الملف غير موجود أو ليس ملفاً منتظماً: ${abs}`)
      const bin = await findFfmpeg(ctx.cwd())
      if (!bin) return fail(INSTALL_HINT)
      const probe = await probeMedia(ctx.cwd(), abs)
      if (!probe.ok) return fail(probe.error)
      if (probe.data.durationSec !== null && at > probe.data.durationSec)
        return fail(`الوقت ${at}s يتجاوز مدة الملف (${probe.data.durationSec.toFixed(2)}s): ${abs}`)
      const outRaw = String(i.out ?? '').trim() || join('.agent', 'frames', `${basename(abs, extname(abs))}-${at}s.jpg`)
      const outAbs = resolvePath(ctx.cwd(), outRaw)
      if (!underDir(ctx.cwd(), outAbs)) return fail(`مسار الإخراج خارج المشروع: ${outAbs}`)
      const outExt = extname(outAbs).toLowerCase()
      if (!['.jpg', '.jpeg', '.png', '.webp'].includes(outExt))
        return fail(`امتداد الإطار غير صالح: ${outExt || '(بلا امتداد)'} — المسموح: .jpg | .jpeg | .png | .webp`)
      try {
        mkdirSync(dirname(outAbs), { recursive: true })
      } catch (e) {
        return fail(`تعذّر إنشاء مجلد الإطار: ${(e as Error).message}`)
      }
      const tmpAbs = `${outAbs}.frame-tmp${outExt}`
      const r = await exec(bin, ['-ss', String(at), '-i', abs, '-frames:v', '1', '-y', tmpAbs], {
        cwd: ctx.cwd(),
        timeout: 60000
      })
      if (r.code !== 0 || !existsSync(tmpAbs) || statSync(tmpAbs).size === 0) {
        rmSync(tmpAbs, { force: true })
        return fail(
          `فشل استخراج الإطار عند ${at}s (لم يُمسّ أي ملف سابق في ${outAbs}).\n${clip(`${r.stdout}\n${r.stderr}`, 3000)}`
        )
      }
      const size = statSync(tmpAbs).size
      const head = Buffer.alloc(12)
      const buf = readFileSync(tmpAbs)
      buf.copy(head, 0, 0, Math.min(12, buf.length))
      const isJpeg = head[0] === 0xff && head[1] === 0xd8
      const isPng = head[0] === 0x89 && head[1] === 0x50
      const isWebp = head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WEBP'
      let invalidFrame = ''
      if ((outExt === '.jpg' || outExt === '.jpeg') && !isJpeg) invalidFrame = `الناتج ليس صورة JPEG صالحة: ${outAbs}`
      else if (outExt === '.png' && !isPng) invalidFrame = `الناتج ليس صورة PNG صالحة: ${outAbs}`
      else if (outExt === '.webp' && !isWebp) invalidFrame = `الناتج ليس صورة WebP صالحة: ${outAbs}`
      if (invalidFrame) {
        rmSync(tmpAbs, { force: true })
        return fail(invalidFrame)
      }
      try {
        renameSync(tmpAbs, outAbs)
      } catch (e) {
        rmSync(tmpAbs, { force: true })
        return fail(`تعذّر حفظ الإطار في ${outAbs}: ${(e as Error).message}`)
      }
      const mediaType = outExt === '.png' ? 'image/png' : outExt === '.webp' ? 'image/webp' : 'image/jpeg'
      if (ctx.vision && size <= 6_000_000) {
        return ok(`استُخرج إطار عند ${at}s: ${outAbs}`, [{ mediaType, data: buf.toString('base64') }])
      }
      return ok(
        `استُخرج إطار عند ${at}s: ${outAbs} (${(size / 1024).toFixed(0)}KB)${ctx.vision ? ' — لم يُرفق كصورة للعرض لضخامته' : ''}`
      )
    }
  },
  {
    name: 'montage_timeline',
    description:
      'Shared editor .agent/montage.json. media lists imported paths. read returns the edit. write replaces it with {title,preset:youtube|shorts|square|uhd,width,height,fps,scenes:[{id,kind:clip|image|text|audio,src,text,duration,trimStart,speed:0.25..4,volume:0..1,fadeIn,fadeOut,start,fit:cover|contain,voice:narratorID,duck:boolean,mask:none|circle|round|diamond|portrait,blur:0..100,shadow:0..100,stroke:0..50,sepia:0..1,anchorX,anchorY,reveal:words|type|all,highlight,transitionIn:none|fade|slide|zoom|wipe|iris|lift|blur|curtain|spin|flash,transitionDuration,fontSize,color,background,align,brightness,contrast,saturation,motion:[{at,x,y,scale,rotation,opacity}],easing:smooth|linear|easeIn|easeOut|spring}],render:{out,codec}}. All times seconds. Without start, visuals play sequentially. Explicit start layers visuals above the sequence in list order. Audio defaults to start 0. Clips retain audio. Duck reduces a bed to 25% during overlapping voice tracks. review reports gaps and text risks. Motion points require all fields, ordered local seconds, x/y offsets as fractions from center, rotation degrees, scale 1 natural, opacity 0..1. Color controls 0..3 neutral 1.',
    schema: schema(
      {
        action: {
          type: 'string',
          enum: ['media', 'read', 'write', 'review'],
          description: 'read returns the timeline JSON; write saves content'
        },
        content: { type: 'string', maxLength: 300000, description: 'Full timeline JSON text (required for write)' }
      },
      ['action']
    ),
    async run(i, ctx) {
      const action = String(i.action ?? '')
      const target = timelinePath(ctx.cwd())
      if (action === 'media') return ok(JSON.stringify(mediaFiles(ctx.cwd())))
      if (action === 'read' || action === 'review') {
        if (!existsSync(target))
          return ok(
            `لا يوجد خط زمني بعد في ${target}. وسائط المشروع: ${JSON.stringify(mediaFiles(ctx.cwd()))}. زر استيراد الوسائط متاح في ورشة المونتاج.`
          )
        if (!statSync(target).isFile())
          return fail(`الخط الزمني في ${target} ليس ملفاً منتظماً — أصلحه بـ montage_timeline action=write؛ لم يُمسّ شيء.`)
        if (statSync(target).size > 20_000_000)
          return fail(`الخط الزمني في ${target} ضخم جداً (${statSync(target).size} بايت) — الحد 20000000 بايت؛ لم يُقرأ.`)
        const raw = readFileSync(target, 'utf8')
        const parsed = parseTimelineText(raw)
        if (!parsed.ok)
          return fail(
            `الخط الزمني الموجود تالف أو غير صالح: ${parsed.error} — أصلحه بـ montage_timeline action=write بمحتوى صالح؛ لم يُمسّ الملف.`
          )
        return ok(action === 'review' ? JSON.stringify(reviewEdit(parsed.value)) : raw)
      }
      if (action !== 'write') return fail('action يجب أن يكون read أو write.')
      const content = String(i.content ?? '')
      if (!content.trim()) return fail('حدّد content: نص JSON الكامل للخط الزمني.')
      const r = writeTimelineFile(ctx.cwd(), content)
      if (r.ok) send('ui:focus', 'workbench:montage')
      return r.ok ? ok(r.message) : fail(r.message)
    }
  },
  {
    name: 'montage_loudness',
    description:
      'Measure integrated loudness (LUFS), true peak (dBTP), loudness range and volumedetect levels of a media file with ffmpeg loudnorm analysis. Read-only. Reports the measured values against a target (default -14 LUFS for YouTube/Shorts/Reels/TikTok) so loudness claims rest on numbers, not on the normalize pass printout.',
    schema: schema(
      {
        path: { type: 'string', description: 'Media file path, absolute or relative to the project' },
        targetLufs: { type: 'number', description: 'Target integrated loudness in LUFS (default -14)' }
      },
      ['path']
    ),
    async run(i, ctx) {
      const raw = String(i.path ?? '').trim()
      if (!raw) return fail('حدّد path: مسار ملف الوسائط.')
      const abs = resolvePath(ctx.cwd(), raw)
      if (!existsSync(abs) || !statSync(abs).isFile()) return fail(`الملف غير موجود أو ليس ملفاً منتظماً: ${abs}`)
      const bin = await findFfmpeg(ctx.cwd())
      if (!bin) return fail(INSTALL_HINT)
      const probe = await probeMedia(ctx.cwd(), abs)
      if (!probe.ok) return fail(probe.error)
      if (!probe.data.hasAudio) return fail(`الملف بلا تدفق صوتي فلا جهارة تُقاس: ${abs}`)
      const target = Number(i.targetLufs ?? -14)
      if (!Number.isFinite(target) || target < -40 || target > -5) return fail('targetLufs يجب أن يكون بين -40 و-5')
      const m = await measureLoudness(ctx.cwd(), bin, abs)
      if (!m.ok) return fail(m.error)
      const d = m.data
      const delta = d.inputI - target
      const within = Math.abs(delta) <= 1 && d.inputTp <= -1
      const lines = [
        `الملف: ${abs}`,
        `الجهارة المدمجة (مقاسة): ${d.inputI.toFixed(2)} LUFS — الهدف ${composed(target)} LUFS (الانحراف ${delta >= 0 ? '+' : ''}${delta.toFixed(2)} LU)`,
        `ذروة حقيقية (مقاسة): ${d.inputTp.toFixed(2)} dBTP | نطاق الجهارة: ${d.inputLra.toFixed(2)} LU | عتبة: ${d.inputThresh.toFixed(2)} LUFS`,
        m.meanVolume !== null
          ? `volumedetect: متوسط ${m.meanVolume.toFixed(2)} dB، ذروة ${m.maxVolume !== null ? `${m.maxVolume.toFixed(2)} dB` : 'غير مقروءة'}`
          : 'volumedetect: غير مقروء من مخرجات ffmpeg',
        within ? 'الحكم: ضمن الهدف (±1 LU وسقف ذروة ‎-1 dBTP‎).' : 'الحكم: خارج الهدف — عالجه بـ montage_normalize ثم أعد القياس.'
      ]
      return ok(lines.join('\n'))
    }
  },
  {
    name: 'montage_normalize',
    timeoutMs: 20 * 60_000,
    description:
      'Two-pass loudnorm normalization of a media file to a target LUFS (default -14, true-peak ceiling default -1.5 dBTP): measures first, applies the measured values in a second pass (video stream copied untouched when present, audio re-encoded AAC 192k/48kHz with +faststart for MP4/MOV), then re-measures the written output and reports before/after numbers plus whether ffmpeg fell back from linear to dynamic. Writes a new file inside the project (out); never overwrites src.',
    schema: schema(
      {
        path: { type: 'string', description: 'Source media file path, absolute or relative to the project' },
        out: { type: 'string', description: 'Output media path inside the project (required; must differ from path)' },
        targetLufs: { type: 'number', description: 'Target integrated loudness in LUFS (default -14)' },
        truePeakDb: { type: 'number', description: 'True-peak ceiling in dBTP (default -1.5)' }
      },
      ['path', 'out']
    ),
    async run(i, ctx) {
      const raw = String(i.path ?? '').trim()
      const outRaw = String(i.out ?? '').trim()
      if (!raw || !outRaw) return fail('حدّد path (المصدر) و out (مسار الناتج داخل المشروع).')
      const abs = resolvePath(ctx.cwd(), raw)
      if (!existsSync(abs) || !statSync(abs).isFile()) return fail(`الملف غير موجود أو ليس ملفاً منتظماً: ${abs}`)
      const outAbs = resolvePath(ctx.cwd(), outRaw)
      if (!underDir(ctx.cwd(), outAbs)) return fail(`مسار الإخراج خارج المشروع: ${outAbs}`)
      if (outAbs.toLowerCase() === abs.toLowerCase())
        return fail('out يجب أن تختلف عن path — التطبيع يكتب ملفاً جديداً ولا يمس المصدر.')
      const ext = extname(outAbs).toLowerCase()
      if (!['.mp4', '.mov', '.m4a', '.mp3', '.wav', '.aac', '.opus', '.webm', '.mkv'].includes(ext))
        return fail(`امتداد الناتج غير مدعوم للتطبيع: ${ext || '(بلا امتداد)'}`)
      const target = Number(i.targetLufs ?? -14)
      const tp = Number(i.truePeakDb ?? -1.5)
      if (!Number.isFinite(target) || target < -40 || target > -5) return fail('targetLufs يجب أن يكون بين -40 و-5')
      if (!Number.isFinite(tp) || tp < -9 || tp > -0.5) return fail('truePeakDb يجب أن يكون بين -9 و-0.5')
      try {
        mkdirSync(dirname(outAbs), { recursive: true })
      } catch (e) {
        return fail(`تعذّر إنشاء مجلد الناتج: ${(e as Error).message}`)
      }
      const r = await normalizeAudioFile(ctx.cwd(), abs, outAbs, target, tp)
      return r.ok ? ok(r.message) : fail(r.message)
    }
  }
]
