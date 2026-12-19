import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js'

export function createAssets(engine, { onProgress, onError } = {}) {
  const manager = new THREE.LoadingManager()
  manager.onProgress = (_url, loaded, total) => onProgress?.(total ? loaded / total : 1)
  const gltfLoader = new GLTFLoader(manager)
  const textureLoader = new THREE.TextureLoader(manager)
  const models = new Map()
  const anisotropy = engine.renderer.capabilities.getMaxAnisotropy()

  function loadModel(url) {
    if (!models.has(url)) {
      models.set(
        url,
        gltfLoader.loadAsync(url).catch((err) => {
          models.delete(url)
          const message = `failed to load ${url}: ${err?.message ?? err}`
          engine.diag.errors.push(message)
          onError?.(url, message)
          throw new Error(message)
        })
      )
    }
    return models.get(url)
  }

  async function instance(url, { height, width, only, castShadow = true, receiveShadow = true, ground = true } = {}) {
    const gltf = await loadModel(url)
    const root = cloneSkinned(gltf.scene)
    if (only) showOnly(root, only)
    root.traverse((o) => {
      if (o.isMesh) {
        o.castShadow = castShadow
        o.receiveShadow = receiveShadow
        for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
          for (const key of ['map', 'emissiveMap']) if (m[key]) m[key].anisotropy = anisotropy
        }
      }
    })
    const pivot = new THREE.Group()
    pivot.name = url.split('/').pop()
    pivot.add(root)
    root.updateMatrixWorld(true)
    const box = visibleBounds(root)
    const size = box.getSize(new THREE.Vector3())
    let scale = 1
    if (height && size.y > 0) scale = height / size.y
    else if (width && Math.max(size.x, size.z) > 0) scale = width / Math.max(size.x, size.z)
    root.scale.multiplyScalar(scale)
    if (ground) {
      const center = box.getCenter(new THREE.Vector3())
      root.position.set(-center.x * scale, -box.min.y * scale, -center.z * scale)
    }
    return { root: pivot, model: root, clips: gltf.animations, size: size.multiplyScalar(scale) }
  }

  async function texture(url, { color = true, repeat = 1 } = {}) {
    const t = await textureLoader.loadAsync(url).catch((error) => {
      throw new Error(`Failed to load texture ${url}`, { cause: error })
    })
    t.colorSpace = color ? THREE.SRGBColorSpace : THREE.NoColorSpace
    t.wrapS = t.wrapT = THREE.RepeatWrapping
    t.repeat.set(repeat, repeat)
    t.anisotropy = anisotropy
    return t
  }

  async function pbrMaterial(folder, slug, { repeat = 1, ...params } = {}) {
    const base = `${folder.replace(/\/$/, '')}/${slug}`
    const [map, normalMap, arm] = await Promise.all([
      texture(`${base}_color.jpg`, { repeat }),
      texture(`${base}_normal.jpg`, { color: false, repeat }),
      texture(`${base}_arm.jpg`, { color: false, repeat })
    ])
    return new THREE.MeshStandardMaterial({
      map,
      normalMap,
      aoMap: arm,
      roughnessMap: arm,
      metalnessMap: arm,
      ...params
    })
  }

  return { manager, loadModel, instance, texture, pbrMaterial }
}

export function visibleBounds(root) {
  const box = new THREE.Box3()
  root.updateMatrixWorld(true)
  root.traverse((o) => {
    if (!o.isMesh || !o.visible) return
    let hidden = false
    o.traverseAncestors((a) => {
      if (!a.visible) hidden = true
    })
    if (hidden) return
    o.geometry.computeBoundingBox()
    box.union(o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld))
  })
  return box
}

export function showOnly(root, names) {
  const keep = names.map((n) => n.toLowerCase())
  root.traverse((o) => {
    if (o.isMesh && !o.isSkinnedMesh) o.visible = keep.includes(o.name.toLowerCase()) || (!o.parent.isBone && keep.includes(o.parent.name.toLowerCase()))
  })
}
