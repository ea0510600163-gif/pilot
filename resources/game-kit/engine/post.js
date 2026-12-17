import * as THREE from 'three'
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js'
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js'
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js'
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js'
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js'
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js'
import { QUALITY } from './core.js'

export function setupPost(engine, opts = {}) {
  const { bloomStrength = 0.35, bloomRadius = 0.5, bloomThreshold = 0.85, aoRadius = 0.6 } = opts
  const { renderer, scene, camera } = engine
  const composer = new EffectComposer(renderer)
  const renderPass = new RenderPass(scene, camera)
  const size = new THREE.Vector2()
  renderer.getSize(size)
  const ao = new GTAOPass(scene, camera, size.x, size.y)
  ao.updateGtaoMaterial({ radius: aoRadius, distanceFallOff: 1, thickness: 1 })
  ao.blendIntensity = 0.85
  const bloom = new UnrealBloomPass(new THREE.Vector2(size.x, size.y), bloomStrength, bloomRadius, bloomThreshold)
  const output = new OutputPass()
  const smaa = new SMAAPass()
  composer.addPass(renderPass)
  composer.addPass(ao)
  composer.addPass(bloom)
  composer.addPass(output)
  composer.addPass(smaa)

  const apply = (q) => {
    ao.enabled = q.ao
    bloom.enabled = q.bloom
    smaa.enabled = q.smaa
  }
  apply(QUALITY[engine.quality])
  engine.on('quality', apply)
  engine.on('resize', ({ width, height, pixelRatio }) => {
    composer.setPixelRatio(pixelRatio)
    composer.setSize(width, height)
  })
  engine.render = () => composer.render()
  return { composer, ao, bloom, smaa }
}
