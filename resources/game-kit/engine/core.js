import * as THREE from 'three'

const FIXED_STEP = 1 / 60
const MAX_FRAME = 0.1

export const QUALITY = {
  low: { pixelRatio: 1, shadowSize: 1024, ao: false, bloom: false, smaa: false },
  medium: { pixelRatio: 1.5, shadowSize: 2048, ao: false, bloom: true, smaa: true },
  high: { pixelRatio: 2, shadowSize: 2048, ao: true, bloom: true, smaa: true }
}

export function createEngine({ canvas, quality = 'auto', fov = 55 }) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', stencil: false })
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 0.92
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = THREE.PCFShadowMap
  renderer.info.autoReset = false

  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(fov, 1, 0.1, 600)
  const events = new EventTarget()
  const systems = []
  const diag = { frame: 0, fps: 0, quality: '', state: 'loading', errors: [] }
  window.__game = diag

  const engine = {
    THREE,
    renderer,
    scene,
    camera,
    events,
    diag,
    time: 0,
    alpha: 0,
    paused: false,
    quality: quality === 'auto' ? 'high' : quality,
    autoQuality: quality === 'auto',
    render: () => renderer.render(scene, camera),
    add(system) {
      systems.push(system)
      systems.sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
      return system
    },
    remove(system) {
      const i = systems.indexOf(system)
      if (i >= 0) systems.splice(i, 1)
    },
    emit(name, detail) {
      events.dispatchEvent(new CustomEvent(name, { detail }))
    },
    on(name, fn) {
      const handler = (e) => fn(e.detail)
      events.addEventListener(name, handler)
      return () => events.removeEventListener(name, handler)
    },
    setQuality(level) {
      if (!QUALITY[level]) throw new Error(`unknown quality ${level}`)
      engine.quality = level
      diag.quality = level
      resize()
      engine.emit('quality', QUALITY[level])
    }
  }

  function resize() {
    const w = canvas.clientWidth || window.innerWidth
    const h = canvas.clientHeight || window.innerHeight
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, QUALITY[engine.quality].pixelRatio))
    renderer.setSize(w, h, false)
    camera.aspect = w / Math.max(1, h)
    camera.updateProjectionMatrix()
    engine.emit('resize', { width: w, height: h, pixelRatio: renderer.getPixelRatio() })
  }
  new ResizeObserver(resize).observe(canvas)
  diag.quality = engine.quality

  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault()
    engine.emit('contextlost')
  })
  canvas.addEventListener('webglcontextrestored', () => engine.emit('contextrestored'))

  let last = 0
  let acc = 0
  let fpsFrames = 0
  let fpsTime = 0
  let slowWindows = 0
  function frame(ms) {
    const now = ms / 1000
    const elapsed = last ? now - last : 0
    const dt = Math.min(MAX_FRAME, elapsed)
    last = now
    if (document.hidden) {
      fpsFrames = 0
      fpsTime = 0
      slowWindows = 0
    } else if (elapsed > 0) {
      fpsFrames++
      fpsTime += elapsed
    }
    if (fpsTime >= 2) {
      diag.fps = Math.round(fpsFrames / fpsTime)
      if (engine.autoQuality && !engine.paused && !document.hidden) {
        slowWindows = diag.fps < 45 ? slowWindows + 1 : 0
        if (slowWindows >= 2 && engine.quality !== 'low') {
          engine.setQuality(engine.quality === 'high' ? 'medium' : 'low')
          slowWindows = 0
        }
      }
      fpsFrames = 0
      fpsTime = 0
    }
    if (!engine.paused) {
      engine.time += dt
      acc += dt
      while (acc >= FIXED_STEP) {
        for (const s of systems) s.fixedUpdate?.(FIXED_STEP)
        acc -= FIXED_STEP
      }
      engine.alpha = acc / FIXED_STEP
    }
    for (const s of systems) if (!engine.paused || s.always) s.update?.(engine.paused ? 0 : dt)
    for (const s of systems) s.lateUpdate?.(engine.paused ? 0 : dt)
    renderer.info.reset()
    engine.render()
    diag.calls = renderer.info.render.calls
    diag.triangles = renderer.info.render.triangles
    diag.frame++
  }

  document.addEventListener('visibilitychange', () => { last = 0 })
  engine.start = () => {
    resize()
    renderer.setAnimationLoop(frame)
  }
  engine.stop = () => renderer.setAnimationLoop(null)
  window.addEventListener('error', (e) => diag.errors.push(String(e.message)))
  window.addEventListener('unhandledrejection', (e) => diag.errors.push(String(e.reason?.message ?? e.reason)))
  return engine
}

export function seededRandom(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function damp(current, target, lambda, dt) {
  return THREE.MathUtils.lerp(current, target, 1 - Math.exp(-lambda * dt))
}
