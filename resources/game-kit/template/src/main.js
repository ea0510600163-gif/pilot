import * as THREE from 'three'
import { createEngine, seededRandom } from '../engine/core.js'
import { setupEnvironment } from '../engine/environment.js'
import { setupPost } from '../engine/post.js'
import { createAssets } from '../engine/assets.js'
import { createPhysics } from '../engine/physics.js'
import { createInput } from '../engine/input.js'
import { createFollowCamera } from '../engine/camera.js'
import { createAnimator } from '../engine/animator.js'
import { createAudio } from '../engine/audio.js'
import { createUI } from '../engine/ui.js'
import { createTerrain, scatter } from '../engine/world.js'
import { createPlayer } from '../engine/character.js'

const CONFIG = {
  seed: 42,
  coins: 12,
  enemies: 5,
  timeLimit: 180,
  maxHealth: 100,
  enemyDamage: 20,
  assets: {
    hdri: './assets/hdri/kloofendal_48d_partly_cloudy_puresky_2k.hdr',
    hero: './assets/models/kaykit/adventures/knight.glb',
    heroParts: ['1H_Sword', 'Round_Shield', 'Knight_Helmet', 'Knight_Cape'],
    enemy: './assets/models/kaykit/skeletons/skeleton_minion.glb',
    coin: './assets/models/kaykit/dungeon-remastered/coin.glb',
    trees: ['./assets/models/kaykit/medieval-hexagon-pack/tree_single_a.glb', './assets/models/kaykit/medieval-hexagon-pack/tree_single_b.glb'],
    rocks: ['./assets/models/kaykit/medieval-hexagon-pack/rock_single_a.glb', './assets/models/kaykit/medieval-hexagon-pack/rock_single_c.glb']
  }
}

const STRINGS = {
  title: { ar: 'كنز الوادي', en: 'Valley of Coins' },
  intro: { ar: 'اجمع كل العملات قبل أن تمسك بك الهياكل.\nالحركة: WASD • جري: Shift • قفز: Space • ضربة: نقرة أو J', en: 'Collect every coin before the skeletons catch you.\nMove: WASD • Sprint: Shift • Jump: Space • Attack: click or J' },
  play: { ar: 'ابدأ', en: 'Play' },
  resume: { ar: 'متابعة', en: 'Resume' },
  restart: { ar: 'إعادة', en: 'Restart' },
  paused: { ar: 'إيقاف مؤقت', en: 'Paused' },
  sound: { ar: 'الصوت', en: 'Sound' },
  win: { ar: 'جمعت الكنز!', en: 'Treasure collected!' },
  lose: { ar: 'انتهت المحاولة', en: 'Run over' },
  objective: { ar: 'اجمع العملات الذهبية', en: 'Collect the gold coins' },
  retry: { ar: 'إعادة المحاولة', en: 'Retry' },
  coin: { ar: 'عملة!', en: 'Coin!' },
  enemyDown: { ar: 'سقط هيكل', en: 'Skeleton down' }
}

const lang = document.documentElement.lang === 'ar' ? 'ar' : 'en'
const canvas = document.getElementById('game')
const ui = createUI({ lang, strings: STRINGS })
const engine = createEngine({ canvas })
const audio = createAudio()
const rand = seededRandom(CONFIG.seed)
const assets = createAssets(engine, { onProgress: (p) => ui.progress(p) })

const game = { state: 'loading', coins: 0, health: CONFIG.maxHealth, timeLeft: CONFIG.timeLimit, hurtCooldown: 0 }
engine.diag.game = game

async function boot() {
  const physics = await createPhysics(engine)
  createInput(engine, { canvas, touchRoot: document.querySelector('[data-ui=touch]') })
  const env = await setupEnvironment(engine, { hdri: CONFIG.assets.hdri, manager: assets.manager, fog: { color: '#c6d8e8', near: 70, far: 240 } })
  setupPost(engine)
  const terrain = createTerrain(engine, physics, { seed: CONFIG.seed })

  const [hero, coinModel, ...props] = await Promise.all([
    assets.instance(CONFIG.assets.hero, { height: 1.8, only: CONFIG.assets.heroParts }),
    assets.instance(CONFIG.assets.coin, { width: 0.9 }),
    ...CONFIG.assets.trees.map((u) => assets.instance(u, { height: 5.5 })),
    ...CONFIG.assets.rocks.map((u) => assets.instance(u, { width: 1.8 }))
  ])
  const enemyModels = await Promise.all(Array.from({ length: CONFIG.enemies }, () => assets.instance(CONFIG.assets.enemy, { height: 1.7 })))

  const spawn = new THREE.Vector3(0, terrain.heightAt(0, 0), 0)
  const camera = createFollowCamera(engine, { physics, distance: 7 })
  const player = createPlayer(engine, { physics, model: hero, clips: hero.clips, camera, audio, spawn })
  camera.target = player.root
  env.follow(player.root)

  const avoid = [{ x: 0, z: 0, r: 9 }]
  const trees = props.slice(0, CONFIG.assets.trees.length)
  const rocks = props.slice(CONFIG.assets.trees.length)
  trees.forEach((t, i) => scatter(engine, t.root, { count: 26, area: 120, heightAt: terrain.heightAt, seed: CONFIG.seed + i, minDistance: 5, avoid, scale: [0.8, 1.25], collider: (p) => physics.addCylinder(new THREE.Vector3(p.x, p.y, p.z), 0.45 * p.s, 2.5 * p.s) }))
  rocks.forEach((r, i) => scatter(engine, r.root, { count: 18, area: 120, heightAt: terrain.heightAt, seed: CONFIG.seed + 10 + i, minDistance: 4, avoid, scale: [0.7, 1.6], sink: 0.2, collider: (p) => physics.addCylinder(new THREE.Vector3(p.x, p.y, p.z), 0.8 * p.s, 0.6 * p.s) }))

  const coinMat = new THREE.MeshStandardMaterial({ color: '#f2b33d', metalness: 1, roughness: 0.25, emissive: '#7a4a00', emissiveIntensity: 0.6 })
  coinModel.root.traverse((o) => {
    if (o.isMesh) o.material = coinMat
  })
  const coins = []
  for (let i = 0; i < CONFIG.coins; i++) {
    const a = rand() * Math.PI * 2
    const d = 14 + rand() * 44
    const x = Math.cos(a) * d
    const z = Math.sin(a) * d
    const c = coinModel.root.clone()
    c.position.set(x, terrain.heightAt(x, z) + 1, z)
    c.userData.baseY = c.position.y
    c.userData.phase = rand() * Math.PI * 2
    engine.scene.add(c)
    coins.push(c)
  }

  const enemies = enemyModels.map((m, i) => {
    const a = (i / CONFIG.enemies) * Math.PI * 2 + 0.6
    const home = new THREE.Vector3(Math.cos(a) * 34, 0, Math.sin(a) * 34)
    home.y = terrain.heightAt(home.x, home.z)
    const body = physics.createCharacter({ position: home, radius: 0.35, height: 1.7 })
    const anim = createAnimator(engine, m.model, m.clips)
    engine.scene.add(m.root)
    anim.loop('idle')
    return { root: m.root, body, anim, home, hp: 2, alive: true, cooldown: 0, wander: new THREE.Vector3().copy(home), wanderTimer: 0, prev: body.feet().clone(), curr: body.feet().clone(), facing: 0, vy: 0 }
  })

  engine.on('player:attack', ({ position, facing }) => {
    const fwd = new THREE.Vector3(Math.sin(facing), 0, Math.cos(facing))
    for (const e of enemies) {
      if (!e.alive) continue
      const to = new THREE.Vector3().subVectors(e.root.position, position)
      to.y = 0
      const dist = to.length()
      if (dist > 2.3 || to.normalize().dot(fwd) < 0.25) continue
      e.hp--
      audio.play('hit')
      camera.shake = 0.15
      if (e.hp <= 0) {
        e.alive = false
        e.anim.once('death', { hold: true })
        ui.toast(ui.t('enemyDown'))
      } else e.anim.once('hit', { timeScale: 1.3 })
    }
  })

  const tmp = new THREE.Vector3()
  const step = new THREE.Vector3()
  engine.add({
    always: true,
    update() {
      if (engine.input.pressed.pause && (game.state === 'playing' || game.state === 'paused')) togglePause()
    }
  })
  engine.add({
    fixedUpdate(dt) {
      if (game.state !== 'playing') return
      for (const e of enemies) {
        e.prev.copy(e.curr)
        e.vy = e.body.grounded ? -2 : Math.max(-40, e.vy - 24 * dt)
        let speed = 0
        if (e.alive && player.alive) {
          tmp.subVectors(player.position, e.curr)
          tmp.y = 0
          const dist = tmp.length()
          if (dist < 16) {
            speed = dist > 1.3 ? 3.4 : 0
            e.cooldown -= dt
            if (dist <= 1.5 && e.cooldown <= 0) {
              e.cooldown = 1.2
              e.anim.once('attack', { timeScale: 1.2 })
              hurtPlayer()
            }
          } else {
            e.wanderTimer -= dt
            if (e.wanderTimer <= 0) {
              e.wanderTimer = 3 + rand() * 4
              e.wander.set(e.home.x + (rand() - 0.5) * 16, 0, e.home.z + (rand() - 0.5) * 16)
            }
            tmp.subVectors(e.wander, e.curr)
            tmp.y = 0
            speed = tmp.length() > 1 ? 1.4 : 0
          }
          if (speed > 0) {
            tmp.normalize()
            e.facing = Math.atan2(tmp.x, tmp.z)
          }
        }
        e.speed = speed
        e.body.move(step.set(Math.sin(e.facing) * speed * dt, e.vy * dt, Math.cos(e.facing) * speed * dt))
        e.curr.copy(e.body.feet())
      }
    },
    update(dt) {
      if (game.state !== 'playing') return
      game.timeLeft = Math.max(0, game.timeLeft - dt)
      game.hurtCooldown = Math.max(0, game.hurtCooldown - dt)
      const t = engine.time
      for (const c of coins) {
        if (!c.visible) continue
        c.rotation.y += dt * 2.4
        c.position.y = c.userData.baseY + Math.sin(t * 2.2 + c.userData.phase) * 0.18
        if (c.position.distanceTo(tmp.copy(player.position).setY(player.position.y + 0.9)) < 1.4) {
          c.visible = false
          game.coins++
          audio.play('pickup')
          ui.toast(`${ui.t('coin')} ${game.coins}/${CONFIG.coins}`, 900)
          if (game.coins >= CONFIG.coins) end(true)
        }
      }
      if (game.timeLeft <= 0) end(false)
      refreshHud()
    },
    lateUpdate(dt) {
      for (const e of enemies) {
        e.root.position.lerpVectors(e.prev, e.curr, engine.alpha)
        e.root.quaternion.slerp(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), e.facing), 1 - Math.exp(-10 * dt))
        if (!e.alive) continue
        if (e.speed > 2) e.anim.loop('run')
        else if (e.speed > 0.2) e.anim.loop('walk')
        else e.anim.loop('idle')
      }
      engine.diag.player = { x: +player.position.x.toFixed(2), y: +player.position.y.toFixed(2), z: +player.position.z.toFixed(2), grounded: player.body.grounded, speed: +player.speed.toFixed(2) }
      engine.diag.enemiesAlive = enemies.filter((e) => e.alive).length
      const dist = (o) => +Math.hypot(o.position.x - player.position.x, o.position.z - player.position.z).toFixed(2)
      engine.diag.nearestCoin = Math.min(...coins.filter((c) => c.visible).map(dist), Infinity)
      engine.diag.nearestEnemy = Math.min(...enemies.filter((e) => e.alive).map((e) => dist(e.root)), Infinity)
    }
  })

  function hurtPlayer() {
    if (game.hurtCooldown > 0 || !player.alive) return
    game.hurtCooldown = 0.6
    game.health = Math.max(0, game.health - CONFIG.enemyDamage)
    player.hurt()
    if (game.health <= 0) {
      player.die()
      end(false)
    }
  }

  function refreshHud() {
    ui.set('coins', `${game.coins}/${CONFIG.coins}`)
    const s = Math.ceil(game.timeLeft)
    ui.set('time', `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`)
    ui.meter('health', game.health / CONFIG.maxHealth)
    ui.set('objective', ui.t('objective'))
  }

  function setState(s) {
    game.state = s
    engine.diag.state = s
  }

  function start() {
    audio.play('click')
    reset()
    setState('playing')
    engine.paused = false
    ui.play()
    canvas.focus()
  }

  function reset() {
    game.coins = 0
    game.health = CONFIG.maxHealth
    game.timeLeft = CONFIG.timeLimit
    for (const c of coins) c.visible = true
    for (const e of enemies) {
      e.alive = true
      e.hp = 2
      e.cooldown = 0
      e.anim.unlock()
      e.body.teleport(e.home)
      e.curr.copy(e.body.feet())
      e.prev.copy(e.curr)
      e.anim.loop('idle')
    }
    player.revive(spawn)
    refreshHud()
  }

  function togglePause() {
    if (game.state === 'playing') {
      setState('paused')
      engine.paused = true
      ui.menu({
        title: ui.t('paused'),
        actions: [
          { label: ui.t('resume'), primary: true, onClick: togglePause },
          { label: ui.t('restart'), onClick: start },
          { label: `${ui.t('sound')}: ${audio.muted ? '✕' : '✓'}`, onClick: () => { audio.setMuted(!audio.muted); setState('playing'); togglePause() } }
        ]
      })
    } else if (game.state === 'paused') {
      setState('playing')
      engine.paused = false
      ui.play()
      canvas.focus()
    }
  }
  document.querySelector('[data-ui=pause]').addEventListener('click', togglePause)

  function end(won) {
    if (game.state !== 'playing') return
    setState(won ? 'won' : 'lost')
    audio.play(won ? 'win' : 'lose')
    if (won) player.anim.once('cheer', { hold: true })
    player.controllable = false
    setTimeout(() => {
      player.controllable = true
      ui.menu({ title: ui.t(won ? 'win' : 'lose'), body: `${game.coins}/${CONFIG.coins}`, actions: [{ label: ui.t('retry'), primary: true, onClick: start }] })
    }, 1400)
  }

  ui.loaded()
  setState('menu')
  ui.menu({ title: ui.t('title'), body: ui.t('intro'), actions: [{ label: ui.t('play'), primary: true, onClick: start }] })
  engine.start()
}

boot().catch((err) => {
  engine.diag.errors.push(String(err?.message ?? err))
  ui.error(String(err?.message ?? err), () => location.reload())
})
