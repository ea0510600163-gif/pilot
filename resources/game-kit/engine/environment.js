import * as THREE from 'three'
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js'

export async function setupEnvironment(engine, opts = {}) {
  const { scene } = engine
  const {
    hdri = null,
    manager,
    background = 'hdri',
    backgroundColor = '#9fc4e8',
    blurriness = 0,
    environmentIntensity = 0.75,
    sunDirection = [0.45, 0.8, 0.35],
    sunColor = '#fff3dd',
    sunIntensity = 2.2,
    fillIntensity = 0.35,
    fog = { color: '#c9dcef', near: 60, far: 220 },
    shadowArea = 40
  } = opts

  if (hdri) {
    const texture = await new HDRLoader(manager).loadAsync(hdri)
    texture.mapping = THREE.EquirectangularReflectionMapping
    scene.environment = texture
    scene.environmentIntensity = environmentIntensity
    if (background === 'hdri') {
      scene.background = texture
      scene.backgroundBlurriness = blurriness
    }
  }
  if (!scene.background) scene.background = new THREE.Color(backgroundColor)
  if (fog) scene.fog = new THREE.Fog(fog.color, fog.near, fog.far)

  const hemi = new THREE.HemisphereLight('#dbeaff', '#4a5a3a', fillIntensity)
  scene.add(hemi)

  const sun = new THREE.DirectionalLight(sunColor, sunIntensity)
  const dir = new THREE.Vector3(...sunDirection).normalize()
  sun.castShadow = true
  sun.shadow.bias = -0.0004
  sun.shadow.normalBias = 0.03
  sun.shadow.radius = 3
  const cam = sun.shadow.camera
  cam.left = -shadowArea
  cam.right = shadowArea
  cam.top = shadowArea
  cam.bottom = -shadowArea
  cam.near = 1
  cam.far = 200
  scene.add(sun, sun.target)

  const applyShadowSize = (q) => {
    sun.shadow.mapSize.set(q.shadowSize, q.shadowSize)
    sun.shadow.map?.dispose()
    sun.shadow.map = null
  }
  applyShadowSize({ shadowSize: engine.quality === 'low' ? 1024 : 2048 })
  engine.on('quality', applyShadowSize)

  let follow = null
  const origin = new THREE.Vector3()
  engine.add({
    order: 90,
    lateUpdate() {
      const center = follow ? follow.position : origin
      const texel = (shadowArea * 2) / sun.shadow.mapSize.x
      const snap = (v) => Math.round(v / texel) * texel
      sun.target.position.set(snap(center.x), snap(center.y), snap(center.z))
      sun.position.copy(sun.target.position).addScaledVector(dir, 80)
    }
  })

  return {
    sun,
    hemi,
    follow(object) {
      follow = object
    }
  }
}
