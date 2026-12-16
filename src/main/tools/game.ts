import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'fs'
import { randomBytes } from 'crypto'
import { dirname, join, relative, resolve, sep } from 'path'
import electronPkg from 'electron'
import { parseSceneText, type GameScene, type GameStockItem } from '../../shared/gameScene'
import { send } from '../bus'
import { assetUrlFor } from './montage'
import { Tool, fail, ok, schema } from './types'

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'out', 'build'])
const SCAN_CAP = 4000
const MODELS_REL = join('public', 'models')

function stockDir(): string {
  const override = String(process.env['PILOT_GAME_STOCK_DIR'] ?? '').trim()
  if (override) return override
  const candidates: string[] = []
  const resourcesPath = (process as { resourcesPath?: string }).resourcesPath
  if (resourcesPath) candidates.push(join(resourcesPath, 'game-stock'))
  try {
    const appPath = (electronPkg as { app?: { getAppPath?: () => string } })?.app?.getAppPath?.()
    if (appPath) {
      candidates.push(join(appPath, 'assets', 'game-stock'))
      candidates.push(join(appPath.replace(/app\.asar(\.unpacked)?$/, 'app.asar.unpacked'), 'assets', 'game-stock'))
    }
  } catch {}
  candidates.push(join(process.cwd(), 'assets', 'game-stock'))
  for (const c of candidates) {
    try { if (existsSync(join(c, 'manifest.json'))) return c } catch {}
  }
  return candidates[0] ?? join(process.cwd(), 'assets', 'game-stock')
}

const SAFE_SEG = /^[a-z0-9-]+$/
const SAFE_ID = /^[a-zA-Z0-9-]+$/

export function listStock(): GameStockItem[] {
  try {
    const raw = JSON.parse(readFileSync(join(stockDir(), 'manifest.json'), 'utf8')) as unknown
    if (!Array.isArray(raw)) return []
    const out: GameStockItem[] = []
    const seenIds = new Set<string>()
    for (const entry of raw) {
      if (!entry || typeof entry !== 'object') continue
      const e = entry as Record<string, unknown>
      const id = typeof e.id === 'string' ? e.id : ''
      const category = typeof e.category === 'string' ? e.category : ''
      const fileRaw = typeof e.file === 'string' ? e.file.replace(/\\/g, '/').split('/').pop() ?? '' : ''
      if (!SAFE_ID.test(id) || !SAFE_SEG.test(category) || !fileRaw.toLowerCase().endsWith('.glb')) continue
      if (seenIds.has(id)) continue
      seenIds.add(id)
      const description = typeof e.description === 'string' && e.description.trim() ? e.description.trim().slice(0, 500) : undefined
      const tags = Array.isArray(e.tags)
        ? e.tags.filter((t): t is string => typeof t === 'string' && !!t.trim()).map((t) => t.trim().toLowerCase().slice(0, 48)).slice(0, 48)
        : []
      out.push({
        id,
        name: typeof e.name === 'string' && e.name ? e.name : id,
        category,
        file: fileRaw,
        rigged: e.rigged === true,
        animations: Array.isArray(e.animations) ? e.animations.filter((a): a is string => typeof a === 'string') : [],
        license: typeof e.license === 'string' && e.license ? e.license : 'CC0 1.0',
        source: typeof e.source === 'string' && e.source ? e.source : 'bundled stock',
        description,
        tags
      })
    }
    return out
  } catch {
    return []
  }
}

export function stockFileFor(id: string): { item: GameStockItem; abs: string } | null {
  const item = listStock().find((i) => i.id === id)
  if (!item) return null
  const root = resolve(stockDir())
  const abs = resolve(join(root, item.category, item.file))
  if (abs !== root && !abs.startsWith(`${root}${sep}`)) return null
  try {
    return statSync(abs).isFile() ? { item, abs } : null
  } catch {
    return null
  }
}

export interface StockSearchHit {
  item: GameStockItem
  score: number
}

const SEARCH_STOPWORDS = new Set(['a', 'an', 'the', 'of', 'for', 'with', 'and', 'or', 'to', 'in', 'on', 'at', 'by', 'model', 'models', '3d', 'low', 'poly', 'low-poly', 'asset', 'assets', 'thing', 'stuff', 'something', 'any', 'not', 'no', 'is', 'are', 'was', 'be', 'this', 'that', 'it', 'my', 'your', 'we', 'you', 'i', 'me', 'can', 'will', 'should', 'would', 'please', 'want', 'need', 'find', 'show', 'give', 'get', 'make'])

interface StockIndexEntry {
  item: GameStockItem
  nameWords: string[]
  idWords: string[]
  tagSet: Set<string>
  desc: string
  source: string
  anims: string[]
}

function stockIndex(): StockIndexEntry[] {
  return listStock().map((item) => ({
    item,
    nameWords: item.name.toLowerCase().split(/[^a-z0-9']+/).filter(Boolean),
    idWords: item.id.toLowerCase().split('-').filter(Boolean),
    tagSet: new Set(item.tags ?? []),
    desc: (item.description ?? '').toLowerCase(),
    source: item.source.toLowerCase(),
    anims: item.animations.map((a) => a.toLowerCase())
  }))
}

function tokenStrength(entry: StockIndexEntry, token: string): number {
  let strength = 0
  if (entry.nameWords.includes(token)) strength += 6
  else if (token.length >= 3 && entry.nameWords.some((w) => w.length >= 3 && (w.includes(token) || token.includes(w)))) strength += 3
  if (entry.idWords.includes(token)) strength += 5
  if (entry.tagSet.has(token)) strength += 4
  else if (token.length >= 3 && [...entry.tagSet].some((t) => t.includes(token))) strength += 2
  if (entry.item.category === token) strength += 3
  if (token.length >= 3 && entry.desc.includes(token)) strength += 2
  if (entry.source.includes(token)) strength += 1
  if (entry.anims.some((a) => a === token)) strength += 3
  return strength
}

export function searchStock(query: string, limit = 40): StockSearchHit[] {
  const raw = String(query ?? '').toLowerCase().split(/[^a-z0-9']+/).filter(Boolean)
  const meaningful = raw.filter((t) => !SEARCH_STOPWORDS.has(t))
  const tokens = meaningful.length ? meaningful : raw
  if (!tokens.length) return []
  const index = stockIndex()
  const active = tokens.filter((token) => index.some((entry) => tokenStrength(entry, token) > 0))
  if (!active.length) return []
  const hits: StockSearchHit[] = []
  for (const entry of index) {
    let score = 0
    let matched = 0
    for (const token of active) {
      const strength = tokenStrength(entry, token)
      if (strength > 0) matched++
      score += strength
    }
    const enough = matched === active.length || (active.length >= 4 && matched >= active.length - 1)
    if (score > 0 && enough) hits.push({ item: entry.item, score })
  }
  hits.sort((a, b) => b.score - a.score || a.item.name.localeCompare(b.item.name))
  return hits.slice(0, Math.max(1, Math.min(100, limit)))
}

const stockPreviewPending = new Map<string, { resolve: (v: string | null) => void; timer: ReturnType<typeof setTimeout> }>()

export function resolveStockPreview(requestId: string, dataB64: string): boolean {
  const pending = stockPreviewPending.get(requestId)
  if (!pending) return false
  stockPreviewPending.delete(requestId)
  clearTimeout(pending.timer)
  pending.resolve(typeof dataB64 === 'string' && dataB64.trim() ? dataB64 : null)
  return true
}

export async function requestStockPreview(id: string): Promise<{ ok: true; data: string; item: GameStockItem } | { ok: false; message: string }> {
  const found = stockFileFor(String(id ?? '').trim())
  if (!found) return { ok: false, message: `مجسّم مخزون غير معروف: ${id} — ابحث بـ game_assets action=search query=... أو اعرض المخزون بـ game_assets action=list.` }
  const url = assetUrlFor(found.abs)
  const requestId = randomBytes(9).toString('hex')
  const data = await new Promise<string | null>((res) => {
    const timer = setTimeout(() => {
      stockPreviewPending.delete(requestId)
      res(null)
    }, 45000)
    stockPreviewPending.set(requestId, { resolve: res, timer })
    send('game:stockPreview', { requestId, id: found.item.id, url })
  })
  if (!data) return { ok: false, message: `تعذّر تصيير معاينة المجسّم ${found.item.id} — الواجهة لم ترد خلال المهلة أو فشل العارض ثلاثي الأبعاد. أعد المحاولة بعد فتح ورشة الألعاب أو المونتاج مرة واحدة.` }
  return { ok: true, data, item: found.item }
}

export function importStockFile(cwd: string, id: string): { ok: boolean; message: string; rel?: string } {
  const found = stockFileFor(String(id ?? '').trim())
  if (!found) return { ok: false, message: `مجسم مخزون غير معروف: ${id} — اعرض المخزون بـ game_assets action=list ثم انسخ id كما هو.` }
  try {
    const fd = openSync(found.abs, 'r')
    const head = Buffer.alloc(4)
    const read = readSync(fd, head, 0, 4, 0)
    closeSync(fd)
    if (read < 4 || head.toString('latin1') !== 'glTF') return { ok: false, message: `ملف المخزون تالف (لا يحمل بصمة glTF صالحة): ${found.item.id} — لم يُنسخ شيء.` }
  } catch (e) {
    return { ok: false, message: `تعذّر قراءة ملف المخزون ${found.item.id}: ${(e as Error).message}` }
  }
  const destDir = resolve(join(cwd, MODELS_REL))
  const destAbs = resolve(join(destDir, found.item.file))
  if (!destAbs.startsWith(`${destDir}${sep}`)) return { ok: false, message: `مسار وجهة غير آمن للمجسم: ${found.item.id}` }
  const tmp = `${destAbs}.tmp-${process.pid}`
  try {
    mkdirSync(destDir, { recursive: true })
    copyFileSync(found.abs, tmp)
    renameSync(tmp, destAbs)
  } catch (e) {
    try { rmSync(tmp, { force: true }) } catch {}
    return { ok: false, message: `تعذّر استيراد المجسم ${found.item.id} إلى ${destAbs}: ${(e as Error).message}` }
  }
  const rel = `${MODELS_REL.replace(/\\/g, '/')}/${found.item.file}`
  send('fs:changed', Date.now())
  return { ok: true, message: `نُسخ المجسم إلى ${rel} (${found.item.name}، ${found.item.license}، المصدر: ${found.item.source})`, rel }
}

function walkFiles(base: string, rel = '', depth = 0, out: string[] = [], flag: { truncated: boolean; depth: boolean } = { truncated: false, depth: false }): string[] {
  if (depth > 6) { flag.depth = true; return out }
  if (out.length > SCAN_CAP) { flag.truncated = true; return out }
  const abs = rel ? join(base, rel) : base
  let entries: string[] = []
  try {
    entries = readdirSync(abs, { withFileTypes: true }).map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
  } catch {
    return out
  }
  for (const name of entries) {
    const childRel = rel ? `${rel}/${name.replace(/\/$/, '')}` : name.replace(/\/$/, '')
    if (name.endsWith('/')) {
      if (!SKIP_DIRS.has(name.slice(0, -1))) walkFiles(base, childRel, depth + 1, out, flag)
    } else {
      out.push(childRel)
      if (out.length > SCAN_CAP) { flag.truncated = true; return out }
    }
  }
  return out
}

function sizeOf(abs: string): number {
  try { return statSync(abs).size } catch { return 0 }
}

function kb(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)}MB` : `${Math.max(1, Math.round(bytes / 1024))}KB`
}

export const GAME_STATE_REL = join('.agent', 'game.json')

export function gameScenePath(cwd: string): string {
  return join(cwd, GAME_STATE_REL)
}

export type ReadSceneResult =
  | { state: 'ok'; value: GameScene; raw: string }
  | { state: 'missing'; message: string }
  | { state: 'error'; message: string }

export function readSceneFile(cwd: string): ReadSceneResult {
  const target = gameScenePath(cwd)
  if (!existsSync(target)) return { state: 'missing', message: `لا يوجد ملف مشهد بعد في ${target}. أنشئه بـ game_scene action=write بمحتوى JSON كامل.` }
  let size = 0
  try {
    const st = statSync(target)
    if (!st.isFile()) return { state: 'error', message: `ملف المشهد في ${target} ليس ملفاً منتظماً — أصلحه بـ game_scene action=write.` }
    size = st.size
  } catch {
    return { state: 'error', message: `تعذّر قراءة ملف المشهد في ${target}.` }
  }
  if (size > 8_000_000) return { state: 'error', message: `ملف المشهد في ${target} ضخم جداً (${size} بايت) — الحد 8000000 بايت؛ لم يُقرأ.` }
  const raw = readFileSync(target, 'utf8')
  const parsed = parseSceneText(raw)
  if (!parsed.ok) return { state: 'error', message: `مشهد اللعبة الموجود تالف أو غير صالح: ${parsed.error} — أصلحه بـ game_scene action=write بمحتوى صالح؛ لم يُمسّ الملف.` }
  return { state: 'ok', value: parsed.value, raw }
}

export function writeSceneFile(cwd: string, content: string): { ok: boolean; message: string } {
  const parsed = parseSceneText(content)
  if (!parsed.ok) return { ok: false, message: `مشهد غير صالح: ${parsed.error}` }
  const target = gameScenePath(cwd)
  const tmp = `${target}.tmp-${process.pid}`
  try {
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(tmp, JSON.stringify(parsed.value, null, 2), 'utf8')
    renameSync(tmp, target)
  } catch (e) {
    try { rmSync(tmp, { force: true }) } catch {}
    return { ok: false, message: `تعذّر حفظ مشهد اللعبة في ${target}: ${(e as Error).message}` }
  }
  send('fs:changed', Date.now())
  return { ok: true, message: `حُفظ مشهد اللعبة في ${target} (${parsed.value.objects.length} عناصر)` }
}

export const gameTools: Tool[] = [
  {
    name: 'game_assets',
    description:
      'Manage 3D content. action=list shows the built-in CC0 stock catalog (id, name, category, animated clips) bundled with the app — no download at runtime; optionally filter by category. action=search finds stock models by natural words (e.g. "dinosaur walking", "wooden chair", "red car") over the per-model description/tags index and returns ranked matches with ids and descriptions — use it to find a suitable model instead of browsing all 710. action=preview renders one stock model by id to a PNG still on a turntable and returns it as an image so vision models can inspect it visually before choosing. action=import copies one stock model by id into public/models/ of the project and returns its project-relative path to load in code. action=scan inventories real project files (models/textures/audio/scripts with sizes, bounded at 4000 files).',
    schema: schema(
      {
        action: { type: 'string', enum: ['list', 'search', 'preview', 'import', 'scan'], description: 'list/browse stock, search stock by description words, preview one stock model as an image, import one stock model into the project, or scan project files' },
        id: { type: 'string', description: 'Stock model id (required for import and preview)' },
        query: { type: 'string', description: 'Search words for action=search (required; e.g. "dinosaur", "animated walk", "wooden chair")' },
        category: { type: 'string', description: 'Optional stock category filter for list' },
        path: { type: 'string', description: 'Optional subfolder inside the project for scan' }
      },
      ['action']
    ),
    async run(i, ctx) {
      const action = String(i.action ?? '')
      if (action === 'list') {
        const cat = String(i.category ?? '').trim()
        const items = listStock().filter((it) => !cat || it.category === cat)
        if (!items.length) return ok(cat ? `لا مجسمات في فئة ${cat}. الفئات المتاحة: ${[...new Set(listStock().map((x) => x.category))].join(' | ')}` : 'مخزون المجسمات فارغ أو غير مثبّت مع التطبيق.')
        const byCat = new Map<string, GameStockItem[]>()
        for (const it of items) byCat.set(it.category, [...(byCat.get(it.category) ?? []), it])
        const lines = [`مخزون مدمج: ${items.length} مجسماً CC0 (${[...byCat.keys()].join(' | ')}) — انسخ بـ game_assets action=import id=...`]
        for (const [c, list] of byCat) {
          lines.push(`[${c}]`)
          for (const it of list) lines.push(`  ${it.id} — ${it.name}${it.rigged ? ` (متحرك: ${it.animations.join(', ') || 'بدون مقاطع مسماة'})` : ''}`)
        }
        return ok(lines.join('\n'))
      }
      if (action === 'search') {
        const query = String(i.query ?? '').trim()
        if (!query) return fail('حدّد query: كلمات بحث مثل "dinosaur" أو "animated walk" أو "wooden chair".')
        const hits = searchStock(query)
        if (!hits.length) return ok(`لا نتائج لـ "${query}" في مخزون المجسمات (${listStock().length} مجسماً مدمجاً). جرّب كلمات أبسط أو تصفّح الفئات بـ game_assets action=list.`)
        const lines = [`نتائج البحث عن "${query}": ${hits.length} مجسماً (الأعلى مطابقة أولاً) — عاين أي واحد بـ game_assets action=preview id=...`]
        for (const hit of hits) {
          const it = hit.item
          lines.push(`  ${it.id} — ${it.name} [${it.category}]${it.rigged ? ' (متحرك)' : ''} — ${it.description ?? it.source}${it.animations.length ? ` | حركات: ${it.animations.slice(0, 8).join(', ')}` : ''}`)
        }
        return ok(lines.join('\n'))
      }
      if (action === 'preview') {
        const id = String(i.id ?? '').trim()
        if (!id) return fail('حدّد id: معرّف المجسّم للمعاينة (ابحث عنه بـ action=search).')
        const r = await requestStockPreview(id)
        if (!r.ok) return fail(r.message)
        return ok(`معاينة المجسّم ${r.item.name} (${r.item.id}، ${r.item.category}) — ${r.item.description ?? r.item.source}`, [{ mediaType: 'image/png', data: r.data }])
      }
      if (action === 'import') {
        const r = importStockFile(ctx.cwd(), String(i.id ?? ''))
        return r.ok && r.rel ? ok(`${r.message}\nحمّله في الكود بـ: ${r.rel}`) : fail(r.message)
      }
      if (action !== 'scan') return fail('action يجب أن يكون list أو search أو preview أو import أو scan.')
      const cwd = resolve(ctx.cwd())
      const rel = String(i.path ?? '').trim()
      const base = rel ? resolve(cwd, rel) : cwd
      const relToBase = relative(cwd, base)
      if (relToBase === '..' || relToBase.startsWith(`..${sep}`)) return fail(`المسار خارج المشروع: ${base} — امسح مجلداً داخل المشروع فقط.`)
      if (!existsSync(base)) return fail(`المجلد غير موجود: ${base}`)
      if (!statSync(base).isDirectory()) return fail(`المسار ليس مجلداً: ${base} — حدّد مجلداً داخل المشروع.`)
      try {
        const realBase = realpathSync(base)
        const realCwd = realpathSync(cwd)
        const realRel = relative(realCwd, realBase)
        if (realRel === '..' || realRel.startsWith(`..${sep}`)) return fail(`المسار خارج المشروع: ${base} — امسح مجلداً داخل المشروع فقط.`)
      } catch {
        return fail(`المجلد غير موجود: ${base}`)
      }
      const flag = { truncated: false, depth: false }
      const files = walkFiles(base, '', 0, [], flag).slice(0, SCAN_CAP)
      const sized = files.map((f) => ({ rel: relToBase && relToBase !== '.' ? `${relToBase.replace(/\\/g, '/')}/${f}` : f, size: sizeOf(join(base, f)) }))
      const group = (re: RegExp) => sized.filter((f) => re.test(f.rel))
      const show = (label: string, list: Array<{ rel: string; size: number }>) => {
        if (!list.length) return `${label}: 0`
        const total = list.reduce((s, f) => s + f.size, 0)
        const biggest = [...list].sort((a, b) => b.size - a.size).slice(0, 30)
        return `${label}: ${list.length} (إجمالي ${kb(total)})\n${biggest.map((f) => `  ${f.rel} (${kb(f.size)})`).join('\n')}${list.length > 30 ? `\n  … و${list.length - 30} أخرى` : ''}`
      }
      return ok([
        show('نماذج ثلاثية الأبعاد', group(/\.(glb|gltf|fbx|obj)$/i)),
        show('خامات وصور', group(/\.(png|jpe?g|webp|avif|ktx2|tga)$/i)),
        show('صوتيات', group(/\.(mp3|wav|ogg|opus|m4a|flac)$/i)),
        show('ملفات برمجية', group(/\.(ts|tsx|js|jsx|mjs|cjs)$/i)),
        show('صفحات HTML', group(/\.html?$/i)),
        `إجمالي الملفات الممسوحة: ${files.length}${flag.truncated ? ` — تحذير: بُلغ سقف المسح (${SCAN_CAP} ملف)؛ القائمة ناقصة، ضيّق path لمجلد أصول محدد.` : ''}${flag.depth ? ' — تحذير: توجد مجلدات أعمق من 6 مستويات لم تُمسح فالقائمة ناقصة؛ ضيّق path لمجلد أصول محدد.' : ''}`
      ].join('\n'))
    }
  },
  {
    name: 'game_scene',
    description:
      'Read or write the shared game scene at .agent/game.json — the same file the Stage Workbench Game viewport renders live. Shape: {title, entry, objects:[{id, model (project-relative .glb path like public/models/x.glb), name, position:[x,y,z], rotation:[x,y,z] radians, scale}]}. Write validates every object (unique ids, in-project model paths, finite transforms) and stores one canonical normalized form: defaults filled once (position/rotation [0,0,0], scale 1). Import models first with game_assets action=import.',
    schema: schema(
      {
        action: { type: 'string', enum: ['read', 'write'], description: 'read returns the scene JSON; write saves content' },
        content: { type: 'string', maxLength: 300000, description: 'Full scene JSON text (required for write)' }
      },
      ['action']
    ),
    async run(i, ctx) {
      const action = String(i.action ?? '')
      if (action === 'read') {
        const r = readSceneFile(ctx.cwd())
        if (r.state === 'ok') return ok(r.raw)
        if (r.state === 'missing') return ok(r.message)
        return fail(r.message)
      }
      if (action !== 'write') return fail('action يجب أن يكون read أو write.')
      const content = String(i.content ?? '')
      if (!content.trim()) return fail('حدّد content: نص JSON الكامل للمشهد.')
      const r = writeSceneFile(ctx.cwd(), content)
      if (r.ok) send('ui:focus', 'workbench:game')
      return r.ok ? ok(r.message) : fail(r.message)
    }
  }
]
