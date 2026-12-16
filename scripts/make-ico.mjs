import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const BUILD = join(dirname(fileURLToPath(import.meta.url)), '..', 'build')
const args = process.argv.slice(2)
const out = args[args.length - 1]
const sizes = args.slice(0, -1).map(Number)

if (args.length < 2 || sizes.some((s) => !Number.isInteger(s) || s < 1 || s > 256) || new Set(sizes).size !== sizes.length) {
  console.error('usage: node scripts/make-ico.mjs <size...> <out.ico> — at least one unique integer size in 1..256 is required')
  process.exit(1)
}

const blobs = sizes.map((s) => {
  const data = readFileSync(join(BUILD, `icon-${s}.png`))
  if (data.length < 8 || data[0] !== 0x89 || data.toString('ascii', 1, 4) !== 'PNG') {
    console.error(`build/icon-${s}.png is not a PNG file — refusing to write ${out}`)
    process.exit(1)
  }
  return { size: s, data }
})

const header = Buffer.alloc(6)
header.writeUInt16LE(0, 0)
header.writeUInt16LE(1, 2)
header.writeUInt16LE(blobs.length, 4)

let offset = 6 + 16 * blobs.length
const dir = Buffer.alloc(16 * blobs.length)
blobs.forEach((b, i) => {
  const o = i * 16
  dir.writeUInt8(b.size >= 256 ? 0 : b.size, o)
  dir.writeUInt8(b.size >= 256 ? 0 : b.size, o + 1)
  dir.writeUInt8(0, o + 2)
  dir.writeUInt8(0, o + 3)
  dir.writeUInt16LE(1, o + 4)
  dir.writeUInt16LE(32, o + 6)
  dir.writeUInt32LE(b.data.length, o + 8)
  dir.writeUInt32LE(offset, o + 12)
  offset += b.data.length
})

writeFileSync(out, Buffer.concat([header, dir, ...blobs.map((b) => b.data)]))
console.log(`wrote ${out} with sizes ${sizes.join(', ')}`)
