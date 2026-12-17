type Dim = { w: number; h: number; type: string }

function dim(w: number, h: number, type: string): Dim | null {
  return w > 0 && h > 0 ? { w, h, type } : null
}

export function imageDimensions(buf: Buffer): Dim | null {
  if (buf.length < 10) return null
  if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    const chunkType = buf.slice(12, 16)
    if (!chunkType.every((b) => b === 0) && chunkType.toString('latin1') !== 'IHDR') return null
    return dim(buf.readUInt32BE(16), buf.readUInt32BE(20), 'PNG')
  }
  if (buf.length >= 10 && buf.slice(0, 3).toString('latin1') === 'GIF') {
    return dim(buf.readUInt16LE(6), buf.readUInt16LE(8), 'GIF')
  }
  if (buf.length >= 26 && buf[0] === 0x42 && buf[1] === 0x4d) {
    if (buf.readUInt32LE(14) === 12) return dim(buf.readUInt16LE(18), buf.readUInt16LE(20), 'BMP')
    return dim(buf.readInt32LE(18), Math.abs(buf.readInt32LE(22)), 'BMP')
  }
  if (buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') {
    const chunk = buf.length >= 16 ? buf.slice(12, 16).toString('latin1') : ''
    if (chunk === 'VP8X' && buf.length >= 30) {
      const w = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16))
      const h = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16))
      return dim(w, h, 'WEBP')
    }
    if (chunk === 'VP8L' && buf.length >= 25 && buf[20] === 0x2f) {
      const v = buf.readUInt32LE(21)
      return dim(1 + (v & 0x3fff), 1 + ((v >> 14) & 0x3fff), 'WEBP')
    }
    if (chunk === 'VP8 ' && buf.length >= 30 && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
      return dim(buf.readUInt16LE(26) & 0x3fff, buf.readUInt16LE(28) & 0x3fff, 'WEBP')
    }
    return null
  }
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let off = 2
    while (off + 9 <= buf.length) {
      if (buf[off] !== 0xff) {
        off++
        continue
      }
      const marker = buf[off + 1]
      if (marker === 0xff) {
        off++
        continue
      }
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
        if (marker === 0xd9) break
        off += 2
        continue
      }
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return dim(buf.readUInt16BE(off + 7), buf.readUInt16BE(off + 5), 'JPEG')
      }
      const len = buf.readUInt16BE(off + 2)
      if (len < 2) break
      off += 2 + len
    }
    return null
  }
  return null
}

export const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp'])

export interface BitmapProfile {
  mainColors: number
  dominantShare: number
  dominantHex: string
  nonDominantShare: number
}

export function profileBitmap(bgra: Buffer, w: number, h: number): BitmapProfile | null {
  if (w <= 0 || h <= 0 || bgra.length < w * h * 4) return null
  const stride = Math.max(1, Math.floor(Math.sqrt((w * h) / 40000)))
  const counts = new Map<number, number>()
  let total = 0
  for (let y = 0; y < h; y += stride) {
    for (let x = 0; x < w; x += stride) {
      const o = (y * w + x) * 4
      const key = ((bgra[o + 2] >> 4) << 8) | ((bgra[o + 1] >> 4) << 4) | (bgra[o] >> 4)
      counts.set(key, (counts.get(key) ?? 0) + 1)
      total++
    }
  }
  let topKey = 0
  let topCount = 0
  let mainColors = 0
  for (const [key, c] of counts) {
    if (c > topCount) {
      topCount = c
      topKey = key
    }
    if (c / total >= 0.005) mainColors++
  }
  const hex = (n: number) => ((n << 4) | n).toString(16).padStart(2, '0')
  return {
    mainColors,
    dominantShare: topCount / total,
    dominantHex: `#${hex((topKey >> 8) & 15)}${hex((topKey >> 4) & 15)}${hex(topKey & 15)}`,
    nonDominantShare: 1 - topCount / total
  }
}
