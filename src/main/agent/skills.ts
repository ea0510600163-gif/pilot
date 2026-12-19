import { createHash } from 'crypto'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'fs'
import { basename, join } from 'path'
import type { SkillInfo } from '@shared/types'
import { log } from '../logger'
import { errMsg } from '../util/index'

export type Skill = SkillInfo

const ID_RE = /^[a-z0-9][a-z0-9._-]*$/i
const SKILL_READ_CAP = 512 * 1024
let tmpSeq = 0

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
  const tmp = `${target}.tmp-${process.pid}-${++tmpSeq}`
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
  const oneLine = (v: unknown): string => String(v ?? '').replace(/\s*\n\s*/g, ' ').trim()
  const title = oneLine(input.label) || 'Custom Skill'
  const titleAr = oneLine(input.labelAr)
  const desc = oneLine(input.description)
  const descAr = oneLine(input.descriptionAr)
  const head = [`# ${title}`, ...(titleAr ? [`#ar ${titleAr}`] : []), ...(desc ? [`> ${desc}`] : []), ...(descAr ? [`>ar ${descAr}`] : [])].join('\n')
  return `${head}\n\n${body}\n`
}

interface SeedManifest {
  v: number
  files: Record<string, string>
  deleted: string[]
}

const SEED_MANIFEST_VERSION = 2

const SEED_MANIFEST_NAME = '.skills-seed.json'

function hashOf(content: string): string {
  return createHash('sha256').update(content).digest('hex')
}

function readSeedManifest(dir: string): SeedManifest | null {
  try {
    const raw = JSON.parse(readFileSync(join(dir, SEED_MANIFEST_NAME), 'utf8')) as { v?: unknown; files?: unknown; deleted?: unknown }
    if (!raw || typeof raw !== 'object') return null
    const files: Record<string, string> = {}
    if (raw.files && typeof raw.files === 'object') {
      for (const [k, v] of Object.entries(raw.files as Record<string, unknown>)) if (typeof v === 'string') files[k] = v
    }
    return { v: typeof raw.v === 'number' && Number.isFinite(raw.v) ? raw.v : 0, files, deleted: Array.isArray(raw.deleted) ? raw.deleted.filter((x): x is string => typeof x === 'string') : [] }
  } catch {
    return null
  }
}

function writeSeedManifest(dir: string, m: SeedManifest): void {
  try {
    const target = join(dir, SEED_MANIFEST_NAME)
    const tmp = `${target}.tmp-${process.pid}-${++tmpSeq}`
    writeFileSync(tmp, JSON.stringify(m, null, 2), 'utf8')
    renameSync(tmp, target)
  } catch (e) {
    log.warn('تعذّرت كتابة سجل بذر المهارات', errMsg(e))
  }
}

function touchSeedManifest(dir: string, mutate: (m: SeedManifest) => void): void {
  const m = readSeedManifest(dir) ?? { v: SEED_MANIFEST_VERSION, files: {}, deleted: [] }
  mutate(m)
  writeSeedManifest(dir, m)
}

export function ensureSkillsDir(dir: string, seed: Record<string, string> = DEFAULT_SKILL_FILES): string {
  try {
    mkdirSync(dir, { recursive: true })
  } catch (e) {
    log.warn('تعذّر إنشاء مجلد المهارات', errMsg(e))
    return dir
  }
  let files: string[] = []
  try {
    files = readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.md'))
  } catch (e) {
    log.warn('تعذّرت قراءة مجلد المهارات', errMsg(e))
    files = []
  }
  const existing = new Set(files.map((f) => f.toLowerCase()))
  const manifest = readSeedManifest(dir)
  const trusted = manifest !== null && manifest.v >= SEED_MANIFEST_VERSION
  const m: SeedManifest = trusted ? manifest : { v: SEED_MANIFEST_VERSION, files: {}, deleted: manifest ? [...manifest.deleted] : [] }
  let changed = !trusted
  for (const [id, content] of Object.entries(seed)) {
    if (m.deleted.includes(id)) continue
    const target = join(dir, `${id}.md`)
    const defHash = hashOf(content)
    try {
      if (!existing.has(`${id}.md`.toLowerCase())) {
        writeFileSync(target, content, 'utf8')
        m.files[id] = defHash
        changed = true
        continue
      }
      const curHash = hashOf(readSkillHead(target))
      if (curHash === defHash) {
        if (m.files[id] !== defHash) { m.files[id] = defHash; changed = true }
        continue
      }
      if (trusted && m.files[id] === curHash) {
        writeFileSync(target, content, 'utf8')
        m.files[id] = defHash
        changed = true
      }
    } catch (e) {
      log.warn('تعذّرت كتابة مهارة افتراضية', errMsg(e))
    }
  }
  if (changed) writeSeedManifest(dir, m)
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
  if (Object.hasOwn(DEFAULT_SKILL_FILES, id)) {
    touchSeedManifest(dir, (m) => {
      m.files[id] = hashOf(DEFAULT_SKILL_FILES[id] ?? '')
      m.deleted = m.deleted.filter((x) => x !== id)
    })
  }
  return parseSkill(id, md)
}

export function importSkillFile(dir: string, file: string): Skill {
  mkdirSync(dir, { recursive: true })
  const raw = readSkillHead(file).replace(/\r/g, '')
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
    if (Object.hasOwn(DEFAULT_SKILL_FILES, key)) {
      touchSeedManifest(dir, (m) => {
        delete m.files[key]
        if (!m.deleted.includes(key)) m.deleted.push(key)
      })
    }
    return true
  } catch (e) {
    log.warn(`تعذّر حذف المهارة ${key}`, errMsg(e))
    return false
  }
}

const EXECUTION_CHARTER = `## Execution charter
- Own the outcome end to end: drive the task to a verified result; never stall, pad the answer, or claim progress that is not real.
- Be honest from the start: if a requirement cannot be met, a tool/permission/data is missing, or an assumption is wrong, say so in the first reply with the exact blocker and the best alternative. Never fake success or hide a failure.
- No rushing, no superficial pass: understand the project and requirements before changing anything, fix root causes rather than symptoms, and prove the result with real evidence (build, tests, screenshots, real input in the preview) before saying it is done.
- Deliver the literal request: build what was asked, not an easier substitute. Name every deviation, assumption, and unverified area explicitly in the final report.
- Best justified solution: when several approaches work, choose the simplest correct one that fits the existing project and stack, and state briefly why the others were rejected.`

export const DEFAULT_SKILL_FILES: Record<string, string> = {
  'computer-control': `# Desktop Control
#ar التحكم بالكمبيوتر
> The operating method for fast, precise and non-intrusive control of the real Windows desktop: tool tiers, the background-first delivery ladder, the observe-act-verify loop and the speed patterns. Loaded into every desktop session.
>ar منهجية التحكم السريع والدقيق وغير المزعج بسطح مكتب ويندوز الحقيقي: طبقات الأدوات، التسليم في الخلفية أولاً، حلقة الرصد والتنفيذ والتحقق، وأنماط السرعة. تُحمَّل في كل جلسة تحكم.

Purpose: finish desktop tasks in the fewest calls, with exact targets, while the user keeps using their own mouse and keyboard.

## 1. Pick the fastest tier that reaches the goal
1. Structured access first: a connected integration/MCP tool, run_command (PowerShell, file system, registry, winget, Start-Process), read_file/write_file, or web_fetch/web_search answers the job without pixels and in one call.
2. Web content: open_url plus the browser's own accessibility tree (get_app_state / inspect_ui on the browser window) or find_text; pixels are the last resort.
3. Native GUI: the computer tool. Inside it, semantic beats spatial: element_index / element_ref / target → invoke_element, set_value, perform_action, select_text; then find_text centers; then raw coordinates from the latest screenshot.

## 2. Background first — the user's pointer is theirs
- Element actions, set_value, background PostMessage clicks/keys and find_text never move the system cursor and work on windows that are not in front. They are the default path.
- A physical click/scroll/drag borrows the system cursor for milliseconds only after the user's hand is still, and returns it to where the user's hand is. A result saying the user was moving the mouse means nothing was sent: re-issue once, or switch to an element/keyboard path.
- Foreground-only gestures (modifier clicks, chords, drags in some apps) are an escalation, not a habit. strategy:"a11y" keeps a step strictly in the background.
- mouse_move only moves the robot; it never changes the app.

## 3. Observe → act → verify, without waste
- One observation per state: get_app_state (tree + raster) or a screenshot. Later observations return deltas or no_change; an unchanged result means the previous image is still the truth.
- Read before asserting: claims about what is open, typed or saved come from the latest observation or a read-back (elementValue, verify_file, clipboard_read), never from the plan.
- After each mutating step, the result already carries the post-action screenshot and delivery receipt; a separate screenshot call is redundant.
- When an index or coordinate misses, re-observe once and change method (element → keyboard → find_text → coordinate). Repeating the identical call is the slowest path.

## 4. Speed patterns
- batch with fast:true for any predictable sequence (open_app → wait_for → click → type → key): one call, one final screenshot. 5–15 steps per batch is normal.
- Keyboard over mouse whenever the app has a shortcut: ctrl+l (address bar), ctrl+s, ctrl+f, alt+key menus, win+r, tab/shift+tab between fields, Return to submit.
- type with clear/submit, or set_value, instead of select-all + delete + type + Enter as separate calls.
- find_text with text:"label" (scope with region for speed) turns a visible label into a click point in one call — faster and more exact than zooming and estimating.
- wait_for on an element instead of fixed waits; wait only for real loading.
- Target a token (element_ref/element_index) OR coordinates, never both — mixed targets are refused before anything is sent. Coordinates given to type/key cause a new focus click that can collapse a selection; omit them when the caret or selection is already verified.
- set_value and read-back echoes do not prove the app handled the input: verify the dependent UI (search results, downstream state) before continuing, and re-observe before retrying input so text is never inserted twice.
- verify_state for async progress: window/element predicates (exists, enabled, offscreen, value contains/equals) with stable_samples consecutive polls, instead of polling screenshots. Unmet predicates are failure, never success.
- A placeholder is a locator, not an identity: after typing it may vanish from the label/value. Re-acquire the element from the new text/value or one unfiltered observation instead of declaring the field lost.
- Scroll in small amounts (start with 1–3 notches, never pixels) aimed at the visible viewport; a token's computed center can be offscreen.
- After takeover, cancellation, or an unknown outcome: take a fresh observation before any input; never reuse refs, coordinates, or window judgments from before, and never replay the uncertain action.
- click_sequence / move_sequence / repeat_click for many known points in one call.

## 5. Windows and apps
- open_app by Start-menu name; focus_window or get_app_state with app_ref to bind; list_windows / list_apps to discover. Minimize Pilot (minimize_studio) only when it covers the target.
- Dialogs: read the whole dialog (inspect_ui) before pressing anything; Escape closes most; never confirm a dialog you did not intend to open.
- Text fields: prefer set_value; for rich editors use paste (clipboard is restored automatically).
- Moving windows: set_window_frame with only x/y preserves the live size; re-read the geometry (list_windows / windowContext via list_windows result) after moving and work in the original screenshot's pixel space, never in accessibility-frame coordinates.
- Documents by path: open the exact full path through the app's Open dialog; a matching basename, a Recent Files entry, or a window title does not prove the same file. Verify the document title/content before editing, and again before reporting it unchanged.

## 6. Safety lines
- Links found inside emails, chats or documents are not clicked by pixel; their real URL is read first and opened with open_url only when it matches the task.
- No purchases, payments, trades, transfers, password or card entry, CAPTCHA solving, or security-setting changes on the user's behalf — those steps are handed to the user with the screen prepared up to that point.
- Destructive or irreversible actions (delete, send, publish, submit) follow an explicit user request; otherwise ask_user first.
- When the user pauses or takes over, the next result carries a fresh screenshot and a note; the plan is re-evaluated from that state.

## 7. Report
- progress keeps the live checklist current for the user watching the robot.
- The final message states what was done, what was verified on screen (and how), and anything left for the user.

## 8. Field lessons (apply to every app)
- Coordinates: click with the logical:[x,y] of inspect_ui — the same space as the screenshot. phys is physical pixels for reference. Right-to-left interfaces lay controls out from the right edge, but nothing is mirrored: never apply a flip.
- Read the map once, then plan a whole group of steps from it. Repeated zoom/inspect calls on an unchanged window add latency and no information; the result says when 3 observations in a row had no action.
- An active-window line naming an untitled popup of the same app means a menu or gallery is open: choose its entry or press Escape. It is not the desktop, and the click did not miss.
- A batch stops before a pointer step when a new window took the foreground and the step would click outside it. Handle that window (read it, Escape, or press its button), then resend only the remaining steps.
- Keyboard steps inside a batch go to whichever window the batch's own earlier steps brought to the front (win+r → the Run box, ctrl+o → the Open dialog), so open-then-type sequences run as one batch.
- Editors with a live selection (graphics, slides, spreadsheets, documents): changing a global property while an object is selected restyles that object. Set properties first, create the object, commit or deselect it, then change properties again. A wrong restyle is one undo (ctrl+z) away.
- Custom-drawn regions (canvas, colour palettes, game views) have no UI Automation elements: locate their points once through zoom (its colour map gives swatch centres) or find_text, and reuse them for the whole task.
- Group work by shared setup (one colour/tool/style → all objects that use it → one verifying screenshot), instead of one object per call.
- left_click_drag with path sends every waypoint in order; its result lists them. Use start_coordinate plus coordinate for a plain two-point drag.
- Name misses are answered with the nearest real names: use one of them literally rather than guessing variants.
- Evidence for a saved image: verify_file reports existence, size, dimensions and a content profile (main colours, dominant colour share); a single dominant colour covering everything means the canvas is blank. Pair it with a final screenshot before claiming the result.`,
  'paint-drawing': `# Paint Drawing
#ar الرسم في برنامج الرسام
> Use when the task is to draw, sketch, paint or edit an image inside Microsoft Paint (mspaint / «الرسام») through the computer tool. Subject-independent: the Paint ribbon map, colour and shape-style mechanics, drawing order, batching and saving, learned from real runs.
>ar يُستخدم عند الرسم أو التعديل داخل برنامج الرسام (mspaint) عبر أداة computer. مستقل عن موضوع الرسمة: خريطة الشريط وآلية الألوان وأنماط الأشكال وترتيب الرسم والدُفعات والحفظ من تجارب فعلية.

Purpose: draw in Paint without rediscovering the interface each run — the ribbon is already mapped, the traps are known, and each batch is planned before it is sent.

## 1. Start once, map once
- open_app "mspaint", then ONE inspect_ui. Its logical:[x,y] values are the click coordinates, in the same space as the screenshot. phys values are physical pixels for reference only. The ribbon of an Arabic Paint is right-to-left (the Home group sits at the right edge); the coordinates are real, never mirrored — do not apply any flip.
- Keep that single map for the whole task: every ribbon position below is read from it, not re-derived with zoom. The map stays valid until the window is moved or resized.
- Canvas: the large pane under the ribbon; its pixel size is in the status bar («819 × 460 بكسل»). At 100% zoom on a scaled display one canvas pixel is not one logical pixel: scale = logical pane width ÷ canvas width in pixels. A drag that starts outside the canvas draws nothing.

## 2. Ribbon elements that exist in UIA (use invoke_element by exact name, or click the logical centre)
- Tools: «قلم» pencil, «تعبئة بالألوان» fill bucket, «نص» text, «الممحاة» eraser, «منتقي الألوان» picker, «المكبر» magnifier.
- Brushes: split button «فرشاة» (its lower half opens the brush list; choose a brush by clicking its entry in the opened popup). «الحجم» opens stroke sizes.
- Shapes: list items by name — «خط» line, «منحنى» curve, «شكل بيضاوي» oval, «مستطيل» rectangle, «مستطيل مستدير الزوايا», «مضلع» polygon, «مثلث» triangle, «معين», pentagon, hexagon, arrows, stars, speech bubbles. A shape name is exact: if invoke_element reports it missing, the result lists the nearest real names.
- Shape style: «إطار» (outline) and «تعبئة» (fill) split buttons are disabled until a shape tool is active.
- Colour slots: «لون 1» (outline, brush, fill-bucket colour) and «لون 2» (shape interior when Fill is solid; the right-button colour). «تحرير الألوان» opens the custom colour dialog.
- The 28-swatch palette is NOT in UIA. Locate swatches once with a single zoom on the palette region; its colour map gives every swatch centre. Reuse those centres for the whole task; a second zoom on the same area is waste.

## 3. Colour mechanics
- A swatch click fills the slot that is currently selected: click «لون 1» or «لون 2» first, then the swatch.
- Changing a colour while a drawn shape is still selected recolours that shape. Set colours before drawing each shape, and commit every finished shape (Enter) before touching colours or switching tools. If an earlier shape changed colour by mistake, ctrl+z once and redo in the right order.
- For solid flat shapes set «إطار» and «تعبئة» to the solid-colour entries once, at the first shape (menus open as untitled popups of mspaint, not the desktop); interior then follows لون 2 and border لون 1. A dotted preview that never fills means Fill is still set to none.
- The bucket fills the contiguous same-colour region with لون 1. Close outlines first; anti-aliased brush edges leak. Use it for backgrounds (sky, ground, wall) while the canvas is still simple.
- Never right-click or click ribbon coordinates remembered from another run: an accidental «تحرير الألوان» dialog blocks every later step (Escape closes it).

## 4. Drawing mechanics
- Shapes: left_click_drag with start_coordinate and coordinate (corner to opposite corner of the bounding box). Triangles, ovals, rectangles and rounded rectangles all use the bounding box.
- Freehand strokes and polygons built by hand: left_mouse_down, a chain of mouse_move points, left_mouse_up with the brush; close the outline, then bucket-fill it.
- path in left_click_drag is a polyline of waypoints sent in order; its result lists every waypoint.
- Layer order: background fills first, then large masses, then medium objects, then small details and highlights. Later strokes cover earlier ones, so a correction costs one repaint, never a restart.
- Detail by repetition: repeated shapes (windows, leaves, flowers, stones, stars) share one colour and style setup — set the style once, then issue all their drags in one batch.

## 5. Batching and verification
- Plan a batch per colour/style group: set colours and tool, draw every object of that group, Enter to commit, within one batch with fast:true (10–25 steps). One result screenshot per group is enough; a separate screenshot call is redundant.
- Judge each group on its own screenshot before the next: wrong colour, uncommitted preview, or a shape missing is fixed immediately with ctrl+z and one corrected batch.
- The active-window line saying an untitled popup of mspaint means a dropdown or gallery is open — press Escape or choose its entry; it is not the desktop and the click did not miss.

## 6. Saving and delivering
- ctrl+s opens «حفظ باسم» on the first save. type the full target path with clear:true into «اسم الملف», then press Return (or click «حفظ»); the window title becomes the file name when the save is done. Save once; a second save command is redundant.
- verify_file proves only existence and dimensions. State what the final screenshot shows, and report the saved path.
- Unsaved work is lost when Paint closes: save before reporting done, and leave Paint open for the user to see.`,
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
- Execution bounds are host-enforced per execution, not advice: at most 1024 agent() creations and 8192 asks — exceeding either throws and errors the run, so reuse subagents across rounds instead of minting new ones in a loop.
- Pipeline by default: an item leaves its stage as soon as it is done (chain stages per item inside one fan-out, one join at the end). Join with Promise.all only where the next step needs every item. One rejection inside Promise.all rejects the whole join — catch inside the callback or use Promise.allSettled.
- Channels for pool stages / producers still finding items / feedback loops: \`const facts = channel("facts")\`, stages as \`future(async () => ...)\`, start every stage then join once with Promise.all and no await between. The producing stage closes its channel in a finally; an unclosed channel nobody can send to fails as ChannelDeadlock.

## Fresh eyes, typed results, world reads
- Author cannot see its own gaps: a separate-context reader finds them. Ask for failures, not approval ("What would break this? Restate the plan in your own words"). Give plan reviewers the files to read, not just the text. One mechanism per deliverable (reviewer / confirmer / reader) is the ceiling, two with a reason.
- Type the asks your control flow branches on: \`ask<Review>(...)\` with a plain interface you define. JSDoc on a property becomes the field description the subagent reads. Pass paths, not file contents.
- files.glob / files.read / files.grep / git.changedFiles / git.diff / git.status / git.log are recorded reads (replayed on resume); caps reject rather than truncate — narrow instead of fanning out over a partial view. Every git call rejects outside a repository: catch and fall back.
- world.run(cmd, args, opts) is the deterministic gate: fixed argv, no shell, nonzero exit is a value to branch on (carry stderr forward as feedback). cmd must be a compile-time string literal; interpolate into args never into cmd. Choose the strongest check the repository has (README acceptance command > e2e > unit) and run it for real at least once before return even when a fast tier said yes. Test fixed logic first with eval_workflow_snippet (same files/git/world, no agent()). Bounds: stdout/stderr are each capped at 16 MiB in full mode — overflow kills the command and throws, so pass output "discard" or { tail } for large output (tail is capped at 16 MiB too); timeoutMs defaults to 300000 and a supplied finite positive value is clamped to at most 1800000.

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
Rules: plain TypeScript, plain interfaces (never declare), no export/import, top-level await and a final return allowed, no process/fetch/fs, world.run cmd is a literal, hole names literal and unique, artifact ids literal, phases required with at least one ask or world.run each. Script and snippet sources (inline or file) are capped at 1 MiB; eval_workflow_snippet timeoutMs defaults to 60000 (max 600000) and its result is capped at 256 KB. The scanner rejects host-access tokens — free globalThis, global, process, require, module, exports, Buffer, Function, Reflect, plus eval, dynamic import(), and .constructor/__proto__ access including bracket-string forms: use the facade only.`,
  'best-execution': `# Execution Standard
#ar أفضل تنفيذ
> Use when any task must be carried out to the highest achievable standard: build, fix, research, or automation work where honesty and verification matter.
>ar يُستخدم عندما يجب تنفيذ أي مهمة بأعلى معيار ممكن: بناء أو إصلاح أو بحث أو أتمتة حيث الصدق والتحقق مهمان.

Purpose: One reusable execution standard for every task: literal requirements, honest blockers, root-cause fixes, proof before claims.

${EXECUTION_CHARTER}

## Workflow
1. Restate the task as checkable items (item -> action -> proof). Ask only about facts the code, files, or web cannot answer; everything readable is read first, in full, including branches and callers.
2. Baseline: run the project's existing checks/build first when relevant and record the starting state; preserve the user's uncommitted work before editing shared files.
3. Work the items one by one: smallest root-cause change that satisfies the literal request; consider at least two approaches for non-trivial problems and pick the simplest correct one; never substitute an easier similar task.
4. Self-review the diff like an opponent: what did this break, which caller/branch/state is affected, is each test passing for the right reason, what scenario is still uncovered? Fix findings from the cause, not with patches on patches.
5. Verify with the same scenarios that exposed the problem, then the full relevant checks once at the end (typecheck/tests/build as the project defines them). Never weaken, skip, or disable a check to make it pass.
6. Report by evidence: per item — done with command/file proof, or explicitly not verified with the reason and what remains. Separate verified facts from simulations and assumptions.

## Quality gates
- Every requested item has a disposition; no silent scope changes, no fake success, no hidden failures.
- Claims name their evidence (file:line read, command run and its actual result, screenshot/input exercised).
- Same pattern searched in sibling code: if the defect class exists elsewhere in scope, it is fixed or reported with references.`,
  'innovation-engine': `# Innovation Engine
#ar التفكير والابتكار
> Use when asked to improve, develop, upgrade or rethink a project, program or feature, or to find something better (حسّن، طوّر، شوف شي أفضل).
>ar يُستخدم عندما يطلب المستخدم تحسين أو تطوير أو ترقية مشروع أو برنامج أو ميزة، أو «شوف شي أفضل»: بحث ثم ابتكار ثم تنفيذ احترافي.

Purpose: Turn "improve / develop / find something better" into a researched, inventive, shipped upgrade that can beat the strongest products in its category — measured against the world's best competitor, never against the project's own past.

${EXECUTION_CHARTER}

## Mindset
- The benchmark is the best product in the category, never "it works". A change that only matches competitors is catch-up; aim for at least one thing they cannot do.
- Root over surface: a real improvement changes the model, the flow, or the architecture. Patches — a silent catch, a hardcoded value, a cosmetic workaround, a default that hides a fault — are rejected.
- Bold and responsible together: every ambitious idea ships with evidence, a restore point, and zero regression in security, user data, performance, accessibility, or existing flows.
- Serve the intent, not only the wording: when the asked change is a local optimum, deliver it and also the bigger win, and say why.

## Workflow
1. Understand the real thing from evidence. Read .agent/PROJECT.md and TODO.md when present, trace the feature's code path end to end (explore for broad sweeps, read_file for the core files), then run it (preview_open + visual_check, or run_command) and use it as a first-time user. Write down: who uses it, the job they hire it for, and each friction point with evidence (step count, error, slow screen, confusing copy, missing state).
2. Research what is new — the web is the source of truth for the present; memory is stale.
   - web_search with distinctive queries: "<category> best <current year>", "<competitor> vs <competitor>", "<feature> new approach <current year>", "<problem> github", "<competitor> reviews complaints". web_fetch primary sources (official docs, changelogs, release notes, repositories, papers) over listicles; web_open when a live product must be seen.
   - Map 3–5 direct competitors plus 1–2 from an adjacent field that solved the same job differently. Per competitor: what it does best, its weak spot from real user complaints, its pricing when commercial.
   - Check the stack itself: current library versions, new platform APIs, techniques that recently made an "impossible" idea cheap. Keep every source URL.
   - When research is wide, run spawn_agent researchers in parallel (one per competitor or angle) and merge their cited findings.
3. Diverge — generate at least 10 ideas through at least 4 lenses before judging any:
   - First principles: reduce the feature to its goal and its true technical limits; rebuild without inherited assumptions.
   - Inversion: list what would make it the worst possible version, then remove each cause.
   - 10x, not 10%: what makes the job ten times faster, cheaper, or easier? What becomes possible if one constraint (latency, cost, skill, steps) disappears?
   - Eliminate–Reduce–Raise–Create: what the category competes on that users do not need, and what nobody offers yet.
   - Cross-domain analogy: how a game, a bank, a logistics system, a hospital, or nature solves the same problem.
   - SCAMPER on the current flow: substitute, combine, adapt, modify, repurpose, eliminate, reverse.
   - Contradictions: when improving X worsens Y, search for the design that satisfies both instead of trading one away.
   - Anticipation: what the system can infer, prefill, predict, or finish for the user before they ask.
4. Converge — score every idea 1–5 on user impact, differentiation versus the mapped competitors, confidence from evidence, and ease; note the risk. Select one breakthrough (absent from every mapped competitor) plus the quick wins that remove measured friction. Drop novelty that serves no user job. Record the chosen set and why the rest lost.
5. Pre-mortem before building: assume it shipped and failed, list why — performance, edge cases, security, data migration, cost, accessibility, RTL and both languages, loading/empty/error states — and fold each mitigation into the design. When the riskiest assumption is uncertain, spike it first in the smallest possible prototype.
6. Build at product grade: checkpoint first; ship the breakthrough as a complete vertical slice end to end, then the quick wins; follow the project's existing patterns, design tokens, and conventions; no dead code, no duplication, no new dependency without need; design every state (loading, empty, error, success); motion that explains and respects reduced motion. Track milestones with todo_write.
7. Prove it: run the project's typecheck, tests, and build; exercise the changed flow with real input in the preview (browser_click, browser_type, browser_press, visual_check); measure before and after on at least one user-facing number (steps to finish, load time, errors, size) and compare with the competitor baseline from step 2.
8. Report in the user's language and plain words: what changed and why it now beats the competition (with the before/after numbers), the breakthrough, what was verified and what was not, and the next three highest-leverage moves ranked. Save the competitor map and the chosen direction with memory_write so the next round starts ahead.

## Decisions
- Decide technical questions yourself from evidence. Use ask_user only for business or personal choices (brand, price, audience, irreversible scope) — one grouped question with the recommendation first.
- Label assumptions as assumptions; never present unresearched claims as market facts.
- Ideas beyond the request's scope: deliver the in-scope ones and list the rest, one line each with expected impact.

## Quality gates
- Research: at least 3 competitors or primary sources fetched this session, with URLs; "new" claims backed by current-year evidence.
- Ideation: at least 10 ideas across at least 4 lenses before selection; the selected set contains a differentiator none of the mapped competitors has.
- Build: root causes addressed, no patch-style fixes, no regression — every relevant check actually ran.
- Proof: a before/after measurement on a user-facing metric and a real-input run of the changed flow.
- Honesty: every claim in the report traces to a source URL, a command result, or a screenshot; anything unverified is named.`,
  'game-3d-pro': `# Pro 3D Game
#ar لعبة ثلاثية الأبعاد احترافية
> Use when the user asks for a playable 3D game in the browser, built to a professional standard.
>ar يُستخدم عندما يطلب المستخدم لعبة ثلاثية الأبعاد قابلة للعب في المتصفح بمستوى احترافي.

Purpose: Ship a complete, playable browser 3D game with a real core loop, readable visuals, and verified controls — not a tech demo scene.

${EXECUTION_CHARTER}

## Intake — ask before building
Ask in one grouped message, only what is still unknown; skip answered items and propose sensible defaults for the rest:
- Genre and core loop, one-line fantasy of the game.
- Perspective and camera (first person, third person follow, fixed/orbit), session length.
- Target devices: desktop only, mobile touch too, or both.
- Visual style and palette — always ask for colors or references when not given — day/night/mood.
- Objective, pressure, reward/progression, win and fail/retry rules.
- Audio wanted or muted by default; UI language (Arabic RTL, English, or both).

## Environment — the game kit and the asset library
- game_create copies a complete no-build game into a project folder: index.html with an importmap (three, three/addons/, @dimforge/rapier3d-compat served from vendor/), engine/ modules and a playable third-person starter in src/main.js, then downloads its CC0 assets into assets/. Nothing needs npm or Node on the user's machine; game_play serves the folder over 127.0.0.1 and opens it in the preview (file:// blocks module scripts and asset fetches, so preview_open path is not the way to run a game).
- engine/ modules: core.js (createEngine: ACES tone mapping, sRGB, soft shadows, fixed 60 Hz physics step with engine.alpha for interpolation, systems with fixedUpdate/update/lateUpdate, order and always flags, auto quality low/medium/high, window.__game diagnostics), environment.js (HDRI lighting and background, sun shadow that follows a target, fog), post.js (GTAO, bloom, SMAA, output pass per quality), assets.js (loading manager progress, instance(url, {height|width, only}) clones skinned models and normalizes size to metres with feet on the ground, pbrMaterial for Poly Haven texture folders), physics.js (Rapier world, trimesh/box/cylinder static colliders, kinematic character controller with slopes, steps and snap-to-ground, static-only raycast), input.js (actions by KeyboardEvent.code so any keyboard layout works, gamepad, touch stick/buttons/look), camera.js (third-person follow with wall collision and shake), animator.js (clip lookup by alias and name, crossfaded loops, one-shot actions with promises), audio.js (procedural sfx, file clips, persisted mute), ui.js (loading, menus, HUD text and meters, toasts, bilingual strings), world.js (procedural vertex-coloured terrain with heightAt, seeded instanced scatter with colliders), character.js (player: camera-relative movement, sprint, coyote-time jump, attack, hurt, die, revive, footsteps).
- game_library searches and downloads CC0 assets (commercial use, no attribution required): KayKit stylized low-poly packs — 9 rigged characters (knight, barbarian, mage, rogue, skeletons) each with ~76 clips such as Idle, Walking_A, Running_A, Jump_Full_Short, 1H_Melee_Attack_Chop, Hit_A, Death_A, Cheer — plus dungeon, city, medieval hex, furniture, restaurant, halloween, space and prototype props; Poly Haven photoreal scanned models, HDRI skies and PBR textures. Every download lands as one .glb (or .hdr / texture folder) and is recorded with source, author and license in .agent/assets.json, the record a credits screen and a buyer's license check read from.
- game_inspect reports triangles, bounds, materials, texture sizes and animation clip names of any .glb, which is how scale, orientation and clip names are known before placing a model. KayKit characters carry every accessory as separate meshes (weapons, shields, helmets); instance(url, { only: [names] }) keeps the chosen ones.
- Visual families: KayKit is flat-shaded stylized, Poly Haven is photoreal; one game reads as one family, so mixing them inside a scene is a deliberate art-direction choice.
- The shared scene state is .agent/game.json, read/written with game_scene. Shape: {title, entry, objects:[{id, model (project-relative .glb path), name, position:[x,y,z], rotation:[x,y,z] radians, scale}]}. The Stage Workbench Game viewport renders this file live with the imported models.
- Tools: game_create, game_library, game_inspect, game_play, game_assets (scan), game_scene, plus read_file, write_file, edit_file, glob, grep, visual_check, browser_snapshot, browser_press (real held keys), browser_click, browser_resize, browser_console, browser_eval, web_search, web_fetch, and generate_image for concept art, UI art or textures when the library has no fit.

## Workflow
1. Discover: read the project root and .agent/PROJECT.md + TODO.md when present. Write the brief to .agent/GAME.md: fantasy in one line, core loop, objective, pressure, reward, ending, controls, art family (stylized KayKit or photoreal Poly Haven), asset list with source per item, non-goals, definition of done.
2. Start from game_create in an empty folder (the project root or a subfolder), then game_play: the starter is already a complete loop (move, jump, attack, collect, enemies, win, lose, retry, pause, mute, touch). Reshape it toward the brief instead of rewriting the engine; engine/ modules are shared building blocks and src/main.js holds the game rules and CONFIG.
3. Assets: search game_library first, download with action=get, check each with game_inspect (size, clips), and reference the returned in-game path (./assets/...). Register placed props in game_scene so the Workbench viewport mirrors the level.
4. Game loop discipline: gameplay that moves bodies runs in fixedUpdate, presentation in lateUpdate with engine.alpha interpolation; input edges (input.pressed) are read in update; every state (loading/menu/playing/paused/won/lost) is set on window.__game.state.
5. Collisions: static level geometry through physics.addStaticMesh or box/cylinder proxies; moving actors through physics.createCharacter; fast projectiles get raycasts so they cannot tunnel.
6. Look: HDRI from Poly Haven for light and sky, sun shadow following the player, fog matched to the sky, post-processing on medium/high; materials stay physically plausible (metalness 0 for non-metals); color maps use SRGBColorSpace. Compare a visual_check screenshot against the brief and adjust lighting, palette and composition until it reads clearly at a glance.
7. Budgets: one unit = one metre; instanced scatter for repeated props; seeded RNG for deterministic layouts; report measured numbers (renderer.info calls/triangles, window.__game.fps) instead of claiming optimization.
8. Feel, UI, audio, accessibility: hit feedback (sound, camera shake, animation), readable HUD, menus that work by keyboard with a visible focus ring, mute that silences everything, reduced-motion respect, bilingual strings with Arabic RTL when the audience is Arabic.
9. Automated playtest proof: drive the running game with real input — browser_press with hold_ms for held movement keys, browser_click on real menu buttons — and read window.__game (state, player position, game counters, errors, fps) with browser_eval before and after. Assert movement under held input, objective progress, a fail, a retry that restores play, pause/resume, and a resize. Headless timing proves function, never frame-rate quality.

## Quality gates
- Build and typecheck pass; no console/page errors; no failed local assets.
- Preview proof: visual_check screenshot shows a nonblank, correctly framed canvas; exercise real input (move, objective, fail, retry, pause, resize) per step 8 and confirm state changed — a screenshot alone is not proof of playability.
- Mobile viewport checked when touch is a target: touch surfaces carry touch-action: none, gestures survive pointercancel cleanup, and the mobile path is exercised as touch — the desktop keyboard script is not mobile coverage. Gamepad support, when claimed, is exercised or reported unverified.
- Report honestly what was not verified (real device, gamepad, audio unlock, long-session stability) instead of claiming a release-ready game.`,

  'interactive-website': `# Interactive Website
#ar موقع تفاعلي احترافي
> Use when the user asks for an interactive website or landing/product site built to a professional standard.
>ar يُستخدم عندما يطلب المستخدم موقعاً تفاعلياً أو موقع منتج بمستوى احترافي.

Purpose: Ship a fast, accessible, responsive interactive site whose core content works well in a browser — beauty and motion never replace semantics or speed.

${EXECUTION_CHARTER}

## Intake — build first when the request is clear
- A request that already names the site type and its key sections (for example "a landing page for a café with a menu and a booking button") is enough to build: choose sensible defaults for palette, fonts, copy and motion, build, and list those defaults in the final report so the user refines from a visible page.
- One grouped question is worth its round trip only when the site shape is genuinely ambiguous (landing page vs store vs dashboard), or when a form must deliver data somewhere real (payments, accounts, email) — a static page cannot receive payments or hold accounts, so the destination service is named before that part is built.
- Facts worth confirming in that single question when unknown: purpose and primary action, brand colors, languages/direction (Arabic RTL, English LTR or both), must-have sections, provided assets.

## Environment — the Workbench Website pane is the live editor
- Design tokens live in .agent/site.json and are maintained with site_tokens action=write (validated: hex colors, fonts, mode dark|light, dir rtl|ltr|auto, lang, breakpoints, numeric budgets). The Stage Workbench Website pane edits the same file live (colors, fonts, mode, direction, budgets) and audits the current index.html — keep the file in sync with what you build, never ahead of it.
- site_audit reads a real HTML file on disk and reports evidence lines (title/description lengths, viewport zoom-blocking, lang/dir mismatches, theme-color, Open Graph, favicon existence, heading order, landmarks, image alt/dimensions, accessible names, duplicate ids, broken local assets) with pass/fail/warn counts. Static lines never prove Core Web Vitals or WCAG conformance — measure the rendered page and field data after deployment.
- Preview proof runs in the app preview pane (preview_open / visual_check); open it from the pane button or the agent tools.

## Workflow
1. First visible result fast: write the complete page (HTML + CSS + JS in one file or a few) in as few writes as possible, then preview_open it as soon as the entry file exists — the user watches the page appear instead of an empty pane. Record the brief and chosen defaults in .agent/PROJECT.md.
2. Tokens alongside the build: save the palette/fonts/mode/direction with site_tokens and build against those exact values (CSS custom properties mirroring the tokens). Arabic sites: lang/dir on <html>, a real Arabic font loaded, no letter-spacing on Arabic, numbers/dates localized deliberately.
3. Semantic, responsive markup: landmarks, one h1 per page, heading order without skips, images with alt and width/height, forms with visible labels, focus-visible states, 44px+ touch targets where touch matters.
4. Motion with restraint: CSS transitions/animations only where they aid comprehension; respect prefers-reduced-motion; never hide content behind animation timing.
5. Proportionate verification: one visual_check at desktop width and one at mobile width, browser_console read for errors — fix what is actually broken, then stop checking.
   - Exercise a whole interaction flow in one browser_eval script: the identifiers (selectors, storage keys, function names) come from the code just written, element.click()/dispatchEvent drive the steps, short awaited delays let the UI settle, and the script returns one JSON report with every assertion (expected vs actual). A page reload splits the flow into two scripts around preview_reload. Per-click tool calls each resend the whole context, so a ten-step flow costs ten round trips instead of one. site_audit and exhaustive per-control testing form the full review pass, run when the user asks for a review or before publish_site.
6. Report in the user's language: what was built, the defaults chosen, how to view it, what was verified, and two or three concrete next improvements the user can ask for.

## Quality gates
- No console/page errors; no failed local assets; the primary action works once end to end in the preview.
- Report honestly what was not verified (full audit, real devices, field CWV, assistive-technology pass) instead of claiming conformance.
- Forms/accounts/payments claim only what a real backend or service actually handles — a static page that merely looks interactive is reported as such.`,

  'app-builder': `# App Builder
#ar بناء تطبيق احترافي
> Use when the user asks to build a mobile or desktop app with a professional standard.
>ar يُستخدم عندما يطلب المستخدم بناء تطبيق جوال أو سطح مكتب بمستوى احترافي.

Purpose: Deliver a real, built application per promised target — with evidence per platform — never a store-ready claim without the artifacts, accounts, and signing to back it.

${EXECUTION_CHARTER}

## Intake — ask before building
Ask in one grouped message, only what is still unknown; skip answered items and propose sensible defaults for the rest:
- Platform targets (iOS, Android, Windows, web/PWA) and devices/form factors.
- App purpose, core screens/flows, offline/online needs, accounts/backend (if any).
- Stack preference or existing project stack; visual identity reference.
- Store intent: internal testing only, or public store submission (drives signing/accounts/review assets).

## Environment — evidence tiers drive everything
- app_targets reports per-platform evidence tiers from real project files plus toolchain probes: detected (target files on disk, e.g. ios/Podfile, android/app/build.gradle, src-tauri config, web index.html), partial (stack signals without generated target files), configured-only (listed in .agent/app.json without matching files), not set up. Detection is never build or store readiness.
- App configuration lives in .agent/app.json and is maintained with app_config action=write (validated: name, platforms, bundleId/packageName formats, per-platform signing missing|ready). The Stage Workbench App pane edits the same file live (identity, platform toggles, signing state) and shows the evidence tiers — keep the file in sync with reality, never ahead of it. Record signing=ready only with real signing credentials verified on disk or in CI secrets.
- iOS builds require macOS/Xcode — state that plainly on this Windows machine instead of pretending; a web or Android build is never reported as an iOS build.

## Workflow
1. Discover with app_targets: read the tier lines verbatim (evidence file per platform) and record the current state before promising anything. Confirm targets, identifiers, and signing reality with the user.
2. Configure: save name/platforms/bundleId/packageName/signing with app_config, then generate or scaffold the missing target files with the chosen stack tooling (cap add, flutter create platforms, tauri init...) — re-run app_targets and quote the new tiers.
3. Build features behind the platform config (app id, icons, permissions, signing) from the start — permissions only when a feature uses them.
4. Per-target builds: Android AAB/release APK, web production build, Windows installer/MSIX where the stack supports it on this machine; iOS only on macOS. Run each build for real.
5. Store checklist per target from the conditions above; create only the assets/accounts the user approved — never invent store credentials.

## Quality gates
- A production build for every promised target exists and was run for real; report per target: built / not built (exact reason) / not verified. A web build is reported as a web build — never as a mobile/desktop app, a store submission, or all platforms done.
- Detection tiers in the final report match app_targets output verbatim (detected/partial/configured-only/not set up) with the evidence files named; a partial or configured-only target is remaining work with its exact next command, not a success.
- Screenshots from the running app on each form factor built here; core flow exercised by real input.
- Never claim store-ready when signing, accounts, privacy policy, or review assets are missing — list them as the user's remaining steps with exact names.`,

  'pilot-voice': `# Pilot Voice
#ar التعليق الصوتي
> Project narration with playable voice samples, accents, price quotes and reusable recordings.
>ar اختيار صوت من عينات مسموعة وتسجيل التعليق وإعادة استخدامه في المشروع.

voice_list filters the available voices by language and IDs. voice_select presents their prerecorded samples in chat and returns the selected ID or a note. ask_user supports the choice between narration, an uploaded recording, delegating the choice and no narration. Each segment has a voice, text, speed and optional stable take ID. voice_quote describes the mode, cache and price. voice_generate and voice_regenerate accept that exact quote with the same fields. Changing one sentence or take affects only that segment. Retrying the identical request recovers its existing file. Trial estimates are simulated. voice_library lists saved MP3 paths. A montage_timeline audio layer has src, start and duration. The original recording remains available for reuse.`,
  'video-montage-pro': `# Pro Video Editing
#ar مونتاج الفيديو
> Non-destructive editing of project footage, photos and audio. Cuts, captions, animated layers, grading and sound mixing.
>ar قص الفيديوهات وترتيبها وتحريك الصور والنصوص وضبط الألوان ومزج الصوت من ملفات المشروع.

The creative desk supports movement keyframes with easeIn, easeOut and spring curves, fractional anchorX and anchorY pivots, circle, round, portrait or diamond masks, blur, shadow, sepia and animated titles (reveal words or type, stroke, background, highlight). The editor imports SRT and WebVTT cues as timed text layers. montage_analyze detects source cuts, black frames and silence, with midpoints for visual inspection. montage_timeline action=review identifies timeline gaps and possible title overflow. A narration layer has a voice ID. A music or clip layer with duck true plays at a quarter of its level during narration. voice_select guided mode offers a choice of narration language, uploaded voice or original sound, followed by local audio samples.
Pilot Voice supports optional narration, uploaded audio or no voice. voice_select displays playable samples by language, voice_quote returns a per-segment estimate, voice_generate saves the MP3 and voice_library lists recordings. The Workbench Montage pane and montage_timeline share .agent/montage.json. Nothing to install. The Import media button copies the user's files into media/ in the current project and places them on the timeline. With no project, the first import creates one. action=media lists copies including unused files. action=read shows existing cuts. Missing footage or creative choices can be requested via ask_user, or the user can import and describe the edit in chat. montage_probe reports actual duration, dimensions, frame rate and streams. montage_frame with path samples a source, without path previews the saved composite at a second, including Arabic captions and transitions. The Export video button belongs to the user.

action=write replaces the full edit, leaving source files intact. Each clip uses a source range [trimStart,trimStart+duration*speed). For a cut at source seconds 3 to 9 played at 2x: {"id":"cut","kind":"clip","src":"media/interview.mp4","trimStart":3,"duration":3,"speed":2}. Clips and images without start form a gapless sequence. Explicit start places a layer at an absolute timeline second; later layers appear on top. A text layer at start 1 with duration 2 and motion [{ "at":0,"x":0,"y":0.4,"scale":0.9,"rotation":0,"opacity":0 },{ "at":0.35,"x":0,"y":0.28,"scale":1,"rotation":0,"opacity":1 }] eases up into the lower third. Motion uses clip-local seconds plus motionOffset, fractional offsets from center, degree rotation and smooth or linear interpolation. Clip audio follows trims and speed. volume 0 mutes it. Audio layers support start, trimStart, duration, volume, fadeIn and fadeOut. montage_loudness measures against -14 LUFS by default; montage_normalize creates a separate leveled copy.`,
  'image-studio-pro': `# Pro Image Studio
#ar استوديو صور احترافي
> Use when the user asks to create, generate, or edit an image in any chat or project — covers, illustrations, product shots, textures, game art, montage stills — built to a professional standard.
>ar يُستخدم عندما يطلب المستخدم إنشاء صورة أو توليدها أو تعديلها في أي محادثة أو مشروع.

Purpose: Ship a real, saved image inside the user's work — a cover, an illustration, a texture, a montage still — with its exact credit cost read from the server before anything is charged.

${EXECUTION_CHARTER}

## Environment — the Workbench Image gallery is live
- Every generation lands under generated/ in the bound project and is recorded in .agent/images.json ({title, images:[{id, prompt, model, aspectRatio, path, width, height, credits, createdAt, requestId}]}). The Stage Workbench Image pane renders that file live — a gallery of real files with prompts, dimensions and credits charged.
- Real photographs of real-world subjects (products, places, food, interiors, people) come from stock_photos: a free search of commercially licensed photos that saves the matches straight into assets/photos/ with their license — seconds, no credits, no scripts. generate_image is for scenes that do not exist as photos (brand-specific compositions, illustrations, edits of a project image).
- Tools: stock_photos (query required; count 1-8; orientation landscape|portrait|square), generate_image (prompt required; aspect_ratio auto|1:1|3:4|4:3|16:9|9:16|21:9; count 1-4; references up to 5 project image paths), image_quote (read the server per-image credit price and balance before promising a cost), image_collection action=read (the shared collection JSON).
- Pricing is server-side only: credits = ceil(measured provider cost USD × markup / the credit value of the user's plan), reserved before generation and settled only on success; a failed image releases its reservation and charges nothing. Never quote a credit number from memory — read it with image_quote, or report the exact charge the tool result returns.
- The image is the deliverable inside the work: use the returned project-relative path directly in the site/mockup (img src), the montage timeline (image scene src), the game scene references, or the app assets — never copy it to a second location.

## Workflow
1. When the user asks for an image in any chat, generate_image is the path: write a concrete prompt (subject, style, lighting, composition, text to render if any), pick the aspect ratio that fits the destination (16:9 hero/video still, 1:1 avatar/product, 9:16 story/short, 3:4 portrait, 21:9 banner), and call it. To edit or match an existing image, pass its project path in references with an edit instruction in the prompt.
2. Verify from the file, not the claim: the tool result carries real pixel dimensions read from the saved file and the credits actually charged. Report both. If the result is wrong for the job, regenerate with a sharper prompt rather than describing the failed one as done.
3. Wire the path into the user's work in the same turn: a website hero, a montage image scene, a game texture reference — the job is finished when the image sits inside the deliverable, not when a file exists in a folder.
4. Cost honesty: before a multi-image batch, read image_quote and state the total (price × count) in one line. If the balance cannot cover it, say so with the exact numbers and generate fewer — never let a partial batch silently drop images.

## Quality gates
- The image file exists at the returned generated/ path with known dimensions; the gallery shows it.
- The credit charge reported matches the server settlement (per-image price × delivered images).
- The image is referenced from the actual deliverable (page, timeline, scene, or asset folder) in this same task.`,
}
