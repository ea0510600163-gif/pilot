import { writeFileSync, readFileSync, existsSync, mkdirSync, lstatSync, statSync, openSync, readSync, closeSync, renameSync, unlinkSync } from 'fs'
import { join } from 'path'
import type { AskOption, AskQuestion, TodoItem } from '@shared/types'
import { NEXT_STEPS_TOOL, askAnswerSummary, nextStepsOf, parseAskAnswers } from '@shared/ask'
import { readGlobalMemory, writeGlobalPreference } from '../store/globalMemory'
import { checkpoint, createProject, detectStackText, findBySlug, gitPromptSnapshot, listProjects, readAgentFile, writeTodoFile, type GitOutcome } from '../workspace/projects'
import { clip, errMsg, exec, resolvePath } from '../util/index'
import { Tool, ToolContext, fail, gitResult, ok, schema } from './types'

async function repoDirFor(ctx: ToolContext, pathInput: unknown): Promise<string> {
  const base = pathInput ? resolvePath(ctx.cwd(), String(pathInput)) : (ctx.project()?.dir ?? ctx.cwd())
  const top = await exec('git', ['rev-parse', '--show-toplevel'], { cwd: base, timeout: 4000 })
  return top.code === 0 && top.stdout.trim() ? top.stdout.trim() : base
}

async function gitDirFor(ctx: ToolContext): Promise<string> {
  return repoDirFor(ctx, undefined)
}

async function agentDirFor(ctx: ToolContext): Promise<string> {
  const p = ctx.project()
  return p ? p.dir : repoDirFor(ctx, undefined)
}

const isSymlinkPath = (p: string): boolean => {
  try {
    return lstatSync(p).isSymbolicLink()
  } catch {
    return false
  }
}

const agentLinkBlocked = (dir: string): boolean => isSymlinkPath(join(dir, '.agent'))

function readTailLines(file: string, maxBytes = 262144): string[] {
  const size = statSync(file).size
  if (size <= maxBytes) return readFileSync(file, 'utf8').split('\n')
  const fd = openSync(file, 'r')
  try {
    const buf = Buffer.alloc(maxBytes)
    const n = readSync(fd, buf, 0, maxBytes, size - maxBytes)
    return buf.subarray(0, n).toString('utf8').split('\n').slice(1)
  } finally {
    closeSync(fd)
  }
}

const TODO_STATUSES: TodoItem['status'][] = ['pending', 'doing', 'done', 'blocked']

export const projectTools: Tool[] = [
  {
    name: 'create_project',
    description: 'Initialize a new isolated project in {workspace}/{slug} with .agent/ memory and a Git repository, and bind the session to it.',
    schema: schema(
      {
        name: { type: 'string', description: 'Display name of the project' },
        slug: { type: 'string', description: 'English kebab-case directory name' },
        description: { type: 'string', description: 'Concise summary of the project goal' },
        stack: { type: 'string', description: 'Selected technical stack' }
      },
      ['name', 'slug', 'description', 'stack']
    ),
    async run(i, ctx) {
      try {
        const { project, git } = await createProject({ name: i.name, slug: i.slug, description: i.description, stack: i.stack })
        ctx.bind(project)
        return ok(`أُنشئ المشروع: ${project.dir}\nGit: ${git ? 'مفعّل' : 'غير متاح'}\nجميع المسارات النسبية تبدأ الآن من مجلد المشروع.`)
      } catch (e) {
        return fail(`تعذّر إنشاء المشروع: ${errMsg(e)} — تحقق من اسم/مسار مساحة العمل في الإعدادات ثم أعد المحاولة.`)
      }
    }
  },
  {
    name: 'open_project',
    description: 'Bind the session to an existing project by its slug and return its .agent/PROJECT.md and TODO.md.',
    schema: schema({ slug: { type: 'string', description: 'Existing project slug' } }, ['slug']),
    async run(i, ctx) {
      const p = findBySlug(String(i.slug))
      if (!p) return fail(`لا يوجد مشروع بهذا الاسم. المتاح: ${listProjects().map((x) => x.slug).join(', ') || 'لا شيء'}`)
      ctx.bind(p)
      return ok(`فُتح: ${p.dir}\n\n--- PROJECT.md ---\n${readAgentFile(p.dir, 'PROJECT.md')}\n--- TODO.md ---\n${readAgentFile(p.dir, 'TODO.md')}`)
    }
  },
  {
    name: 'list_projects',
    parallel: true,
    description: 'List all projects in the workspace with their slug, name, stack, and description.',
    schema: schema({}),
    async run() {
      const l = listProjects()
      if (!l.length) return ok('لا مشاريع بعد.')
      const shown = l.slice(0, 100)
      const rest = l.length > shown.length ? `\n… و${l.length - shown.length} مشروع آخر (افتح مشروعاً محدداً بـ open_project)` : ''
      return ok(shown.map((p) => `${p.slug} — ${p.name} (${p.stack}): ${p.description.slice(0, 100)}`).join('\n') + rest)
    }
  },
  {
    name: 'todo_write',
    description: 'Update the active task plan (the same store todo_read reads and the desktop progress tool writes). Each newly completed ("done") milestone automatically creates a Git checkpoint.',
    schema: schema(
      {
        items: {
          type: 'array',
          maxItems: 200,
          items: {
            type: 'object',
            properties: {
              text: { type: 'string', description: 'Task milestone description' },
              status: { type: 'string', enum: ['pending', 'doing', 'done', 'blocked'], description: 'One of pending/doing/done/blocked (in_progress is accepted as an alias for doing)' },
              priority: { type: 'string', enum: ['high', 'medium', 'low'], description: 'Optional priority of this milestone' }
            },
            required: ['text', 'status'],
            additionalProperties: false
          }
        }
      },
      ['items']
    ),
    async run(i, ctx) {
      if (!Array.isArray(i.items) || i.items.length === 0)
        return fail('todo_write يحتاج قائمة عناصر غير فارغة، مثل: {"items":[{"text":"...","status":"doing"},{"text":"...","status":"pending"}]} — أرسل الخطة الكاملة في نداء واحد.')
      if (i.items.length > 200)
        return fail(`الخطة تتجاوز 200 بنداً (${i.items.length}) — اختصرها في بنود مجمّعة ثم أعد الإرسال.`)
      const items: TodoItem[] = []
      for (let k = 0; k < i.items.length; k++) {
        const x = i.items[k] as { text?: unknown; status?: unknown }
        const text = typeof x?.text === 'string' ? x.text.trim() : ''
        if (!text || text.length > 500)
          return fail(`البند ${k + 1} يحتاج نصاً غير فارغ لا يتجاوز 500 حرف — صحّح الخطة وأعد الإرسال كاملة.`)
        const rawStatus = String(x?.status ?? '')
        const status = (rawStatus === 'in_progress' ? 'doing' : rawStatus) as TodoItem['status']
        if (!TODO_STATUSES.includes(status))
          return fail(`البند ${k + 1}: الحالة "${rawStatus}" غير صالحة — المسموح: pending/doing/done/blocked (أو in_progress كمرادف لـ doing).`)
        const rawPriority = (x as { priority?: unknown })?.priority
        const priority = rawPriority === 'high' || rawPriority === 'medium' || rawPriority === 'low' ? rawPriority : undefined
        if (rawPriority !== undefined && !priority)
          return fail(`البند ${k + 1}: الأولوية "${String(rawPriority)}" غير صالحة — المسموح: high/medium/low أو غائبة.`)
        items.push(priority ? { id: String(k + 1), text, status, priority } : { id: String(k + 1), text, status })
      }
      const cur = ctx.plan()
      const same = cur.length === items.length && items.every((x, k) => cur[k].text === x.text && cur[k].status === x.status && cur[k].priority === x.priority)
      if (same)
        return ok('الخطة كما هي بلا تغيير.')
      const prev = new Set<string>()
      const p = ctx.project()
      ctx.plan().filter((x) => x.status === 'done').forEach((x) => prev.add(x.text))
      if (p && !writeTodoFile(p.dir, items)) return fail('تعذّر حفظ TODO.md في مجلد المشروع — لم تُحدَّث الخطة.')
      ctx.setPlan(items)
      let cp: GitOutcome | null = null
      if (p) {
        const newlyDone = items.filter((x) => x.status === 'done' && !prev.has(x.text))
        if (newlyDone.length) cp = await checkpoint(await gitDirFor(ctx), `أُنجز: ${newlyDone[newlyDone.length - 1].text}`)
      }
      const done = items.filter((x) => x.status === 'done').length
      const summary = `الخطة محدّثة: ${done}/${items.length} منجز.`
      if (cp && cp.code !== 0) return ok(`${summary}\nتعذّرت نقطة الاسترجاع: ${cp.text}`)
      return ok(cp ? `${summary}\n${cp.text}` : summary)
    }
  },
  {
    name: 'todo_read',
    parallel: true,
    description: 'Read the current task plan exactly as stored (same plan store todo_write and the desktop progress tool write). Returns one line per item with its status.',
    schema: schema({}),
    async run(_i, ctx) {
      const items = ctx.plan()
      if (!items.length) return ok('لا خطة حالياً. أنشئها بـ todo_write قبل مهمة متعددة الخطوات.')
      const done = items.filter((x) => x.status === 'done').length
      return ok(`الخطة الحالية (${done}/${items.length} منجز):\n${items.map((x) => `[${x.status}] ${x.text}${x.priority ? ` (priority: ${x.priority})` : ''}`).join('\n')}`)
    }
  },
  {
    name: 'session_context',
    parallel: true,
    description: 'Read the current session/project working context in one call: the live plan, .agent/PROJECT.md + TODO.md + memory.json, detected stack/scripts, Git snapshot, and the tail of the .agent tool-call log (recent tool calls with success and duration). Read-only; useful after context summarization or when re-orienting mid-task.',
    schema: schema({}),
    async run(_i, ctx) {
      const gitDir = await gitDirFor(ctx)
      const dir = ctx.project()?.dir ?? gitDir
      const plan = ctx.plan()
      const parts: string[] = []
      parts.push(plan.length ? `الخطة الحية:\n${plan.map((x) => `[${x.status}] ${x.text}`).join('\n')}` : 'الخطة الحية: (لا خطة)')
      const stack = detectStackText(dir)
      if (stack) parts.push(`المكدس المكتشف:\n${stack}`)
      const git = await gitPromptSnapshot(gitDir)
      if (git) parts.push(`Git:\n${git}`)
      if (agentLinkBlocked(dir)) {
        parts.push('--- ملفات .agent ---\nمجلد .agent رابط رمزي — لم تُقرأ ملفاته (أزله أو حوّله إلى مجلد عادي إن كان مقصوداً).')
        return ok(parts.join('\n\n'))
      }
      parts.push(`--- PROJECT.md ---\n${readAgentFile(dir, 'PROJECT.md', 3500) || '(فارغ)'}`)
      parts.push(`--- TODO.md ---\n${readAgentFile(dir, 'TODO.md', 2000) || '(فارغ)'}`)
      parts.push(`--- memory.json ---\n${readAgentFile(dir, 'memory.json', 1200) || '(فارغ)'}`)
      try {
        const logPath = join(dir, '.agent', 'log.jsonl')
        if (existsSync(logPath)) {
          const rows = readTailLines(logPath).filter(Boolean).slice(-25)
          const calls = rows.map((r) => {
            try {
              const j = JSON.parse(r) as { tool?: string; ok?: boolean; ms?: number; input?: string }
              return `${j.ok === false ? '✗' : '✓'} ${j.tool ?? '?'} (${Math.round(Number(j.ms) || 0)}ms)${j.input ? ` ${String(j.input).slice(0, 120)}` : ''}`
            } catch {
              return null
            }
          }).filter(Boolean)
          if (calls.length) parts.push(`آخر ${calls.length} نداء أداة مسجلاً:\n${calls.join('\n')}`)
        }
      } catch {
        parts.push('تعذّرت قراءة سجل الأدوات (.agent/log.jsonl).')
      }
      return ok(parts.join('\n\n'))
    }
  },
  {
    name: 'checkpoint',
    description: 'Create a Git commit restore point in the active project. Commits every dirty file (git add -A) — same semantics as the auto-checkpoint when a plan item is marked done.',
    schema: schema({ message: { type: 'string', description: 'Commit message' } }, ['message']),
    async run(i, ctx) {
      const dir = await gitDirFor(ctx)
      return gitResult(await checkpoint(dir, String(i.message), { allowHooks: true }))
    }
  },
  {
    name: 'git_status',
    parallel: true,
    description: 'Read-only: branch, main branch, uncommitted changes (porcelain list, capped) and the last 5 commits of a repository. Defaults to the active project/workspace root.',
    schema: schema({ path: { type: 'string', description: 'Repository directory (default: active project/workspace root)' } }),
    async run(i, ctx) {
      const dir = await repoDirFor(ctx, i.path)
      if (!existsSync(join(dir, '.git'))) return fail(`ليس مستودع Git: ${dir} — تحقق من المسار أو أنشئ مشروعاً بـ create_project.`)
      const snap = await gitPromptSnapshot(dir)
      if (!snap) return fail(`تعذّرت قراءة حالة Git في ${dir} (الgit غير متاح أو المستودع تالف).`)
      return ok(snap)
    }
  },
  {
    name: 'git_diff',
    parallel: true,
    description: 'Read-only: diffstat of uncommitted changes against HEAD (staged and unstaged tracked files). full=true returns the unified diff instead (capped at 40000 chars). Untracked files appear only in git_status.',
    schema: schema(
      {
        path: { type: 'string', description: 'Repository directory (default: active project/workspace root)' },
        full: { type: 'boolean', description: 'Return the full unified diff instead of --stat (default false)' }
      }
    ),
    async run(i, ctx) {
      const dir = await repoDirFor(ctx, i.path)
      if (!existsSync(join(dir, '.git'))) return fail(`ليس مستودع Git: ${dir} — تحقق من المسار أو أنشئ مشروعاً بـ create_project.`)
      const r = await exec('git', ['diff', 'HEAD', ...(i.full ? [] : ['--stat'])], { cwd: dir, timeout: 15000 })
      if (r.code !== 0) return fail(`فشل git diff: ${(r.stderr || r.stdout).trim().slice(0, 400) || 'لا مخرجات'}`)
      const out = r.stdout.trim()
      if (!out) return ok('لا تغييرات مقابل HEAD (الملفات غير المتتبعة لا تظهر هنا — راجع git_status).')
      return ok(clip(out, 40000, 0.7))
    }
  },
  {
    name: 'memory_read',
    parallel: true,
    description: 'Read project memory (.agent/PROJECT.md, TODO.md, memory.json key-value facts) or global key-value preferences. Different store from the memory notebook tool (cross-session notes).',
    schema: schema({ scope: { type: 'string', enum: ['project', 'global'], description: 'Memory scope' } }, ['scope']),
    async run(i, ctx) {
      if (i.scope === 'global') return ok(clip(JSON.stringify(readGlobalMemory().prefs, null, 2), 24000))
      const dir = await agentDirFor(ctx)
      if (agentLinkBlocked(dir)) return fail('مجلد .agent رابط رمزي — لم تُقرأ ذاكرة المشروع. حوّله إلى مجلد عادي أولاً.')
      return ok(`--- PROJECT.md ---\n${readAgentFile(dir, 'PROJECT.md', 12000)}\n--- TODO.md ---\n${readAgentFile(dir, 'TODO.md')}\n--- memory.json ---\n${readAgentFile(dir, 'memory.json')}`)
    }
  },
  {
    name: 'memory_write',
    description: 'Store a key-value fact in the current project\'s .agent/memory.json or in global preferences. Different store from the memory notebook tool (cross-session notes).',
    schema: schema(
      {
        scope: { type: 'string', enum: ['project', 'global'], description: 'Memory scope' },
        key: { type: 'string', description: 'Fact key' },
        value: { type: 'string', description: 'Fact value' }
      },
      ['scope', 'key', 'value']
    ),
    async run(i, ctx) {
      const key = String(i.key ?? '').trim()
      if (!key || key.length > 200 || key === '__proto__')
        return fail('مفتاح الذاكرة يحتاج نصاً غير فارغ لا يتجاوز 200 حرف (وغير محفوظ "__proto__").')
      const value = String(i.value ?? '')
      if (value.length > 4000)
        return fail(`قيمة الذاكرة تتجاوز 4000 حرف (${value.length}) — اختصرها في حقيقة واحدة قصيرة أو قسّمها على مفاتيح.`)
      if (i.scope === 'global') {
        try {
          writeGlobalPreference(key, value)
        } catch (e) {
          return fail(`تعذّر الحفظ في الذاكرة العامة: ${errMsg(e)}`)
        }
        return ok('حُفظ في الذاكرة العامة.')
      }
      const dir = await agentDirFor(ctx)
      if (agentLinkBlocked(dir)) return fail('مجلد .agent رابط رمزي — لم تُكتب ذاكرة المشروع خارجه. حوّله إلى مجلد عادي أولاً.')
      const agentDir = join(dir, '.agent')
      try {
        mkdirSync(agentDir, { recursive: true })
      } catch (e) {
        return fail(`تعذّر إنشاء مجلد .agent: ${errMsg(e)}`)
      }
      const f = join(agentDir, 'memory.json')
      if (isSymlinkPath(f)) return fail(`ملف ذاكرة المشروع رابط رمزي ولا يُكتب فوقه: ${f} — حوّله إلى ملف عادي أولاً.`)
      let j: { facts: Record<string, string> } = { facts: {} }
      try {
        if (existsSync(f)) {
          const raw = JSON.parse(readFileSync(f, 'utf8')) as unknown
          if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('بنية غير صالحة')
          const facts = (raw as { facts?: unknown }).facts
          if (facts !== undefined && (facts === null || typeof facts !== 'object' || Array.isArray(facts))) throw new Error('facts ليست كائناً')
          j = { facts: { ...((facts as Record<string, string> | undefined) ?? {}) } }
        }
      } catch {
        return fail(`ملف ذاكرة المشروع تالف ولا يمكن الكتابة فوقه: ${f} — افحصه بـ read_file وأصلحه أولاً.`)
      }
      j.facts[key] = value
      const tmp = `${f}.tmp-${process.pid}`
      try {
        writeFileSync(tmp, JSON.stringify(j, null, 2))
        renameSync(tmp, f)
      } catch (e) {
        try {
          unlinkSync(tmp)
        } catch {}
        return fail(`تعذّر حفظ ذاكرة المشروع: ${errMsg(e)}`)
      }
      return ok('حُفظ في ذاكرة المشروع.')
    }
  },
  {
    name: 'ask_user',
    phase: 'waiting',
    description: `Ask the user one or more questions and wait for the reply. The questions arrive as one numbered list the user answers in place: each question shows its options as selectable rows, and carries its own note box for a free-text answer or an addition to the choice.

Use it whenever a decision changes the work and only the user can make it — scope, target, approach, naming, data, permissions. Ask several questions in one call when they belong to the same decision round; ask a second round only after reading the first answers.

Each question is one sentence, concrete, and answerable. Every question carries 2–6 options, the recommended one first, each with a one-line description of what choosing it means; for an open-ended question the options are the most likely concrete answers, since the note box always accepts free text. Mark multi:true only when several options can be true at once.

Do not ask what a file, a search or a sensible default already answers. Wait for the reply; the tool returns the user's answers as text.`,
    schema: schema(
      {
        title: { type: 'string', description: 'Short heading over the list, e.g. "قبل أن أبدأ: أربعة قرارات"' },
        questions: {
          type: 'array',
          minItems: 1,
          maxItems: 6,
          items: {
            type: 'object',
            properties: {
              header: { type: 'string', description: 'One or two word label for the question, e.g. "النطاق"' },
              question: { type: 'string', description: 'The question itself, one sentence' },
              options: {
                type: 'array',
                minItems: 2,
                maxItems: 6,
                items: {
                  type: 'object',
                  properties: {
                    label: { type: 'string', description: 'The choice, short' },
                    description: { type: 'string', description: 'Optional one line: what choosing this means or costs' }
                  },
                  required: ['label'],
                  additionalProperties: false
                },
                description: 'Selectable answers, recommended first'
              },
              multi: { type: 'boolean', description: 'True when more than one option may be selected' }
            },
            required: ['question', 'options'],
            additionalProperties: false
          },
          description: 'The questions, in the order the user should answer them'
        },
        question: { type: 'string', description: 'Legacy single question; use questions instead' },
        options: { type: 'array', items: { type: 'string' }, description: 'Legacy options for the single question' }
      },
      []
    ),
    async run(i, ctx) {
      const text = (v: unknown) => String(v ?? '').trim()
      const optionsOf = (raw: unknown): AskOption[] => {
        const list = Array.isArray(raw) ? raw : []
        const out: AskOption[] = []
        for (const item of list) {
          if (typeof item === 'string') {
            const label = item.trim()
            if (label) out.push({ label })
          } else if (item && typeof item === 'object') {
            const o = item as Record<string, unknown>
            const label = text(o.label) || text(o.title) || text(o.value)
            if (label) out.push({ label: label.slice(0, 160), description: text(o.description) || undefined })
          }
          if (out.length >= 6) break
        }
        const seen = new Set<string>()
        return out.filter((o) => (seen.has(o.label) ? false : (seen.add(o.label), true)))
      }
      const questions: AskQuestion[] = []
      for (const raw of Array.isArray(i.questions) ? i.questions : []) {
        if (questions.length >= 6) break
        const src = (raw ?? {}) as Record<string, unknown>
        const body = text(src.question)
        if (!body) continue
        const options = optionsOf(src.options)
        questions.push({
          id: `q${questions.length + 1}`,
          question: body.slice(0, 400),
          header: text(src.header).slice(0, 40) || undefined,
          options: options.length ? options : undefined,
          multi: src.multi === true
        })
      }
      if (!questions.length) {
        const single = text(i.question)
        if (!single) return fail('لا يوجد سؤال — مرّر questions كقائمة أسئلة، أو question لسؤال واحد.')
        const options = optionsOf(i.options)
        questions.push({ id: 'q1', question: single.slice(0, 400), options: options.length ? options : undefined })
      }
      const title = text(i.title).slice(0, 120) || undefined
      const reply = await ctx.ask({ title, questions })
      const answers = parseAskAnswers(reply)
      if (!answers) return ok(`إجابة المستخدم: ${reply || '(لا إجابة — أُلغي انتظار الرد)'}`)
      const label = questions.length > 1 ? `إجابات المستخدم على ${questions.length} أسئلة:` : 'إجابة المستخدم:'
      return ok(`${label}\n${askAnswerSummary(answers, questions)}`)
    }
  },
  {
    name: NEXT_STEPS_TOOL,
    parallel: true,
    description: 'Close the task with up to three follow-up actions shown to the user as buttons under your final reply — for example testing every screen in the preview, adding a feature, or publishing. A click sends that action\'s prompt as the user\'s next message; the user can also dismiss them. Sent in the same response as the final report, it ends the run once delivered, so the deliverable reaches the user without waiting on optional work. Returns how many buttons are shown.',
    schema: schema(
      {
        suggestions: {
          type: 'array',
          minItems: 1,
          maxItems: 3,
          items: {
            type: 'object',
            properties: {
              label: { type: 'string', description: 'Button text in the user\'s language, two to five words, e.g. "اختبر كل الأقسام"' },
              prompt: { type: 'string', description: 'The complete instruction sent as the user\'s message when the button is clicked' }
            },
            required: ['label', 'prompt'],
            additionalProperties: false
          },
          description: 'Next actions, most useful first'
        }
      },
      ['suggestions']
    ),
    async run(i) {
      const steps = nextStepsOf(i)
      if (!steps.length) return fail('suggestions يحتاج عنصراً واحداً على الأقل فيه label وprompt غير فارغين.')
      return ok(`Shown under the final reply as ${steps.length} button${steps.length > 1 ? 's' : ''}: ${steps.map((s) => s.label).join(' | ')}. The run ends after this response.`)
    }
  },
  {
    name: 'list_sessions',
    parallel: true,
    description: 'List chat sessions with their ids, titles, project binding and live status (running/idle). Scope "project" limits to sessions bound to the current project; default searches all sessions.',
    schema: schema({ scope: { type: 'string', enum: ['all', 'project'], description: 'Search scope (default "all")' } }),
    async run(i, ctx) {
      const { listSessions } = await import('../agent/session')
      const all = listSessions()
      const rows = i.scope === 'project' ? all.filter((s) => s.projectId && s.projectId === ctx.project()?.id) : all
      return ok(rows.length ? rows.slice(0, 40).map((s) => `- ${s.id} · ${s.title} · ${s.running ? 'running' : 'idle'}${s.projectId ? ` · project:${s.projectId}` : ''}${s.archived ? ' · archived' : ''}`).join('\n') : 'لا جلسات في النطاق المطلوب.')
    }
  },
  {
    name: 'read_session',
    parallel: true,
    description: 'Read the messages of another chat session by id (role, text and tool-call names; images summarized). Use limit to cap how many trailing messages come back.',
    schema: schema(
      {
        session_id: { type: 'string', description: 'Target session id from list_sessions' },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Trailing messages to return (default 30)' }
      },
      ['session_id']
    ),
    async run(i) {
      const { getSession } = await import('../agent/session')
      const s = getSession(String(i.session_id ?? ''))
      if (!s) return fail(`لا توجد جلسة بالمعرّف "${String(i.session_id ?? '')}".`)
      const limit = Math.min(Math.max(1, Number(i.limit) || 30), 200)
      const msgs = s.messages.slice(-limit)
      if (!msgs.length) return ok(`الجلسة ${s.id} «${s.title}» فارغة.`)
      const lines = msgs.map((m) => {
        const body = m.content
          .map((b) => {
            if (b.type === 'text') return b.text
            if (b.type === 'thinking') return `[thinking] ${b.text.slice(0, 300)}`
            if (b.type === 'tool_use') return `[tool:${b.name}]`
            if (b.type === 'tool_result') return `[result] ${String(b.content).slice(0, 400)}`
            if (b.type === 'image') return '[image]'
            return ''
          })
          .join('\n')
          .slice(0, 4000)
        return `--- ${m.role} ---\n${body}`
      })
      return ok(clip(`الجلسة ${s.id} «${s.title}» (${s.running ? 'running' : 'idle'}) — آخر ${msgs.length} رسالة:\n${lines.join('\n')}`, 24000))
    }
  },
  {
    name: 'send_to_session',
    description: 'Send a message to another chat session by id. If that session is running, the message is queued as steering and drained at its next step; if it is idle, a new run starts with your message. The target session_id must differ from this session.',
    schema: schema(
      {
        session_id: { type: 'string', description: 'Target session id from list_sessions' },
        message: { type: 'string', description: 'Message to deliver to the target session' }
      },
      ['session_id', 'message']
    ),
    async run(i, ctx) {
      const targetId = String(i.session_id ?? '')
      const message = String(i.message ?? '').trim()
      if (!message) return fail('حقل message مطلوب.')
      if (message.length > 8000) return fail(`الرسالة تتجاوز 8000 حرف (${message.length}) — اختصرها أو قسّمها على رسائل.`)
      if (targetId === ctx.sessionId) return fail('لا يمكن إرسال رسالة إلى جلستك الحالية عبر هذه الأداة — اكتب مباشرة في ردّك.')
      const { getSession } = await import('../agent/session')
      const target = getSession(targetId)
      if (!target) return fail(`لا توجد جلسة بالمعرّف "${targetId}".`)
      if (target.archived) return fail(`الجلسة «${target.title}» مؤرشفة — ألغِ أرشفتها من الواجهة قبل إرسال رسالة إليها.`)
      const wasRunning = target.running
      const { runAgent } = await import('../agent/loop')
      void runAgent(target, { userText: message }).catch(() => {})
      if (wasRunning)
        return ok(`Accepted — queued to session ${targetId} «${target.title}» (running), will be delivered at its next step.`)
      if (!target.running)
        return fail(`لم تبدأ الجلسة ${targetId} «${target.title}» فعلياً (قد تكون مقفلة بتراجع جارٍ، أو جلسة تحكم أخرى تعمل الآن، أو بلا نموذج متاح) — الرسالة لم تُسلَّم. تحقق بـ read_session ثم أعد المحاولة بعد معالجة السبب.`)
      return ok(`Accepted — started a run in session ${targetId} «${target.title}» with your message. Track it with read_session or wait_sessions.`)
    }
  },
  {
    name: 'wait_sessions',
    description: 'Wait until the listed sessions stop running or the timeout elapses, then report each session\'s status. Polls every 500ms; timeout_ms defaults to 120000 and caps at 1800000.',
    schema: schema(
      {
        session_ids: { type: 'array', items: { type: 'string' }, description: 'Session ids to wait for' },
        timeout_ms: { type: 'integer', minimum: 0, description: 'Wait budget in milliseconds (default 120000, max 1800000)' }
      },
      ['session_ids']
    ),
    async run(i, ctx) {
      const rawIds: unknown[] = Array.isArray(i.session_ids) ? i.session_ids : []
      const ids: string[] = [...new Set(rawIds.map((x: unknown): string => String(x)).filter((x: string) => Boolean(x)))]
      if (!ids.length) return fail('حقل session_ids مطلوب بقائمة غير فارغة.')
      if (ids.includes(ctx.sessionId))
        return fail('لا يمكن انتظار جلستك الحالية — انتظارها يعني انتظار هذا النداء نفسه حتى المهلة. أدرج جلسات أخرى فقط.')
      const rawBudget = i.timeout_ms === undefined || i.timeout_ms === null ? 120_000 : Number(i.timeout_ms)
      const budget = Math.min(Math.max(0, Number.isFinite(rawBudget) ? rawBudget : 120_000), 1_800_000)
      const { getSession } = await import('../agent/session')
      const deadline = Date.now() + budget
      let endedByTimeout = false
      for (;;) {
        const running = ids.filter((id: string) => getSession(id)?.running)
        if (!running.length) break
        if (Date.now() >= deadline) {
          endedByTimeout = true
          break
        }
        if (ctx.signal.aborted) return fail('أُوقف الانتظار.')
        await new Promise((r) => setTimeout(r, 500))
      }
      const lines = ids.map((id: string) => {
        const s = getSession(id)
        if (!s) return `- ${id}: unknown session`
        return `- ${id} «${s.title}»: ${s.running ? 'running' : 'idle'}`
      })
      return ok(`Wait ended (${endedByTimeout ? 'timed out' : 'all idle'}).\n${lines.join('\n')}`)
    }
  }
]
