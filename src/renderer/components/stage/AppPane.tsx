import { useWorkshop } from './WorkshopControls'
import { useEffect, useMemo, useState } from 'react'
import type { FileNode } from '@shared/types'
import { detectAppTargets, PLATFORMS, BUNDLE_ID, PACKAGE_NAME } from '@shared/appTargets'
import { Check, Plus, Smartphone } from 'lucide-react'
import { useStore } from '@/lib/store'
import { L, useLang } from '@/lib/i18n'

type Platform = typeof PLATFORMS[number]

interface AppConfig {
  name?: string
  platforms: Platform[]
  bundleId?: string
  packageName?: string
  signing: Partial<Record<Platform, 'missing' | 'ready'>>
}

const EMPTY: AppConfig = { platforms: [], signing: {} }

function flatten(nodes: FileNode[], out: string[] = []): string[] {
  for (const n of nodes) {
    if (!n.dir) out.push(n.path)
    if (n.children) flatten(n.children, out)
  }
  return out
}

const TREE_SKIP = new Set(['.expo', 'Pods', '.dart_tool', 'node_modules', '.git', 'dist', 'out', 'build'])
function treePaths(nodes: FileNode[]): string[] {
  const all = flatten(nodes)
  return all.filter((p) => !p.split('/').some((seg) => TREE_SKIP.has(seg)))
}

function parseConfig(raw: string | null): { cfg: AppConfig; invalid: boolean } {
  if (raw == null) return { cfg: EMPTY, invalid: false }
  try {
    const v = JSON.parse(raw) as Record<string, unknown>
    if (!v || typeof v !== 'object' || Array.isArray(v)) return { cfg: EMPTY, invalid: true }
    const unknownKeys = Object.keys(v).some((k) => !['name', 'platforms', 'bundleId', 'packageName', 'signing'].includes(k))
    const signing: AppConfig['signing'] = {}
    if (v.signing && typeof v.signing === 'object') {
      for (const [k, val] of Object.entries(v.signing as Record<string, unknown>)) {
        if ((PLATFORMS as readonly string[]).includes(k) && (val === 'missing' || val === 'ready')) signing[k as Platform] = val
      }
    }
    return {
      cfg: {
        name: typeof v.name === 'string' ? v.name : undefined,
        platforms: Array.isArray(v.platforms) ? [...new Set(v.platforms.filter((p): p is Platform => typeof p === 'string' && (PLATFORMS as readonly string[]).includes(p)))] : [],
        bundleId: typeof v.bundleId === 'string' ? v.bundleId : undefined,
        packageName: typeof v.packageName === 'string' ? v.packageName : undefined,
        signing
      },
      invalid: unknownKeys
    }
  } catch {
    return { cfg: EMPTY, invalid: true }
  }
}

function invalidId(c: AppConfig) {
  return !!((c.bundleId?.trim() && !BUNDLE_ID.test(c.bundleId.trim())) || (c.packageName?.trim() && !PACKAGE_NAME.test(c.packageName.trim())))
}

function toFileObject(c: AppConfig): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (c.name?.trim()) out.name = c.name.trim().slice(0, 80)
  if (c.platforms.length) out.platforms = [...new Set(c.platforms)]
  if (c.bundleId?.trim()) out.bundleId = c.bundleId.trim()
  if (c.packageName?.trim()) out.packageName = c.packageName.trim()
  if (Object.keys(c.signing).length) out.signing = c.signing
  return out
}

export default function AppPane({ active = true }: { active?: boolean }) {
  const { lang } = useLang()
  const sessionId = useStore((s) => s.sessionId)
  const treeRev = useStore((s) => s.treeRev)
  const notify = useStore((s) => s.notify)
  const { draft, value: cfg, edit: setCfg, controls } = useWorkshop<AppConfig>(EMPTY, window.nt.appConfig.writeConfig, c => invalidId(c) ? null : JSON.stringify(toFileObject(c), null, 2))
  const [loaded, setLoaded] = useState(false)
  const [invalid, setInvalid] = useState(false)
  const [paths, setPaths] = useState<string[]>([])
  const [pkgText, setPkgText] = useState<string | null>(null)

  useEffect(() => {
    if (!sessionId || !active) return
    let alive = true
    const revision = draft.revision()
    const accept = (raw: string | null) => {
      if (!alive) return
      const parsed = parseConfig(raw)
      if (!draft.load(parsed.cfg, revision)) return
      setInvalid(parsed.invalid)
      setLoaded(true)
    }
    void window.nt.fs.read(sessionId, '.agent/app.json').then(accept).catch(e => {
      if (!alive) return
      if (String(e.message).includes('غير موجود')) accept(null)
      else notify(String(e.message ?? e), 'error')
    })
    void window.nt.fs
      .tree(sessionId)
      .then((nodes) => { if (alive) setPaths(treePaths(nodes)) })
      .catch(() => { if (alive) setPaths([]) })
    void window.nt.fs
      .read(sessionId, 'package.json')
      .then((t) => { if (alive) setPkgText(t) })
      .catch(() => { if (alive) setPkgText(null) })
    return () => { alive = false }
  }, [sessionId, treeRev, active, draft, notify])

  const { tiers, pkgBad } = useMemo(() => {
    let pkg: Record<string, unknown> = {}
    let pkgBad = false
    if (pkgText !== null) {
      try {
        const data = JSON.parse(pkgText)
        if (data && typeof data === 'object' && !Array.isArray(data)) pkg = data
        else pkgBad = true
      } catch {
        pkgBad = true
      }
    }
    return { tiers: detectAppTargets(paths, pkg).tiers, pkgBad }
  }, [paths, pkgText])

  const patch = (p: Partial<AppConfig>) => {
    setCfg(prev => ({ ...prev, ...p }))
  }
  const togglePlatform = (pl: Platform) =>
    patch({ platforms: cfg.platforms.includes(pl) ? cfg.platforms.filter((x) => x !== pl) : [...cfg.platforms, pl] })

  const tierLabel = (pl: Platform): string => {
    const t = tiers[pl].tier
    if (t === 'detected') return L(lang, 'مكتشف في الملفات', 'Detected in files')
    if (t === 'partial') return L(lang, 'جزئي', 'Partial')
    if (cfg.platforms.includes(pl)) return L(lang, 'مُعدّ بالإعدادات فقط', 'Configured only')
    return L(lang, 'غير مُعدّ', 'Not set up')
  }

  if (!loaded) return <p className="t-xs text-mute">{L(lang, 'جارٍ قراءة إعدادات التطبيق…', 'Loading app settings…')}</p>
  const platformNames = { ios: 'iOS', android: 'Android', windows: 'Windows', web: L(lang, 'الويب', 'Web') }
  const suggestions = PLATFORMS.filter(pl => tiers[pl].tier === 'detected' && !cfg.platforms.includes(pl))
  const detected = cfg.platforms.filter(pl => tiers[pl].tier === 'detected').length
  return (
    <div className="montage-root">
      <div className="montage-head">
        <span className="montage-title"><Smartphone size={16} />{L(lang, 'بيئة التطبيق', 'App studio')}</span>
        {cfg.platforms.length > 0 && <span className="wb-chip">{L(lang, `ملفات الأهداف المكتشفة ${detected} من ${cfg.platforms.length}`, `Targets detected ${detected} of ${cfg.platforms.length}`)}</span>}
        <span className="flex-1" />
        {controls}
      </div>

      {invalid && (
        <div className="ed-section">
          <p className="t-xs text-coral">{L(lang, 'ملف .agent/app.json تالف أو غير صالح — عدّل أي حقل صالح أدناه وسيُحفظ الإصلاح فوق الملف التالف.', 'The .agent/app.json file is corrupt or invalid — edit any valid field below and the repair will be saved over it.')}</p>
          <button type="button" className="btn btn-ghost" disabled={!Object.keys(toFileObject(cfg)).length || invalidId(cfg)} onClick={async () => { if (await draft.flush(true)) setInvalid(false) }}>{L(lang, 'حفظ القيم الحالية كإصلاح', 'Save current values as repair')}</button>
        </div>
      )}

      <div className="ed-section" data-tour="app-identity">
        <span className="ed-label">{L(lang, 'الهوية', 'Identity')}</span>
        <div className="montage-fields">
          <label className="montage-field montage-grow">
            <span>{L(lang, 'الاسم', 'Name')}</span>
            <input className="montage-input" dir="auto" maxLength={80} value={cfg.name ?? ''} onChange={(e) => patch({ name: e.target.value })} />
          </label>
          <label className="montage-field montage-grow">
            <span className="mono" dir="ltr">bundleId</span>
            <input className="montage-input mono" dir="ltr" maxLength={155} value={cfg.bundleId ?? ''} placeholder="com.example.app" title="com.example.app" onChange={(e) => patch({ bundleId: e.target.value })} />
          </label>
          <label className="montage-field montage-grow">
            <span className="mono" dir="ltr">packageName</span>
            <input className="montage-input mono" dir="ltr" maxLength={255} value={cfg.packageName ?? ''} placeholder="com.example.app" title="com.example.app (lowercase)" onChange={(e) => patch({ packageName: e.target.value })} />
          </label>
        </div>
        {invalidId(cfg) && <p className="t-xs text-coral">{L(lang, 'الحفظ متوقف حتى تصحيح المعرّف — bundleId بصيغة com.example.app وpackageName بأحرف صغيرة وشرطات سفلية فقط.', 'Saving paused until identifiers are valid — bundleId as com.example.app and packageName lowercase with underscores only.')}</p>}
      </div>

      <div className="ed-section" data-tour="app-platforms">
        <span className="ed-label">{L(lang, 'المنصات', 'Platforms')}</span>
        {pkgBad && <p className="t-xs text-coral">{L(lang, 'تعذّرت قراءة تبعيات package.json. قد تكون نتائج الكشف ناقصة.', 'Cannot parse package.json dependencies. Detection may be incomplete.')}</p>}
        {suggestions.length > 0 && <button type="button" className="btn btn-ghost" onClick={() => patch({ platforms: [...cfg.platforms, ...suggestions] })}>
          <Plus size={14} /> {L(lang, 'إضافة المنصات المكتشفة', 'Add detected targets')} · {suggestions.map(pl => platformNames[pl]).join(' · ')}
        </button>}
        <div className="ed-platforms">
          {PLATFORMS.map((pl) => {
            const on = cfg.platforms.includes(pl)
            const signing = cfg.signing[pl]
            return (
              <div key={pl} className="ed-platform" data-on={on || undefined}>
                <div className="ed-platform-head">
                  <button type="button" className="btn btn-ghost" data-active={on} aria-pressed={on} onClick={() => togglePlatform(pl)}>
                    {on ? <Check size={14} /> : <Plus size={14} />} {platformNames[pl]}
                  </button>
                  <span className="wb-chip" data-on={tiers[pl].tier === 'detected' || undefined}>{tierLabel(pl)}</span>
                </div>
                {tiers[pl].evidence && <p className="wb-note2 mono" dir="ltr">{tiers[pl].evidence}</p>}
                {on && pl === 'ios' && !cfg.bundleId?.trim() && <p className="t-xs text-mute">{L(lang, 'معرّف الحزمة غير محدّد', 'Bundle ID missing')}</p>}
                {on && pl === 'android' && !cfg.packageName?.trim() && <p className="t-xs text-mute">{L(lang, 'اسم الحزمة غير محدّد', 'Package name missing')}</p>}
                <span className="t-xs text-faint">{L(lang, 'حالة التوقيع', 'Signing status')}</span>
                <span className="montage-segment" role="group" aria-label={L(lang, 'توقيع', 'Signing') + ' ' + platformNames[pl]}>
                  <button type="button" data-active={signing === 'missing'} onClick={() => patch({ signing: { ...cfg.signing, [pl]: 'missing' } })}>{L(lang, 'مفقود', 'Missing')}</button>
                  <button type="button" data-active={signing === 'ready'} onClick={() => patch({ signing: { ...cfg.signing, [pl]: 'ready' } })}>{L(lang, 'جاهز', 'Ready')}</button>
                  {signing && (
                    <button type="button" onClick={() => { const next = { ...cfg.signing }; delete next[pl]; patch({ signing: next }) }}>—</button>
                  )}
                </span>
              </div>
            )
          })}
        </div>
        <p className="t-xs text-faint">{L(lang, '«مكتشف» تعني ملفات هدف على القرص — لا بناءً ناجحاً ولا جاهزية متجر. signing=ready يُسجَّل فقط مع بيانات اعتماد حقيقية.', 'Detected means target files on disk — not a successful build or store readiness. Record signing=ready only with real credentials.')}</p>
      </div>
    </div>
  )
}
