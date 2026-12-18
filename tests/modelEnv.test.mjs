import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerHooks } from 'node:module'

const ROOT = new URL('..', import.meta.url).href
const dir = mkdtempSync(join(tmpdir(), 'nt-modelenv-'))
process.env.NT_DB_TEST_DIR = dir

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'electron') {
      const code = [
        "export const app = { getPath: () => process.env.NT_DB_TEST_DIR, getPreferredSystemLanguages: () => ['ar-SA', 'en-US'], getLocale: () => 'ar' }",
        "export const safeStorage = { isEncryptionAvailable: () => false, encryptString: (s) => Buffer.from(String(s)), decryptString: (b) => Buffer.from(b).toString() }",
        "export const BrowserWindow = class {}",
        "export const WebContentsView = class {}",
        "export const ipcMain = { handle() {}, on() {}, removeHandler() {} }",
        "export const shell = {}",
        "export const dialog = {}",
        "export const nativeImage = {}",
        "export const clipboard = {}",
        "export const session = {}",
        "export default {}"
      ].join('\n')
      return { url: 'data:text/javascript,' + encodeURIComponent(code), format: 'module', shortCircuit: true }
    }
    let s = specifier
    if (s.startsWith('@shared/')) s = ROOT + '/src/shared/' + s.slice('@shared/'.length) + '.ts'
    else if (s.startsWith('.') && !/\.(ts|mjs|js|json|cjs)$/.test(s)) s = new URL(s + '.ts', context.parentURL).href
    return nextResolve(s, context)
  },
  load(url, context, nextLoad) {
    const r = nextLoad(url, context)
    const raw = r.source
    const src = raw == null ? null : typeof raw === 'string' ? raw : Buffer.from(raw).toString('utf8')
    if (src == null || !url.startsWith('file:') || !url.endsWith('.ts')) return r
    const TYPE_ONLY = new Set(['Tool', 'ToolContext', 'ToolResult', 'Settings', 'ProjectInfo', 'ModelInfo', 'TodoItem', 'FileDiff', 'ImageData', 'Phase', 'GitOutcome', 'ExecResult'])
    const fixed = src.replace(/import\s*\{([^}]*)\}\s*from\s*'([^']*(?:\/types|\/projects|\/index))'/g, (m, names, spec) => {
      const keep = names.split(',').map((n) => n.trim()).filter(Boolean).filter((n) => !TYPE_ONLY.has(n.replace(/^type\s+/, '')) && !n.startsWith('type '))
      if (keep.length === names.split(',').filter((n) => n.trim()).length) return m
      return keep.length ? `import { ${keep.join(', ')} } from '${spec}'` : ''
    })
    return fixed === src ? r : { format: r.format, source: fixed, shortCircuit: true }
  }
})

const proj = mkdtempSync(join(tmpdir(), 'nt-proj-'))
writeFileSync(join(proj, 'package.json'), JSON.stringify({ scripts: { test: 'node --test', build: 'tsc -p tsconfig.json' }, dependencies: { electron: '^44.0.0' } }, null, 2))
writeFileSync(join(proj, 'AGENTS.md'), '# Project rules\nBe precise with paths.\n')
writeFileSync(join(proj, 'a.txt'), 'one\n')
const git = (args) => execFileSync('git', args, { cwd: proj, encoding: 'utf8' })
git(['init', '-q'])
git(['add', '-A'])
git(['-c', 'user.name=Test', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'init'])

const { assemblePrompt, buildSystemSections } = await import(ROOT + '/src/main/agent/prompt.ts')
const { projectTools } = await import(ROOT + '/src/main/tools/project.ts')
const { executeTool } = await import(ROOT + '/src/main/agent/toolExecutor.ts')
const { runShell } = await import(ROOT + '/src/main/tools/psScript.ts')

const settings = { workspaceRoot: proj, permissionMode: 'ask', maxOutputTokens: 64000, persona: '', studioPrompt: '', agentPrompt: '', maxSteps: 400, maxRunMs: 7_200_000, maxTotalStepsAcrossResumes: 4000, commandTimeoutSec: 600 }
const model = { id: 'test-model', tools: true, vision: true, contextWindow: 128000 }
const project = { id: 'p1', slug: 't', name: 'T', description: '', stack: '', dir: proj, createdAt: 0, updatedAt: 0 }
const input = { settings, project, plan: [], model, mode: 'studio', display: { logical: { w: 800, h: 600 }, physical: { w: 800, h: 600 }, displays: 1 }, integrations: null }

test('assemblePrompt: المقاطع الثابتة أولاً والميتا قبل ذيل المستخدم دائماً أخيراً', () => {
  const out = assemblePrompt([
    { name: 'User Briefing', source: 'persona', target: 'system', cache: 'dynamic', content: 'PERSONA' },
    { name: 'Session Context', source: 'session_context', target: 'meta_user', cache: 'dynamic', content: 'META' },
    { name: 'Studio Identity', source: 'identity', target: 'system', cache: 'stable', content: 'STABLE' },
    { name: 'Memory', source: 'memory', target: 'system', cache: 'dynamic', content: 'MEM' }
  ])
  const idx = (s) => out.indexOf(s)
  assert.ok(idx('STABLE') < idx('MEM') && idx('MEM') < idx('META') && idx('META') < idx('PERSONA'), out)
})

test('buildSystemSections: كتلة المشروع تحمل المكدس المكتشف وحالة Git وتعليمات AGENTS.md', async () => {
  const sections = await buildSystemSections(input)
  const assembled = assemblePrompt(sections)
  assert.match(assembled, /Detected stack & scripts/)
  assert.match(assembled, /test: node --test/)
  assert.match(assembled, /Branch:/)
  assert.match(assembled, /AGENTS\.md/)
  assert.match(assembled, /Be precise with paths\./)
  assert.ok(assembled.indexOf('PERSONA') === -1)
  assert.ok(assembled.lastIndexOf('# USER BRIEFING') > assembled.indexOf('# DEVICE'), 'ذيل المستخدم أخيراً بعد مقاطع البيئة')
  assert.ok(assembled.lastIndexOf('# USER BRIEFING') > assembled.indexOf('--- REPO MAP ---'), 'ذيل المستخدم بعد كتلة المشروع')
})

test('buildSystemSections: وضع التحكم يحمّل مهارة التحكم بالكمبيوتر تلقائياً بعد هوية الوكيل', async () => {
  const assembled = assemblePrompt(await buildSystemSections({ ...input, mode: 'agent' }))
  const skill = assembled.indexOf('# DESKTOP CONTROL SKILL (computer-control')
  assert.ok(skill > 0, 'مهارة التحكم محمّلة')
  assert.ok(assembled.indexOf('You are the desktop operator') < skill)
  assert.match(assembled, /Background first/)
  assert.match(assembled, /find_text/)
})

test('البيئة تصف الصدفة الفعلية ومجلدات المستخدم ولغة ويندوز وحدود الجولة في الوضعين، ووضع التحكم يحمل بصمة الجهاز', async () => {
  for (const mode of ['studio', 'agent']) {
    const assembled = assemblePrompt(await buildSystemSections({ ...input, mode }))
    assert.match(assembled, /run_command shell: (PowerShell 7|Windows PowerShell 5\.1)/)
    assert.match(assembled, /fresh process/)
    assert.match(assembled, /User folders .*desktop: /)
    assert.match(assembled, /Windows display languages.*ar-SA/)
    assert.match(assembled, /one run takes up to 400 model steps and 120 minutes/)
    assert.match(assembled, /# DEVICE/)
    assert.doesNotMatch(assembled, /in a terminal|Hooks may intercept/)
  }
})

test('الاستوديو مع مجموعة سطح المكتب المحمّلة يحمل مهارة التحكم ونظام الإحداثيات وعدد الشاشات', async () => {
  const plain = assemblePrompt(await buildSystemSections(input))
  assert.equal(plain.includes('# DESKTOP CONTROL SKILL'), false)
  const loaded = assemblePrompt(await buildSystemSections({ ...input, display: { ...input.display, displays: 2 }, toolGroups: { active: new Set(['desktop']), connected: [] } }))
  assert.ok(loaded.includes('# DESKTOP CONTROL SKILL'))
  assert.match(loaded, /Display coordinate system/)
  assert.match(loaded, /2 displays/)
})

test('AGENTS.md المتغير أثناء الجلسة يُعلن أنه يستبدل النسخة الأولى', async () => {
  await buildSystemSections(input)
  writeFileSync(join(proj, 'AGENTS.md'), '# Project rules v2\nBe precise with paths v2.\n')
  const assembled = assemblePrompt(await buildSystemSections(input))
  assert.match(assembled, /replace the earlier ones/)
  assert.match(assembled, /rules v2/)
})

test('todo_read يقرأ الخطة الحالية من نفس مخزن todo_write', async () => {
  const tool = projectTools.find((t) => t.name === 'todo_read')
  assert.ok(tool)
  const ctx = { plan: () => [{ id: '1', text: 'Alpha', status: 'doing' }, { id: '2', text: 'Beta', status: 'pending' }] }
  const r = await tool.run({}, ctx)
  assert.equal(r.isError, undefined)
  assert.match(r.content, /\[doing\] Alpha/)
  assert.match(r.content, /\[pending\] Beta/)
})

test('git_status و git_diff يعملان على مستودع حقيقي', async () => {
  const ctx = { cwd: () => proj, project: () => project }
  const status = projectTools.find((t) => t.name === 'git_status')
  const diff = projectTools.find((t) => t.name === 'git_diff')
  const s = await status.run({}, ctx)
  assert.match(s.content, /Branch:/)
  assert.match(s.content, /init/)
  writeFileSync(join(proj, 'a.txt'), 'two\n')
  const d = await diff.run({}, ctx)
  assert.match(d.content, /a\.txt/)
  assert.match(d.content, /\+\s*two|\|/)
})

test('coerce: النص الرقمي يتحول لرقم فعلي قبل تشغيل الأداة', async () => {
  const fake = {
    name: 'fake_num',
    description: '',
    schema: { type: 'object', properties: { n: { type: 'number' }, s: { type: 'string' } }, required: ['n', 's'], additionalProperties: false },
    run: async (i) => ({ content: `${typeof i.n}:${i.n}` })
  }
  const ctx = {
    sessionId: 't1',
    signal: new AbortController().signal,
    vision: false,
    settings: () => ({ permissionMode: 'full', workspaceRoot: proj }),
    cwd: () => proj,
    project: () => null,
    plan: () => [],
    setPlan() {},
    setPhase() {},
    bind() {},
    model: () => model,
    ask: async () => ''
  }
  const okRes = await executeTool(fake, { n: '42', s: 'x' }, ctx, 'c1')
  assert.equal(okRes.content, 'number:42')
  const blank = await executeTool(fake, { n: 1, s: '   ' }, ctx, 'c2')
  assert.equal(blank.isError, true)
  assert.match(blank.content, /فارغة/)
})

test('runShell: أمر متسلسل فاشل يبلغ برمز خروج غير صفري (لا نجاح كاذب)', async () => {
  const failed = await runShell('cmd /c exit 3; Write-Output done', { cwd: proj, timeoutMs: 30000 })
  assert.equal(failed.code, 3)
  assert.match(failed.stdout, /done/)
  const passed = await runShell('Write-Output hello', { cwd: proj, timeoutMs: 30000 })
  assert.equal(passed.code, 0)
})

test('xmlToolsPrompt يعرض التوقيع المتداخل (files[].edits) حتى لا يرسل النموذج path فقط', async () => {
  const { xmlToolsPrompt } = await import(ROOT + '/src/main/providers/xmlTools.ts')
  const { fileTools } = await import(ROOT + '/src/main/tools/files.ts')
  const patch = fileTools.find((t) => t.name === 'apply_patch')
  const prompt = xmlToolsPrompt([{ name: patch.name, description: patch.description, input_schema: patch.schema }])
  assert.match(prompt, /files.*edits/s)
  assert.match(prompt, /old_str/)
  assert.match(prompt, /new_str/)
  assert.match(prompt, /content/)
  assert.match(prompt, /delete/)
})

test('apply_patch ذري: نجاح متعدد الملفات وفشل لا يكتب شيئاً', async () => {
  const { fileTools } = await import(ROOT + '/src/main/tools/files.ts')
  const tool = fileTools.find((t) => t.name === 'apply_patch')
  const ctx = { cwd: () => proj, signal: new AbortController().signal, vision: false }
  writeFileSync(join(proj, 'p1.txt'), 'alpha\nbeta\n')
  const okRes = await tool.run({ files: [{ path: 'p1.txt', edits: [{ old_str: 'beta', new_str: 'gamma' }] }, { path: 'p2.txt', content: 'new file\n' }] }, ctx)
  assert.equal(okRes.isError, undefined)
  assert.match(readFileSync(join(proj, 'p1.txt'), 'utf8'), /gamma/)
  assert.match(readFileSync(join(proj, 'p2.txt'), 'utf8'), /new file/)
  const bad = await tool.run({ files: [{ path: 'p1.txt', edits: [{ old_str: 'gamma', new_str: 'delta' }] }, { path: 'p1.txt', edits: [{ old_str: 'NOTFOUND', new_str: 'x' }] }] }, ctx)
  assert.equal(bad.isError, true)
  assert.match(readFileSync(join(proj, 'p1.txt'), 'utf8'), /gamma/)
  assert.doesNotMatch(readFileSync(join(proj, 'p1.txt'), 'utf8'), /delta/)
})

test('grep literal يطابق النص حرفياً والأرقام في الوسط تظهر', async () => {
  const { fileTools } = await import(ROOT + '/src/main/tools/files.ts')
  const tool = fileTools.find((t) => t.name === 'grep')
  const ctx = { cwd: () => proj, signal: new AbortController().signal }
  writeFileSync(join(proj, 'g.txt'), 'value a.b end\nvalue axb end\n')
  const lit = await tool.run({ pattern: 'a.b', mode: 'literal', path: 'g.txt' }, ctx)
  assert.match(lit.content, /g\.txt:1:/)
  assert.doesNotMatch(lit.content, /g\.txt:2:/)
  const filesMode = await tool.run({ pattern: 'gamma', mode: 'files', path: '.' }, ctx)
  assert.match(filesMode.content, /p1\.txt/)
})

test('read_file بترميز utf-16le ونطاقات لكل مسار في الدفعات', async () => {
  const { fileTools } = await import(ROOT + '/src/main/tools/files.ts')
  const tool = fileTools.find((t) => t.name === 'read_file')
  const ctx = { cwd: () => proj, signal: new AbortController().signal, vision: false }
  const body = 'سطر أول\nسطر ثانٍ\n'
  const buf16 = Buffer.from(body, 'utf16le')
  writeFileSync(join(proj, 'u16.txt'), buf16)
  const r = await tool.run({ path: 'u16.txt', encoding: 'utf-16le' }, ctx)
  assert.equal(r.isError, undefined)
  assert.match(r.content, /سطر أول/)
  const batch = await tool.run({ paths: [{ path: 'p1.txt', start_line: 2, end_line: 2 }, 'p2.txt'] }, ctx)
  assert.match(batch.content, /الأسطر 2-2/)
  assert.match(batch.content, /new file/)
})

test('verify_file مغلق عند تعذر قراءة الأبعاد ويقبل expect_size', async () => {
  const { verifyTools } = await import(ROOT + '/src/main/tools/verify.ts')
  const tool = verifyTools.find((t) => t.name === 'verify_file')
  const ctx = { cwd: () => proj }
  writeFileSync(join(proj, 'fake.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  const bad = await tool.run({ path: 'fake.png', expect_width: 100 }, ctx)
  assert.equal(bad.isError, true)
  const sizeOk = await tool.run({ path: 'p2.txt', expect_size: 9 }, ctx)
  assert.equal(sizeOk.isError, undefined)
  const dirFail = await tool.run({ path: '.' }, ctx)
  assert.equal(dirFail.isError, true)
})

test('imageDimensions يقرأ WebP‏ VP8L وJPEG مع RST قبله', async () => {
  const { imageDimensions } = await import(ROOT + '/src/main/tools/imageMeta.ts')
  const vp8l = Buffer.alloc(25)
  vp8l.write('RIFF', 0, 'latin1')
  vp8l.write('WEBP', 8, 'latin1')
  vp8l.write('VP8L', 12, 'latin1')
  vp8l[20] = 0x2f
  const packed = (640 - 1) | ((480 - 1) << 14)
  vp8l.writeUInt32LE(packed >>> 0, 21)
  assert.deepEqual(imageDimensions(vp8l), { w: 640, h: 480, type: 'WEBP' })
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd0, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0x00, 0x02, 0x00, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01])
  const jd = imageDimensions(jpeg)
  assert.equal(jd?.w, 512)
  assert.equal(jd?.h, 256)
})

test('مهارات بفرونت‌ماتر تُقرأ اسماً ووصفاً', async () => {
  const { getSkill } = await import(ROOT + '/src/main/agent/skills.ts')
  const sd = mkdtempSync(join(tmpdir(), 'nt-skills-'))
  writeFileSync(join(sd, 'pdf-tools.md'), '---\nname: pdf-tools\ndescription: Use when merging PDFs.\n---\n# PDF\nbody\n')
  const s = getSkill(sd, 'pdf-tools')
  assert.equal(s.label, 'pdf-tools')
  assert.match(s.description, /merging PDFs/)
  rmSync(sd, { recursive: true, force: true })
})

test('renderLongTerm: الميزانية تحجز مكاناً للمجلة رغم كثرة الملاحظات', async () => {
  const { emptyStore, addNote, addJournal, renderLongTerm } = await import(ROOT + '/src/main/agent/agentMemory.ts')
  assert.match(renderLongTerm(emptyStore()), /فارغة بعد/)
  const store = emptyStore()
  for (let k = 0; k < 40; k++) addNote(store, { kind: 'lesson', text: `ملاحظة رقم ${k} طويلة بما يكفي ${'x'.repeat(120)}` }, 1000 + k)
  addJournal(store, 'مهمة سابقة', 'اكتملت', ['a.txt'], 9999)
  const rendered = renderLongTerm(store)
  assert.ok(rendered.length <= 3600, `length=${rendered.length}`)
  assert.match(rendered, /مهمة سابقة/)
})

test('system_info env يحجب الأسرار', async () => {
  process.env.NT_TEST_API_KEY = 'super-secret-value-123'
  const { systemTools } = await import(ROOT + '/src/main/tools/system.ts')
  const tool = systemTools.find((t) => t.name === 'system_info')
  const r = await tool.run({ section: 'env' }, { settings: () => ({ workspaceRoot: proj }) })
  assert.doesNotMatch(r.content ?? '', /super-secret-value-123/)
  assert.match(r.content ?? '', /NT_TEST_API_KEY=•••/)
  delete process.env.NT_TEST_API_KEY
})

test('session_context يجمع الخطة وسجل الأدوات', async () => {
  const { projectTools } = await import(ROOT + '/src/main/tools/project.ts')
  const tool = projectTools.find((t) => t.name === 'session_context')
  const { appendFileSync, mkdirSync } = await import('node:fs')
  mkdirSync(join(proj, '.agent'), { recursive: true })
  appendFileSync(join(proj, '.agent', 'log.jsonl'), JSON.stringify({ ts: new Date().toISOString(), tool: 'read_file', ok: true, ms: 12, input: '{"path":"a.txt"}' }) + '\n')
  const ctx = { cwd: () => proj, project: () => project, plan: () => [{ id: '1', text: 'Job', status: 'doing' }] }
  const r = await tool.run({}, ctx)
  assert.match(r.content, /\[doing\] Job/)
  assert.match(r.content, /read_file/)
  assert.equal(existsSync(join(proj, 'p1.txt')), true)
})

test('حارس التغير منذ القراءة يمنع الكتابة فوق تعديل خارجي', async () => {
  const { fileTools } = await import(ROOT + '/src/main/tools/files.ts')
  const read = fileTools.find((t) => t.name === 'read_file')
  const write = fileTools.find((t) => t.name === 'write_file')
  const edit = fileTools.find((t) => t.name === 'edit_file')
  const ctx = { cwd: () => proj, sessionId: 'staletes1', signal: new AbortController().signal, vision: false }
  writeFileSync(join(proj, 'stale.txt'), 'version one\n')
  const r1 = await read.run({ path: 'stale.txt' }, ctx)
  assert.equal(r1.isError, undefined)
  writeFileSync(join(proj, 'stale.txt'), 'version two external\n')
  const blocked = await write.run({ path: 'stale.txt', content: 'overwrite\n' }, ctx)
  assert.equal(blocked.isError, true)
  assert.match(blocked.content, /تغيّر الملف/)
  assert.match(readFileSync(join(proj, 'stale.txt'), 'utf8'), /version two/)
  const blockedEdit = await edit.run({ path: 'stale.txt', old_str: 'version two', new_str: 'version three' }, ctx)
  assert.equal(blockedEdit.isError, true)
  const r2 = await read.run({ path: 'stale.txt' }, ctx)
  assert.equal(r2.isError, undefined)
  const okEdit = await edit.run({ path: 'stale.txt', old_str: 'version two', new_str: 'version three' }, ctx)
  assert.equal(okEdit.isError, undefined)
  assert.match(readFileSync(join(proj, 'stale.txt'), 'utf8'), /version three/)
})

test('تنظيف مؤقت', () => {
  try { rmSync(dir, { recursive: true, force: true }) } catch {}
  try { rmSync(proj, { recursive: true, force: true }) } catch {}
})
