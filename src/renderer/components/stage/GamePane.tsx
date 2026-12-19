import { useWorkshop } from './WorkshopControls'
import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { Gamepad2, Plus, Trash2 } from 'lucide-react'
import { normalizeScene, parseSceneText, type GameObject, type GameScene } from '@shared/gameScene'
import { useStore } from '@/lib/store'
import { L, useLang } from '@/lib/i18n'

function blankScene(): GameScene {
  return { title: '', entry: '', objects: [] }
}

function disposeRoot(root: THREE.Object3D): void {
  root.traverse((n) => {
    const mesh = n as THREE.Mesh
    if (mesh.geometry) mesh.geometry.dispose()
    const mat = (mesh as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined
    if (Array.isArray(mat)) mat.forEach((m) => disposeMaterial(m))
    else if (mat) disposeMaterial(mat)
  })
}

function disposeMaterial(m: THREE.Material): void {
  const rec = m as unknown as Record<string, unknown>
  for (const v of Object.values(rec)) {
    if (v && typeof v === 'object' && 'isTexture' in (v as Record<string, unknown>)) (v as THREE.Texture).dispose()
  }
  m.dispose()
}

export default function GamePane({ active = true }: { active?: boolean }) {
  const { lang } = useLang()
  const sessionId = useStore((s) => s.sessionId)
  const treeRev = useStore((s) => s.treeRev)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const sceneRef = useRef<GameScene | null>(null)
  const activeRef = useRef(active)
  const { draft, value: scene, edit: setScene, controls } = useWorkshop<GameScene | null>(null, window.nt.game.writeScene, value => JSON.stringify(normalizeScene(value) ?? value, null, 2))
  const [phase, setPhase] = useState<'loading' | 'missing' | 'error' | 'ready'>('loading')
  const [loadError, setLoadError] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [loadErrors, setLoadErrors] = useState<Record<string, string | null>>({})
  const [viewportError, setViewportError] = useState<string | null>(null)

  sceneRef.current = scene
  activeRef.current = active

  useEffect(() => {
    if (!sessionId || !active) return
    let alive = true
    const revision = draft.revision()
    const fail = (message: string) => {
      if (!alive || !draft.load(null, revision)) return
      setPhase('error')
      setLoadError(message)
    }
    void window.nt.game.readScene(sessionId).then(r => {
      if (!alive) return
      if (r.state === 'missing') {
        if (draft.load(null, revision)) setPhase('missing')
        return
      }
      if (r.state === 'error') return fail(r.message)
      const parsed = parseSceneText(r.raw)
      if (!parsed.ok) return fail(parsed.error)
      if (!draft.load(parsed.value, revision)) return
      setSelectedId(prev => parsed.value.objects.some(o => o.id === prev) ? prev : parsed.value.objects[0]?.id ?? null)
      setPhase('ready')
    }).catch(e => fail(String(e.message ?? e)))
    return () => { alive = false }
  }, [sessionId, treeRev, active, draft])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !active || phase !== 'ready') return
    let renderer: THREE.WebGLRenderer
    try {
      renderer = new THREE.WebGLRenderer({ canvas, antialias: true })
    } catch (error) {
      setViewportError(String(error instanceof Error ? error.message : error))
      return
    }
    setViewportError(null)
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1))
    const threeScene = new THREE.Scene()
    threeScene.background = new THREE.Color('#14161f')
    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 500)
    camera.position.set(9, 8, 12)
    const controls = new OrbitControls(camera, canvas)
    controls.enableDamping = true
    controls.target.set(0, 1, 0)
    threeScene.add(new THREE.HemisphereLight(0xdfeaff, 0x2a2418, 1.1))
    const sun = new THREE.DirectionalLight(0xfff2dd, 1.6)
    sun.position.set(8, 14, 6)
    threeScene.add(sun)
    threeScene.add(new THREE.GridHelper(40, 40, 0x3d4356, 0x272b38))
    const holder = new THREE.Group()
    threeScene.add(holder)
    const models = new Map<string, { path: string; root: THREE.Object3D; mixer?: THREE.AnimationMixer }>()
    let previous: GameScene | null = null
    let signature = ''
    let generation = 0
    const loader = new GLTFLoader()
    let raf = 0
    let disposed = false
    const clock = new THREE.Clock()

    const resize = () => {
      const w = canvas.clientWidth || 640
      const h = canvas.clientHeight || 420
      renderer.setSize(w, h, false)
      camera.aspect = w / h
      camera.updateProjectionMatrix()
    }
    resize()
    const ro = new ResizeObserver(resize)
    ro.observe(canvas)

    const syncModels = async () => {
      const sc = sceneRef.current
      if (sc === previous) return
      previous = sc
      const objects = sc?.objects ?? []
      const next = JSON.stringify(objects.map(o => [o.id, o.model]))
      if (next === signature) return
      signature = next
      const gen = ++generation
      const paths = new Map(objects.map(o => [o.id, o.model]))
      for (const [id, model] of models) {
        if (paths.get(id) === model.path) continue
        model.mixer?.stopAllAction()
        holder.remove(model.root)
        disposeRoot(model.root)
        models.delete(id)
      }
      setLoadErrors({})
      if (!sessionId) return
      const errors: Record<string, string | null> = {}
      for (const obj of objects) {
        if (models.has(obj.id)) continue
        try {
          const url = await window.nt.montage.assetUrl(sessionId, obj.model)
          if (disposed || gen !== generation) return
          if (!url) { errors[obj.id] = null; continue }
          const gltf = await loader.loadAsync(url)
          if (disposed || gen !== generation) { disposeRoot(gltf.scene); return }
          const root = gltf.scene
          root.traverse((n) => { n.userData.gameObjectId = obj.id })
          holder.add(root)
          let mixer: THREE.AnimationMixer | undefined
          if (gltf.animations.length) {
            const clip = gltf.animations.find((a) => /idle|walk/i.test(a.name)) ?? gltf.animations[0]
            mixer = new THREE.AnimationMixer(root)
            mixer.clipAction(clip).play()
          }
          models.set(obj.id, { path: obj.model, root, mixer })
        } catch (e) {
          if (gen !== generation) return
          errors[obj.id] = String((e as { message?: unknown })?.message ?? e)
        }
      }
      if (!disposed && gen === generation) setLoadErrors(errors)
    }

    const applyTransforms = () => {
      const sc = sceneRef.current
      if (!sc) return
      for (const obj of sc.objects) {
        const root = models.get(obj.id)?.root
        if (!root) continue
        root.position.set(obj.position[0], obj.position[1], obj.position[2])
        root.rotation.set(obj.rotation[0], obj.rotation[1], obj.rotation[2])
        const s = obj.scale
        if (Array.isArray(s)) root.scale.set(s[0], s[1], s[2])
        else root.scale.setScalar(s)
      }
    }

    const onPointerDown = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect()
      const nd = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1)
      const ray = new THREE.Raycaster()
      ray.setFromCamera(nd, camera)
      const hits = ray.intersectObjects(holder.children, true)
      if (hits.length) {
        let n: THREE.Object3D | null = hits[0].object
        while (n && !n.userData.gameObjectId) n = n.parent
        if (n) setSelectedId(String(n.userData.gameObjectId))
      }
    }
    canvas.addEventListener('pointerdown', onPointerDown)

    const loop = () => {
      raf = requestAnimationFrame(loop)
      if (canvas.clientWidth === 0 || !activeRef.current) { clock.getDelta(); return }
      void syncModels()
      applyTransforms()
      const dt = clock.getDelta()
      for (const model of models.values()) model.mixer?.update(dt)
      controls.update()
      renderer.render(threeScene, camera)
    }
    raf = requestAnimationFrame(loop)
    return () => {
      disposed = true
      generation++
      cancelAnimationFrame(raf)
      ro.disconnect()
      canvas.removeEventListener('pointerdown', onPointerDown)
      for (const model of models.values()) model.mixer?.stopAllAction()
      disposeRoot(threeScene)
      controls.dispose()
      renderer.dispose()
    }
  }, [sessionId, active, phase])

  const patchScene = (patch: Partial<GameScene>) => setScene((prev) => (prev ? { ...prev, ...patch } : prev))
  const patchObject = (id: string, patch: Partial<GameObject>) =>
    setScene((prev) => (prev ? { ...prev, objects: prev.objects.map((o) => (o.id === id ? { ...o, ...patch } : o)) } : prev))

  const startBlank = () => {
    const sc = blankScene()
    setScene(sc)
    setPhase('ready')
    setLoadError(null)
    setSelectedId(null)
  }

  const removeObject = (id: string) => {
    setScene((prev) => (prev ? { ...prev, objects: prev.objects.filter((o) => o.id !== id) } : prev))
    if (selectedId === id) setSelectedId(null)
  }

  const selected = scene?.objects.find((o) => o.id === selectedId) ?? scene?.objects[0]
  const errorCount = Object.keys(loadErrors).length

  const slider = (label: string, value: number, min: number, max: number, step: number, on: (v: number) => void) => (
    <label className="montage-slider">
      <span>{label} <b className="mono" dir="ltr">{Number.isInteger(value) ? value : value.toFixed(2)}</b></span>
      <input type="range" min={min} max={max} step={step} value={value} dir="ltr" onChange={(e) => on(Number(e.target.value))} />
    </label>
  )

  return (
    <div className="game-root">
      <div className="game-head">
        {scene ? (
          <>
            <input data-tour="game-scene" className="montage-input game-title" value={scene.title ?? ''} dir="auto" placeholder={L(lang, 'عنوان اللعبة', 'Game title')} aria-label={L(lang, 'عنوان اللعبة', 'Game title')} onChange={(e) => patchScene({ title: e.target.value })} />
            <input className="montage-input mono game-entry" value={scene.entry ?? ''} dir="ltr" placeholder="index.html" aria-label={L(lang, 'نقطة الدخول', 'Entry')} onChange={(e) => patchScene({ entry: e.target.value })} />
          </>
        ) : (
          <span className="montage-title"><Gamepad2 size={16} />{L(lang, 'بيئة اللعبة', 'Game studio')}</span>
        )}
        <span className="montage-res mono" dir="ltr">{scene ? L(lang, `${scene.objects.length} عنصر`, `${scene.objects.length} objects`) : ''}</span>
        {errorCount > 0 && <span className="wb-chip" data-on={undefined}>{L(lang, `تعذر تحميل ${errorCount} مجسم`, `${errorCount} model(s) failed to load`)}</span>}
        <span className="flex-1" />
        {scene && controls}
        {selected && scene && (
          <button type="button" className="icon-btn montage-delete" aria-label={L(lang, 'حذف العنصر', 'Delete object')} title={L(lang, 'حذف العنصر', 'Delete object')} onClick={() => removeObject(selected.id)}>
            <Trash2 size={15} />
          </button>
        )}
      </div>

      <div className="game-viewport">
        <canvas ref={canvasRef} className="game-canvas" />
        {phase === 'loading' && <div className="game-overlay" role="status">{L(lang, 'جارٍ تحميل المشهد…', 'Loading scene…')}</div>}
        {phase === 'missing' && (
          <div className="game-overlay">
            <p className="t-md font-semibold">{L(lang, 'لا يوجد مشهد لعبة بعد', 'No game scene yet')}</p>
            <p className="t-xs text-mute">{L(lang, 'يُستخدم المشهد لترتيب المجسمات. تشغيل اللعبة يظهر في تبويب المعاينة.', 'Use the scene to arrange 3D models. The running game appears in Preview.')}</p>
            <button type="button" className="btn btn-brass" onClick={startBlank}><Plus size={14} /> {L(lang, 'مشهد جديد', 'New scene')}</button>
          </div>
        )}
        {phase === 'error' && (
          <div className="game-overlay">
            <p className="t-md font-semibold">{L(lang, 'مشهد اللعبة تالف أو غير صالح', 'Game scene is corrupt or invalid')}</p>
            {loadError && <p className="t-xs text-mute mono" dir="auto">{loadError}</p>}
            <button type="button" className="btn btn-brass" onClick={startBlank}>{L(lang, 'البدء من جديد (استبدال الملف)', 'Start over (replace file)')}</button>
          </div>
        )}
        {phase === 'ready' && viewportError && (
          <div className="game-overlay" role="status">
            <p className="t-md font-semibold">{L(lang, 'تعذّر فتح عرض المشهد ثلاثي الأبعاد', 'Could not open the 3D viewport')}</p>
            <p className="t-xs text-mute mono" dir="auto">{viewportError}</p>
          </div>
        )}
        {selected && phase === 'ready' && !viewportError && <span className="game-selected-chip mono" dir="auto">{selected.name || selected.model.split('/').pop()}</span>}
      </div>

      {scene && selected && (
        <div className="game-inspector">
          <select className="montage-input" value={selected.id} aria-label={L(lang, 'عناصر المشهد', 'Scene objects')} onChange={e => setSelectedId(e.target.value)}>
            {scene.objects.map((o) => <option key={o.id} value={o.id}>{o.name || o.model.split('/').pop()}</option>)}
          </select>
          <button type="button" className="btn btn-ghost" disabled={scene.objects.length >= 2000} onClick={() => {
            const id = crypto.randomUUID()
            const [x, y, z] = selected.position
            const copy: GameObject = { ...selected, id, position: [x + 1, y, z] }
            patchScene({ objects: [...scene.objects, copy] })
            setSelectedId(id)
          }}>{L(lang, 'تكرار العنصر', 'Duplicate object')}</button>
          {slider('X', selected.position[0], -15, 15, 0.1, (v) => patchObject(selected.id, { position: [v, selected.position[1], selected.position[2]] }))}
          {slider('Y', selected.position[1], 0, 10, 0.1, (v) => patchObject(selected.id, { position: [selected.position[0], v, selected.position[2]] }))}
          {slider('Z', selected.position[2], -15, 15, 0.1, (v) => patchObject(selected.id, { position: [selected.position[0], selected.position[1], v] }))}
          {slider(L(lang, 'تدوير', 'Rotate'), selected.rotation[1], 0, Math.PI * 2, 0.05, (v) => patchObject(selected.id, { rotation: [selected.rotation[0], v, selected.rotation[2]] }))}
          {slider(L(lang, 'مقياس', 'Scale'), typeof selected.scale === 'number' ? selected.scale : selected.scale[0], 0.1, 5, 0.05, (v) => {
            const cur = selected.scale
            if (Array.isArray(cur)) {
              const base = cur[0] || 1
              const f = v / base
              patchObject(selected.id, { scale: [Math.max(0.01, cur[0] * f), Math.max(0.01, cur[1] * f), Math.max(0.01, cur[2] * f)] })
            } else {
              patchObject(selected.id, { scale: v })
            }
          })}
          {Object.hasOwn(loadErrors, selected.id) && <span className="t-xs text-coral mono" dir="auto">{loadErrors[selected.id] ?? L(lang, 'تعذّر الحصول على رابط المجسم', 'Could not get the model URL')}</span>}
        </div>
      )}

    </div>
  )
}
