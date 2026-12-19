import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { failExportJob, ffmpegResolution, finishExportJob, prepareTimelineExport, writeExportFrames, writeTimelineFile } from '../src/main/tools/montage.ts'

test('the export stream accepts contiguous frames and rejects invalid batches', async () => {
  const { ffmpeg } = ffmpegResolution()
  assert.ok(ffmpeg)
  const dir = mkdtempSync(join(tmpdir(), 'nt-montage-frames-'))
  let jobId
  try {
    assert.equal(writeTimelineFile(dir, JSON.stringify({ width: 320, height: 180, fps: 4, scenes: [{ id: 't', kind: 'text', text: 'x', duration: 1 }] })).ok, true)
    const prepared = await prepareTimelineExport(dir, { out: 'out/test.mp4' })
    assert.equal(prepared.ok, true, prepared.message)
    jobId = prepared.job.jobId
    const data = execFileSync(ffmpeg, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=320x180', '-frames:v', '1', '-threads', '1', '-c:v', 'mjpeg', '-f', 'image2pipe', 'pipe:1'])
    assert.deepEqual(await writeExportFrames('missing', [{ i: 0, data }]), { ok: false, written: 0, skipped: 1 })
    assert.deepEqual(await writeExportFrames(jobId, []), { ok: false, written: 0, skipped: 0 })
    assert.deepEqual(await writeExportFrames(jobId, [{ i: 0, data }, { i: 2, data }]), { ok: false, written: 0, skipped: 2 })
    assert.deepEqual(await writeExportFrames(jobId, [{ i: 0, data: new Uint8Array(16 * 1024 * 1024 + 1) }]), { ok: false, written: 0, skipped: 1 })
    assert.deepEqual(await writeExportFrames(jobId, [{ i: 0, data }, { i: 1, data }]), { ok: true, written: 2, skipped: 0 })
    assert.deepEqual(await writeExportFrames(jobId, [{ i: 1, data }]), { ok: false, written: 0, skipped: 1 })
    assert.deepEqual(await writeExportFrames(jobId, [{ i: 2, data }, { i: 3, data }]), { ok: true, written: 2, skipped: 0 })
    const finished = await finishExportJob(jobId)
    assert.equal(finished.ok, true, finished.message)
    assert.ok(existsSync(join(dir, 'out/test.mp4')))
    const cancelled = await prepareTimelineExport(dir, { out: 'out/cancel.mp4' })
    assert.equal(cancelled.ok, true, cancelled.message)
    jobId = cancelled.job.jobId
    assert.deepEqual(await writeExportFrames(jobId, [{ i: 0, data }]), { ok: true, written: 1, skipped: 0 })
    await failExportJob(jobId, 'test cancellation')
    assert.deepEqual(await cancelled.job.done, { ok: false, message: 'test cancellation' })
    assert.equal(existsSync(join(dir, 'out/cancel.mp4')), false)
  } finally {
    if (jobId) await failExportJob(jobId, 'test cleanup')
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the IPC bridge reports rejected and accepted frames', () => {
  const ipc = readFileSync(new URL('../src/main/ipc.ts', import.meta.url), 'utf8')
  assert.match(ipc, /return \{ ok: r\.ok && r\.skipped === 0, written: r\.written, skipped: dropped \+ r\.skipped \}/)
  const shared = readFileSync(new URL('../src/shared/ipc.ts', import.meta.url), 'utf8')
  assert.match(shared, /writeFrames\(jobId: string, frames: Array<\{ i: number; data: ArrayBuffer \}>, encoding\?: .*MontageFrameEncoding\): Promise<\{ ok: boolean; written: number; skipped: number \}>/)
})

test('Annex B packets are muxed as H.264 at the timeline frame rate', async () => {
  const { ffmpeg, ffprobe } = ffmpegResolution()
  assert.ok(ffmpeg && ffprobe)
  const dir = mkdtempSync(join(tmpdir(), 'nt-montage-avc-'))
  let jobId
  try {
    assert.equal(writeTimelineFile(dir, JSON.stringify({ width: 320, height: 180, fps: 4, scenes: [{ id: 't', kind: 'text', text: 'x', duration: 1 }] })).ok, true)
    const prepared = await prepareTimelineExport(dir, { out: 'out/test.mp4' })
    assert.equal(prepared.ok, true, prepared.message)
    jobId = prepared.job.jobId
    const data = execFileSync(ffmpeg, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=320x180:r=4', '-frames:v', '1', '-threads', '1', '-c:v', 'libx264', '-tune', 'zerolatency', '-f', 'h264', 'pipe:1'])
    assert.deepEqual(await writeExportFrames(jobId, Array.from({ length: 4 }, (_, i) => ({ i, data })), 'h264'), { ok: true, written: 4, skipped: 0 })
    const result = await finishExportJob(jobId)
    assert.equal(result.ok, true, result.message)
    const metadata = JSON.parse(execFileSync(ffprobe, ['-v', 'error', '-show_streams', '-of', 'json', join(dir, 'out/test.mp4')], { encoding:'utf8' }))
    assert.equal(metadata.streams[0].codec_name, 'h264')
    assert.equal(metadata.streams[0].avg_frame_rate, '4/1')
    assert.equal(Number(metadata.streams[0].nb_frames), 4)
  } finally {
    if (jobId) await failExportJob(jobId, 'test cleanup')
    rmSync(dir, { recursive: true, force: true })
  }
})
