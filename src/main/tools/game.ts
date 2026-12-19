import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'fs'
import { dirname, join, relative, resolve, sep } from 'path'
import { parseSceneText, type GameScene } from '../../shared/gameScene'
import { send } from '../bus'
import { inspectGlb } from '../game/glb'
import { createGame, GAME_TEMPLATES, isGameFolder } from '../game/kit'
import { describeReport, fetchAsset, insideRoot, RESOLUTIONS, searchLibrary, type LibraryKind, type LibrarySource, type Resolution } from '../game/library'
import { serveGame } from '../game/server'
import { preview } from '../preview/index'
import { resolvePath } from '../util/index'
import { Tool, fail, ok, schema } from './types'

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'out', 'build'])
const SCAN_CAP = 4000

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
      'Inventory the real project files (3D models, textures, audio, scripts, HTML) with sizes, bounded at 4000 files; optionally limit to a project subfolder with path.',
    schema: schema(
      {
        action: { type: 'string', enum: ['scan'], description: 'scan project files' },
        path: { type: 'string', description: 'Optional subfolder inside the project for scan' }
      },
      ['action']
    ),
    async run(i, ctx) {
      const action = String(i.action ?? '')
      if (action !== 'scan') return fail('action يجب أن يكون scan.')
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
      'Read or write the shared game scene at .agent/game.json — the same file the Stage Workbench Game viewport renders live. Shape: {title, entry, objects:[{id, model (project-relative .glb path like assets/models/x.glb), name, position:[x,y,z], rotation:[x,y,z] radians, scale}]}. Write validates every object (unique ids, in-project model paths, finite transforms) and stores one canonical normalized form: defaults filled once (position/rotation [0,0,0], scale 1).',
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
  },
  {
    name: 'game_create',
    phase: 'acting',
    timeoutMs: 600_000,
    description:
      'Scaffold a playable no-build browser game. classic is a Canvas 2D arcade starter with a lightweight bilingual menu and no external assets. adventure (default) is a stylized third-person game with animated KayKit characters. realistic is a first-person exploration starter with a Poly Haven HDRI, PBR terrain and a scanned prop. Both 3D templates vendor Three.js and Rapier and include reusable lighting, post-processing and gameplay modules. CC0 downloads are recorded in .agent/assets.json. Returns file counts, asset paths and failed downloads. Open the result with game_play. An existing index.html is preserved.',
    schema: schema({
      dir: { type: 'string', description: 'Game folder inside the project, default "." (project root)' },
      template: { type: 'string', enum: [...GAME_TEMPLATES], description: 'classic (Canvas 2D), adventure (stylized 3D, default), or realistic (first-person 3D)' }
    }),
    async run(i, ctx) {
      const dir = String(i.dir ?? '.').trim() || '.'
      try {
        const template = GAME_TEMPLATES.find((item) => item === (i.template ?? 'adventure'))
        if (!template) return fail(`Unknown game template. Available: ${GAME_TEMPLATES.join(', ')}.`)
        const r = await createGame({ cwd: ctx.cwd(), dir, template, signal: ctx.signal })
        send('fs:changed', Date.now())
        const lines = [
          `Game files created in ${r.root} (${template}): ${r.files} kit files (${(r.bytes / 1048576).toFixed(1)}MB).`,
          r.assets.length ? `Assets downloaded (${r.assets.length}): ${r.assets.map((a) => `${a.entry.id} → ${a.gamePath}`).join(', ')}` : '',
          r.failed.length ? `Required assets failed (${r.failed.length}). Retry with game_library action=get and the same dir; then reload the game: ${r.failed.map((f) => `${f.id} at ${f.resolution}: ${f.error}`).join('; ')}` : '',
          'Run it with game_play. Game rules and config live in src/main.js and shared menu styles in style.css.'
        ].filter(Boolean)
        return r.failed.length ? fail(lines.join('\n')) : ok(lines.join('\n'))
      } catch (e) {
        return fail(`game_create failed: ${(e as Error).message}`)
      }
    }
  },
  {
    name: 'game_library',
    phase: 'acting',
    timeoutMs: 300_000,
    description:
      'Free CC0 asset library for games (commercial use, no attribution required). action=search queries KayKit (stylized low-poly: 9 rigged characters with ~76 animation clips each, plus dungeon, city, medieval hex, furniture, restaurant, halloween, space and prototype props) and Poly Haven (photoreal scanned models, HDRI skies/lighting, PBR textures); results are "Powered by Poly Haven" for its entries. action=get downloads one id into the game folder as a single .glb (models), .hdr (HDRI) or a texture folder with _color/_normal/_arm .jpg maps, records source, author and license in .agent/assets.json, and returns the in-game path plus a model report (triangles, size, bounds, animation clip names).',
    schema: schema(
      {
        action: { type: 'string', enum: ['search', 'get'], description: 'search the library or get (download) one asset' },
        query: { type: 'string', description: 'Search words in English, e.g. "pine tree", "skeleton", "sunset", "cobblestone"' },
        kind: { type: 'string', enum: ['model', 'character', 'hdri', 'texture'], description: 'Optional filter for search' },
        source: { type: 'string', enum: ['kaykit', 'polyhaven'], description: 'Optional source filter for search' },
        limit: { type: 'number', description: 'Max search results, 1-40 (default 12)' },
        id: { type: 'string', description: 'Asset id from search, e.g. kaykit/adventures/knight or polyhaven/wooden_crate_01 (get)' },
        resolution: { type: 'string', enum: ['1k', '2k', '4k'], description: 'Texture/HDRI resolution for Poly Haven (default 1k; 2k suits sky backgrounds)' },
        dir: { type: 'string', description: 'Game folder inside the project, default "."' }
      },
      ['action']
    ),
    async run(i, ctx) {
      const action = String(i.action ?? '')
      try {
        if (action === 'search') {
          const query = String(i.query ?? '').trim()
          const limit = Math.min(40, Math.max(1, Number(i.limit) || 12))
          const hits = await searchLibrary({ query, kind: i.kind as LibraryKind | undefined, source: i.source as LibrarySource | undefined, limit, signal: ctx.signal })
          if (!hits.length) return ok(`No library assets match "${query}". Try broader English words (e.g. "tree" instead of "palm tree") or another kind.`)
          const credit = hits.some((h) => h.source === 'polyhaven') ? '\nPoly Haven results: Powered by Poly Haven (polyhaven.com), CC0.' : ''
          return ok(hits.map((h) => `${h.id} [${h.kind}] ${h.name} — ${h.detail}${h.tags.length ? ` — tags: ${h.tags.join(', ')}` : ''}`).join('\n') + credit)
        }
        if (action !== 'get') return fail('action must be search or get.')
        const id = String(i.id ?? '').trim()
        if (!id) return fail('get needs id from a search result.')
        const resolution = (RESOLUTIONS as readonly string[]).includes(String(i.resolution)) ? (i.resolution as Resolution) : '1k'
        const r = await fetchAsset({ cwd: ctx.cwd(), gameDir: String(i.dir ?? '.').trim() || '.', id, resolution, signal: ctx.signal })
        return ok([
          `Downloaded ${r.entry.name} (${r.entry.kind}, ${r.entry.license}, by ${r.entry.author}).`,
          `In-game path: ./${r.gamePath}${r.files.length > 1 ? ` — files: ${r.files.join(', ')}` : ''}`,
          `Project path: ${r.entry.path}`,
          r.report ? describeReport(r.report) : ''
        ].filter(Boolean).join('\n'))
      } catch (e) {
        return fail(`game_library ${action} failed: ${(e as Error).message}`)
      }
    }
  },
  {
    name: 'game_inspect',
    parallel: true,
    description:
      'Inspect a .glb model inside the project without rendering it: file size, triangles, vertices, mesh instances, materials, embedded texture sizes, whether it is skinned, every animation clip name with duration, axis-aligned bounds in model units (size x × y × z) and required glTF extensions.',
    schema: schema({ path: { type: 'string', description: 'Project-relative or absolute path of a .glb file' } }, ['path']),
    async run(i, ctx) {
      const raw = String(i.path ?? '').trim()
      if (!raw) return fail('path is required.')
      const abs = resolvePath(ctx.cwd(), raw)
      if (!existsSync(abs) || !statSync(abs).isFile()) return fail(`File not found: ${abs}`)
      try {
        return ok(`${abs}\n${describeReport(inspectGlb(readFileSync(abs)))}`)
      } catch (e) {
        return fail(`${abs} could not be read as GLB: ${(e as Error).message}`)
      }
    }
  },
  {
    name: 'game_play',
    phase: 'testing',
    description:
      'Serve a game folder over a local HTTP server bound to 127.0.0.1 (correct MIME types for .js/.wasm/.glb/.hdr, dot-folders such as .agent are not served) and open it in the preview pane, so ES modules, importmaps and asset fetches work as they do on a real web host. Returns the URL plus console and network errors seen while loading; the preview browser tools (browser_press, browser_click, visual_check, browser_console, browser_eval) then drive the running game, whose state is exposed on window.__game.',
    schema: schema({ dir: { type: 'string', description: 'Game folder inside the project containing index.html, default "."' } }),
    async run(i, ctx) {
      let root: string
      try {
        root = insideRoot(resolve(ctx.cwd()), String(i.dir ?? '.').trim() || '.')
      } catch (e) {
        return fail((e as Error).message)
      }
      if (!isGameFolder(root)) return fail(`No index.html in ${root}. Create the game with game_create or point dir at the folder holding index.html.`)
      const url = await serveGame(root)
      const conflict = preview.claim(ctx.sessionId)
      if (conflict) return fail(conflict)
      const r = await preview.load(url, 30000, ctx.signal)
      const logs = preview.getLogs()
      const errs = logs.console.filter((c) => c.level === 'error')
      const report = [
        `Serving ${root} at ${url}`,
        r.partial ? r.message : '',
        errs.length ? `Console errors (${errs.length}):\n${errs.slice(0, 8).map((e) => '  ' + e.text).join('\n')}` : 'No console errors during load.',
        logs.network.length ? `Network errors:\n  ${logs.network.slice(0, 8).join('\n  ')}` : ''
      ].filter(Boolean).join('\n')
      return r.ok ? ok(report) : fail(`Preview failed to load ${url}: ${r.message}\n${report}`)
    }
  }
]
