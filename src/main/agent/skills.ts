import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'fs'
import { basename, join } from 'path'
import type { SkillInfo } from '@shared/types'
import { log } from '../logger'
import { errMsg } from '../util/index'

export type Skill = SkillInfo

const ID_RE = /^[a-z0-9][a-z0-9._-]*$/i
const SKILL_READ_CAP = 512 * 1024

function readSkillHead(file: string): string {
  const fd = openSync(file, 'r')
  try {
    const buf = Buffer.alloc(SKILL_READ_CAP)
    return buf.subarray(0, readSync(fd, buf, 0, buf.length, 0)).toString('utf8')
  } finally {
    closeSync(fd)
  }
}

function writeSkillAtomic(dir: string, id: string, content: string): void {
  const target = join(dir, `${id}.md`)
  const tmp = `${target}.tmp-${process.pid}`
  writeFileSync(tmp, content, 'utf8')
  renameSync(tmp, target)
}

function sanitizeSkillId(raw: string): string {
  const clean = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
  return clean || `skill-${Date.now().toString(36)}`
}

function parseSkill(id: string, raw: string): Skill {
  const text = String(raw ?? '')
  let fmLabel = ''
  let fmDesc = ''
  if (text.startsWith('---')) {
    const end = text.indexOf('\n---', 3)
    if (end > 0) {
      for (const line of text.slice(3, end).split(/\r?\n/)) {
        const m = /^([A-Za-z_-]+):\s*(.*)$/.exec(line.trim())
        if (!m) continue
        const v = m[2].replace(/^["']|["']$/g, '').trim()
        if (m[1] === 'name') fmLabel = v
        else if (m[1] === 'description') fmDesc = v
        else if (m[1] === 'when_to_use' && !fmDesc) fmDesc = v
      }
    }
  }
  const label = fmLabel || /^#\s+(.+)$/m.exec(text)?.[1]?.trim() || id
  const labelAr = /^#ar:?\s+(.+)$/m.exec(text)?.[1]?.trim()
  const quoted = /^>\s+(.+)$/m.exec(text)?.[1]?.trim()
  const quotedAr = /^>ar:?\s+(.+)$/m.exec(text)?.[1]?.trim()
  const firstLine = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith('#') && !l.startsWith('>') && !l.startsWith('---'))
  const description = (fmDesc || quoted || firstLine || '').slice(0, 160)
  const skill: Skill = {
    id,
    label,
    description,
    content: text,
    isDefault: Object.prototype.hasOwnProperty.call(DEFAULT_SKILL_FILES, id)
  }
  if (labelAr) skill.labelAr = labelAr
  if (quotedAr) skill.descriptionAr = quotedAr.slice(0, 160)
  return skill
}

function stripSkillHead(body: string): string {
  const lines = String(body ?? '').replace(/\r/g, '').split('\n')
  let i = 0
  while (i < lines.length && (/^\s*(#ar:?|#|>ar:?|>)(\s|$)/.test(lines[i]) || !lines[i].trim())) i++
  return lines.slice(i).join('\n').trim()
}

function formatSkillMarkdown(input: { label: string; labelAr?: string; description: string; descriptionAr?: string; content: string }): string {
  const body = stripSkillHead(input.content)
  const title = String(input.label ?? '').trim() || 'Custom Skill'
  const titleAr = String(input.labelAr ?? '').trim()
  const desc = String(input.description ?? '').trim()
  const descAr = String(input.descriptionAr ?? '').trim()
  const head = [`# ${title}`, ...(titleAr ? [`#ar ${titleAr}`] : []), ...(desc ? [`> ${desc}`] : []), ...(descAr ? [`>ar ${descAr}`] : [])].join('\n')
  return `${head}\n\n${body}\n`
}

export function ensureSkillsDir(dir: string, seed: Record<string, string> = DEFAULT_SKILL_FILES): string {
  mkdirSync(dir, { recursive: true })
  let files: string[] = []
  try {
    files = readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.md'))
  } catch (e) {
    log.warn('تعذّرت قراءة مجلد المهارات', errMsg(e))
    files = []
  }
  if (!files.length) {
    for (const [id, content] of Object.entries(seed)) {
      try {
        writeFileSync(join(dir, `${id}.md`), content, 'utf8')
      } catch (e) {
        log.warn('تعذّرت كتابة مهارة افتراضية', errMsg(e))
      }
    }
  }
  return dir
}

function parseDirSkill(dir: string, entry: string): Skill | null {
  const skillMd = join(dir, entry, 'SKILL.md')
  if (!existsSync(skillMd)) return null
  const raw = readSkillHead(skillMd)
  const fmName = /^name:\s*(.+)$/m.exec(raw.startsWith('---') ? raw.slice(3, raw.indexOf('\n---', 3) > 0 ? raw.indexOf('\n---', 3) : raw.length) : '')?.[1]?.trim().replace(/^["']|["']$/g, '')
  const id = sanitizeSkillId(fmName || entry)
  const skill = parseSkill(id, raw)
  skill.dir = join(dir, entry)
  return skill
}

export function listSkills(dir: string): Skill[] {
  let entries: string[] = []
  try {
    entries = readdirSync(dir)
  } catch (e) {
    log.warn('تعذّرت قراءة مجلد المهارات', errMsg(e))
    return []
  }
  const out: Skill[] = []
  const seen = new Set<string>()
  for (const f of entries.sort()) {
    try {
      if (f.toLowerCase().endsWith('.md')) {
        const id = f.replace(/\.md$/i, '')
        if (!ID_RE.test(id) || seen.has(id.toLowerCase())) continue
        seen.add(id.toLowerCase())
        out.push(parseSkill(id, readSkillHead(join(dir, f))))
      } else {
        const skill = parseDirSkill(dir, f)
        if (skill && !seen.has(skill.id.toLowerCase())) {
          seen.add(skill.id.toLowerCase())
          out.push(skill)
        }
      }
    } catch (e) {
      log.warn(`تجاوز مهارة تالفة: ${f}`, errMsg(e))
    }
  }
  return out.sort((a, b) => {
    if (a.id === 'skill-creator') return -1
    if (b.id === 'skill-creator') return 1
    return a.id.localeCompare(b.id)
  })
}

export function getSkill(dir: string, id: string): Skill | undefined {
  const key = String(id ?? '').trim()
  if (!ID_RE.test(key)) return undefined
  const file = join(dir, `${key}.md`)
  if (existsSync(file)) {
    try {
      return parseSkill(key, readSkillHead(file))
    } catch (e) {
      log.warn(`تعذّرت قراءة المهارة ${key}`, errMsg(e))
      return undefined
    }
  }
  try {
    const byDir = parseDirSkill(dir, key)
    if (byDir) return byDir
    for (const entry of readdirSync(dir)) {
      const skill = parseDirSkill(dir, entry)
      if (skill && skill.id.toLowerCase() === key.toLowerCase()) return skill
    }
  } catch {}
  return undefined
}

export function saveSkill(dir: string, input: { id: string; label?: string; labelAr?: string; description?: string; descriptionAr?: string; content: string }): Skill {
  mkdirSync(dir, { recursive: true })
  const id = sanitizeSkillId(input.id || input.label || 'custom-skill')
  const md = formatSkillMarkdown({
    label: input.label || id,
    labelAr: input.labelAr || '',
    description: input.description || '',
    descriptionAr: input.descriptionAr || '',
    content: input.content
  })
  writeSkillAtomic(dir, id, md)
  return parseSkill(id, md)
}

export function importSkillFile(dir: string, file: string): Skill {
  mkdirSync(dir, { recursive: true })
  const raw = readFileSync(file, 'utf8').replace(/\r/g, '')
  const base = sanitizeSkillId(basename(file).replace(/\.(md|markdown|txt)$/i, ''))
  let id = base
  for (let n = 2; existsSync(join(dir, `${id}.md`)); n++) id = `${base.slice(0, 52)}-${n}`
  writeSkillAtomic(dir, id, raw.endsWith('\n') ? raw : raw + '\n')
  return parseSkill(id, raw)
}

export function deleteSkill(dir: string, id: string): boolean {
  const key = String(id ?? '').trim()
  if (!ID_RE.test(key)) return false
  const file = join(dir, `${key}.md`)
  if (!existsSync(file)) return false
  try {
    unlinkSync(file)
    return true
  } catch (e) {
    log.warn(`تعذّر حذف المهارة ${key}`, errMsg(e))
    return false
  }
}

export const DEFAULT_SKILL_FILES: Record<string, string> = {
  'skill-creator': `# Skill Creator
#ar صانع المهارات
> Create or update reusable skills. Use when the user asks for a new skill, playbook, or domain guide — or to edit an existing one.
>ar أنشئ مهارات قابلة لإعادة الاستخدام أو حدّثها عندما يطلب المستخدم مهارة جديدة أو دليل عمل.

- Trigger: user wants a new reusable skill, or says "create / convert / edit / update skill". Do not trigger for one-off tasks — skills are reusable guides, never single answers.
- Scope: one skill per run. For multiple skills, repeat the full process serially — validate each one before starting the next. Never invent capabilities the app does not have.

- Language: guide body is English only; display metadata is bilingual — {id, label, description} in English plus optional {labelAr, descriptionAr} shown in the Arabic UI. Ask the user for Arabic names when the UI language is Arabic; never translate blindly.

- Naming:
  - \`id\`: English kebab-case, max 60 chars, verb-noun form (e.g. \`pdf-merge\`, \`api-tester\`, \`rtl-landing\`). Never rename an existing \`id\`.
  - \`label\`: 2–4 word professional English title, Title Case, no hype words ("ultimate", "super", "best").
  - \`labelAr\`: short Arabic title shown in the Arabic UI.
  - \`description\`: one line, third-person, English — state WHEN the skill applies, not what it is (e.g. "Use when the app must merge PDFs or extract form fields."). Start with "Use when".
  - \`descriptionAr\`: same rule in Arabic, starting with "يُستخدم عندما".

- Workflow:
  1. Clarify first: ask what the skill must do, 2–3 trigger phrases, and one concrete example. Maximum 3 questions, most important first — never overwhelm in one message. Do not write content before answers arrive.
  2. Plan: list the reusable contents the skill needs (procedures, reference material, templates, quality gates). Separate core knowledge (goes in body) from project-specific detail (stays out — reference \`read_file\` / \`list_dir\` instead).
  3. Draft the body: Purpose (2 lines max), When to use (trigger bullets), Steps (numbered, imperative verb-first: "Run…", "Verify…", "Save…"), Tools (only real Pilot tools with exact names), Quality gates (verifiable checks). Short bullets, no paragraphs, no filler, no second person.
  4. Verify every tool name and path before saving — a skill referencing a nonexistent tool is a failed skill. Re-read the draft once for dead steps, duplicated info, placeholders, TODOs, and fake data; delete all of them.
  5. Save: call \`skill_save\` with \`{id, label, description, content}\` plus \`labelAr\` / \`descriptionAr\` when the user gives Arabic names, then confirm via \`skill_list\` and show the user the saved summary.
  6. Iterate: after real use, note where the agent struggled and update the content — test again.

- Content rules:
  - Markdown only: start with \`# {label}\` title (optional \`#ar {labelAr}\` next line), then \`> {description}\` quote line (optional \`>ar {descriptionAr}\` next line).
  - Fixed sections in this order: Purpose, When to use, Steps, Tools, Quality gates. No extra sections.
  - Reference only real Pilot tools: \`read_file\`, \`write_file\`, \`edit_file\`, \`list_dir\`, \`glob\`, \`grep\`, \`run_command\`, \`preview_open\`, \`visual_check\`, \`browser_snapshot\`, \`computer\`, \`web_search\`, \`web_fetch\`, \`skill_read\`, \`skill_list\`. Never invent tool names or parameters.
  - Keep the body under 800 words. Concrete commands and paths beat abstract advice. Every step must be executable on first use with no missing context.

- Anti-patterns (reject these in every draft):
  - Vague steps ("optimize the code", "handle errors properly") with no concrete action.
  - Asking the user for information the agent can read itself via \`read_file\`, \`list_dir\`, or \`glob\`.
  - Duplicating the same instruction in two sections.
  - Promising results ("guaranteed pixel-perfect") instead of verifiable checks.

- Edit existing skill:
  - Read the current file first via \`skill_read\` before changing anything.
  - Change only what the user asked — keep style and structure consistent.
  - Never rename the \`id\`: renaming requires creating a new skill.

- Quality gate (all must hold before saving):
  - A new agent reading only this skill can perform the task with zero follow-up questions.
  - Every tool name and file path in the body is real and correctly spelled.
  - Title, description, and body agree with each other — no contradictions.
  - No placeholders, no TODOs, no fake data, no hype words.`,
  'dynamic-workflows': `# Dynamic Workflows
#ar سير العمل الديناميكي
> Use when writing, debugging, or resubmitting a dynamic-workflow script for the create_workflow tool: choosing subagent topology, typing subagent results, fanning out over files or git, gating loops on world.run commands, template testing with eval_workflow_snippet, planner-reviewer loops, confirming findings, report() salvage, the report shape a run returns, publishing artifacts the user opens, leaving typed holes to fill mid-run, and handling a backgrounded run.
>ar يُستخدم عند كتابة سكربت سير عمل ديناميكي لأداة create_workflow أو تصحيحه أو إعادة إرساله.

- Only for create_workflow scripts. One delegation or a few independent lookups belong to spawn_agent instead. **Only an explicit request starts a workflow** (the user naming workflow as the means, e.g. "use a workflow" / "استخدم سير عمل"): then create_workflow is mandatory, however small the task. Anything else the user did not name a workflow for — however many steps — goes to spawn_agent or direct work.

## The bar
A workflow exists to produce first-class, expert-level work: enough subagents to cover the ground, fresh eyes on every plan and draft, an independent confirmation of every finding the user will act on as fact, deterministic gates wherever a command can decide, and a report that says what was verified, what was not, and what it all means. Depth is measured by what is at stake.

## Topology
- Fresh subagent per item, or one shared subagent? Every agent() call creates a new context. Independent per item (\`items.map(i => agent('judge-' + i.id).ask(...))\`) runs concurrently; sharing the variable serializes asks FIFO and keeps verdicts consistent. Hoisting agent() out of a loop turns a fan-out into a queue.
- A name is an identity, unique per run; literal duplicates fail compile, computed ones fail the run. Names are worth giving: a revised re-run (amend_workflow) finds its cache by them. Anonymous is always safe.
- Persona is frozen at creation and stacks on the harness contract (cite path:line, never report a check not run, escalate instead of faking): write the role and standard of judgement, leave those rules out. Every subagent has the same tools; what it may do is said in the ask.
- Per-subagent model only when the user asked for one, with the name they used. NEVER move a subagent to a model under another provider on your own.
- Loops: bound every loop with a round cap, carry feedback forward, reuse the same subagents across rounds (context kept, second ask is cheap and anchored); add a fresh reviewer at the end. No nesting: subagents cannot call create_workflow.
- Pipeline by default: an item leaves its stage as soon as it is done (chain stages per item inside one fan-out, one join at the end). Join with Promise.all only where the next step needs every item. One rejection inside Promise.all rejects the whole join — catch inside the callback or use Promise.allSettled.
- Channels for pool stages / producers still finding items / feedback loops: \`const facts = channel("facts")\`, stages as \`future(async () => ...)\`, start every stage then join once with Promise.all and no await between. The producing stage closes its channel in a finally; an unclosed channel nobody can send to fails as ChannelDeadlock.

## Fresh eyes, typed results, world reads
- Author cannot see its own gaps: a separate-context reader finds them. Ask for failures, not approval ("What would break this? Restate the plan in your own words"). Give plan reviewers the files to read, not just the text. One mechanism per deliverable (reviewer / confirmer / reader) is the ceiling, two with a reason.
- Type the asks your control flow branches on: \`ask<Review>(...)\` with a plain interface you define. JSDoc on a property becomes the field description the subagent reads. Pass paths, not file contents.
- files.glob / files.read / files.grep / git.changedFiles / git.diff / git.status / git.log are recorded reads (replayed on resume); caps reject rather than truncate — narrow instead of fanning out over a partial view. Every git call rejects outside a repository: catch and fall back.
- world.run(cmd, args, opts) is the deterministic gate: fixed argv, no shell, nonzero exit is a value to branch on (carry stderr forward as feedback). cmd must be a compile-time string literal; interpolate into args never into cmd. Choose the strongest check the repository has (README acceptance command > e2e > unit) and run it for real at least once before return even when a fast tier said yes. Test fixed logic first with eval_workflow_snippet (same files/git/world, no agent()).

## Phases, language, verify/report/deliver
- Phases are required: \`phase("...")\` is a compile-time literal naming a stage for the user, in the user's language, at the head of each stage's block/future — never inside a fan-out callback. Two markers with the same name are one phase. Every phase contains at least one ask or world.run.
- Write for the user: phase names, subagent names ("Code reviewer" not "reviewer_2"), log lines, report fields — in the user's language, machinery words ("fan-out", "gate") stay out.
- report(item) as each finding lands (salvage: delivered even when the run fails), never accumulate an array to return at the end. Confirm findings the user will act on independently (a second subagent reproducing from evidence, or world.run deciding); a finding that fails confirmation is kept and labelled unconfirmed. verified names the commands that decided; notCovered is only what could not be checked — never a check that exists and was skipped.
- Return shape: { conclusion, findings: [{where, what, evidence, status: "verified"|"unconfirmed", severity}], verified: [], notCovered: [] } written in the user's language.
- artifact.file(id, path) / artifact.markdown(id, text) publish what the user opens (one primary per run); artifact.chart/table/metrics/board(id, spec) declare dashboards fed by report(item, id). Ids are compile-time literals.

## Holes, escalation, after submit
- hole<T>(name, prompt) is for what the remaining workflow should be, knowable only from findings — not a verdict or an answer (those are asks). Write the part you know, end in a hole, let the fill write the rest (tail holes nest; prompt is the ledger, values travel there). Fill with fill_workflow_hole {run_id, hole_id, script} — statements only, returning T or ending in a new tail hole.
- A subagent escalates by replying ESCALATE: <question>. Answer it with resolve_workflow_question {question_id, answer}; if the script itself is broken, amend it instead. Write personas that make honesty the cheap move.
- Diagnostics mean nothing ran: edit the named script file and resubmit with path — never paste inline twice. A clean compile starts the run in the background: do not poll; the notification arrives with the return value and every reported item. get_workflow_run is an instant snapshot; list_workflow_runs enumerates. Errored runs do not resume (amend them); stopped runs resume unchanged (resume_workflow_run replays the journal).

## Facade (what the compiler checks against)
\`\`\`ts
declare interface Node<T> extends PromiseLike<T> {}
declare class ModelRef { private constructor(); }
declare function model(id: string): ModelRef;
declare interface AgentPersona { system?: string; model?: ModelRef | string; budget?: { webSearch?: number } }
declare interface Agent { ask<T = string>(instructions: string): Node<T> }
declare function agent(name?: string, persona?: string | AgentPersona): Agent;
declare const args: Readonly<Record<string, unknown>>;
declare const run: { readonly id: string; readonly resumedFrom?: string };
declare function log(message: string): void;
declare function report(item: unknown, artifactId?: string): void;
declare function phase(name: string): void;
declare function hole<T>(name: string, prompt?: string): Promise<T>;
declare function channel<T>(name?: string): Channel<T>;
declare function future<T>(body: () => Promise<T>): Promise<T>;
declare const files: { glob(p: string): Promise<string[]>; read(p: string): Promise<string>; grep(p: string, glob?: string): Promise<GrepMatch[]> };
declare const git: { changedFiles(base?: string): Promise<string[]>; diff(base?: string, path?: string): Promise<string>; status(): Promise<GitStatus>; log(count?: number): Promise<GitCommit[]> };
declare const world: { run(cmd: string, args?: string[], opts?: { timeoutMs?: number; output?: "full" | "discard" | { tail: number } }): Promise<WorldRunResult> };
declare const artifact: { file(id, path, opts?): Promise<ArtifactRef>; markdown(id, content, opts?): Promise<ArtifactRef>; chart(id, spec): void; table(id, spec): void; metrics(id, spec): void; board(id, spec): void };
\`\`\`
Rules: plain TypeScript, plain interfaces (never declare), no export/import, top-level await and a final return allowed, no process/fetch/fs, world.run cmd is a literal, hole names literal and unique, artifact ids literal, phases required with at least one ask or world.run each.`
}
