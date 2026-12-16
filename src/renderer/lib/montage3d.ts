import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { clone as skeletonClone } from 'three/addons/utils/SkeletonUtils.js'
import {
  MONTAGE_MODEL3D_TARGET_HEIGHT,
  model3dAssetKey,
  pickModel3dClip,
  type MontageModel3dSpec,
  type MontageScene,
  type MontageTheme
} from '@shared/montage'
import type { Model3dRenderer } from '@/lib/montageEngine'

interface TemplateRec {
  root: THREE.Object3D
  animations: THREE.AnimationClip[]
  size: THREE.Vector3
  center: THREE.Vector3
  minY: number
}

interface FigureParts {
  root: THREE.Group
  armL: THREE.Group
  armR: THREE.Group
  legL: THREE.Group
  legR: THREE.Group
  head: THREE.Group
  torso: THREE.Mesh
}

interface InstanceRec {
  sig: string
  wrapper: THREE.Group
  norm: number
  radius: number
  mixer: THREE.AnimationMixer | null
  actions: Map<string, THREE.AnimationAction>
  figure: FigureParts | null
}

let glRenderer: THREE.WebGLRenderer | null = null
let hostScene: THREE.Scene | null = null
let stageGroup: THREE.Group | null = null
let camera: THREE.PerspectiveCamera | null = null
let rimLight: THREE.DirectionalLight | null = null
let groundMesh: THREE.Mesh | null = null
let shadowMesh: THREE.Mesh | null = null
let sizeW = 0
let sizeH = 0

const templates = new Map<string, TemplateRec>()
const loads = new Map<string, Promise<TemplateRec>>()
const instances = new Map<string, InstanceRec>()
const loader = new GLTFLoader()

const isVec3 = (v: unknown): v is [number, number, number] =>
  Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n))

function scaleVecOf(spec: MontageModel3dSpec): [number, number, number] {
  if (isVec3(spec.scale)) return spec.scale
  const s = typeof spec.scale === 'number' && spec.scale > 0 ? spec.scale : 1
  return [s, s, s]
}

function colorOf(v: string | undefined, fallback: string): string {
  return typeof v === 'string' && v.trim() ? v : fallback
}

function ensureRenderer(W: number, H: number): boolean {
  if (glRenderer && hostScene && stageGroup && camera && rimLight && groundMesh && shadowMesh) {
    if (W !== sizeW || H !== sizeH) {
      glRenderer.setSize(W, H, false)
      camera.aspect = W / Math.max(1, H)
      camera.updateProjectionMatrix()
      sizeW = W
      sizeH = H
    }
    return true
  }
  try {
    const canvas = document.createElement('canvas')
    glRenderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true })
    glRenderer.setPixelRatio(1)
    glRenderer.setClearColor(0x000000, 0)
    glRenderer.toneMapping = THREE.ACESFilmicToneMapping
    hostScene = new THREE.Scene()
    stageGroup = new THREE.Group()
    hostScene.add(stageGroup)
    camera = new THREE.PerspectiveCamera(42, W / Math.max(1, H), 0.05, 300)
    const hemi = new THREE.HemisphereLight(0xffffff, 0x554433, 1.25)
    hostScene.add(hemi)
    const key = new THREE.DirectionalLight(0xfff4e0, 1.7)
    key.position.set(4, 6, 3)
    hostScene.add(key)
    rimLight = new THREE.DirectionalLight(0x88aaff, 0.9)
    rimLight.position.set(-5, 3, -4)
    hostScene.add(rimLight)
    groundMesh = new THREE.Mesh(
      new THREE.CircleGeometry(1, 48),
      new THREE.MeshStandardMaterial({ color: 0x6dbb78, roughness: 0.95, metalness: 0 })
    )
    groundMesh.rotation.x = -Math.PI / 2
    shadowMesh = new THREE.Mesh(
      new THREE.CircleGeometry(1, 40),
      new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.32, depthWrite: false })
    )
    shadowMesh.rotation.x = -Math.PI / 2
    glRenderer.setSize(W, H, false)
    sizeW = W
    sizeH = H
    return true
  } catch {
    glRenderer = null
    hostScene = null
    stageGroup = null
    camera = null
    rimLight = null
    groundMesh = null
    shadowMesh = null
    return false
  }
}

export function preloadModel3d(key: string, url: string): Promise<TemplateRec> {
  const done = templates.get(key)
  if (done) return Promise.resolve(done)
  const flying = loads.get(key)
  if (flying) return flying
  const promise = loader
    .loadAsync(url)
    .then((gltf) => {
      const box = new THREE.Box3().setFromObject(gltf.scene)
      const size = new THREE.Vector3()
      const center = new THREE.Vector3()
      box.getSize(size)
      box.getCenter(center)
      const rec: TemplateRec = { root: gltf.scene, animations: gltf.animations ?? [], size, center, minY: box.min.y }
      templates.set(key, rec)
      return rec
    })
    .finally(() => {
      loads.delete(key)
    })
  loads.set(key, promise)
  return promise
}

function cloneTemplateRoot(root: THREE.Object3D): THREE.Object3D {
  try {
    return skeletonClone(root)
  } catch {
    return root.clone(true)
  }
}

function capsulePart(radius: number, length: number, mat: THREE.Material, dropY: number): THREE.Mesh {
  const geo = new THREE.CapsuleGeometry(radius, length, 6, 16)
  geo.translate(0, dropY, 0)
  return new THREE.Mesh(geo, mat)
}

function buildCartoonFigure(spec: MontageModel3dSpec, theme: MontageTheme): FigureParts {
  const skin = new THREE.MeshStandardMaterial({ color: colorOf(spec.skin, '#f0c297'), roughness: 0.55 })
  const shirt = new THREE.MeshStandardMaterial({ color: colorOf(spec.shirt, theme.accent), roughness: 0.7 })
  const pants = new THREE.MeshStandardMaterial({ color: colorOf(spec.pants, '#2f3a4a'), roughness: 0.8 })
  const hairMat = new THREE.MeshStandardMaterial({ color: colorOf(spec.hair, '#33241a'), roughness: 0.85 })
  const shoe = new THREE.MeshStandardMaterial({ color: '#20242e', roughness: 0.6 })
  const dark = new THREE.MeshStandardMaterial({ color: '#16121a', roughness: 0.45 })
  const cheek = new THREE.MeshStandardMaterial({ color: '#f2a0a0', roughness: 0.8, transparent: true, opacity: 0.85 })

  const root = new THREE.Group()

  const makeLeg = (x: number): THREE.Group => {
    const g = new THREE.Group()
    g.position.set(x, 0.86, 0)
    g.add(capsulePart(0.095, 0.5, pants, -0.34))
    const shoeMesh = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.1, 0.3), shoe)
    shoeMesh.position.set(0, -0.76, 0.05)
    g.add(shoeMesh)
    return g
  }
  const legL = makeLeg(-0.14)
  const legR = makeLeg(0.14)
  root.add(legL, legR)

  const pelvis = new THREE.Mesh(new THREE.SphereGeometry(0.21, 24, 18), pants)
  pelvis.scale.set(1.15, 0.75, 0.85)
  pelvis.position.y = 0.92
  root.add(pelvis)

  const torso = capsulePart(0.25, 0.34, shirt, 0)
  torso.position.y = 1.18
  torso.scale.set(1, 1, 0.82)
  root.add(torso)

  const makeArm = (x: number): THREE.Group => {
    const g = new THREE.Group()
    g.position.set(x, 1.38, 0)
    g.add(capsulePart(0.085, 0.42, shirt, -0.27))
    const hand = new THREE.Mesh(new THREE.SphereGeometry(0.09, 18, 14), skin)
    hand.position.y = -0.56
    g.add(hand)
    return g
  }
  const armL = makeArm(-0.33)
  const armR = makeArm(0.33)
  root.add(armL, armR)

  const head = new THREE.Group()
  head.position.set(0, 1.62, 0)
  const skull = new THREE.Mesh(new THREE.SphereGeometry(0.27, 32, 24), skin)
  skull.scale.set(0.95, 1.05, 0.92)
  head.add(skull)
  const hairMesh = new THREE.Mesh(new THREE.SphereGeometry(0.285, 32, 24), hairMat)
  hairMesh.scale.set(0.98, 0.8, 0.95)
  hairMesh.position.set(0, 0.08, -0.05)
  head.add(hairMesh)
  for (const sx of [-1, 1] as const) {
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.035, 14, 10), dark)
    eye.position.set(sx * 0.095, 0.03, 0.235)
    head.add(eye)
    const brow = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.02, 0.02), hairMat)
    brow.position.set(sx * 0.095, 0.115, 0.245)
    brow.rotation.z = -sx * 0.15
    head.add(brow)
    const ear = new THREE.Mesh(new THREE.SphereGeometry(0.06, 14, 10), skin)
    ear.position.set(sx * 0.26, 0, 0)
    head.add(ear)
    const cheekMesh = new THREE.Mesh(new THREE.SphereGeometry(0.045, 14, 10), cheek)
    cheekMesh.position.set(sx * 0.155, -0.05, 0.19)
    cheekMesh.scale.set(1, 0.7, 0.4)
    head.add(cheekMesh)
  }
  const nose = new THREE.Mesh(new THREE.SphereGeometry(0.032, 12, 10), skin)
  nose.position.set(0, -0.02, 0.255)
  nose.scale.set(1, 0.85, 0.7)
  head.add(nose)
  const smile = new THREE.Mesh(new THREE.TorusGeometry(0.085, 0.016, 8, 24, Math.PI), dark)
  smile.position.set(0, -0.045, 0.232)
  smile.rotation.z = Math.PI
  smile.rotation.x = -0.18
  head.add(smile)
  root.add(head)

  return { root, armL, armR, legL, legR, head, torso }
}

function frameBox(root: THREE.Object3D): { size: THREE.Vector3; center: THREE.Vector3; minY: number } {
  const box = new THREE.Box3().setFromObject(root)
  const size = new THREE.Vector3()
  const center = new THREE.Vector3()
  box.getSize(size)
  box.getCenter(center)
  return { size, center, minY: box.min.y }
}

function instanceSignature(spec: MontageModel3dSpec, key: string | null, theme: MontageTheme): string {
  return JSON.stringify({
    k: key,
    f: spec.figure ?? null,
    skin: spec.skin ?? null,
    shirt: spec.shirt ?? null,
    pants: spec.pants ?? null,
    hair: spec.hair ?? null,
    accent: theme.accent
  })
}

function getInstance(scene: MontageScene, spec: MontageModel3dSpec, theme: MontageTheme): InstanceRec | null {
  const key = model3dAssetKey(spec)
  const id = scene.id || key || 'model3d-scene'
  const sig = instanceSignature(spec, key, theme)
  const prev = instances.get(id)
  if (prev && prev.sig === sig) return prev
  const wrapper = new THREE.Group()
  let inner: THREE.Object3D
  let box: { size: THREE.Vector3; center: THREE.Vector3; minY: number }
  let animations: THREE.AnimationClip[] = []
  let figure: FigureParts | null = null
  if (key) {
    const tpl = templates.get(key)
    if (!tpl) return null
    inner = cloneTemplateRoot(tpl.root)
    box = { size: tpl.size, center: tpl.center, minY: tpl.minY }
    animations = tpl.animations
  } else {
    figure = buildCartoonFigure(spec, theme)
    inner = figure.root
    box = frameBox(inner)
  }
  const fix = new THREE.Group()
  inner.position.set(-box.center.x, -box.minY, -box.center.z)
  fix.add(inner)
  wrapper.add(fix)
  const h = Math.max(0.001, box.size.y)
  const norm = MONTAGE_MODEL3D_TARGET_HEIGHT / h
  const radius = Math.max(0.35, (box.size.length() * norm) / 2)
  const mixer = animations.length ? new THREE.AnimationMixer(inner) : null
  const actions = new Map<string, THREE.AnimationAction>()
  if (mixer) {
    for (const clip of animations) actions.set(clip.name, mixer.clipAction(clip))
  }
  const rec: InstanceRec = { sig, wrapper, norm, radius, mixer, actions, figure }
  instances.set(id, rec)
  return rec
}

function poseFigure(parts: FigureParts, t: number, animation: string): void {
  parts.armL.rotation.set(0, 0, 0)
  parts.armR.rotation.set(0, 0, 0)
  parts.legL.rotation.set(0, 0, 0)
  parts.legR.rotation.set(0, 0, 0)
  parts.head.rotation.set(0, 0, 0)
  parts.head.position.y = 1.62
  parts.torso.rotation.set(0, 0, 0)
  parts.torso.scale.set(1, 1, 0.82)
  parts.root.position.set(0, 0, 0)
  const name = animation.trim().toLowerCase()
  if (name === 'walk') {
    const ph = t * Math.PI * 2 * 1.5
    const s = Math.sin(ph)
    parts.legL.rotation.x = s * 0.75
    parts.legR.rotation.x = -s * 0.75
    parts.armL.rotation.x = -s * 0.6
    parts.armR.rotation.x = s * 0.6
    parts.root.position.y = Math.abs(Math.cos(ph)) * 0.06
    parts.torso.rotation.x = 0.07
    parts.head.rotation.x = -0.04
  } else if (name === 'wave') {
    parts.armR.rotation.z = 2.5 + Math.sin(t * 7) * 0.35
    parts.armL.rotation.x = Math.sin(t * 1.6) * 0.08
    parts.head.rotation.z = Math.sin(t * 3.5) * 0.08
    parts.head.rotation.y = Math.sin(t * 0.9) * 0.12
    parts.torso.scale.y = 1 + Math.sin(t * 3.5) * 0.015
  } else if (name === 'jump') {
    const hop = Math.abs(Math.sin(t * 2.8))
    parts.root.position.y = hop * 0.5
    parts.armL.rotation.z = -(0.3 + hop * 1.7)
    parts.armR.rotation.z = 0.3 + hop * 1.7
    parts.legL.rotation.x = -hop * 0.5
    parts.legR.rotation.x = hop * 0.35
    parts.torso.rotation.x = -hop * 0.08
  } else {
    parts.armL.rotation.x = Math.sin(t * 1.6) * 0.08
    parts.armR.rotation.x = Math.sin(t * 1.6 + 0.4) * 0.08
    parts.head.rotation.y = Math.sin(t * 0.7) * 0.18
    parts.head.position.y = 1.62 + Math.sin(t * 1.6) * 0.012
    parts.torso.scale.y = 1 + Math.sin(t * 1.6) * 0.015
  }
}

export const renderModel3dFrame: Model3dRenderer = (ctx, req) => {
  const { scene, t, W, H, theme } = req
  const spec: MontageModel3dSpec = scene.model3d ?? {}
  if (!ensureRenderer(W, H) || !glRenderer || !hostScene || !stageGroup || !camera || !rimLight || !groundMesh || !shadowMesh) return false
  const key = model3dAssetKey(spec)
  if (key && !templates.has(key)) return false
  const inst = getInstance(scene, spec, theme)
  if (!inst) return false

  stageGroup.clear()
  const pos: [number, number, number] = isVec3(spec.position) ? spec.position : [0, 0, 0]
  const rot: [number, number, number] = isVec3(spec.rotation) ? spec.rotation : [0, 0, 0]
  const scale = scaleVecOf(spec)
  const maxScale = Math.max(scale[0], scale[1], scale[2])
  const bob = typeof spec.bob === 'number' && spec.bob > 0 ? spec.bob : 0
  const bobY = bob * (0.5 - 0.5 * Math.cos(t * 3.2))
  const spinY = typeof spec.spinY === 'number' && Number.isFinite(spec.spinY) ? spec.spinY : 0

  inst.wrapper.position.set(pos[0], pos[1] + bobY, pos[2])
  inst.wrapper.rotation.set(rot[0], rot[1] + spinY * t, rot[2])
  inst.wrapper.scale.set(inst.norm * scale[0], inst.norm * scale[1], inst.norm * scale[2])
  stageGroup.add(inst.wrapper)

  if (inst.mixer) {
    const wanted = pickModel3dClip([...inst.actions.keys()], spec.animation)
    for (const [name, action] of inst.actions) {
      if (name === wanted) action.play()
      else action.stop()
    }
    inst.mixer.setTime(Math.max(0, t))
  }
  if (inst.figure) poseFigure(inst.figure, t, typeof spec.animation === 'string' ? spec.animation : 'idle')

  const groundVisible = spec.ground !== false
  groundMesh.visible = groundVisible
  shadowMesh.visible = groundVisible
  if (groundVisible) {
    const gr = Math.min(60, inst.radius * maxScale * 1.5 + 0.6)
    groundMesh.position.set(pos[0], pos[1] + 0.002, pos[2])
    groundMesh.scale.set(gr, gr, gr)
    ;(groundMesh.material as THREE.MeshStandardMaterial).color.set(theme.ground)
    const sr = Math.min(30, inst.radius * maxScale * 0.85)
    const lift = Math.min(1, bobY / Math.max(0.001, bob) * 0.4 + (inst.figure ? Math.max(0, inst.figure.root.position.y) * 0.3 : 0))
    shadowMesh.position.set(pos[0], pos[1] + 0.012, pos[2])
    shadowMesh.scale.set(sr * (1 - lift * 0.25), sr * (1 - lift * 0.25), sr * (1 - lift * 0.25))
    ;(shadowMesh.material as THREE.MeshBasicMaterial).opacity = 0.32 - lift * 0.14
    stageGroup.add(groundMesh, shadowMesh)
  }

  const camSpec = spec.camera ?? {}
  rimLight.color.set(theme.accent)
  const centerY = pos[1] + bobY + MONTAGE_MODEL3D_TARGET_HEIGHT * scale[1] * 0.5
  const look = new THREE.Vector3(pos[0], centerY, pos[2])
  const aspect = W / Math.max(1, H)
  const vHalf = THREE.MathUtils.degToRad(21)
  const hHalf = Math.atan(Math.tan(vHalf) * aspect)
  const radius = inst.radius * maxScale
  const fitDist = (radius / Math.max(0.05, Math.min(Math.tan(vHalf), Math.tan(hHalf)))) * 1.12
  const dist = typeof camSpec.distance === 'number' && camSpec.distance > 0 ? camSpec.distance : fitDist
  const heightY = typeof camSpec.height === 'number' ? camSpec.height : centerY + radius * 0.35
  const azimuth = (typeof camSpec.azimuth === 'number' ? camSpec.azimuth : 0.6) + (typeof camSpec.orbit === 'number' ? camSpec.orbit : 0) * t
  const dy = heightY - centerY
  const horiz = Math.sqrt(Math.max(0.04, dist * dist - dy * dy))
  camera.position.set(look.x + Math.sin(azimuth) * horiz, heightY, look.z + Math.cos(azimuth) * horiz)
  camera.lookAt(look)
  glRenderer.render(hostScene, camera)
  ctx.drawImage(glRenderer.domElement, 0, 0, W, H)
  return true
}
