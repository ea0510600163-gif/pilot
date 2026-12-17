import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { Box, Eye, Gamepad2, Plus, Trash2 } from 'lucide-react'
import { parseSceneText, type GameObject, type GameScene, type GameStockItem } from '@shared/gameScene'
import { MONTAGE_THEMES } from '@shared/montage'
import { useStore } from '@/lib/store'
import { L, useLang } from '@/lib/i18n'
import { preloadModel3d, renderModel3dFrame } from '@/lib/montage3d'

export function GameStockPreviewHost() {
  useEffect(() => {
    const off = window.nt.on<{ requestId: string; id: string; url: string }>('game:stockPreview', (job) => {
      void (async () => {
        let data = ''
        try {
          await preloadModel3d(`stock:${job.id}`, job.url)
          const canvas = document.createElement('canvas')
          canvas.width = 720
          canvas.height = 720
          const ctx = canvas.getContext('2d')
          if (!ctx) throw new Error('no 2d context')
          const theme = MONTAGE_THEMES.sunrise
          const grad = ctx.createLinearGradient(0, 0, 0, 720)
          grad.addColorStop(0, theme.skyTop)
          grad.addColorStop(1, theme.skyBottom)
          ctx.fillStyle = grad
          ctx.fillRect(0, 0, 720, 720)
          const drawn = renderModel3dFrame(ctx, {
            scene: { id: 'stock-preview', kind: 'model3d', duration: 1, model3d: { stock: job.id, ground: true, camera: { azimuth: 0.7 } } },
            t: 0.35,
            W: 720,
            H: 720,
            theme
          })
          if (!drawn) throw new Error('model3d render failed')
          const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/png'))
          if (!blob) throw new Error('png capture failed')
          const bytes = new Uint8Array(await blob.arrayBuffer())
          let bin = ''
          for (let i = 0; i < bytes.length; i += 0x8000) {
            bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
          }
          data = btoa(bin)
        } catch {
          data = ''
        }
        await window.nt.game.sendStockPreview(job.requestId, data).catch(() => undefined)
      })()
    })
    return off
  }, [])
  return null
}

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
  const notify = useStore((s) => s.notify)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const mountedRef = useRef(true)
  const sceneRef = useRef<GameScene | null>(null)
  const activeRef = useRef(active)
  const groupsRef = useRef(new Map<string, THREE.Object3D>())
  const mixersRef = useRef<THREE.AnimationMixer[]>([])
  const modelSigRef = useRef('')
  const genRef = useRef(0)
  const pendingRef = useRef<{ sid: string; value: GameScene } | null>(null)
  const savedRef = useRef<{ sid: string; serialized: string } | null>(null)
  const [scene, setScene] = useState<GameScene | null>(null)
  const [phase, setPhase] = useState<'loading' | 'missing' | 'error' | 'ready'>('loading')
  const [loadError, setLoadError] = useState<string | null>(null)
  const [stock, setStock] = useState<GameStockItem[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [loadErrors, setLoadErrors] = useState<Record<string, string>>({})
  const [stockQuery, setStockQuery] = useState('')
  const [previewName, setPreviewName] = useState<string | null>(null)
  const previewLoadRef = useRef<((item: GameStockItem) => void) | null>(null)
  const previewClearRef = useRef<(() => void) | null>(null)

  sceneRef.current = scene
  activeRef.current = active

  useEffect(() => () => { mountedRef.current = false }, [])

  const flush = async (sid: string): Promise<boolean> => {
    const p = pendingRef.current
    if (!p || p.sid !== sid) return true
    const serialized = JSON.stringify(p.value, null, 2)
    if (savedRef.current?.sid === sid && savedRef.current.serialized === serialized) return true
    try {
      const r = await window.nt.game.writeScene(sid, serialized)
      if (r.ok) savedRef.current = { sid, serialized }
      else notify(r.message, 'error')
      return r.ok
    } catch {
      notify(L(lang, 'تعذّر حفظ المشهد', 'Could not save the scene'), 'error')
      return false
    }
  }

  useEffect(() => {
    const prevSid = pendingRef.current?.sid
    if (prevSid && prevSid !== sessionId) void flush(prevSid)
    setScene(null)
    setPhase('loading')
    setLoadError(null)
    setSelectedId(null)
    setLoadErrors({})
    modelSigRef.current = ''
    if (!sessionId || !active) return
    let alive = true
    void window.nt.game
      .readScene(sessionId)
      .then((r) => {
        if (!alive) return
        if (r.state === 'missing') {
          setPhase('missing')
          savedRef.current = { sid: sessionId, serialized: '' }
          return
        }
        if (r.state === 'error') {
          setPhase('error')
          setLoadError(r.message)
          return
        }
        const parsed = parseSceneText(r.raw)
        if (!parsed.ok) {
          setPhase('error')
          setLoadError(parsed.error)
          return
        }
        const pend = pendingRef.current
        const dirty = !!pend && pend.sid === sessionId && JSON.stringify(pend.value, null, 2) !== savedRef.current?.serialized
        if (dirty && pend) {
          setScene(pend.value)
          setPhase('ready')
          return
        }
        setScene(parsed.value)
        savedRef.current = { sid: sessionId, serialized: JSON.stringify(parsed.value, null, 2) }
        setSelectedId((prev) => (parsed.value.objects.some((o) => o.id === prev) ? prev : (parsed.value.objects[0]?.id ?? null)))
        setPhase('ready')
      })
      .catch((e) => {
        if (!alive) return
        setPhase('error')
        setLoadError(String((e as { message?: unknown })?.message ?? e))
      })
    void window.nt.game
      .stock()
      .then((items) => { if (alive) setStock(items as GameStockItem[]) })
      .catch(() => undefined)
    return () => { alive = false }
  }, [sessionId, treeRev, active])

  useEffect(() => {
    if (scene && sessionId) pendingRef.current = { sid: sessionId, value: scene }
  }, [scene, sessionId])

  useEffect(() => {
    if (!scene || !sessionId) return
    const serialized = JSON.stringify(scene, null, 2)
    if (savedRef.current?.sid === sessionId && savedRef.current.serialized === serialized) return
    const t = window.setTimeout(() => {
      void flush(sessionId)
    }, 500)
    return () => window.clearTimeout(t)
  }, [scene, sessionId, lang, notify])

  useEffect(() => () => {
    const p = pendingRef.current
    if (p) void flush(p.sid)
  }, [])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !active) return
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true })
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
    const ring = new THREE.Mesh(new THREE.RingGeometry(9.8, 10, 64), new THREE.MeshBasicMaterial({ color: 0x3d4356 }))
    ring.rotation.x = -Math.PI / 2
    ring.position.y = 0.01
    threeScene.add(ring)
    const holder = new THREE.Group()
    threeScene.add(holder)
    const previewGroup = new THREE.Group()
    threeScene.add(previewGroup)
    let previewGen = 0
    const clearPreviewGroup = () => {
      previewGen++
      for (const child of [...previewGroup.children]) {
        previewGroup.remove(child)
        disposeRoot(child)
      }
      setPreviewName(null)
    }
    previewClearRef.current = clearPreviewGroup
    previewLoadRef.current = (item: GameStockItem) => {
      void (async () => {
        const gen = ++previewGen
        for (const child of [...previewGroup.children]) {
          previewGroup.remove(child)
          disposeRoot(child)
        }
        try {
          const url = await window.nt.game.stockUrl(item.id)
          if (!url || disposed || gen !== previewGen) return
          const gltf = await loader.loadAsync(url)
          if (disposed || gen !== previewGen) return
          const root = gltf.scene
          const box = new THREE.Box3().setFromObject(root)
          const size = new THREE.Vector3()
          const center = new THREE.Vector3()
          box.getSize(size)
          box.getCenter(center)
          const s = size.y > 0.001 ? 3 / size.y : 1
          root.scale.setScalar(s)
          root.position.set(-center.x * s, -box.min.y * s, -center.z * s)
          previewGroup.add(root)
          setPreviewName(item.name)
        } catch {
          if (!disposed && gen === previewGen) setPreviewName(null)
        }
      })()
    }
    groupsRef.current = new Map()
    mixersRef.current = []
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
      const sig = sc ? sc.objects.map((o) => `${o.id}:${o.model}`).join('|') : ''
      if (sig === modelSigRef.current) return
      modelSigRef.current = sig
      const gen = ++genRef.current
      for (const g of groupsRef.current.values()) { holder.remove(g); disposeRoot(g) }
      groupsRef.current.clear()
      for (const m of mixersRef.current) m.stopAllAction()
      mixersRef.current = []
      if (!sc || !sessionId) return
      const errors: Record<string, string> = {}
      for (const obj of sc.objects) {
        try {
          const url = await window.nt.montage.assetUrl(sessionId, obj.model)
          if (disposed || gen !== genRef.current) return
          if (!url) { errors[obj.id] = 'تعذّر الحصول على رابط المجسم'; continue }
          const gltf = await loader.loadAsync(url)
          if (disposed || gen !== genRef.current) return
          const root = gltf.scene
          root.traverse((n) => { n.userData.gameObjectId = obj.id })
          holder.add(root)
          groupsRef.current.set(obj.id, root)
          if (gltf.animations.length) {
            const clip = gltf.animations.find((a) => /idle|walk/i.test(a.name)) ?? gltf.animations[0]
            const mixer = new THREE.AnimationMixer(root)
            mixer.clipAction(clip).play()
            mixersRef.current.push(mixer)
          }
        } catch (e) {
          if (gen !== genRef.current) return
          errors[obj.id] = String((e as { message?: unknown })?.message ?? e)
        }
      }
      if (!disposed && gen === genRef.current) setLoadErrors(errors)
    }

    const applyTransforms = () => {
      const sc = sceneRef.current
      if (!sc) return
      for (const obj of sc.objects) {
        const root = groupsRef.current.get(obj.id)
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
      for (const m of mixersRef.current) m.update(dt)
      controls.update()
      renderer.render(threeScene, camera)
    }
    raf = requestAnimationFrame(loop)
    return () => {
      disposed = true
      genRef.current++
      cancelAnimationFrame(raf)
      ro.disconnect()
      canvas.removeEventListener('pointerdown', onPointerDown)
      for (const g of groupsRef.current.values()) disposeRoot(g)
      groupsRef.current.clear()
      for (const m of mixersRef.current) m.stopAllAction()
      mixersRef.current = []
      threeScene.traverse((n) => {
        const node = n as THREE.Mesh
        if (node.geometry) node.geometry.dispose()
        const mat = node.material as THREE.Material | THREE.Material[] | undefined
        if (Array.isArray(mat)) mat.forEach((m) => disposeMaterial(m))
        else if (mat) disposeMaterial(mat)
      })
      controls.dispose()
      renderer.dispose()
      modelSigRef.current = ''
      previewLoadRef.current = null
      previewClearRef.current = null
    }
  }, [sessionId, active])

  const patchScene = (patch: Partial<GameScene>) => setScene((prev) => (prev ? { ...prev, ...patch } : prev))
  const patchObject = (id: string, patch: Partial<GameObject>) =>
    setScene((prev) => (prev ? { ...prev, objects: prev.objects.map((o) => (o.id === id ? { ...o, ...patch } : o)) } : prev))

  const startBlank = () => {
    const sc = blankScene()
    setScene(sc)
    setPhase('ready')
    setLoadError(null)
    if (sessionId) pendingRef.current = { sid: sessionId, value: sc }
  }

  const addFromStock = async (item: GameStockItem) => {
    if (!sessionId || busyId) return
    const sid = sessionId
    setBusyId(item.id)
    try {
      const r = await window.nt.game.importStock(sid, item.id)
      if (!mountedRef.current || useStore.getState().sessionId !== sid) return
      if (!r.ok || !r.rel) {
        notify(r.message, 'error')
        return
      }
      const n = sceneRef.current?.objects.length ?? 0
      const obj: GameObject = {
        id: `obj-${Date.now().toString(36)}`,
        model: r.rel,
        name: item.name,
        position: [(n % 5 - 2) * 2.2, 0, Math.floor(n / 5) * 2.2 - 2],
        rotation: [0, 0, 0],
        scale: 1
      }
      setScene((prev) => {
        const base = prev ?? blankScene()
        return { ...base, objects: [...base.objects, obj] }
      })
      setPhase('ready')
      setSelectedId(obj.id)
    } catch (e) {
      if (mountedRef.current && useStore.getState().sessionId === sid) notify(String((e as { message?: unknown })?.message ?? e), 'error')
    } finally {
      setBusyId(null)
    }
  }

  const removeObject = (id: string) => {
    setScene((prev) => (prev ? { ...prev, objects: prev.objects.filter((o) => o.id !== id) } : prev))
    if (selectedId === id) setSelectedId(null)
  }

  const selected = scene?.objects.find((o) => o.id === selectedId) ?? scene?.objects[0]
  const stockQueryNorm = stockQuery.trim().toLowerCase()
  const visibleStock = stockQueryNorm
    ? stock.filter((s) => `${s.name} ${s.id} ${s.category} ${s.description ?? ''} ${(s.tags ?? []).join(' ')}`.toLowerCase().includes(stockQueryNorm))
    : stock
  const categories = [...new Set(visibleStock.map((s) => s.category))]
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
            <input className="montage-input game-title" value={scene.title ?? ''} dir="auto" placeholder={L(lang, 'عنوان اللعبة', 'Game title')} aria-label={L(lang, 'عنوان اللعبة', 'Game title')} onChange={(e) => patchScene({ title: e.target.value })} />
            <input className="montage-input mono game-entry" value={scene.entry ?? ''} dir="ltr" placeholder="src/main.ts" aria-label={L(lang, 'نقطة الدخول', 'Entry')} onChange={(e) => patchScene({ entry: e.target.value })} />
          </>
        ) : (
          <span className="montage-title"><Gamepad2 size={16} />{L(lang, 'بيئة اللعبة', 'Game studio')}</span>
        )}
        <span className="montage-res mono" dir="ltr">{scene ? `${scene.objects.length} objects` : ''}</span>
        {errorCount > 0 && <span className="wb-chip" data-on={undefined}>{L(lang, `تعذر تحميل ${errorCount} مجسم`, `${errorCount} model(s) failed to load`)}</span>}
        <span className="flex-1" />
        {selected && scene && (
          <button type="button" className="icon-btn montage-delete" aria-label={L(lang, 'حذف العنصر', 'Delete object')} title={L(lang, 'حذف العنصر', 'Delete object')} onClick={() => removeObject(selected.id)}>
            <Trash2 size={15} />
          </button>
        )}
      </div>

      <div className="game-viewport">
        <canvas ref={canvasRef} className="game-canvas" />
        {phase === 'loading' && <div className="game-overlay"><Gamepad2 size={28} className="text-faint" /></div>}
        {phase === 'missing' && (
          <div className="game-overlay">
            <p className="t-md font-semibold">{L(lang, 'لا يوجد مشهد لعبة بعد', 'No game scene yet')}</p>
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
        {selected && phase === 'ready' && <span className="game-selected-chip mono" dir="auto">{selected.name || selected.model.split('/').pop()}</span>}
        {previewName && (
          <span className="game-selected-chip mono" dir="auto">
            <Eye size={11} /> {previewName}
            <button type="button" className="game-preview-close" aria-label={L(lang, 'إغلاق المعاينة', 'Close preview')} onClick={() => previewClearRef.current?.()}>×</button>
          </span>
        )}
      </div>

      {scene && selected && (
        <div className="game-inspector">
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
          {loadErrors[selected.id] && <span className="t-xs text-coral mono" dir="auto">{loadErrors[selected.id]}</span>}
        </div>
      )}

      {scene && (
        <div className="game-stock">
          <div className="game-stock-head">
            <Box size={14} />
            <span className="t-xs font-semibold">{L(lang, 'مخزون المجسمات المدمج (CC0)', 'Built-in model stock (CC0)')}</span>
            <span className="mono t-xs text-faint" dir="ltr">{visibleStock.length}/{stock.length}</span>
            <input
              className="montage-input game-stock-search"
              value={stockQuery}
              dir="auto"
              placeholder={L(lang, 'ابحث بوصف المجسم…', 'Search models by description…')}
              aria-label={L(lang, 'بحث المجسمات', 'Search models')}
              onChange={(e) => setStockQuery(e.target.value)}
            />
          </div>
          {categories.map((cat) => (
            <div key={cat} className="game-stock-cat">
              <span className="game-stock-catname mono" dir="ltr">{cat}</span>
              <div className="game-stock-items">
                {visibleStock.filter((s) => s.category === cat).map((item) => (
                  <span key={item.id} className="game-stock-cell">
                    <button
                      type="button"
                      className="game-stock-item"
                      disabled={busyId === item.id}
                      title={item.description ?? (item.rigged ? `${item.name} — ${item.animations.join(', ')}` : item.name)}
                      onClick={() => void addFromStock(item)}
                    >
                      <span dir="auto">{item.name}</span>
                      {item.rigged && <span className="game-stock-anim mono" dir="ltr">anim</span>}
                    </button>
                    <button
                      type="button"
                      className="game-stock-eye"
                      aria-label={L(lang, `معاينة ${item.name}`, `Preview ${item.name}`)}
                      title={L(lang, 'معاينة بصرية', 'Visual preview')}
                      onClick={() => previewLoadRef.current?.(item)}
                    >
                      <Eye size={12} />
                    </button>
                  </span>
                ))}
              </div>
            </div>
          ))}
          {!!stock.length && !visibleStock.length && <p className="t-xs text-mute">{L(lang, 'لا مجسمات تطابق البحث.', 'No models match the search.')}</p>}
          {!stock.length && <p className="t-xs text-mute">{L(lang, 'المخزون غير مثبّت مع التطبيق.', 'Stock is not bundled with this install.')}</p>}
        </div>
      )}
    </div>
  )
}
