import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'fs'
import { dirname, join, relative, resolve, sep } from 'path'
import { parseSceneText, type GameScene } from '../../shared/gameScene'
import { send } from '../bus'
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
      'Read or write the shared game scene at .agent/game.json — the same file the Stage Workbench Game viewport renders live. Shape: {title, entry, objects:[{id, model (project-relative .glb path like public/models/x.glb), name, position:[x,y,z], rotation:[x,y,z] radians, scale}]}. Write validates every object (unique ids, in-project model paths, finite transforms) and stores one canonical normalized form: defaults filled once (position/rotation [0,0,0], scale 1).',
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
