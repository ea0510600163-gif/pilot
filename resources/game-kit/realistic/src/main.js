import * as THREE from 'three'
import { createEngine } from '../engine/core.js'
import { setupEnvironment } from '../engine/environment.js'
import { setupPost } from '../engine/post.js'
import { createAssets } from '../engine/assets.js'
import { createPhysics } from '../engine/physics.js'
import { createInput } from '../engine/input.js'
import { createAudio } from '../engine/audio.js'
import { createUI } from '../engine/ui.js'
import { createTerrain } from '../engine/world.js'

const CONFIG = {
  timeLimit: 90,
  checkpoints: [[0, -8], [5, -17], [-3, -29]],
  outcrops: [
    { x: -4.8, z: -7, width: 3.2, rotation: 0.5 },
    { x: 10, z: -17, width: 6, rotation: 2.3 },
    { x: -14, z: -29, width: 8, rotation: 4.2 }
  ],
  assets: {
    sky: './assets/hdri/kloofendal_48d_partly_cloudy_puresky_2k.hdr',
    ground: './assets/textures/forest_ground_04',
    crate: './assets/models/polyhaven/wooden_crate_01.glb',
    boulder: './assets/models/polyhaven/boulder_01.glb'
  }
}
const STRINGS = {
  title: { ar: 'مسار الوادي', en: 'Valley Trail' },
  intro: { ar: 'اقترب من الصناديق الثلاثة قبل انتهاء الوقت. تحرّك بـ WASD أو الأسهم، واسحب لتغيير اتجاه النظر.', en: 'Reach all three crates before time runs out. Move with WASD or arrow keys, and drag to look.' },
  objective: { ar: 'اقترب من الصناديق الثلاثة', en: 'Reach the three crates' },
  play: { ar: 'ابدأ', en: 'Play' },
  paused: { ar: 'إيقاف مؤقت', en: 'Paused' },
  resume: { ar: 'متابعة', en: 'Resume' },
  retry: { ar: 'إعادة المحاولة', en: 'Retry' },
  won: { ar: 'اكتمل المسار', en: 'Trail complete' },
  lost: { ar: 'انتهى الوقت', en: 'Time expired' },
  sound: { ar: 'الصوت', en: 'Sound' }
}
const ui = createUI({ strings: STRINGS })
const canvas = document.getElementById('game')
const touch = document.querySelector('[data-ui=touch]')
const pauseButton = document.querySelector('[data-ui=pause]')
touch.querySelector('.touch-buttons').hidden = true
document.querySelector('[data-meter=health]').hidden = true
const audio = createAudio()

async function boot() {
  const engine = createEngine({ canvas, fov: 64 })
  try {
    await setup(engine)
  } catch (error) {
    engine.diag.state = 'error'
    engine.diag.errors.push(String(error?.message ?? error))
    throw error
  }
}

async function setup(engine) {
  const { scene, camera, diag } = engine
  const assets = createAssets(engine, { onProgress: ui.progress })
  const physics = await createPhysics(engine)
  const input = createInput(engine, { canvas, touchRoot: touch })
  const groundSlug = CONFIG.assets.ground.split('/').at(-1)
  const [environment, material, crate, boulder] = await Promise.all([
    setupEnvironment(engine, { hdri: CONFIG.assets.sky, manager: assets.manager, sunIntensity: 1.8, shadowArea: 26, fog: { color: '#aabac6', near: 42, far: 103 } }),
    assets.pbrMaterial(CONFIG.assets.ground, groundSlug, { repeat: 40, roughness: 0.95, metalness: 0 }),
    assets.instance(CONFIG.assets.crate, { width: 1.2 }),
    assets.instance(CONFIG.assets.boulder, { width: 1 })
  ])
  setupPost(engine, { bloomStrength: 0.2, aoRadius: 0.5 })
  const terrain = createTerrain(engine, physics, { size: 108, segments: 128, height: 8, flatRadius: 6, material })
  const spawn = new THREE.Vector3(0, terrain.heightAt(0, 0), 0)
  const body = physics.createCharacter({ position: spawn })
  environment.follow(camera)
  for (const { x, z, width, rotation } of CONFIG.outcrops) {
    const root = boulder.root.clone()
    root.position.set(x, terrain.heightAt(x, z) - width * 0.12, z)
    root.scale.setScalar(width)
    root.rotation.y = rotation
    scene.add(root)
    const half = boulder.size.clone().multiplyScalar(width / 2)
    physics.addBox(root.position.clone().add(new THREE.Vector3(0, half.y, 0)), half, rotation)
  }
  const marks = CONFIG.checkpoints.map(([x, z]) => {
    const root = crate.root.clone()
    root.position.set(x, terrain.heightAt(x, z), z)
    const height = crate.size.y
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.12, 16, 12), new THREE.MeshStandardMaterial({ color: '#ffc865', emissive: '#ffc865', emissiveIntensity: 2 }))
    lamp.position.y = height + 0.24
    root.add(lamp)
    scene.add(root)
    physics.addBox(root.position.clone().add(new THREE.Vector3(0, height / 2, 0)), crate.size.clone().multiplyScalar(0.5))
    return { root, lamp }
  })
  const rotation = new THREE.Euler(0, 0, 0, 'YXZ')
  const movement = new THREE.Vector3()
  const before = spawn.clone()
  const game = { collected: 0, timeLeft: CONFIG.timeLimit }
  diag.game = game
  let velocity = 0

  function menu(state, title, actions, body) {
    diag.state = state
    engine.paused = true
    ui.menu({ title: ui.t(title), body, actions })
  }

  function play() {
    diag.state = 'playing'
    engine.paused = false
    ui.play()
    canvas.focus()
  }

  function start() {
    body.teleport(spawn)
    before.copy(spawn)
    rotation.set(0, 0, 0)
    velocity = 0
    game.collected = 0
    game.timeLeft = CONFIG.timeLimit
    for (const { lamp } of marks) lamp.visible = true
    play()
  }

  function togglePause() {
    if (diag.state === 'paused') return play()
    if (diag.state !== 'playing') return
    showPause()
  }

  function showPause() {
    const actions = [
      { label: ui.t('resume'), primary: true, onClick: play },
      { label: ui.t('retry'), onClick: start },
      { label: `${ui.t('sound')}: ${audio.muted ? '✕' : '✓'}`, onClick: () => { audio.setMuted(!audio.muted); showPause() } }
    ]
    menu('paused', 'paused', actions)
  }

  function finish(state) {
    audio.play(state === 'won' ? 'win' : 'lose')
    menu(state, state, [{ label: ui.t('retry'), primary: true, onClick: start }], `${game.collected}/${marks.length}`)
  }

  pauseButton.addEventListener('click', togglePause)
  engine.add({
    always: true,
    order: -1,
    fixedUpdate(dt) {
      before.copy(body.feet())
    }
  })
  engine.add({
    always: true,
    order: 1,
    fixedUpdate(dt) {
      velocity = body.grounded ? -2 : Math.max(-30, velocity - 24 * dt)
      const speed = input.down.sprint ? 7 : 4.3
      movement.set(input.move.x * speed * dt, 0, -input.move.y * speed * dt).applyAxisAngle(camera.up, rotation.y)
      movement.y = velocity * dt
      body.move(movement)
    },
    update(dt) {
      if (input.pressed.pause) return togglePause()
      if (engine.paused) return
      rotation.y -= input.look.x
      rotation.x = THREE.MathUtils.clamp(rotation.x - input.look.y, -1.1, 1.1)
      const feet = body.feet()
      if (feet.y < -12) {
        body.teleport(spawn)
        before.copy(spawn)
        velocity = 0
      }
      for (const { root, lamp } of marks) {
        if (!lamp.visible || root.position.distanceTo(feet) > 2.2) continue
        lamp.visible = false
        game.collected++
        audio.play('pickup')
      }
      game.timeLeft = Math.max(0, game.timeLeft - dt)
      ui.set('coins', `${game.collected}/${marks.length}`)
      ui.set('time', Math.ceil(game.timeLeft))
      if (game.collected === marks.length) finish('won')
      else if (!game.timeLeft) finish('lost')
    },
    lateUpdate() {
      camera.position.lerpVectors(before, body.feet(), engine.alpha)
      camera.position.y += 1.64
      camera.rotation.copy(rotation)
      const { x, y, z } = body.feet()
      diag.player = { x, y, z, grounded: body.grounded }
    }
  })
  ui.set('objective', ui.t('objective'))
  ui.loaded()
  menu('menu', 'title', [{ label: ui.t('play'), primary: true, onClick: start }], ui.t('intro'))
  engine.start()
}

boot().catch((error) => ui.error(String(error?.message ?? error), () => location.reload()))
