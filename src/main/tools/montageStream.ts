import { spawn, type ChildProcessWithoutNullStreams } from 'child_process'
import { availableParallelism } from 'os'
import { lowerProcessPriority } from '../util/index'
import { type MontageScene, type MontageTimeline, sourceTime } from '../../shared/montage'

export const exportThreads = Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2)))

export function startMontageProcess(bin: string, cwd: string, args: string[]) {
  const child = spawn(bin, ['-hide_banner', '-loglevel', 'error', ...args], { cwd, windowsHide: true })
  let stderr = ''
  child.stderr.setEncoding('utf8').on('data', (part: string) => { stderr = (stderr + part).slice(-4000) })
  child.stdout.on('error', (error: Error) => { stderr = (stderr + '\n' + error.message).slice(-4000) })
  child.stdin.on('error', (error: Error) => { stderr = (stderr + '\n' + error.message).slice(-4000) })
  child.once('spawn', () => lowerProcessPriority(child.pid))
  const done = new Promise<{ code: number | null; stderr: string }>((resolve) => {
    child.once('error', (error) => { stderr += '\n' + error.message })
    child.once('close', (code) => resolve({ code, stderr: stderr.trim() }))
  })
  return { child, done }
}

export type MontageProcess = ReturnType<typeof startMontageProcess>

const headerEnd = Buffer.from('\r\n\r\n')

async function* jpegPackets(process: MontageProcess): AsyncGenerator<Buffer> {
  let buffer = Buffer.alloc(0)
  let length = 0
  for await (const part of process.child.stdout) {
    buffer = Buffer.concat([buffer, part])
    while (buffer.length) {
      if (!length) {
        const end = buffer.indexOf(headerEnd)
        if (end < 0) {
          if (buffer.length > 1024) throw new Error('Invalid multipart frame header from FFmpeg')
          break
        }
        length = Number(/content-length: (\d+)/i.exec(buffer.toString('ascii', 0, end))?.[1])
        if (!Number.isSafeInteger(length) || length <= 0 || length > 16 * 1024 * 1024)
          throw new Error('Invalid frame size from FFmpeg')
        buffer = buffer.subarray(end + headerEnd.length)
      }
      if (buffer.length < length) break
      const packet = buffer.subarray(0, length)
      buffer = buffer.subarray(length)
      length = 0
      yield packet
    }
  }
  const result = await process.done
  if (result.code !== 0) throw new Error(`FFmpeg decode (${result.code}): ${result.stderr}`)
  if (length) throw new Error('Incomplete frame from FFmpeg')
}

export function firstFrameAt(time: number, fps: number) {
  const frame = Math.floor(time * fps)
  return frame / fps < time ? frame + 1 : frame
}

export function decodeClip(bin: string, cwd: string, timeline: MontageTimeline, scene: MontageScene, path: string, frame: number, end: number) {
  const speed = scene.speed ?? 1
  const trim = sourceTime(scene, Math.max(0, frame / timeline.fps - scene.start!))
  const tail = Math.ceil(0.05 * timeline.fps / speed) + 1
  const process = startMontageProcess(bin, cwd, [
    '-nostdin', '-threads', '1', '-ss', String(trim), '-i', path,
    '-map', '0:v:0', '-an', '-sn', '-filter_threads', '1',
    '-vf', `setpts=PTS/${speed},fps=${timeline.fps}:start_time=0,tpad=stop_mode=clone:stop=${tail}`,
    '-frames:v', String(end - frame), '-threads', '1', '-c:v', 'mjpeg', '-q:v', '2', '-f', 'mpjpeg', 'pipe:1'
  ])
  process.child.stdin.end()
  return { ...process, frames: jpegPackets(process), next: frame }
}

export function writeVideoPacket(child: ChildProcessWithoutNullStreams, bytes: Uint8Array) {
  return new Promise<void>((resolve, reject) => child.stdin.write(bytes, (error) => error ? reject(error) : resolve()))
}
