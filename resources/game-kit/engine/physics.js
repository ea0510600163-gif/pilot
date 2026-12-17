import * as THREE from 'three'
import RAPIER from '@dimforge/rapier3d-compat'

export async function createPhysics(engine, { gravity = -24 } = {}) {
  await RAPIER.init()
  const world = new RAPIER.World({ x: 0, y: gravity, z: 0 })
  const v = new THREE.Vector3()

  engine.add({
    fixedUpdate(dt) {
      world.timestep = dt
      world.step()
    }
  })

  function addStaticMesh(object) {
    object.updateMatrixWorld(true)
    const colliders = []
    object.traverse((o) => {
      if (!o.isMesh || !o.visible) return
      const geo = o.geometry
      const pos = geo.attributes.position
      const vertices = new Float32Array(pos.count * 3)
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld)
        vertices.set([v.x, v.y, v.z], i * 3)
      }
      const indices = geo.index ? new Uint32Array(geo.index.array) : Uint32Array.from({ length: pos.count }, (_, i) => i)
      colliders.push(world.createCollider(RAPIER.ColliderDesc.trimesh(vertices, indices)))
    })
    return colliders
  }

  function addBox(center, halfSize, rotationY = 0) {
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rotationY)
    return world.createCollider(
      RAPIER.ColliderDesc.cuboid(halfSize.x, halfSize.y, halfSize.z).setTranslation(center.x, center.y, center.z).setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
    )
  }

  function addCylinder(center, radius, halfHeight) {
    return world.createCollider(RAPIER.ColliderDesc.cylinder(halfHeight, radius).setTranslation(center.x, center.y + halfHeight, center.z))
  }

  function createCharacter({ position, radius = 0.35, height = 1.8, maxSlope = 50, step = 0.45 }) {
    const halfHeight = Math.max(0.05, height / 2 - radius)
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(position.x, position.y + halfHeight + radius, position.z))
    const collider = world.createCollider(RAPIER.ColliderDesc.capsule(halfHeight, radius), body)
    const controller = world.createCharacterController(0.02)
    controller.enableAutostep(step, 0.2, false)
    controller.enableSnapToGround(0.4)
    controller.setMaxSlopeClimbAngle(THREE.MathUtils.degToRad(maxSlope))
    controller.setMinSlopeSlideAngle(THREE.MathUtils.degToRad(maxSlope + 5))
    controller.setApplyImpulsesToDynamicBodies(true)
    const feet = new THREE.Vector3()
    return {
      body,
      collider,
      grounded: false,
      move(delta) {
        controller.computeColliderMovement(collider, delta)
        const m = controller.computedMovement()
        const t = body.translation()
        body.setNextKinematicTranslation({ x: t.x + m.x, y: t.y + m.y, z: t.z + m.z })
        this.grounded = controller.computedGrounded()
        return m
      },
      teleport(p) {
        body.setTranslation({ x: p.x, y: p.y + halfHeight + radius, z: p.z }, true)
        body.setNextKinematicTranslation({ x: p.x, y: p.y + halfHeight + radius, z: p.z })
      },
      feet() {
        const t = body.translation()
        return feet.set(t.x, t.y - halfHeight - radius, t.z)
      }
    }
  }

  function raycast(origin, direction, maxDistance, { onlyFixed = true } = {}) {
    const ray = new RAPIER.Ray(origin, direction)
    const hit = world.castRay(ray, maxDistance, true, onlyFixed ? RAPIER.QueryFilterFlags.ONLY_FIXED : undefined)
    return hit ? hit.timeOfImpact : null
  }

  return { RAPIER, world, addStaticMesh, addBox, addCylinder, createCharacter, raycast }
}
