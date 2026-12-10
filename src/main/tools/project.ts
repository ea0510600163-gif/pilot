import { writeFileSync, readFileSync, existsSync, mkdirSync } from 'fs'
import { join } from 'path'
import type { TodoItem } from '@shared/types'
import { readGlobalMemory, writeGlobalPreference } from '../store/globalMemory'
import { checkpoint, createProject, detectStackText, findBySlug, gitPromptSnapshot, listProjects, readAgentFile, writeTodoFile, type GitOutcome } from '../workspace/projects'
import { clip, exec, resolvePath } from '../util/index'
import { Tool, ToolContext, fail, gitResult, ok, schema } from './types'

async function repoDirFor(ctx: ToolContext, pathInput: unknown): Promise<string> {
  const base = pathInput ? resolvePath(ctx.cwd(), String(pathInput)) : (ctx.project()?.dir ?? ctx.cwd())
  const top = await exec('git', ['rev-parse', '--show-toplevel'], { cwd: base, timeout: 4000 })
  return top.code === 0 && top.stdout.trim() ? top.stdout.trim() : base
}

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
      const { project, git } = await createProject({ name: i.name, slug: i.slug, description: i.description, stack: i.stack })
      ctx.bind(project)
      return ok(`أُنشئ المشروع: ${project.dir}\nGit: ${git ? 'مفعّل' : 'غير متاح'}\nجميع المسارات النسبية تبدأ الآن من مجلد المشروع.`)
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
      return ok(l.length ? l.map((p) => `${p.slug} — ${p.name} (${p.stack}): ${p.description.slice(0, 100)}`).join('\n') : 'لا مشاريع بعد.')
    }
  },
  {
    name: 'todo_write',
    description: 'Update the active task plan (the same store todo_read reads and the desktop progress tool writes). Each newly completed ("done") milestone automatically creates a Git checkpoint.',
    schema: schema(
      {
        items: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              text: { type: 'string', description: 'Task milestone description' },
              status: { type: 'string', enum: ['pending', 'doing', 'done', 'blocked'], description: 'One of pending/doing/done/blocked (in_progress is accepted as an alias for doing)' }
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
      const cur = ctx.plan()
      const same = cur.length === i.items.length && i.items.every((x: TodoItem, k: number) => cur[k].text === x.text && cur[k].status === x.status)
      if (same)
        return fail('الخطة المُرسلة مطابقة للحالية بلا أي تغيير.')
      const prev = new Set<string>()
      const normalizeStatus = (s: string): TodoItem['status'] => (s === 'in_progress' ? 'doing' : s) as TodoItem['status']
      const items: TodoItem[] = (i.items as { text: string; status: TodoItem['status'] }[]).map((x, k) => ({ id: String(k + 1), text: x.text, status: normalizeStatus(String(x.status)) }))
      const p = ctx.project()
      ctx.plan().filter((x) => x.status === 'done').forEach((x) => prev.add(x.text))
      if (p && !writeTodoFile(p.dir, items)) return fail('تعذّر حفظ TODO.md في مجلد المشروع — لم تُحدَّث الخطة.')
      ctx.setPlan(items)
      let cp: GitOutcome | null = null
      if (p) {
        const newlyDone = items.filter((x) => x.status === 'done' && !prev.has(x.text))
        if (newlyDone.length) cp = await checkpoint(p.dir, `أُنجز: ${newlyDone[newlyDone.length - 1].text}`)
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
      return ok(`الخطة الحالية (${done}/${items.length} منجز):\n${items.map((x) => `[${x.status}] ${x.text}`).join('\n')}`)
    }
  },
  {
    name: 'session_context',
    parallel: true,
    description: 'Read the current session/project working context in one call: the live plan, .agent/PROJECT.md + TODO.md + memory.json, detected stack/scripts, Git snapshot, and the tail of the .agent tool-call log (recent tool calls with success and duration). Read-only; useful after context summarization or when re-orienting mid-task.',
    schema: schema({}),
    async run(_i, ctx) {
      const dir = ctx.project()?.dir ?? ctx.cwd()
      const plan = ctx.plan()
      const parts: string[] = []
      parts.push(plan.length ? `الخطة الحية:\n${plan.map((x) => `[${x.status}] ${x.text}`).join('\n')}` : 'الخطة الحية: (لا خطة)')
      const stack = detectStackText(dir)
      if (stack) parts.push(`المكدس المكتشف:\n${stack}`)
      const git = await gitPromptSnapshot(dir)
      if (git) parts.push(`Git:\n${git}`)
      parts.push(`--- PROJECT.md ---\n${readAgentFile(dir, 'PROJECT.md', 3500) || '(فارغ)'}`)
      parts.push(`--- TODO.md ---\n${readAgentFile(dir, 'TODO.md', 2000) || '(فارغ)'}`)
      parts.push(`--- memory.json ---\n${readAgentFile(dir, 'memory.json', 1200) || '(فارغ)'}`)
      try {
        const logPath = join(dir, '.agent', 'log.jsonl')
        if (existsSync(logPath)) {
          const rows = readFileSync(logPath, 'utf8').split('\n').filter(Boolean).slice(-25)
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
      } catch {}
      return ok(parts.join('\n\n'))
    }
  },
  {
    name: 'checkpoint',
    description: 'Create a Git commit restore point in the active project. Commits every dirty file (git add -A) — same semantics as the auto-checkpoint when a plan item is marked done.',
    schema: schema({ message: { type: 'string', description: 'Commit message' } }, ['message']),
    async run(i, ctx) {
      const dir = ctx.project()?.dir ?? ctx.cwd()
      return gitResult(await checkpoint(dir, String(i.message)))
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
      if (i.scope === 'global') return ok(JSON.stringify(readGlobalMemory().prefs, null, 2))
      const dir = ctx.project()?.dir ?? ctx.cwd()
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
      if (i.scope === 'global') {
        writeGlobalPreference(String(i.key), String(i.value))
        return ok('حُفظ في الذاكرة العامة.')
      }
      const dir = ctx.project()?.dir ?? ctx.cwd()
      const agentDir = join(dir, '.agent')
      mkdirSync(agentDir, { recursive: true })
      const f = join(agentDir, 'memory.json')
      let j: { facts: Record<string, string> } = { facts: {} }
      try {
        if (existsSync(f)) {
          const raw = JSON.parse(readFileSync(f, 'utf8')) as unknown
          if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('بنية غير صالحة')
          j = { facts: ((raw as { facts?: unknown }).facts && typeof (raw as { facts?: unknown }).facts === 'object' ? (raw as { facts: Record<string, string> }).facts : {}) }
        }
      } catch {
        return fail(`ملف ذاكرة المشروع تالف ولا يمكن الكتابة فوقه: ${f} — افحصه بـ read_file وأصلحه أولاً.`)
      }
      j.facts[String(i.key)] = String(i.value)
      writeFileSync(f, JSON.stringify(j, null, 2))
      return ok('حُفظ في ذاكرة المشروع.')
    }
  },
  {
    name: 'ask_user',
    phase: 'waiting',
    description: 'Ask the user a clarifying question with optional multiple-choice answers and wait for their reply.',
    schema: schema(
      {
        question: { type: 'string', description: 'Question to ask the user' },
        options: { type: 'array', items: { type: 'string' }, description: 'Optional 2–4 quick-reply choices' }
      },
      ['question']
    ),
    async run(i, ctx) {
      const a = await ctx.ask(String(i.question), Array.isArray(i.options) ? i.options.slice(0, 4).map(String) : undefined)
      return ok(`إجابة المستخدم: ${a || '(لا إجابة)'}`)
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
      return ok(`الجلسة ${s.id} «${s.title}» (${s.running ? 'running' : 'idle'}) — آخر ${msgs.length} رسالة:\n${lines.join('\n')}`)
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
      if (targetId === ctx.sessionId) return fail('لا يمكن إرسال رسالة إلى جلستك الحالية عبر هذه الأداة — اكتب مباشرة في ردّك.')
      const { getSession } = await import('../agent/session')
      const target = getSession(targetId)
      if (!target) return fail(`لا توجد جلسة بالمعرّف "${targetId}".`)
      if (target.running) {
        target.pending.push({ text: message })
        return ok(`Accepted — queued to session ${targetId} «${target.title}» (running), will be delivered at its next step.`)
      }
      const { runAgent } = await import('../agent/loop')
      void runAgent(target, { userText: message }).catch(() => {})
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
      const ids: string[] = (Array.isArray(i.session_ids) ? i.session_ids.map((x: unknown) => String(x)) : []).filter((x: string) => Boolean(x))
      if (!ids.length) return fail('حقل session_ids مطلوب بقائمة غير فارغة.')
      const budget = Math.min(Math.max(0, Number(i.timeout_ms) || 120_000), 1_800_000)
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
