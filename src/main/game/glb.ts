type Json = Record<string, unknown>
type Mat4 = number[]

const GLB_MAGIC = 0x46546c67
const CHUNK_JSON = 0x4e4f534a
const CHUNK_BIN = 0x004e4942

const IMAGE_MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', ktx2: 'image/ktx2' }

const arr = (v: unknown): Json[] => (Array.isArray(v) ? (v as Json[]) : [])
const num = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : d)
const pad4 = (n: number): number => (n + 3) & ~3

export interface GlbParts {
  json: Json
  bin: Buffer | null
}

export function parseGlb(buf: Buffer): GlbParts {
  if (buf.length < 20 || buf.readUInt32LE(0) !== GLB_MAGIC) throw new Error('not a GLB file (missing glTF magic)')
  if (buf.readUInt32LE(4) !== 2) throw new Error(`unsupported GLB version ${buf.readUInt32LE(4)}`)
  const total = Math.min(buf.readUInt32LE(8), buf.length)
  let offset = 12
  let json: Json | null = null
  let bin: Buffer | null = null
  while (offset + 8 <= total) {
    const len = buf.readUInt32LE(offset)
    const type = buf.readUInt32LE(offset + 4)
    const start = offset + 8
    if (start + len > total) throw new Error('truncated GLB chunk')
    if (type === CHUNK_JSON) json = JSON.parse(buf.subarray(start, start + len).toString('utf8')) as Json
    else if (type === CHUNK_BIN && !bin) bin = buf.subarray(start, start + len)
    offset = start + pad4(len)
  }
  if (!json) throw new Error('GLB has no JSON chunk')
  return { json, bin }
}

function decodeDataUri(uri: string): Buffer | null {
  const m = /^data:[^;,]*(;base64)?,(.*)$/s.exec(uri)
  if (!m) return null
  return m[1] ? Buffer.from(m[2], 'base64') : Buffer.from(decodeURIComponent(m[2]), 'utf8')
}

export async function packGltf(gltf: Json, load: (uri: string) => Promise<Buffer>): Promise<Buffer> {
  const json = JSON.parse(JSON.stringify(gltf)) as Json
  const pieces: Buffer[] = []
  let length = 0
  const append = (data: Buffer): number => {
    const at = pad4(length)
    if (at > length) pieces.push(Buffer.alloc(at - length))
    pieces.push(data)
    length = at + data.length
    return at
  }
  const fetchUri = async (uri: string): Promise<Buffer> => decodeDataUri(uri) ?? (await load(decodeURIComponent(uri)))
  const bufferOffsets: number[] = []
  for (const b of arr(json.buffers)) {
    if (typeof b.uri !== 'string') throw new Error('glTF buffer without uri cannot be packed')
    const data = await fetchUri(b.uri)
    if (data.length < num(b.byteLength)) throw new Error(`buffer ${b.uri} is shorter than its declared byteLength`)
    bufferOffsets.push(append(data.subarray(0, num(b.byteLength))))
  }
  const views = arr(json.bufferViews)
  for (const v of views) {
    const idx = num(v.buffer)
    if (bufferOffsets[idx] === undefined) throw new Error(`bufferView points to missing buffer ${idx}`)
    v.byteOffset = num(v.byteOffset) + bufferOffsets[idx]
    v.buffer = 0
  }
  for (const img of arr(json.images)) {
    if (typeof img.uri !== 'string') continue
    const data = await fetchUri(img.uri)
    const ext = (/\.([a-z0-9]+)(?:[?#].*)?$/i.exec(img.uri)?.[1] ?? '').toLowerCase()
    const mime = typeof img.mimeType === 'string' ? img.mimeType : IMAGE_MIME[ext]
    if (!mime) throw new Error(`unknown image type for ${img.uri}`)
    views.push({ buffer: 0, byteOffset: append(data), byteLength: data.length })
    img.bufferView = views.length - 1
    img.mimeType = mime
    delete img.uri
  }
  json.bufferViews = views
  const bin = Buffer.concat(pieces)
  json.buffers = [{ byteLength: bin.length }]
  const jsonBytes = Buffer.from(JSON.stringify(json), 'utf8')
  const jsonChunk = Buffer.concat([jsonBytes, Buffer.alloc(pad4(jsonBytes.length) - jsonBytes.length, 0x20)])
  const binChunk = Buffer.concat([bin, Buffer.alloc(pad4(bin.length) - bin.length)])
  const header = Buffer.alloc(12)
  header.writeUInt32LE(GLB_MAGIC, 0)
  header.writeUInt32LE(2, 4)
  header.writeUInt32LE(12 + 8 + jsonChunk.length + 8 + binChunk.length, 8)
  const chunkHead = (len: number, type: number): Buffer => {
    const h = Buffer.alloc(8)
    h.writeUInt32LE(len, 0)
    h.writeUInt32LE(type, 4)
    return h
  }
  return Buffer.concat([header, chunkHead(jsonChunk.length, CHUNK_JSON), jsonChunk, chunkHead(binChunk.length, CHUNK_BIN), binChunk])
}

const IDENTITY: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

function multiply(a: Mat4, b: Mat4): Mat4 {
  const out = new Array<number>(16)
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3]
  return out
}

function nodeMatrix(node: Json): Mat4 {
  if (Array.isArray(node.matrix) && node.matrix.length === 16) return (node.matrix as unknown[]).map((n) => num(n))
  const t = Array.isArray(node.translation) ? (node.translation as unknown[]).map((n) => num(n)) : [0, 0, 0]
  const q = Array.isArray(node.rotation) ? (node.rotation as unknown[]).map((n) => num(n)) : [0, 0, 0, 1]
  const s = Array.isArray(node.scale) ? (node.scale as unknown[]).map((n) => num(n, 1)) : [1, 1, 1]
  const [x, y, z, w] = q
  return [
    (1 - 2 * (y * y + z * z)) * s[0], 2 * (x * y + z * w) * s[0], 2 * (x * z - y * w) * s[0], 0,
    2 * (x * y - z * w) * s[1], (1 - 2 * (x * x + z * z)) * s[1], 2 * (y * z + x * w) * s[1], 0,
    2 * (x * z + y * w) * s[2], 2 * (y * z - x * w) * s[2], (1 - 2 * (x * x + y * y)) * s[2], 0,
    t[0], t[1], t[2], 1
  ]
}

function transformPoint(m: Mat4, p: number[]): number[] {
  return [m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12], m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13], m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14]]
}

export interface GlbReport {
  bytes: number
  meshes: number
  meshInstances: number
  triangles: number
  vertices: number
  materials: number
  textures: number
  images: Array<{ mime: string; bytes: number }>
  skinned: boolean
  animations: Array<{ name: string; seconds: number }>
  bounds: { min: number[]; max: number[]; size: number[] } | null
  extensionsRequired: string[]
}

export function inspectGlb(buf: Buffer): GlbReport {
  const { json } = parseGlb(buf)
  const accessors = arr(json.accessors)
  const views = arr(json.bufferViews)
  const meshes = arr(json.meshes)
  const nodes = arr(json.nodes)
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  let triangles = 0
  let vertices = 0
  let meshInstances = 0
  let skinned = false
  const meshCost = (mesh: Json): { tris: number; verts: number } => {
    let tris = 0
    let verts = 0
    for (const prim of arr(mesh.primitives)) {
      const attrs = (prim.attributes ?? {}) as Json
      const pos = accessors[num(attrs.POSITION, -1)]
      const count = pos ? num(pos.count) : 0
      verts += count
      const mode = num(prim.mode, 4)
      const idx = typeof prim.indices === 'number' ? accessors[prim.indices] : undefined
      const n = idx ? num(idx.count) : count
      if (mode === 4) tris += Math.floor(n / 3)
      else if (mode === 5 || mode === 6) tris += Math.max(0, n - 2)
    }
    return { tris, verts }
  }
  const visit = (index: number, parent: Mat4, seen: Set<number>): void => {
    const node = nodes[index]
    if (!node || seen.has(index)) return
    seen.add(index)
    const world = multiply(parent, nodeMatrix(node))
    if (typeof node.mesh === 'number' && meshes[node.mesh]) {
      meshInstances++
      if (typeof node.skin === 'number') skinned = true
      const cost = meshCost(meshes[node.mesh])
      triangles += cost.tris
      vertices += cost.verts
      for (const prim of arr(meshes[node.mesh].primitives)) {
        const pos = accessors[num(((prim.attributes ?? {}) as Json).POSITION, -1)]
        if (!pos || !Array.isArray(pos.min) || !Array.isArray(pos.max)) continue
        const lo = (pos.min as unknown[]).map((v) => num(v))
        const hi = (pos.max as unknown[]).map((v) => num(v))
        for (let c = 0; c < 8; c++) {
          const p = transformPoint(world, [c & 1 ? hi[0] : lo[0], c & 2 ? hi[1] : lo[1], c & 4 ? hi[2] : lo[2]])
          for (let k = 0; k < 3; k++) {
            min[k] = Math.min(min[k], p[k])
            max[k] = Math.max(max[k], p[k])
          }
        }
      }
    }
    for (const child of Array.isArray(node.children) ? node.children : []) visit(num(child, -1), world, seen)
  }
  const scenes = arr(json.scenes)
  const sceneIndex = num(json.scene, 0)
  const roots = scenes[sceneIndex] && Array.isArray(scenes[sceneIndex].nodes) ? (scenes[sceneIndex].nodes as unknown[]).map((n) => num(n, -1)) : nodes.map((_, i) => i)
  const seen = new Set<number>()
  for (const r of roots) visit(r, IDENTITY, seen)
  const images = arr(json.images).map((img) => {
    const view = typeof img.bufferView === 'number' ? views[img.bufferView] : undefined
    return { mime: typeof img.mimeType === 'string' ? img.mimeType : 'external', bytes: view ? num(view.byteLength) : 0 }
  })
  const animations = arr(json.animations).map((a, i) => {
    let seconds = 0
    for (const s of arr(a.samplers)) {
      const input = accessors[num(s.input, -1)]
      if (input && Array.isArray(input.max)) seconds = Math.max(seconds, num((input.max as unknown[])[0]))
    }
    return { name: typeof a.name === 'string' && a.name ? a.name : `animation_${i}`, seconds: Math.round(seconds * 100) / 100 }
  })
  const hasBounds = Number.isFinite(min[0])
  const round = (v: number): number => Math.round(v * 1000) / 1000
  return {
    bytes: buf.length,
    meshes: meshes.length,
    meshInstances,
    triangles,
    vertices,
    materials: arr(json.materials).length,
    textures: arr(json.textures).length,
    images,
    skinned,
    animations,
    bounds: hasBounds ? { min: min.map(round), max: max.map(round), size: max.map((v, k) => round(v - min[k])) } : null,
    extensionsRequired: Array.isArray(json.extensionsRequired) ? (json.extensionsRequired as unknown[]).map(String) : []
  }
}
