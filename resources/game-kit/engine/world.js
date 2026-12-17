import * as THREE from 'three'
import { seededRandom } from './core.js'

function makeNoise(seed) {
  const rand = seededRandom(seed)
  const perm = new Uint8Array(512)
  const p = Array.from({ length: 256 }, (_, i) => i)
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    ;[p[i], p[j]] = [p[j], p[i]]
  }
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255]
  const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10)
  const grad = (h, x, y) => ((h & 1 ? -x : x) + (h & 2 ? -y : y))
  const noise2 = (x, y) => {
    const xi = Math.floor(x) & 255
    const yi = Math.floor(y) & 255
    const xf = x - Math.floor(x)
    const yf = y - Math.floor(y)
    const u = fade(xf)
    const v = fade(yf)
    const aa = perm[perm[xi] + yi]
    const ab = perm[perm[xi] + yi + 1]
    const ba = perm[perm[xi + 1] + yi]
    const bb = perm[perm[xi + 1] + yi + 1]
    const x1 = THREE.MathUtils.lerp(grad(aa, xf, yf), grad(ba, xf - 1, yf), u)
    const x2 = THREE.MathUtils.lerp(grad(ab, xf, yf - 1), grad(bb, xf - 1, yf - 1), u)
    return THREE.MathUtils.lerp(x1, x2, v)
  }
  return (x, y, octaves = 4) => {
    let amp = 1
    let freq = 1
    let sum = 0
    let norm = 0
    for (let o = 0; o < octaves; o++) {
      sum += amp * noise2(x * freq, y * freq)
      norm += amp
      amp *= 0.5
      freq *= 2
    }
    return sum / norm
  }
}

export function createTerrain(engine, physics, opts = {}) {
  const {
    size = 160,
    segments = 128,
    height = 7,
    scale = 0.018,
    seed = 7,
    flatRadius = 10,
    colors = { low: '#3d6a28', high: '#5b8c35', slope: '#7a6343', peak: '#8f8a80' },
    material
  } = opts
  const noise = makeNoise(seed)
  const half = size / 2
  const heightAt = (x, z) => {
    const d = Math.hypot(x, z)
    const flat = THREE.MathUtils.smoothstep(d, flatRadius, flatRadius * 2.2)
    const rim = THREE.MathUtils.smoothstep(Math.max(Math.abs(x), Math.abs(z)), half * 0.72, half)
    return (noise(x * scale, z * scale) * height + rim * height * 1.6) * flat
  }
  const geo = new THREE.PlaneGeometry(size, size, segments, segments)
  geo.rotateX(-Math.PI / 2)
  const pos = geo.attributes.position
  for (let i = 0; i < pos.count; i++) pos.setY(i, heightAt(pos.getX(i), pos.getZ(i)))
  geo.computeVertexNormals()
  if (!material) {
    const col = new Float32Array(pos.count * 3)
    const c = new THREE.Color()
    const low = new THREE.Color(colors.low)
    const high = new THREE.Color(colors.high)
    const slope = new THREE.Color(colors.slope)
    const peak = new THREE.Color(colors.peak)
    const nrm = geo.attributes.normal
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i)
      c.copy(low).lerp(high, THREE.MathUtils.clamp((y + height) / (height * 2), 0, 1))
      c.lerp(slope, THREE.MathUtils.smoothstep(1 - nrm.getY(i), 0.12, 0.35))
      c.lerp(peak, THREE.MathUtils.smoothstep(y, height * 1.2, height * 2))
      c.multiplyScalar(0.94 + noise(pos.getX(i) * 0.4, pos.getZ(i) * 0.4, 2) * 0.12)
      col.set([c.r, c.g, c.b], i * 3)
    }
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3))
  }
  const mesh = new THREE.Mesh(geo, material ?? new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 }))
  mesh.receiveShadow = true
  mesh.name = 'terrain'
  engine.scene.add(mesh)
  physics?.addStaticMesh(mesh)
  return { mesh, heightAt, size }
}

export function scatter(engine, source, opts) {
  const { count, area, heightAt, seed = 1, minDistance = 2, avoid = [], scale = [0.8, 1.3], sink = 0.05, maxSlope = 0.5, collider } = opts
  const rand = seededRandom(seed)
  const placed = []
  let tries = 0
  while (placed.length < count && tries < count * 40) {
    tries++
    const x = (rand() - 0.5) * area
    const z = (rand() - 0.5) * area
    if (avoid.some((a) => Math.hypot(x - a.x, z - a.z) < a.r)) continue
    if (placed.some((p) => Math.hypot(x - p.x, z - p.z) < minDistance)) continue
    if (heightAt && Math.abs(heightAt(x + 0.5, z) - heightAt(x - 0.5, z)) > maxSlope) continue
    placed.push({ x, z, y: heightAt ? heightAt(x, z) - sink : 0, s: THREE.MathUtils.lerp(scale[0], scale[1], rand()), r: rand() * Math.PI * 2 })
  }
  source.updateMatrixWorld(true)
  const meshes = []
  source.traverse((o) => {
    if (o.isMesh && o.visible) meshes.push(o)
  })
  const rootInv = new THREE.Matrix4().copy(source.matrixWorld).invert()
  const inst = new THREE.Matrix4()
  const local = new THREE.Matrix4()
  const group = new THREE.Group()
  for (const m of meshes) {
    const im = new THREE.InstancedMesh(m.geometry, m.material, placed.length)
    im.castShadow = true
    im.receiveShadow = true
    local.multiplyMatrices(rootInv, m.matrixWorld)
    placed.forEach((p, i) => {
      inst.compose(new THREE.Vector3(p.x, p.y, p.z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), p.r), new THREE.Vector3(p.s, p.s, p.s))
      im.setMatrixAt(i, inst.clone().multiply(local))
    })
    im.computeBoundingSphere()
    group.add(im)
  }
  engine.scene.add(group)
  if (collider) for (const p of placed) collider(p)
  return { group, placed }
}
