import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync, appendFileSync, lstatSync, openSync, readSync, closeSync, fsyncSync, renameSync, unlinkSync, rmSync, realpathSync } from 'fs'
import { readdir, readFile, stat } from 'fs/promises'
import { basename, join, parse, relative, resolve, sep } from 'path'
import type { ProjectInfo } from '@shared/types'
import { db } from '../store/db'
import { getSettings } from '../store/providers'
import { redact } from '../logger'
import { commitMessageArgs, errMsg, exec, safeCommitMessage, slugify, uid, type ExecResult } from '../util/index'
import { isSensitivePath } from '../util/sensitive'

export interface GitOutcome { code: number; text: string }

const gitFailure = (prefix: string, r: ExecResult): GitOutcome => ({
  code: r.code,
  text: `${prefix}: ${redact((r.stderr || r.stdout).trim()).slice(0, 300)}`
})

const GIT_ID = ['-c', 'user.name=Pilot', '-c', 'user.email=agent@nt.local']

const SECRET_IGNORE_PATTERNS = ['.env', '.env.*', '*.pem', '*.key', '*.pfx', '*.p12', 'id_rsa*', 'id_ed25519*', '*.kdbx', 'wallet.dat', '*_credentials*', 'auth.json']
const DEFAULT_GITIGNORE = ['node_modules', 'dist', 'build', '.next', '__pycache__', '.venv', ...SECRET_IGNORE_PATTERNS, '.agent/log.jsonl']

const safeGitArgs = (dir: string, args: string[]): string[] => ['--work-tree', resolve(dir), '-c', 'core.fsmonitor=false', ...args]

interface PorcelainEntry { x: string; y: string; path: string; origPath?: string }

function parsePorcelainZ(out: string): PorcelainEntry[] {
  const fields = out.split('\0')
  const entries: PorcelainEntry[] = []
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i]
    if (!f) continue
    const p = f.slice(3)
    if ((f[0] === 'R' || f[0] === 'C') && i + 1 < fields.length) entries.push({ x: f[0], y: f[1] ?? ' ', path: p, origPath: fields[++i] })
    else entries.push({ x: f[0] ?? ' ', y: f[1] ?? ' ', path: p })
  }
  return entries
}

const entryPaths = (e: PorcelainEntry): string[] => (e.origPath ? [e.path, e.origPath] : [e.path])

const isSymlink = (p: string): boolean => {
  try { return lstatSync(p).isSymbolicLink() } catch { return false }
}

const isExistingDir = (dir: string): boolean => {
  try { return !!dir && statSync(dir).isDirectory() } catch { return false }
}

function writeFileAtomicSync(file: string, data: string): void {
  const tmp = `${file}.tmp-${uid().slice(0, 8)}`
  try {
    const fd = openSync(tmp, 'w')
    try { writeFileSync(fd, data); fsyncSync(fd) } finally { closeSync(fd) }
    renameSync(tmp, file)
  } catch (e) {
    try { unlinkSync(tmp) } catch {}
    throw e
  }
}

const agentWriteFile = (dir: string, name: string): string | null => {
  if (isSymlink(join(dir, '.agent'))) return null
  const f = join(dir, '.agent', name)
  return isSymlink(f) ? null : f
}

function readTextPrefix(f: string, maxBytes: number): string {
  const fd = openSync(f, 'r')
  try {
    const buf = Buffer.alloc(maxBytes)
    const n = readSync(fd, buf, 0, maxBytes, 0)
    return buf.subarray(0, n).toString('utf8')
  } finally { closeSync(fd) }
}

function readCappedText(f: string, cap = 1_000_000): string {
  try { return statSync(f).size <= cap ? readFileSync(f, 'utf8') : '' } catch { return '' }
}

const canonicalDir = (dir: string): string => {
  const abs = resolve(dir)
  try {
    const r = realpathSync(abs)
    return r.startsWith('\\\\?\\UNC\\') ? '\\\\' + r.slice(8) : r.startsWith('\\\\?\\') ? r.slice(4) : r
  } catch { return abs }
}

const sameDir = (a: string, b: string): boolean => {
  const na = canonicalDir(a)
  const nb = canonicalDir(b)
  return process.platform === 'win32' ? na.toLowerCase() === nb.toLowerCase() : na === nb
}

const slugTaken = (slug: string): boolean => db().all<ProjectInfo>('projects').some((p) => p.slug === slug)

const isEn = (): boolean => getSettings().language === 'en'

const dirLocks = new Map<string, Promise<unknown>>()

function serialized<T>(dir: string, fn: () => Promise<T>): Promise<T> {
  const key = process.platform === 'win32' ? resolve(dir).toLowerCase() : resolve(dir)
  const prev: Promise<unknown> = dirLocks.get(key) ?? Promise.resolve()
  const run = prev.catch(() => undefined).then(fn)
  dirLocks.set(key, run.catch(() => undefined))
  return run
}

const AGENT_CACHE_TTL_MS = 3000

interface AgentFileEntry { text: string; mtimeMs: number; at: number }
const agentFileCache = new Map<string, AgentFileEntry>()

export function ensureRoot(): string {
  const root = getSettings().workspaceRoot
  if (!root || !root.trim()) throw new Error('مسار مساحة العمل غير مضبوط في الإعدادات.')
  if (existsSync(root) && !statSync(root).isDirectory()) throw new Error(`مسار مساحة العمل ليس مجلداً: ${root}`)
  mkdirSync(root, { recursive: true })
  return root
}

export const listProjects = (): ProjectInfo[] =>
  db().all<ProjectInfo>('projects').filter((p) => p.deleted !== true).sort((a, b) => Number(b.pinned === true) - Number(a.pinned === true) || b.updatedAt - a.updatedAt)

export const listRemovedProjects = (): ProjectInfo[] =>
  db().all<ProjectInfo>('projects').filter((p) => p.deleted === true).sort((a, b) => b.updatedAt - a.updatedAt)

let projectListCache: { list: ProjectInfo[]; at: number } | null = null

const invalidateProjectList = () => { projectListCache = null }

export function cachedProjectList(): ProjectInfo[] {
  const now = Date.now()
  if (projectListCache && now - projectListCache.at < AGENT_CACHE_TTL_MS) return projectListCache.list.map((p) => ({ ...p }))
  const list = listProjects()
  projectListCache = { list, at: now }
  return list.map((p) => ({ ...p }))
}

export const getProject = (id: string) => db().get<ProjectInfo>('projects', id)
export const findBySlug = (slug: string) => listProjects().find((p) => p.slug === slug || p.name === slug)

export function touchProject(id: string) {
  const p = getProject(id)
  if (p && p.deleted !== true) db().put('projects', id, { ...p, updatedAt: Date.now() })
  invalidateProjectList()
}

export function deleteProject(id: string): { removed: boolean } {
  const p = getProject(id)
  if (!p || p.deleted === true) return { removed: false }
  db().put('projects', id, { ...p, deleted: true, updatedAt: Date.now() })
  invalidateProjectList()
  return { removed: true }
}

export function restoreProject(id: string): ProjectInfo | null {
  const p = getProject(id)
  if (!p) return null
  const restored = { ...p, deleted: false, updatedAt: Date.now() }
  db().put('projects', id, restored)
  invalidateProjectList()
  return restored
}

export function purgeProject(id: string): { purged: boolean } {
  const p = getProject(id)
  if (!p || p.deleted !== true) return { purged: false }
  db().del('projects', id)
  invalidateProjectList()
  return { purged: true }
}

export function setProjectPinned(id: string, pinned: boolean): ProjectInfo | null {
  const p = getProject(id)
  if (!p) return null
  const next = { ...p, pinned: pinned === true }
  db().put('projects', id, next)
  invalidateProjectList()
  return next
}

export function importProject(dir: string): ProjectInfo {
  if (!dir || typeof dir !== 'string' || !dir.trim()) throw new Error('مجلد المشروع مطلوب.')
  const abs = resolve(dir)
  let st: ReturnType<typeof statSync>
  try { st = statSync(abs) } catch { throw new Error(`مجلد المشروع غير موجود: ${dir}`) }
  if (!st.isDirectory()) throw new Error(`المسار ليس مجلداً: ${dir}`)
  const canon = canonicalDir(abs)
  if (parse(canon).root === canon) throw new Error('لا يمكن استيراد جذر القرص كمشروع.')
  const agentDir = join(canon, '.agent')
  if (isSymlink(agentDir)) throw new Error('مجلد .agent رابط رمزي — أزله قبل الاستيراد حتى لا تُكتب ملفات المشروع خارجه.')
  const known = db().all<ProjectInfo>('projects').find((p) => p.dir && sameDir(p.dir, canon))
  if (known) {
    if (known.deleted === true) return restoreProject(known.id) ?? known
    return known
  }
  const name = basename(canon) || canon
  try { mkdirSync(agentDir, { recursive: true }) } catch (e) { throw new Error(`تعذّر إنشاء مجلد .agent في المشروع: ${errMsg(e)}`) }
  const baseSlug = slugify(name)
  let slug = baseSlug
  for (let i = 2; slugTaken(slug); i++) slug = `${baseSlug}-${i}`
  const now = Date.now()
  const project: ProjectInfo = { id: uid('prj_'), slug, name, description: '', stack: '', dir: canon, createdAt: now, updatedAt: now }
  db().put('projects', project.id, project)
  invalidateProjectList()
  return project
}

async function hasGit(): Promise<boolean> {
  return (await exec('git', ['--version'], { shell: process.platform === 'win32' })).code === 0
}

export async function createProject(input: { name: string; slug?: string; description: string; stack: string }): Promise<{ project: ProjectInfo; git: boolean }> {
  if (!input.name || !String(input.name).trim()) throw new Error('اسم المشروع مطلوب.')
  const root = ensureRoot()
  let base = slugify(input.slug || input.name)
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(base)) base = `${base}-project`
  let slug = base
  let dir = join(root, slug)
  for (let i = 2; ; i++) {
    dir = join(root, slug)
    if (!existsSync(dir) && !slugTaken(slug)) {
      try { mkdirSync(dir); break } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
      }
    }
    slug = `${base}-${i}`
  }
  const now = Date.now()
  const project: ProjectInfo = { id: uid('prj_'), slug, name: input.name, description: input.description, stack: input.stack, dir, createdAt: now, updatedAt: now }
  try {
    db().put('projects', project.id, project)
    invalidateProjectList()
    mkdirSync(join(dir, '.agent'), { recursive: true })
    writeFileSync(
      join(dir, '.agent', 'PROJECT.md'),
      `# ${input.name}\n\n## الوصف\n${input.description}\n\n## المكدس التقني\n${input.stack}\n\n## هوية التصميم\n(تُملأ قبل كتابة الواجهة: الألوان، الخطوط، فكرة التخطيط)\n\n## القرارات\n- ${new Date().toISOString().slice(0, 10)}: بدء المشروع.\n\n## طريقة التشغيل\n(تُملأ بعد أول تشغيل ناجح)\n`
    )
    writeFileSync(join(dir, '.agent', 'TODO.md'), '# المهام\n\n(لا مهام بعد)\n')
    writeFileSync(join(dir, '.agent', 'memory.json'), JSON.stringify({ facts: {} }, null, 2))
    writeFileSync(join(dir, '.agent', 'log.jsonl'), '')
    writeFileSync(join(dir, '.gitignore'), DEFAULT_GITIGNORE.join('\n') + '\n')
  } catch (e) {
    try { db().del('projects', project.id); invalidateProjectList() } catch {}
    try { rmSync(dir, { recursive: true, force: true }) } catch {}
    throw e
  }

  let git = false
  if (await hasGit()) {
    const sh = process.platform === 'win32'
    const a = await exec('git', ['init', '-q'], { cwd: dir, shell: sh })
    if (a.code === 0) {
      const add = await exec('git', ['add', '-A'], { cwd: dir, shell: sh })
      const commit = await exec('git', [...GIT_ID, 'commit', '-q', '-m', safeCommitMessage('بداية المشروع')], { cwd: dir, shell: sh })
      git = add.code === 0 && commit.code === 0
    }
  }
  return { project, git }
}

async function activeCommitHooks(dir: string, sh: boolean): Promise<string[] | null> {
  const cfg = await exec('git', ['config', '--get', 'core.hooksPath'], { cwd: dir, shell: sh, timeout: 4000 })
  const configured = cfg.code === 0 ? cfg.stdout.trim() : ''
  let hooksDir: string
  if (configured) hooksDir = resolve(dir, configured)
  else {
    const common = await exec('git', safeGitArgs(dir, ['rev-parse', '--git-common-dir']), { cwd: dir, shell: sh, timeout: 4000 })
    if (common.code !== 0) return null
    const out = common.stdout.trim()
    if (!out) return null
    hooksDir = join(resolve(dir, out), 'hooks')
  }
  const found: string[] = []
  for (const n of ['pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit'])
    if (['', '.exe', '.bat', '.cmd', '.sh'].some((x) => existsSync(join(hooksDir, n + x)))) found.push(n)
  return found
}

async function checkpointInner(dir: string, message: string, opts?: { allowHooks?: boolean }): Promise<GitOutcome> {
  if (!isExistingDir(dir)) return { code: 1, text: `المجلد غير موجود: ${dir}` }
  if (!(await hasGit())) return { code: 1, text: 'Git غير مثبّت؛ لم تُنشأ نقطة استرجاع (ثبّته بـ winget install Git.Git)' }
  const sh = process.platform === 'win32'
  if (!existsSync(join(dir, '.git'))) {
    const top = await exec('git', safeGitArgs(dir, ['rev-parse', '--show-toplevel']), { cwd: dir, shell: sh, timeout: 10000 })
    if (top.code !== 0) {
      const init = await exec('git', ['init', '-q'], { cwd: dir, shell: sh })
      if (init.code !== 0) return gitFailure('تعذّر تهيئة Git', init)
    }
  }
  try {
    const giPath = join(dir, '.gitignore')
    if (isSymlink(giPath)) return { code: 1, text: 'لم تُنشأ نقطة استرجاع: .gitignore رابط رمزي — حوّله إلى ملف عادي أولاً حتى لا تُكتب قائمة التجاهل خارج المشروع.' }
    if (!existsSync(giPath)) writeFileAtomicSync(giPath, DEFAULT_GITIGNORE.join('\n') + '\n')
    else {
      const base = readFileSync(giPath, 'utf8')
      const existing = new Set(base.split(/\r?\n/).map((l) => l.trim()))
      const missing = SECRET_IGNORE_PATTERNS.filter((p) => !existing.has(p))
      if (missing.length) writeFileAtomicSync(giPath, base.replace(/\s*$/, '') + '\n' + missing.join('\n') + '\n')
    }
  } catch (e) {
    return { code: 1, text: `لم تُنشأ نقطة استرجاع: تعذّر تحديث .gitignore (${redact(errMsg(e)).slice(0, 200)})` }
  }
  const statusArgs = ['status', '--porcelain=v1', '-z', '--untracked-files=all']
  const statBefore = await exec('git', safeGitArgs(dir, statusArgs), { cwd: dir, shell: sh })
  if (statBefore.code !== 0) return gitFailure('تعذّر قراءة الحالة', statBefore)
  const entries = parsePorcelainZ(statBefore.stdout)
  const allPaths = entries.flatMap(entryPaths)
  const sensitive = [...new Set(allPaths.filter((f) => isSensitivePath(f)))]
  if (sensitive.length)
    return { code: 1, text: `لم تُنشأ نقطة استرجاع: ملفات حساسة معدّلة (${sensitive.slice(0, 5).join('، ')}${sensitive.length > 5 ? '…' : ''}) — الأسرار لا تُودَع في Git تلقائياً. أضفها إلى .gitignore أو أزل تعقّبها بـ git rm --cached ثم أعد المحاولة.` }
  const dirtyPaths = allPaths.filter((f) => f && f !== '.gitignore')
  if (dirtyPaths.length) {
    const add = await exec('git', safeGitArgs(dir, ['add', '--', ...dirtyPaths]), { cwd: dir, shell: sh, timeout: 120000 })
    if (add.code !== 0) return gitFailure('تعذّر إضافة الملفات', add)
    const statAfter = await exec('git', safeGitArgs(dir, statusArgs), { cwd: dir, shell: sh })
    if (statAfter.code !== 0) return gitFailure('تعذّر قراءة الحالة', statAfter)
    const remaining = parsePorcelainZ(statAfter.stdout).filter((e) => e.y !== ' ' && e.path !== '.gitignore')
    if (remaining.length) return { code: 1, text: `لم تُنشأ نقطة استرجاع: بقيت ${remaining.length} ملفات معدّلة لم تُضَف — راجع git_status أولاً.` }
  }
  const staged = await exec('git', safeGitArgs(dir, ['diff', '--cached', '--quiet']), { cwd: dir, shell: sh })
  if (staged.code === 0) return { code: 0, text: 'لا تغييرات جديدة: لا توجد ملفات معدّلة لحفظها كنقطة استرجاع.' }
  if (staged.code !== 1) return gitFailure('تعذّر قراءة التغييرات المجهّزة', staged)
  if (opts?.allowHooks !== true) {
    const hooks = await activeCommitHooks(dir, sh)
    if (hooks === null) return { code: 1, text: 'لم تُنشأ نقطة استرجاع: تعذّر التحقق من hooks المستودع قبل الالتزام.' }
    if (hooks.length) return { code: 1, text: `لم تُنشأ نقطة استرجاع: توجد hooks نشطة (${hooks.join('، ')}) — النقاط التلقائية لا تنفّذ hooks من مستودع مستورد صامتاً. التزم بـ git commit يدوياً، أو اسمح صراحة عبر أداة checkpoint.` }
  }
  const msg = commitMessageArgs(message)
  const r = await exec('git', safeGitArgs(dir, [...GIT_ID, 'commit', '-q', ...msg.args]), { cwd: dir, shell: sh })
  msg.cleanup?.()
  return r.code === 0 ? { code: 0, text: `✓ نقطة استرجاع: ${message}` } : gitFailure('تعذّر إنشاء نقطة', r)
}

export function checkpoint(dir: string, message: string, opts?: { allowHooks?: boolean }): Promise<GitOutcome> {
  return serialized(dir, () => checkpointInner(dir, message, opts))
}

async function createWorktreeInner(projectDir: string, branch: string): Promise<GitOutcome> {
  const sh = process.platform === 'win32'
  if (!isExistingDir(projectDir)) return { code: 1, text: `مجلد المشروع غير موجود: ${projectDir}` }
  if (!existsSync(join(projectDir, '.git'))) return { code: 1, text: 'المشروع ليس مستودع git — لا يمكن إنشاء worktree.' }
  if (!branch || !/[a-z0-9]/i.test(branch)) return { code: 1, text: 'اسم فرع غير صالح: يجب أن يحوي حرفاً أو رقماً لاتينياً على الأقل.' }
  const slug = slugify(branch).slice(0, 30)
  const wtDir = join(projectDir, '..', `${slug}-wt`)
  if (existsSync(wtDir)) return { code: 1, text: `المجلد موجود بالفعل: ${wtDir}` }
  const r = await exec('git', ['worktree', 'add', '-b', slug, '--', wtDir, 'HEAD'], { cwd: projectDir, shell: sh })
  if (r.code !== 0) return gitFailure('فشل إنشاء worktree', r)
  return { code: 0, text: `✓ worktree: ${wtDir} (branch: ${slug})` }
}

export function createWorktree(projectDir: string, branch: string): Promise<GitOutcome> {
  return serialized(projectDir, () => createWorktreeInner(projectDir, branch))
}

export async function listWorktrees(projectDir: string): Promise<GitOutcome> {
  if (!isExistingDir(projectDir)) return { code: 1, text: `مجلد المشروع غير موجود: ${projectDir}` }
  const sh = process.platform === 'win32'
  const r = await exec('git', ['worktree', 'list', '--porcelain'], { cwd: projectDir, shell: sh })
  if (r.code !== 0) return gitFailure('لا worktrees أو ليس مستودع git', r)
  return { code: 0, text: r.stdout.trim() || 'لا worktrees.' }
}

async function registeredWorktrees(projectDir: string): Promise<string[]> {
  const r = await exec('git', ['worktree', 'list', '--porcelain', '-z'], { cwd: projectDir, shell: process.platform === 'win32' })
  if (r.code !== 0) return []
  return r.stdout.split('\0').filter((f) => f.startsWith('worktree ')).map((f) => f.slice('worktree '.length))
}

async function removeWorktreeInner(projectDir: string, wtDir: string, force?: boolean): Promise<GitOutcome> {
  if (!isExistingDir(projectDir)) return { code: 1, text: `مجلد المشروع غير موجود: ${projectDir}` }
  if (!wtDir || !wtDir.trim()) return { code: 1, text: 'مسار worktree مطلوب.' }
  const target = resolve(projectDir, wtDir)
  if (sameDir(target, projectDir)) return { code: 1, text: 'لا يمكن إزالة مجلد المشروع نفسه كـ worktree.' }
  const registered = await registeredWorktrees(projectDir)
  const hit = registered.find((w) => sameDir(w, target))
  if (!hit) return { code: 1, text: `المسار ليس worktree مسجّلاً لهذا المشروع: ${target}` }
  const sh = process.platform === 'win32'
  if (force !== true) {
    const st = await exec('git', safeGitArgs(hit, ['status', '--porcelain=v1', '-z', '--untracked-files=all']), { cwd: hit, shell: sh, timeout: 60000 })
    if (st.code !== 0) return gitFailure('تعذّر التأكد من نظافة الـ worktree قبل الإزالة', st)
    const dirty = parsePorcelainZ(st.stdout).flatMap(entryPaths)
    if (dirty.length) return { code: 1, text: `لم يُزل الـ worktree: تغييرات غير محفوظة (${dirty.length} مسار) ستضيع بالإزالة القسرية:\n${dirty.slice(0, 20).join('\n')}${dirty.length > 20 ? `\n… و${dirty.length - 20} أخرى` : ''}` }
  }
  const r = await exec('git', ['worktree', 'remove', '--force', '--', hit], { cwd: projectDir, shell: sh })
  return r.code === 0 ? { code: 0, text: `✓ أُزيل worktree: ${target}` } : gitFailure('فشل', r)
}

export function removeWorktree(projectDir: string, wtDir: string, force?: boolean): Promise<GitOutcome> {
  return serialized(projectDir, () => removeWorktreeInner(projectDir, wtDir, force))
}

async function backupWorkingTree(dir: string, sh: boolean): Promise<{ branch: string } | { error: GitOutcome }> {
  const en = isEn()
  const st = await exec('git', safeGitArgs(dir, ['status', '--porcelain=v1', '-z', '--untracked-files=all']), { cwd: dir, shell: sh })
  if (st.code !== 0) return { error: gitFailure(en ? 'Could not read status before revert' : 'تعذّر قراءة الحالة قبل التراجع', st) }
  const sensitive = [...new Set(parsePorcelainZ(st.stdout).flatMap(entryPaths).filter((f) => isSensitivePath(f)))]
  if (sensitive.length)
    return { error: { code: 1, text: en ? `Revert not performed: sensitive files are modified (${sensitive.slice(0, 5).join(', ')}${sensitive.length > 5 ? '…' : ''}) — move them aside or restore them manually first so secrets are neither stored in the safety branch nor deleted from the worktree.` : `لم يُنفَّذ التراجع: توجد ملفات حساسة معدّلة (${sensitive.slice(0, 5).join('، ')}${sensitive.length > 5 ? '…' : ''}) — انقلها جانباً أو أعدها يدوياً أولاً حتى لا تُحفظ الأسرار في فرع الأمان ولا تُحذف من العمل.` } }
  const add = await exec('git', safeGitArgs(dir, ['add', '-A']), { cwd: dir, shell: sh, timeout: 120000 })
  if (add.code !== 0) return { error: gitFailure((en ? 'Could not prepare safety copy before revert' : 'تعذّر تجهيز نسخة الأمان قبل التراجع'), add) }
  const tree = await exec('git', safeGitArgs(dir, ['write-tree']), { cwd: dir, shell: sh })
  if (tree.code !== 0) return { error: gitFailure((en ? 'Could not prepare safety copy before revert' : 'تعذّر تجهيز نسخة الأمان قبل التراجع'), tree) }
  const treeHash = tree.stdout.trim()
  if (!/^[0-9a-f]{4,64}$/i.test(treeHash)) return { error: gitFailure((en ? 'Could not prepare safety copy before revert' : 'تعذّر تجهيز نسخة الأمان قبل التراجع'), tree) }
  const branch = `nt-backup-${Date.now().toString(36)}${uid().slice(0, 4)}`
  const commit = await exec('git', safeGitArgs(dir, [...GIT_ID, 'commit-tree', treeHash, '-p', 'HEAD', '-m', `Pilot backup before undo: ${branch}`]), { cwd: dir, shell: sh })
  if (commit.code !== 0) return { error: gitFailure((en ? 'Could not create safety copy before revert' : 'تعذّر إنشاء نسخة الأمان قبل التراجع'), commit) }
  const commitHash = commit.stdout.trim()
  if (!/^[0-9a-f]{4,64}$/i.test(commitHash)) return { error: gitFailure((en ? 'Could not create safety copy before revert' : 'تعذّر إنشاء نسخة الأمان قبل التراجع'), commit) }
  const br = await exec('git', safeGitArgs(dir, ['branch', branch, commitHash]), { cwd: dir, shell: sh })
  if (br.code !== 0) return { error: gitFailure(en ? 'Could not pin safety copy before revert' : 'تعذّر تثبيت نسخة الأمان قبل التراجع', br) }
  return { branch }
}

async function undoLastInner(dir: string): Promise<GitOutcome> {
  const sh = process.platform === 'win32'
  if (!isExistingDir(dir)) return { code: 1, text: `المجلد غير موجود: ${dir}` }
  if (!existsSync(join(dir, '.git'))) return { code: 1, text: 'لا يوجد Git في هذا المشروع.' }
  const head = await exec('git', ['rev-parse', '--verify', 'HEAD'], { cwd: dir, shell: sh })
  if (head.code !== 0) return { code: 1, text: 'لا توجد نقطة استرجاع بعد (المستودع بلا أي commit).' }
  const st = await exec('git', safeGitArgs(dir, ['status', '--porcelain']), { cwd: dir, shell: sh })
  if (st.code !== 0) return gitFailure('تعذّر قراءة الحالة', st)
  if (st.stdout.trim()) {
    const backup = await backupWorkingTree(dir, sh)
    if ('error' in backup) return backup.error
    const reset = await exec('git', safeGitArgs(dir, ['reset', '--hard', 'HEAD']), { cwd: dir, shell: sh, timeout: 120000 })
    if (reset.code !== 0) return gitFailure('تعذّر الرجوع إلى نقطة الاسترجاع', reset)
    const clean = await exec('git', safeGitArgs(dir, ['clean', '-fd', '-e', '.agent']), { cwd: dir, shell: sh, timeout: 120000 })
    if (clean.code !== 0) return gitFailure('تعذّر تنظيف الملفات غير المتتبعة', clean)
    return { code: 0, text: `أُعيد المشروع إلى آخر نقطة استرجاع. (نسخة أمان كاملة: ${backup.branch})` }
  }
  const cnt = await exec('git', ['rev-list', '--count', 'HEAD'], { cwd: dir, shell: sh })
  if (cnt.code !== 0) return gitFailure('تعذّر عدّ النقاط', cnt)
  const count = parseInt(cnt.stdout, 10)
  if (!Number.isFinite(count) || count <= 1) return { code: 1, text: 'لا توجد نقطة أقدم للرجوع إليها.' }
  const backup = `nt-backup-${Date.now().toString(36)}${uid().slice(0, 4)}`
  const bb = await exec('git', safeGitArgs(dir, ['branch', backup]), { cwd: dir, shell: sh })
  if (bb.code !== 0) return gitFailure('تعذّر إنشاء نسخة أمان قبل التراجع', bb)
  const back = await exec('git', safeGitArgs(dir, ['reset', '--hard', 'HEAD~1']), { cwd: dir, shell: sh, timeout: 120000 })
  if (back.code !== 0) return gitFailure('تعذّر الرجوع إلى النقطة السابقة', back)
  return { code: 0, text: `رُجع إلى النقطة السابقة. (نسخة أمان: ${backup})` }
}

export function undoLast(dir: string): Promise<GitOutcome> {
  return serialized(dir, () => undoLastInner(dir))
}

async function restoreToCheckpointInner(dir: string, beforeIso: string): Promise<GitOutcome> {
  const en = isEn()
  const sh = process.platform === 'win32'
  if (!isExistingDir(dir)) return { code: 1, text: en ? `Folder not found: ${dir} — no files touched.` : `المجلد غير موجود: ${dir} — لم تُلمس الملفات.` }
  if (!Number.isFinite(Date.parse(beforeIso))) return { code: 1, text: en ? 'Invalid restore time — no files touched.' : 'وقت الاستعادة غير صالح — لم تُلمس الملفات.' }
  if (!existsSync(join(dir, '.git'))) return { code: 1, text: en ? 'No Git in this project — no files touched.' : 'لا يوجد Git في هذا المشروع — لم تُلمس الملفات.' }
  const head = await exec('git', ['rev-parse', '--verify', 'HEAD'], { cwd: dir, shell: sh })
  if (head.code !== 0) return { code: 1, text: en ? 'No restore point yet (repository has no commits).' : 'لا توجد نقطة استرجاع بعد (المستودع بلا أي commit).' }
  const headHash = head.stdout.trim()
  const log = await exec('git', safeGitArgs(dir, ['-c', 'log.showSignature=false', 'log', `--before=${beforeIso}`, '-1', '--format=%H']), { cwd: dir, shell: sh })
  const hash = log.stdout.trim().split(/\r?\n/)[0]?.trim()
  if (log.code !== 0 || !hash || !/^[0-9a-f]{4,64}$/i.test(hash)) return { code: 1, text: en ? 'No restore point before this message — no files touched.' : 'لا توجد نقطة استرجاع قبل هذه الرسالة — لم تُلمس الملفات.' }
  const st = await exec('git', safeGitArgs(dir, ['status', '--porcelain']), { cwd: dir, shell: sh })
  if (st.code !== 0) return gitFailure('تعذّر قراءة الحالة', st)
  if (st.stdout.trim()) {
    const backup = await backupWorkingTree(dir, sh)
    if ('error' in backup) return backup.error
    const reset = await exec('git', safeGitArgs(dir, ['reset', '--hard', hash]), { cwd: dir, shell: sh, timeout: 120000 })
    if (reset.code !== 0) return gitFailure((en ? 'Could not restore files' : 'تعذّرت استعادة الملفات'), reset)
    const clean = await exec('git', safeGitArgs(dir, ['clean', '-fd', '-e', '.agent']), { cwd: dir, shell: sh, timeout: 120000 })
    if (clean.code !== 0) return gitFailure('تعذّر تنظيف الملفات غير المتتبعة', clean)
    return { code: 0, text: `أُعيدت ملفات المشروع إلى نقطة الاسترجاع قبل الرسالة. (نسخة أمان كاملة: ${backup.branch})` }
  }
  if (hash === headHash) return { code: 0, text: 'الملفات مطابقة أصلًا لآخر نقطة استرجاع.' }
  const branch = `nt-backup-${Date.now().toString(36)}${uid().slice(0, 4)}`
  const bb = await exec('git', safeGitArgs(dir, ['branch', branch]), { cwd: dir, shell: sh })
  if (bb.code !== 0) return gitFailure((en ? 'Could not create safety copy before revert' : 'تعذّر إنشاء نسخة الأمان قبل التراجع'), bb)
  const back = await exec('git', safeGitArgs(dir, ['reset', '--hard', hash]), { cwd: dir, shell: sh, timeout: 120000 })
  if (back.code !== 0) return gitFailure((en ? 'Could not restore files' : 'تعذّرت استعادة الملفات'), back)
  return { code: 0, text: `أُعيدت ملفات المشروع إلى نقطة الاسترجاع قبل الرسالة. (نسخة أمان: ${branch})` }
}

export function restoreToCheckpoint(dir: string, beforeIso: string): Promise<GitOutcome> {
  return serialized(dir, () => restoreToCheckpointInner(dir, beforeIso))
}

export function readAgentFile(dir: string, name: string, max = 6000): string {
  if (!dir || !name || name === '.' || name === '..' || basename(name) !== name) return ''
  const cap = Number.isFinite(max) && max > 0 ? Math.floor(max) : 6000
  const key = `${dir}|${name}|${cap}`
  const now = Date.now()
  try {
    const agentDir = join(dir, '.agent')
    const f = join(agentDir, name)
    if (isSymlink(agentDir) || isSymlink(f)) return ''
    const realAgent = canonicalDir(agentDir)
    const expectedAgent = join(canonicalDir(dir), '.agent')
    if ((process.platform === 'win32' ? realAgent.toLowerCase() : realAgent) !== (process.platform === 'win32' ? expectedAgent.toLowerCase() : expectedAgent)) return ''
    const relToAgent = relative(realAgent, canonicalDir(f))
    if (!relToAgent || relToAgent === '..' || relToAgent.startsWith(`..${sep}`) || relToAgent.startsWith('../')) return ''
    const st = statSync(f)
    if (!st.isFile()) return ''
    const hit = agentFileCache.get(key)
    if (hit && now - hit.at < AGENT_CACHE_TTL_MS && hit.mtimeMs === st.mtimeMs) return hit.text
    const t = readTextPrefix(f, Math.min(st.size, Math.max(4096, cap * 4)))
    const text = t.length > cap ? t.slice(0, cap) + '\n[... مقتطع ...]' : t
    agentFileCache.set(key, { text, mtimeMs: st.mtimeMs, at: now })
    return text
  } catch {
    return ''
  }
}

function logToolCall(dir: string, entry: Record<string, unknown>) {
  try {
    const f = agentWriteFile(dir, 'log.jsonl')
    if (!f) return
    appendFileSync(f, redact(JSON.stringify({ ts: new Date().toISOString(), ...entry })) + '\n')
  } catch {}
}

export function logToolCallTrimmed(dir: string, entry: Record<string, unknown>) {
  logToolCall(dir, entry)
  try {
    const f = agentWriteFile(dir, 'log.jsonl')
    if (!f) return
    const st = statSync(f)
    if (st.size > 2_000_000) {
      const start = st.size - 1_000_000
      const fd = openSync(f, 'r')
      let tail = ''
      try {
        const buf = Buffer.alloc(st.size - start)
        const n = readSync(fd, buf, 0, buf.length, start)
        tail = buf.subarray(0, n).toString('utf8')
      } finally { closeSync(fd) }
      const parts = tail.split('\n')
      parts.shift()
      const keep = parts.slice(-2000).join('\n')
      writeFileAtomicSync(f, keep.endsWith('\n') ? keep : keep + '\n')
    }
  } catch {}
}

export function writeTodoFile(dir: string, items: { text: string; status: string; priority?: string }[]): boolean {
  const mark = (s: string) => (s === 'done' ? '[x]' : s === 'doing' ? '[~]' : s === 'blocked' ? '[!]' : '[ ]')
  try {
    const f = agentWriteFile(dir, 'TODO.md')
    if (!f) return false
    writeFileAtomicSync(f, '# المهام\n\n' + items.map((i) => `- ${mark(i.status)} ${String(i.text).replace(/[\r\n]+/g, ' ')}${i.priority ? ` (priority: ${i.priority})` : ''}`).join('\n') + '\n')
    for (const k of [...agentFileCache.keys()]) if (k.startsWith(`${dir}|TODO.md|`)) agentFileCache.delete(k)
    return true
  } catch {
    return false
  }
}

export const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', 'out', '__pycache__', '.venv', 'venv', '.cache', 'coverage', '.turbo', '.agent', 'target', '.idea', '.vscode'])

export async function* walkAsync(dir: string, max = 5000, signal?: AbortSignal): AsyncGenerator<string> {
  let n = 0
  const queue = [dir]
  for (let qi = 0; qi < queue.length; qi++) {
    if (signal?.aborted) return
    const d = queue[qi]
    let ents: import('fs').Dirent[]
    try { ents = await readdir(d, { withFileTypes: true }) } catch { continue }
    ents.sort((a, b) => a.name.localeCompare(b.name))
    for (const e of ents) {
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) queue.push(join(d, e.name))
      } else if (++n <= max) yield join(d, e.name)
      else return
    }
  }
}

const CODE_EXT = /\.(tsx?|jsx?|mjs|cjs|py|vue|svelte|go|rs|css|html)$/i

const SYMBOL_RE = /^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\*?|class|interface|type|enum|def)\s+([A-Za-z_$][\w$]*)|^export\s+(?:const|let)\s+([A-Za-z_$][\w$]*)/gm
const SYMBOL_CAP = 4000
const symbolCache = new Map<string, { mtimeMs: number; size: number; syms: string[] }>()

async function symbolsOf(f: string, mtimeMs: number, size: number): Promise<string[]> {
  const hit = symbolCache.get(f)
  if (hit && hit.mtimeMs === mtimeMs && hit.size === size) return hit.syms
  const src = await readFile(f, 'utf8')
  const syms: string[] = []
  let m: RegExpExecArray | null
  SYMBOL_RE.lastIndex = 0
  while ((m = SYMBOL_RE.exec(src)) && syms.length < 12) syms.push(m[1] || m[2])
  if (symbolCache.size >= SYMBOL_CAP) symbolCache.clear()
  symbolCache.set(f, { mtimeMs, size, syms })
  return syms
}

let repoCache: { dir: string; budget: number; map: string; at: number; rootMtimeMs: number } | null = null
let repoDirty = true

export const invalidateRepoMap = () => { repoDirty = true; agentFileCache.clear(); projectListCache = null }

export async function repoMapAsync(dir: string, budget = 5000): Promise<string> {
  if (!existsSync(dir)) return ''
  const now = Date.now()
  if (!repoDirty && repoCache && repoCache.dir === dir && repoCache.budget === budget && now - repoCache.at < AGENT_CACHE_TTL_MS) {
    try {
      if (statSync(dir).mtimeMs === repoCache.rootMtimeMs) return repoCache.map
    } catch {}
  }
  const map = await buildRepoMapAsync(dir, budget)
  let rootMtimeMs = 0
  try { rootMtimeMs = statSync(dir).mtimeMs } catch {}
  repoCache = { dir, budget, map, at: now, rootMtimeMs }
  repoDirty = false
  return map
}

interface GitSnapEntry { at: number; headMtime: number; indexMtime: number; text: string }
const gitSnapCache = new Map<string, GitSnapEntry>()
const mtimeOf = (f: string): number => {
  try {
    return statSync(f).mtimeMs
  } catch {
    return 0
  }
}

export async function gitPromptSnapshot(dir: string): Promise<string> {
  if (!dir || !existsSync(join(dir, '.git'))) return ''
  const headMtime = mtimeOf(join(dir, '.git', 'HEAD'))
  const indexMtime = mtimeOf(join(dir, '.git', 'index'))
  const hit = gitSnapCache.get(dir)
  const now = Date.now()
  if (hit && now - hit.at < 20000 && hit.headMtime === headMtime && hit.indexMtime === indexMtime) return hit.text
  let text = ''
  let okFetch = false
  try {
    const branchRes = await exec('git', ['branch', '--show-current'], { cwd: dir, timeout: 4000 })
    if (branchRes.code === 0) {
      okFetch = true
      const branch = branchRes.stdout.trim() || 'HEAD (detached)'
      const mainRes = await exec('git', ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], { cwd: dir, timeout: 4000 })
      let main = mainRes.stdout.trim().replace(/^origin\//, '')
      if (!main) {
        const m = await exec('git', ['rev-parse', '--verify', '-q', 'refs/heads/main'], { cwd: dir, timeout: 4000 })
        main = m.code === 0 ? 'main' : 'master'
      }
      const st = await exec('git', safeGitArgs(dir, ['-c', 'core.quotepath=false', 'status', '--porcelain']), { cwd: dir, timeout: 6000 })
      if (st.code !== 0) throw new Error('git status failed')
      const lines = st.stdout.split(/\r?\n/).filter(Boolean)
      const shown = lines.slice(0, 40)
      const log = await exec('git', safeGitArgs(dir, ['-c', 'log.showSignature=false', 'log', '--oneline', '-5']), { cwd: dir, timeout: 4000 })
      const commits = log.stdout.trim()
      const parts = [
        `Branch: ${branch}${main && main !== branch ? ` (main branch: ${main})` : ''}`,
        lines.length ? `Status: ${lines.length} uncommitted change(s)\n${shown.join('\n')}${lines.length > shown.length ? `\n... و${lines.length - shown.length} ملفات أخرى معدّلة` : ''}` : 'Status: clean (no uncommitted changes)',
        commits ? `Recent commits:\n${commits}` : '(no commits yet)'
      ]
      text = parts.join('\n')
    }
  } catch {
    text = ''
    okFetch = false
  }
  if (okFetch) gitSnapCache.set(dir, { at: now, headMtime, indexMtime, text })
  return text
}

const stackCache = new Map<string, { key: string; text: string }>()

export function detectStackText(dir: string): string {
  if (!dir) return ''
  const files = ['package.json', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lockb', 'pyproject.toml', 'requirements.txt', 'go.mod', 'Cargo.toml', 'Dockerfile']
  const key = files.map((f) => `${f}:${mtimeOf(join(dir, f))}`).join('|')
  const hit = stackCache.get(dir)
  if (hit && hit.key === key) return hit.text
  const lines: string[] = []
  try {
    const pkgPath = join(dir, 'package.json')
    if (existsSync(pkgPath)) {
      const pm = existsSync(join(dir, 'pnpm-lock.yaml')) ? 'pnpm' : existsSync(join(dir, 'yarn.lock')) ? 'yarn' : existsSync(join(dir, 'bun.lockb')) ? 'bun' : existsSync(join(dir, 'package-lock.json')) ? 'npm' : 'npm (no lockfile found)'
      lines.push(`Node/JS project (package.json) — package manager: ${pm}`)
      try {
        const pkg = JSON.parse(readCappedText(pkgPath)) as { scripts?: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string> }
        const known = ['dev', 'start', 'build', 'test', 'lint', 'typecheck', 'type-check', 'serve']
        const scriptLines = known.filter((k) => pkg.scripts?.[k]).map((k) => `${k}: ${String(pkg.scripts![k]).slice(0, 70)}`)
        if (scriptLines.length) lines.push(`Scripts:\n${scriptLines.join('\n')}`)
        const deps = [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})]
        if (deps.length) lines.push(`Dependencies (${deps.length}): ${deps.slice(0, 14).join(', ')}${deps.length > 14 ? ` +${deps.length - 14} more` : ''}`)
      } catch {}
    }
    const pyproj = join(dir, 'pyproject.toml')
    if (existsSync(pyproj)) {
      let name = ''
      try {
        name = /^\s*name\s*=\s*"([^"]+)"/m.exec(readCappedText(pyproj))?.[1] ?? ''
      } catch {}
      lines.push(`Python project (pyproject.toml${name ? `, ${name}` : ''})`)
    } else if (existsSync(join(dir, 'requirements.txt'))) {
      lines.push('Python project (requirements.txt)')
    }
    const gomod = join(dir, 'go.mod')
    if (existsSync(gomod)) {
      let mod = ''
      try {
        mod = /^module\s+(\S+)/m.exec(readCappedText(gomod))?.[1] ?? ''
      } catch {}
      lines.push(`Go project (go.mod${mod ? `, ${mod}` : ''})`)
    }
    const cargo = join(dir, 'Cargo.toml')
    if (existsSync(cargo)) {
      let name = ''
      try {
        name = /\[package\][\s\S]*?^\s*name\s*=\s*"([^"]+)"/m.exec(readCappedText(cargo))?.[1] ?? ''
      } catch {}
      lines.push(`Rust project (Cargo.toml${name ? `, ${name}` : ''})`)
    }
    if (existsSync(join(dir, 'Dockerfile'))) lines.push('Dockerfile present')
  } catch {}
  const text = lines.join('\n').slice(0, 1400)
  stackCache.set(dir, { key, text })
  return text
}

async function buildRepoMapAsync(dir: string, budget: number): Promise<string> {
  const lines: string[] = []
  let used = 0
  let count = 0
  for await (const f of walkAsync(dir, 401)) {
    if (++count > 400) { lines.push('… (باقي الملفات مقتطع، استخدم glob/list_dir)'); break }
    const rel = relative(dir, f).replace(/\\/g, '/')
    let line = rel
    try {
      const st = await stat(f)
      if (CODE_EXT.test(f) && st.size < 200_000 && !/\.(css|html)$/i.test(f)) {
        const syms = await symbolsOf(f, st.mtimeMs, st.size)
        if (syms.length) line += `  ‹${syms.join(', ')}›`
      }
    } catch {}
    if (used + line.length > budget) { lines.push('… (باقي الملفات مقتطع، استخدم glob/list_dir)'); break }
    lines.push(line)
    used += line.length + 1
  }
  return lines.join('\n')
}
