import * as THREE from 'three'

export const CLIP_ALIASES = {
  idle: ['Idle', 'Unarmed_Idle', 'idle', 'Idle_A', 'Survey'],
  walk: ['Walking_A', 'Walk', 'walking', 'Walking_B'],
  run: ['Running_A', 'Run', 'running', 'Running_B', 'Sprint'],
  jump: ['Jump_Full_Short', 'Jump_Start', 'Jump', 'jump'],
  fall: ['Jump_Idle', 'Fall', 'Falling'],
  land: ['Jump_Land', 'Land'],
  attack: ['1H_Melee_Attack_Chop', '1H_Melee_Attack_Slice_Horizontal', 'Unarmed_Melee_Attack_Punch_A', 'Attack', 'Punch'],
  hit: ['Hit_A', 'Hit_B', 'HitReact', 'Hit'],
  death: ['Death_A', 'Death_B', 'Death', 'Die'],
  cheer: ['Cheer', 'Victory', 'Wave']
}

function findClip(clips, names) {
  for (const n of names) {
    const lower = n.toLowerCase()
    const hit = clips.find((c) => c.name.toLowerCase() === lower)
    if (hit) return hit
  }
  for (const n of names) {
    const lower = n.toLowerCase()
    const hit = clips.find((c) => c.name.toLowerCase().includes(lower))
    if (hit) return hit
  }
  return null
}

export function createAnimator(engine, root, clips, aliases = CLIP_ALIASES) {
  const mixer = new THREE.AnimationMixer(root)
  const actions = {}
  const missing = []
  for (const [state, names] of Object.entries(aliases)) {
    const clip = findClip(clips, names)
    if (clip) actions[state] = mixer.clipAction(clip)
    else missing.push(state)
  }
  if (missing.length) engine.diag.errors.push(`animator: no clip for ${missing.join(', ')} among [${clips.map((c) => c.name).join(', ')}]`)
  let current = null
  let lock = null
  let settle = null

  engine.add({ update: (dt) => mixer.update(dt) })

  const fadeTo = (action, fade) => {
    if (current === action) return
    action.reset().setEffectiveWeight(1).fadeIn(fade).play()
    if (current) current.fadeOut(fade)
    current = action
  }

  return {
    mixer,
    has: (state) => Boolean(actions[state]),
    get state() {
      return lock ?? Object.keys(actions).find((k) => actions[k] === current) ?? null
    },
    loop(state, { fade = 0.2, timeScale = 1 } = {}) {
      if (lock || !actions[state]) return
      const a = actions[state]
      a.setLoop(THREE.LoopRepeat, Infinity)
      a.clampWhenFinished = false
      a.timeScale = timeScale
      fadeTo(a, fade)
    },
    once(state, { fade = 0.12, timeScale = 1, hold = false } = {}) {
      const a = actions[state]
      if (!a) return Promise.resolve()
      settle?.()
      a.setLoop(THREE.LoopOnce, 1)
      a.clampWhenFinished = true
      a.timeScale = timeScale
      lock = state
      if (current === a) current = null
      fadeTo(a, fade)
      return new Promise((resolve) => {
        const finish = () => {
          mixer.removeEventListener('finished', done)
          settle = null
          resolve()
        }
        const done = (e) => {
          if (e.action !== a) return
          if (!hold) lock = null
          finish()
        }
        settle = finish
        mixer.addEventListener('finished', done)
      })
    },
    unlock() {
      lock = null
    }
  }
}
