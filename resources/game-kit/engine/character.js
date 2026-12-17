import * as THREE from 'three'
import { createAnimator } from './animator.js'

export function createPlayer(engine, { physics, model, clips, camera, audio, spawn, walkSpeed = 3.2, runSpeed = 6.4, jumpSpeed = 8.5, gravity = -24, radius = 0.35, height = 1.8 }) {
  const { input } = engine
  const body = physics.createCharacter({ position: spawn, radius, height })
  const anim = createAnimator(engine, model.model, clips)
  const root = model.root
  engine.scene.add(root)
  const prev = new THREE.Vector3()
  const curr = body.feet().clone()
  prev.copy(curr)
  root.position.copy(curr)
  const fwd = new THREE.Vector3()
  const right = new THREE.Vector3()
  const wish = new THREE.Vector3()
  const velocity = new THREE.Vector3()
  const delta = new THREE.Vector3()
  let vy = 0
  let jumpQueued = 0
  let airTime = 0
  let stepTimer = 0
  let facing = 0
  let attacking = false

  const player = {
    root,
    body,
    anim,
    alive: true,
    controllable: true,
    speed: 0,
    get position() {
      return root.position
    },
    facing: () => facing,
    attack() {
      if (attacking || !player.alive) return false
      attacking = true
      audio?.play('swing')
      anim.once('attack', { timeScale: 1.4 }).then(() => {
        attacking = false
      })
      engine.emit('player:attack', { position: root.position.clone(), facing })
      return true
    },
    hurt() {
      if (!player.alive) return
      audio?.play('hurt')
      if (camera) camera.shake = 0.25
      if (!attacking) anim.once('hit', { timeScale: 1.3 })
    },
    die() {
      player.alive = false
      anim.once('death', { hold: true })
    },
    revive(at) {
      player.alive = true
      anim.unlock()
      vy = 0
      body.teleport(at)
      curr.copy(body.feet())
      prev.copy(curr)
      root.position.copy(curr)
      anim.loop('idle')
    }
  }

  engine.add({
    update() {
      if (!player.alive || !player.controllable) return
      if (input.pressed.jump) jumpQueued = 0.15
      if (input.pressed.attack) player.attack()
    },
    fixedUpdate(dt) {
      prev.copy(curr)
      const canMove = player.alive && player.controllable
      if (camera) {
        camera.forward(fwd)
        camera.right(right)
      } else {
        fwd.set(0, 0, -1)
        right.set(1, 0, 0)
      }
      wish.set(0, 0, 0)
      if (canMove) wish.addScaledVector(fwd, input.move.y).addScaledVector(right, input.move.x)
      const amount = Math.min(1, wish.length())
      const target = amount * (input.down.sprint ? runSpeed : walkSpeed) * (attacking ? 0.35 : 1)
      if (amount > 0.01) wish.normalize()
      const accel = body.grounded ? 14 : 4
      velocity.x = THREE.MathUtils.lerp(velocity.x, wish.x * target, 1 - Math.exp(-accel * dt))
      velocity.z = THREE.MathUtils.lerp(velocity.z, wish.z * target, 1 - Math.exp(-accel * dt))
      if (body.grounded) {
        airTime = 0
        if (vy < 0) vy = -2
      } else airTime += dt
      if (jumpQueued > 0) {
        jumpQueued -= dt
        if (canMove && (body.grounded || airTime < 0.12)) {
          vy = jumpSpeed
          jumpQueued = 0
          airTime = 1
          audio?.play('jump')
          anim.once('jump', { timeScale: 1.2 })
        }
      }
      vy = Math.max(-40, vy + gravity * dt)
      const wasGrounded = body.grounded
      delta.set(velocity.x * dt, vy * dt, velocity.z * dt)
      body.move(delta)
      if (!wasGrounded && body.grounded && vy < -6) audio?.play('land')
      curr.copy(body.feet())
      player.speed = Math.hypot(velocity.x, velocity.z)
      if (player.speed > 0.3 && amount > 0.01) facing = Math.atan2(velocity.x, velocity.z)
      if (body.grounded && player.speed > 1) {
        stepTimer -= dt * player.speed
        if (stepTimer <= 0) {
          stepTimer = 2.2
          audio?.play('step')
        }
      }
    },
    lateUpdate(dt) {
      root.position.lerpVectors(prev, curr, engine.alpha)
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), facing)
      root.quaternion.slerp(q, 1 - Math.exp(-14 * dt))
      if (!player.alive) return
      if (!body.grounded && airTime > 0.25 && anim.has('fall')) anim.loop('fall', { fade: 0.25 })
      else if (player.speed > walkSpeed + 0.5) anim.loop('run', { timeScale: player.speed / runSpeed })
      else if (player.speed > 0.4) anim.loop('walk', { timeScale: Math.max(0.6, player.speed / walkSpeed) })
      else anim.loop('idle')
    }
  })

  anim.loop('idle')
  return player
}
