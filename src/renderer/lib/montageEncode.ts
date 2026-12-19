import type { MontageTimeline } from '@shared/montage'

export async function createAvcEncoder(timeline: MontageTimeline, canvas: OffscreenCanvas) {
  if (typeof VideoEncoder === 'undefined') return null
  const { width, height, fps } = timeline
  const config: VideoEncoderConfig = {
    codec: width * height * fps <= 1920 * 1080 * 60 ? 'avc1.42002a' : 'avc1.420034',
    width,
    height,
    framerate: fps,
    bitrate: Math.round(Math.min(75_000_000, Math.max(1_000_000, width * height * fps * 0.23))),
    hardwareAcceleration: 'prefer-hardware',
    latencyMode: 'realtime',
    avc: { format: 'annexb' }
  }
  if (!(await VideoEncoder.isConfigSupported(config)).supported) return null
  const packets: Array<{ timestamp: number; data: ArrayBuffer }> = []
  const timestamp = (i: number) => Math.round(i * 1000000 / fps)
  let failure: DOMException | undefined
  let sent = 0
  let submitted = 0
  const encoder = new VideoEncoder({
    output(chunk) {
      const data = new ArrayBuffer(chunk.byteLength)
      chunk.copyTo(data)
      packets.push({ timestamp: chunk.timestamp, data })
    },
    error(error) { failure = error }
  })
  try {
    encoder.configure(config)
  } catch (error) {
    encoder.close()
    throw error
  }
  return {
    encode(i: number) {
      if (failure) throw failure
      const frame = new VideoFrame(canvas, { timestamp: timestamp(i), duration: timestamp(i + 1) - timestamp(i) })
      try {
        encoder.encode(frame, { keyFrame: i % Math.max(1, Math.round(2 * fps)) === 0 })
        submitted++
      } finally {
        frame.close()
      }
    },
    async flush() {
      if (failure) throw failure
      await encoder.flush()
      if (failure) throw failure
      if (packets.length !== submitted - sent || packets.some((packet, offset) => packet.timestamp !== timestamp(sent + offset)))
        throw new Error('H.264 encoder returned incomplete or out-of-order frames')
      return packets.splice(0).map(({ data }) => ({ i: sent++, data }))
    },
    close() {
      if (encoder.state !== 'closed') encoder.close()
    }
  }
}
