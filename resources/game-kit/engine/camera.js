import * as THREE from 'three'

export function createFollowCamera(engine, { physics, target, distance = 6.5, minDistance = 2, maxDistance = 12, height = 1.5, pitch = 0.32, yaw = Math.PI } = {}) {
  const { camera, input } = engine
  const rig = { yaw, pitch, distance, target, shake: 0 }
  const focus = new THREE.Vector3()
  const desired = new THREE.Vector3()
  const dir = new THREE.Vector3()
  let current = distance
  let wheel = 0

  window.addEventListener('wheel', (e) => {
    wheel += Math.sign(e.deltaY)
  }, { passive: true })

  engine.add({
    order: 100,
    lateUpdate(dt) {
      if (!rig.target) return
      if (input && dt > 0) {
        rig.yaw -= input.look.x
        rig.pitch = THREE.MathUtils.clamp(rig.pitch + input.look.y, -0.25, 1.2)
      }
      if (wheel) {
        rig.distance = THREE.MathUtils.clamp(rig.distance + wheel * 0.6, minDistance, maxDistance)
        wheel = 0
      }
      focus.copy(rig.target.position).y += height
      dir.set(Math.sin(rig.yaw) * Math.cos(rig.pitch), Math.sin(rig.pitch), Math.cos(rig.yaw) * Math.cos(rig.pitch))
      let allowed = rig.distance
      if (physics) {
        const hit = physics.raycast(focus, dir, rig.distance)
        if (hit !== null) allowed = Math.max(0.6, hit - 0.25)
      }
      current = allowed < current ? allowed : THREE.MathUtils.lerp(current, allowed, 1 - Math.exp(-6 * dt))
      desired.copy(focus).addScaledVector(dir, current)
      if (rig.shake > 0) {
        desired.x += (Math.random() - 0.5) * rig.shake
        desired.y += (Math.random() - 0.5) * rig.shake
        rig.shake = Math.max(0, rig.shake - dt * 2.5)
      }
      camera.position.copy(desired)
      camera.lookAt(focus)
    }
  })

  rig.forward = (out = new THREE.Vector3()) => out.set(-Math.sin(rig.yaw), 0, -Math.cos(rig.yaw))
  rig.right = (out = new THREE.Vector3()) => out.set(Math.cos(rig.yaw), 0, -Math.sin(rig.yaw))
  return rig
}
