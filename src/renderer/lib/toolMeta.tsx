import {
  AudioLines, BookOpen, Bot, Brain, Camera, CircleAlert, CircleHelp, Clapperboard, ClipboardCheck, ClipboardList, Code2, Compass, Cpu, Eye, FilePen, FilePlus2, FileSearch, Film, FolderOpen, FolderPlus, Gauge, GitCommitHorizontal,
  Gamepad2, Globe, Hourglass, Keyboard, ListChecks, MessageSquare, MessagesSquare, MousePointerClick, Move, Palette, Paperclip, Play, Search, Send, ShieldCheck, Smartphone, Sparkles, SquareTerminal, Square, Trash2, Wand2, Workflow, Zap, type LucideIcon
} from 'lucide-react'

import type { Lang, ToolCat } from '@shared/types'
import { describeOperation, parseIntegrationTool, PLATFORMS } from '@shared/integrations'
import { storedLang } from './lang'

export type { Lang }

const langOf = (l?: Lang | string | null): Lang => {
  if (l === 'en' || l === 'ar') return l
  return storedLang()
}

export const CATS: Record<ToolCat, { name: string; en: string; icon: LucideIcon; color: string }> = {
  read: { name: 'قراءة', en: 'Read', icon: BookOpen, color: 'var(--cat-read)' },
  edit: { name: 'تعديل', en: 'Edit', icon: FilePen, color: 'var(--cat-edit)' },
  search: { name: 'Grep', en: 'Search', icon: Search, color: 'var(--cat-search)' },
  shell: { name: 'Shell', en: 'Shell', icon: SquareTerminal, color: 'var(--cat-shell)' },
  preview: { name: 'المعاينة', en: 'Preview', icon: Eye, color: 'var(--cat-preview)' },
  web: { name: 'ويب', en: 'Web', icon: Globe, color: 'var(--cat-web)' },
  plan: { name: 'الخطة', en: 'Plan', icon: ListChecks, color: 'var(--cat-plan)' },
  project: { name: 'المشروع', en: 'Project', icon: FolderOpen, color: 'var(--cat-project)' },
  memory: { name: 'الذاكرة', en: 'Memory', icon: Brain, color: 'var(--cat-memory)' },
  system: { name: 'النظام', en: 'System', icon: Cpu, color: 'var(--cat-system)' },
  agent: { name: 'وكيل ذكي', en: 'Agent', icon: Bot, color: 'var(--color-brass-hi)' },
  workflow: { name: 'سير عمل', en: 'Workflow', icon: Workflow, color: 'var(--cat-workflow)' },
  note: { name: 'ملاحظة', en: 'Note', icon: Sparkles, color: 'var(--color-faint)' },
  other: { name: 'أخرى', en: 'Other', icon: Wand2, color: 'var(--color-faint)' }
}

const s = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v))
const short = (v: string, n = 70) => (v.length > n ? v.slice(0, n) + '…' : v)

interface Meta {
  label: string
  en: string
  icon: LucideIcon
  arg?: (i: any, lang: Lang) => string
  running?: string
  runningEn?: string
}

const META: Record<string, Meta> = {
  __invalid_call: { label: 'استدعاء غير صالح', en: 'Invalid call', icon: CircleAlert },
  create_project: { label: 'إنشاء مشروع', en: 'Create project', icon: FolderPlus, arg: (i) => s(i.name) },
  open_project: { label: 'فتح مشروع', en: 'Open project', icon: FolderOpen, arg: (i) => s(i.slug) },
  list_projects: { label: 'قائمة المشاريع', en: 'Projects list', icon: FolderOpen },
  todo_write: { label: 'تحديث الخطة', en: 'Update plan', icon: ListChecks, arg: (i, lang) => `${(i.items ?? []).length}${lang === 'en' ? ' items' : ' بنود'}` },
  todo_read: { label: 'قراءة الخطة', en: 'Read plan', icon: ListChecks },
  checkpoint: { label: 'نقطة استرجاع', en: 'Checkpoint', icon: GitCommitHorizontal, arg: (i) => s(i.message) },
  git_status: { label: 'حالة Git', en: 'Git status', icon: GitCommitHorizontal },
  git_diff: { label: 'فروق Git', en: 'Git diff', icon: GitCommitHorizontal },
  memory_read: { label: 'قراءة الذاكرة', en: 'Read memory', icon: Brain, arg: (i) => s(i.scope) },
  memory_write: { label: 'حفظ في الذاكرة', en: 'Save memory', icon: Brain, arg: (i) => s(i.key) },
  memory: { label: 'ذاكرة دائمة', en: 'Persistent memory', icon: Brain, arg: (i) => s(i.action) },
  cron_create: { label: 'مهمة مجدولة', en: 'Scheduled task', icon: Hourglass, arg: (i) => s(i.name) },
  cron_list: { label: 'قائمة المهام المجدولة', en: 'Scheduled tasks', icon: Hourglass },
  cron_run_now: { label: 'تشغيل مهمة مجدولة الآن', en: 'Run scheduled task now', icon: Hourglass, arg: (i) => s(i.id) },
  cron_delete: { label: 'حذف مهمة مجدولة', en: 'Delete scheduled task', icon: Trash2, arg: (i) => s(i.id) },
  publish_site: { label: 'نشر الموقع', en: 'Publish site', icon: Globe, arg: (i) => s(i.repo) },
  ask_user: { label: 'سؤال للمستخدم', en: 'User question', icon: CircleHelp },
  suggest_next: { label: 'اقتراح الخطوة التالية', en: 'Next steps', icon: Sparkles },
  run_command: { label: 'أمر', en: 'Command', icon: SquareTerminal, running: 'جارٍ التنفيذ', runningEn: 'Running', arg: (i) => short(s(i.command), 90) },
  read_process_output: { label: 'قراءة مخرجات عملية', en: 'Read process output', icon: SquareTerminal, arg: (i) => s(i.id) },
  send_process_input: { label: 'إدخال لعملية', en: 'Send process input', icon: Keyboard, arg: (i) => short(s(i.input), 40) },
  stop_process: { label: 'إيقاف عملية', en: 'Stop process', icon: Square, arg: (i) => s(i.id) },
  list_processes: { label: 'العمليات', en: 'Processes', icon: Cpu },
  read_file: { label: 'قراءة', en: 'Read', icon: Code2, running: 'جارٍ القراءة', runningEn: 'Reading', arg: (i, lang) => (Array.isArray(i.paths) ? `${i.paths.length}${lang === 'en' ? ' files' : ' ملفات'}` : s(i.path)) },
  verify_file: { label: 'إثبات ملف', en: 'Verify file', icon: ShieldCheck, arg: (i) => s(i.path) },
  write_file: { label: 'كتابة', en: 'Write', icon: FilePlus2, running: 'جارٍ الكتابة', runningEn: 'Writing', arg: (i) => s(i.path) },
  edit_file: { label: 'تعديل', en: 'Edit', icon: FilePen, running: 'جارٍ التعديل', runningEn: 'Editing', arg: (i) => s(i.path) },
  apply_patch: { label: 'تطبيق رقعة', en: 'Apply patch', icon: FilePen, running: 'جارٍ تطبيق الرقعة', runningEn: 'Applying patch', arg: (i, lang) => `${Array.isArray(i.files) ? i.files.length : 0}${lang === 'en' ? ' files' : ' ملفات'}` },
  session_context: { label: 'سياق الجلسة', en: 'Session context', icon: Brain },
  delete_path: { label: 'حذف', en: 'Delete', icon: Trash2, running: 'جارٍ الحذف', runningEn: 'Deleting', arg: (i) => s(i.path) },
  move_path: { label: 'نقل', en: 'Move', icon: Move, arg: (i) => `${s(i.from)} ← ${s(i.to)}` },
  make_dir: { label: 'مجلد', en: 'New folder', icon: FolderPlus, arg: (i) => s(i.path) },
  list_dir: { label: 'استعراض', en: 'Browse', icon: FolderOpen, arg: (i) => s(i.path ?? '.') },
  glob: { label: 'بحث عن ملفات', en: 'Find files', icon: FileSearch, running: 'جارٍ البحث عن ملفات', runningEn: 'Finding files', arg: (i) => s(i.pattern) },
  grep: { label: 'بحث في المحتوى', en: 'Search content', icon: Search, running: 'جارٍ البحث في المحتوى', runningEn: 'Searching content', arg: (i) => s(i.pattern) },
  system_info: { label: 'فحص النظام', en: 'System info', icon: Cpu, arg: (i) => s(i.section) },
  free_port: { label: 'منفذ حر', en: 'Free port', icon: Cpu },
  web_search: { label: 'بحث في الويب', en: 'Web search', icon: Globe, running: 'جارٍ البحث في الويب', runningEn: 'Searching the web', arg: (i) => s(i.query) },
  web_fetch: { label: 'جلب صفحة', en: 'Fetch page', icon: Globe, running: 'جارٍ الجلب', runningEn: 'Fetching', arg: (i) => short(s(i.url), 60) },
  web_open: { label: 'فتح موقع', en: 'Open site', icon: Globe, arg: (i) => short(s(i.target), 60) },
  browser_nav: { label: 'تنقل رجوع/تقدم', en: 'Back/forward navigation', icon: Play, arg: (i, lang) => (i.dir === 'back' ? (lang === 'en' ? 'Back' : 'رجوع') : i.dir === 'forward' ? (lang === 'en' ? 'Forward' : 'تقدم') : s(i.dir)) },
  preview_open: { label: 'فتح المعاينة', en: 'Open preview', icon: Play, arg: (i) => (i.port ? `localhost:${i.port}` : s(i.url ?? i.path)) },
  preview_reload: { label: 'إعادة تحميل', en: 'Reload', icon: Play },
  preview_close: { label: 'إغلاق المعاينة', en: 'Close preview', icon: Eye },
  browser_screenshot: { label: 'لقطة شاشة', en: 'Screenshot', icon: Camera },
  browser_snapshot: { label: 'قراءة الصفحة', en: 'Read page', icon: Eye },
  browser_click: { label: 'نقر', en: 'Click', icon: MousePointerClick, arg: (i) => (i.text ? s(i.text) : i.ref != null ? `#${i.ref}` : s(i.selector ?? `${i.x},${i.y}`)) },
  browser_type: { label: 'كتابة في حقل', en: 'Type in field', icon: Keyboard, arg: (i) => short(s(i.value), 40) },
  browser_press: { label: 'ضغط مفتاح', en: 'Press key', icon: Keyboard, arg: (i) => s(i.key) },
  browser_scroll: { label: 'تمرير', en: 'Scroll', icon: Eye },
  browser_wait: { label: 'انتظار', en: 'Wait', icon: Eye },
  browser_console: { label: 'قراءة Console', en: 'Read console', icon: SquareTerminal },
  browser_resize: { label: 'تغيير الحجم', en: 'Resize', icon: Eye, arg: (i) => s(i.device) },
  browser_eval: { label: 'تنفيذ JS', en: 'Run JS', icon: Wand2, arg: (i) => short(s(i.js), 60) },
  browser_audit: { label: 'فحص شامل للصفحة', en: 'Full page audit', icon: Eye },
  browser_upload: { label: 'رفع ملف', en: 'Upload file', icon: Paperclip, arg: (i) => short(s(i.paths), 60) },
  visual_check: { label: 'فحص بصري شامل', en: 'Full visual check', icon: Camera },
  skill_read: { label: 'قراءة مهارة', en: 'Read skill', icon: Sparkles, arg: (i) => s(i.id) },
  skill_list: { label: 'فهرس المهارات', en: 'Skills index', icon: Sparkles },
  load_tools: { label: 'تجهيز أدوات', en: 'Load tools', icon: Wand2, running: 'جارٍ التجهيز', runningEn: 'Loading', arg: (i) => short(s(i.groups), 60) },
  skill_save: { label: 'حفظ مهارة', en: 'Save skill', icon: Sparkles, arg: (i) => s(i.label || i.id) },
  skill_delete: { label: 'حذف مهارة', en: 'Delete skill', icon: Trash2, arg: (i) => s(i.id) },
  worktree_create: { label: 'نسخة عمل معزولة', en: 'Isolated worktree', icon: GitCommitHorizontal, arg: (i) => s(i.branch) },
  worktree_list: { label: 'نسخ العمل', en: 'Worktrees', icon: GitCommitHorizontal },
  worktree_remove: { label: 'إزالة نسخة عمل', en: 'Remove worktree', icon: Trash2, arg: (i) => s(i.path) },
  spawn_agent: {
    label: 'تشغيل وكيل',
    en: 'Run agent',
    icon: Bot,
    arg: (i, lang) => `${i.agent === 'execute' || i.agent === 'general-purpose' || !i.agent ? (lang === 'en' ? 'Execute agent' : 'وكيل تنفيذ') : (lang === 'en' ? 'Explore agent' : 'وكيل استكشاف')} · ${short(s(i.title || i.prompt), 60)}`
  },
  send_message: { label: 'متابعة وكيل', en: 'Continue agent', icon: MessageSquare, arg: (i) => short(s(i.message), 60) },
  task_output: { label: 'مخرجات وكيل', en: 'Agent output', icon: FileSearch, arg: (i) => s(i.task_id) },
  task_stop: { label: 'إيقاف وكيل', en: 'Stop agent', icon: Square, arg: (i) => s(i.task_id) },
  enter_plan_mode: { label: 'دخول وضع الخطة', en: 'Enter plan mode', icon: ClipboardList },
  exit_plan_mode: { label: 'خروج من وضع الخطة', en: 'Exit plan mode', icon: ClipboardCheck, arg: (i) => short(s(i.plan), 50) },
  create_workflow: { label: 'تشغيل سير عمل', en: 'Create workflow', icon: Workflow, arg: (i) => s(i.name) },
  amend_workflow: { label: 'تعديل سير عمل', en: 'Amend workflow', icon: Workflow, arg: (i) => s(i.run_id) },
  fill_workflow_hole: { label: 'ملء ثغرة سير عمل', en: 'Fill workflow hole', icon: Workflow, arg: (i) => s(i.hole_id) },
  get_workflow_run: { label: 'حالة سير عمل', en: 'Workflow run status', icon: Workflow, arg: (i) => s(i.run_id) },
  list_workflow_runs: { label: 'قائمة سير العمل', en: 'Workflow runs', icon: Workflow },
  resume_workflow_run: { label: 'استئناف سير عمل', en: 'Resume workflow', icon: Workflow, arg: (i) => s(i.run_id) },
  stop_workflow: { label: 'إيقاف سير عمل', en: 'Stop workflow', icon: Square, arg: (i) => s(i.run_id) },
  resolve_workflow_question: { label: 'إجابة تصعيد', en: 'Resolve escalation', icon: CircleHelp, arg: (i) => s(i.question_id) },
  save_workflow: { label: 'حفظ سير عمل', en: 'Save workflow', icon: Workflow, arg: (i) => s(i.name) },
  list_saved_workflows: { label: 'سير العمل المحفوظ', en: 'Saved workflows', icon: Workflow },
  eval_workflow_snippet: { label: 'تجربة مقطع سير عمل', en: 'Eval workflow snippet', icon: Workflow },
  list_sessions: { label: 'قائمة الجلسات', en: 'List sessions', icon: MessagesSquare },
  read_session: { label: 'قراءة جلسة', en: 'Read session', icon: BookOpen, arg: (i) => s(i.session_id) },
  send_to_session: { label: 'إرسال لجلسة', en: 'Send to session', icon: Send, arg: (i) => short(s(i.message), 50) },
  wait_sessions: { label: 'انتظار جلسات', en: 'Wait for sessions', icon: Hourglass },
  computer: {
    label: 'تحكم بسطح المكتب',
    en: 'Desktop control',
    icon: MousePointerClick,
    arg: (i, lang) => {
      const act = s(i.action)
      const cx = Array.isArray(i.coordinate) ? i.coordinate[0] : i.x
      const cy = Array.isArray(i.coordinate) ? i.coordinate[1] : i.y
      const pos = cx != null && cy != null ? `(${cx}, ${cy})` : ''
      const tgt = i.target ? `«${short(s(i.target), 28)}» ` : ''
      if (lang === 'en') {
        const map: Record<string, string> = {
          screenshot: 'desktop screenshot',
          inspect_ui: 'Scan interactive elements (UIA)',
          invoke_element: `Invoke ${tgt}${pos} (UIA, no cursor)`,
          set_value: `Set value ${tgt}${pos}: "${short(s(i.value ?? i.text), 30)}" (UIA)`,
          wait_for: `Wait for ${tgt}${s(i.condition || 'exists')}`,
          left_click: `Left click ${tgt}${pos}${i.text ? ` + type "${short(s(i.text), 24)}"` : ''}`,
          double_click: `Double click ${tgt}${pos}`,
          triple_click: `Triple click ${tgt}${pos}`,
          right_click: `Right click ${tgt}${pos}`,
          middle_click: `Middle click ${tgt}${pos}`,
          repeat_click: `Repeat click ×${s(i.repeat ?? i.amount ?? 3)} ${tgt}${pos}`,
          move_sequence: `Robot tour through ${Array.isArray(i.path) ? i.path.length : 0} points`,
          click_sequence: `Click ${Array.isArray(i.path) ? i.path.length : 0} points in sequence`,
          zoom: Array.isArray(i.regions) && i.regions.length >= 2 ? `Multi-region zoom ×${i.regions.length}` : 'Zoom region',
          mouse_move: `Move mouse ${tgt}${pos}`,
          left_click_drag: `Drag and drop to ${pos}`,
          type: `Type ${tgt}${pos}: "${short(s(i.text), 35)}"`,
          key: `Key: ${s(i.key || i.text)}${i.key && i.text && i.text !== i.key ? ` + type "${short(s(i.text), 24)}"` : ''}`,
          hold_key: `Hold key: ${s(i.key || i.text)}`,
          scroll: `Scroll ${s(i.direction || 'down')}`,
          wait: `Wait ${s(i.duration ?? 1)}s`,
          cursor_position: 'Read cursor position',
          find_text: i.text ? `Find on screen: "${short(s(i.text), 30)}"` : 'Read on-screen text',
          clipboard_read: 'Read clipboard',
          clipboard_write: `Copy to clipboard: "${short(s(i.text), 30)}"`,
          batch: `Command chain (${Array.isArray(i.steps) ? i.steps.length : 0} steps)`,
          open_app: `Open app: ${s(i.app)}`,
          open_url: `Open URL: ${short(s(i.url), 40)}`,
          focus_window: `Focus: ${s(i.window_title || i.app)}`,
          list_windows: 'Open windows list',
          minimize_studio: 'Minimize studio for direct work',
          restore_studio: 'Show studio window'
        }
        return map[act] ?? `${act} ${tgt}${pos}`.trim()
      }
      const map: Record<string, string> = {
        screenshot: 'لقطة شاشة لسطح المكتب',
        inspect_ui: 'مسح العناصر التفاعلية (UIA)',
        invoke_element: `تفعيل ${tgt}${pos} مباشرة (UIA)`,
        set_value: `تعيين قيمة ${tgt}${pos}: «${short(s(i.value ?? i.text), 30)}»`,
        wait_for: `انتظار ${tgt}${s(i.condition || 'exists')}`,
        left_click: `نقر أيسر ${tgt}${pos}${i.text ? ` + كتابة «${short(s(i.text), 24)}»` : ''}`,
        double_click: `نقر مزدوج ${tgt}${pos}`,
        triple_click: `نقر ثلاثي ${tgt}${pos}`,
        right_click: `نقر أيمن ${tgt}${pos}`,
        middle_click: `نقر أوسط ${tgt}${pos}`,
        repeat_click: `نقر مكرر ×${s(i.repeat ?? i.amount ?? 3)} ${tgt}${pos}`,
        move_sequence: `جولة الروبوت عبر ${Array.isArray(i.path) ? i.path.length : 0} نقاط`,
        click_sequence: `نقر ${Array.isArray(i.path) ? i.path.length : 0} نقاط بالتتابع`,
        zoom: Array.isArray(i.regions) && i.regions.length >= 2 ? `تكبير متعدد المناطق ×${i.regions.length}` : 'تكبير منطقة',
        mouse_move: `تحريك الماوس ${tgt}${pos}`,
        left_click_drag: `سحب وإفلات إلى ${pos}`,
        type: `كتابة ${tgt}${pos}: «${short(s(i.text), 35)}»`,
        key: `مفتاح: ${s(i.key || i.text)}${i.key && i.text && i.text !== i.key ? ` + كتابة «${short(s(i.text), 24)}»` : ''}`,
        hold_key: `ضغط مطوّل: ${s(i.key || i.text)}`,
        scroll: `تمرير ${s(i.direction || 'down')}`,
        wait: `انتظار ${s(i.duration ?? 1)}ث`,
        cursor_position: 'قراءة موقع المؤشر',
        find_text: i.text ? `بحث في الشاشة: «${short(s(i.text), 30)}»` : 'قراءة نصوص الشاشة',
        clipboard_read: 'قراءة الحافظة',
        clipboard_write: `نسخ للحافظة: «${short(s(i.text), 30)}»`,
        batch: `سلسلة أوامر (${Array.isArray(i.steps) ? i.steps.length : 0} خطوات)`,
        open_app: `فتح تطبيق: ${s(i.app)}`,
        open_url: `فتح رابط: ${short(s(i.url), 40)}`,
        focus_window: `التركيز على: ${s(i.window_title || i.app)}`,
        list_windows: 'قائمة النوافذ المفتوحة',
        minimize_studio: 'تصغير البرنامج للعمل المباشر',
        restore_studio: 'إظهار نافذة البرنامج'
      }
      return map[act] ?? `${act} ${tgt}${pos}`.trim()
    }
  },
  stock_videos: { label: 'لقطات Pixabay', en: 'Pixabay footage', icon: Film, running: 'جارٍ جلب اللقطات', runningEn: 'Fetching footage', arg: (i) => short(s(i.query), 70) },
  montage_analyze: { label: 'تحليل اللقطات والصمت', en: 'Analyze shots and silence', icon: Film, arg: (i) => s(i.path) },
  montage_probe: { label: 'فحص وسائط', en: 'Probe media', icon: Film, arg: (i) => s(i.path) },
  montage_frame: { label: 'إطار من فيديو', en: 'Video frame', icon: Camera, arg: (i) => `${short(s(i.path), 40)} @${s(i.at)}s` },
  montage_timeline: { label: 'خط زمني للمونتاج', en: 'Montage timeline', icon: Clapperboard, arg: (i) => s(i.action) },
  montage_loudness: { label: 'قياس جهارة الصوت', en: 'Measure loudness', icon: Gauge, arg: (i) => s(i.path) },
  montage_normalize: { label: 'تطبيع جهارة الصوت', en: 'Normalize loudness', icon: AudioLines, arg: (i) => `${short(s(i.path), 30)} ← ${short(s(i.out), 30)}` },
  game_assets: { label: 'ملفات مشروع اللعبة', en: 'Game project files', icon: Gamepad2, arg: (i) => s(i.path ?? '.') },
  game_scene: { label: 'مشهد اللعبة', en: 'Game scene', icon: Gamepad2, arg: (i) => s(i.action) },
  game_create: { label: 'إنشاء لعبة', en: 'Create game', icon: Gamepad2, running: 'جارٍ تجهيز اللعبة وأصولها', runningEn: 'Setting up the game and its assets', arg: (i) => s(i.dir ?? '.') },
  game_library: { label: 'مكتبة أصول الألعاب', en: 'Game asset library', icon: Search, arg: (i) => (i.action === 'get' ? s(i.id) : short(s(i.query), 50)) },
  game_inspect: { label: 'فحص نموذج ثلاثي', en: 'Inspect 3D model', icon: Search, arg: (i) => short(s(i.path), 60) },
  game_play: { label: 'تشغيل اللعبة', en: 'Play game', icon: Play, arg: (i) => s(i.dir ?? '.') },
  generate_image: { label: 'إنشاء صورة', en: 'Generate image', icon: Camera, running: 'جارٍ إنشاء الصورة', runningEn: 'Generating image', arg: (i) => short(s(i.prompt), 70) },
  stock_photos: { label: 'صور حقيقية', en: 'Stock photos', icon: Camera, running: 'جارٍ جلب الصور', runningEn: 'Fetching photos', arg: (i) => short(s(i.query), 70) },
  voice_list: { label: 'الأصوات', en: 'Voices', icon: AudioLines, arg: (i) => s(i.voice ?? i.language) },
  voice_select: { label: 'اختيار الصوت', en: 'Choose voice', icon: AudioLines, arg: (i) => s(i.voice ?? i.language) },
  voice_quote: { label: 'تكلفة التعليق', en: 'Voice quote', icon: AudioLines, arg: (i) => s(i.voice ?? i.language) },
  voice_generate: { label: 'تسجيل التعليق', en: 'Record narration', icon: AudioLines, arg: (i) => s(i.voice ?? i.language) },
  voice_regenerate: { label: 'إعادة تسجيل المقطع', en: 'Retake segment', icon: AudioLines, arg: (i) => s(i.voice ?? i.language) },
  voice_library: { label: 'التسجيلات', en: 'Recordings', icon: AudioLines, arg: (i) => s(i.voice ?? i.language) },
  image_quote: { label: 'سعر الصورة', en: 'Image price', icon: Camera, arg: (_i, lang) => (lang === 'en' ? 'per-image credits' : 'كريدت كل صورة') },
  image_collection: { label: 'مجموعة الصور', en: 'Image collection', icon: Camera, arg: (i) => s(i.action) },
  site_audit: { label: 'تدقيق موقع', en: 'Site audit', icon: Globe, arg: (i) => s(i.path ?? 'index.html') },
  site_tokens: { label: 'رموز الموقع', en: 'Site tokens', icon: Palette, arg: (i) => s(i.action) },
  app_targets: { label: 'فحص منصات التطبيق', en: 'App targets', icon: Smartphone, arg: (i) => s(i.path ?? '.') },
  app_config: { label: 'إعداد التطبيق', en: 'App config', icon: Smartphone, arg: (i) => s(i.action) },
  progress: {
    label: 'تحديث خطة العمل',
    en: 'Work plan update',
    icon: ListChecks,
    arg: (i, lang) => `${Array.isArray(i.done) ? i.done.length : 0}/${Array.isArray(i.plan) ? i.plan.length : 0}${lang === 'en' ? ' steps done' : ' خطوات منجزة'}`
  }
}

export const TOOL_META_KEYS: readonly string[] = Object.keys(META)

const CAT: Record<string, ToolCat> = {
  read_file: 'read', list_dir: 'read', list_projects: 'read', read_process_output: 'read', list_processes: 'read', skill_read: 'read', skill_list: 'read', load_tools: 'read', verify_file: 'read', montage_probe: 'read', montage_analyze: 'read', montage_loudness: 'read', site_audit: 'read', app_targets: 'read', voice_list: 'read', voice_select: 'read', voice_quote: 'read', voice_library: 'read', voice_generate: 'edit', voice_regenerate: 'edit', image_quote: 'read', image_collection: 'read', game_inspect: 'read',
  write_file: 'edit', edit_file: 'edit', apply_patch: 'edit', delete_path: 'edit', move_path: 'edit', make_dir: 'edit', skill_save: 'edit', skill_delete: 'edit', montage_frame: 'edit', montage_timeline: 'edit', montage_normalize: 'edit', game_assets: 'edit', game_scene: 'edit', game_create: 'edit', game_library: 'edit', site_tokens: 'edit', app_config: 'edit', generate_image: 'edit', stock_photos: 'edit', stock_videos: 'edit',
  grep: 'search', glob: 'search',
  run_command: 'shell', send_process_input: 'shell', stop_process: 'shell',
  web_search: 'web', web_fetch: 'web', web_open: 'web', publish_site: 'web',
  todo_write: 'plan', todo_read: 'plan',
  progress: 'plan',
  computer: 'agent',
  create_project: 'project', open_project: 'project', checkpoint: 'project', git_status: 'project', git_diff: 'project', session_context: 'project', worktree_create: 'project', worktree_list: 'project', worktree_remove: 'project',
  memory_read: 'memory', memory_write: 'memory', memory: 'memory',
  system_info: 'system', free_port: 'system',
  spawn_agent: 'agent', send_message: 'agent', task_output: 'agent', task_stop: 'agent',
  enter_plan_mode: 'plan', exit_plan_mode: 'plan',
  create_workflow: 'workflow', amend_workflow: 'workflow', fill_workflow_hole: 'workflow',
  get_workflow_run: 'workflow', list_workflow_runs: 'workflow', resume_workflow_run: 'workflow',
  stop_workflow: 'workflow', resolve_workflow_question: 'workflow', save_workflow: 'workflow',
  list_saved_workflows: 'workflow', eval_workflow_snippet: 'workflow',
  list_sessions: 'project', read_session: 'project', send_to_session: 'project', wait_sessions: 'project',
  ask_user: 'note', suggest_next: 'note', visual_check: 'preview'
}

function toolCat(name: string): ToolCat {
  const direct = CAT[name]
  if (direct) return direct
  if (name.startsWith('preview_') || name.startsWith('browser_')) return 'preview'
  return 'other'
}

export function toolMeta(name: string, input: unknown, lang?: Lang | string | null): { label: string; runningLabel: string; icon: LucideIcon; arg: string; cat: ToolCat } {
  const l = langOf(lang)
  if (name === 'spawn_agent') {
    const raw = (input ?? {}) as Record<string, unknown>
    const agentName = typeof raw.agent === 'string' ? raw.agent.trim().toLowerCase() : ''
    const isExec = agentName === '' || agentName === 'execute' || agentName === 'general-purpose'
    const custom = agentName && !['explore', 'execute', 'general-purpose'].includes(agentName) ? String(raw.agent) : null
    const label = custom ?? (l === 'en' ? (isExec ? 'Execute agent' : 'Explore agent') : isExec ? 'وكيل التنفيذ' : 'وكيل الاستكشاف')
    return {
      label,
      runningLabel: label,
      icon: custom ? Bot : isExec ? Zap : Compass,
      arg: short(s(raw.title || raw.prompt), 65),
      cat: 'agent'
    }
  }
  const m = META[name]
  if (!m) {
    const integration = parseIntegrationTool(name)
    if (integration) {
      const operation = describeOperation(integration.platform, { name: integration.tool }, input ?? {})
      const platform = PLATFORMS[integration.platform]?.name[l] ?? integration.platform.replace(/_/g, ' ')
      const label = `${platform} · ${operation.title[l]}`
      return { label, runningLabel: label, icon: Globe, arg: short(operation.details[0]?.value ?? '', 70), cat: 'web' }
    }
    if (name.startsWith('custom_')) {
      const label = name.slice('custom_'.length).replace(/_/g, ' ').trim() || name
      return { label, runningLabel: label, icon: Globe, arg: '', cat: 'web' }
    }
    return { label: name, runningLabel: name, icon: Wand2, arg: '', cat: toolCat(name) }
  }
  let arg = ''
  try { arg = m.arg ? m.arg(input ?? {}, l) : '' } catch {}
  const label = l === 'en' ? m.en : m.label
  const runningLabel = l === 'en' ? (m.runningEn ?? label) : (m.running ?? label)
  return { label, runningLabel, icon: m.icon, arg, cat: toolCat(name) }
}

export interface SearchSource {
  n: number
  title: string
  url: string
  domain: string
  snippet: string
}

const HEAD = /^(\d+)\.\s+(.+)$/

function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url.slice(0, 48)
  }
}

export function parseSearchSources(output: string): SearchSource[] {
  const out: SearchSource[] = []
  let current: SearchSource | null = null
  for (const raw of output.split('\n')) {
    if (!raw.trim()) continue
    const head = HEAD.exec(raw)
    if (head) {
      current = { n: Number(head[1]), title: head[2].trim(), url: '', domain: '', snippet: '' }
      out.push(current)
      continue
    }
    if (!current) continue
    const line = raw.trim()
    if (!current.url && /^https?:\/\//i.test(line)) {
      current.url = line
      current.domain = domainOf(line)
      continue
    }
    if (!current.snippet) current.snippet = line
  }
  return out.filter((s) => s.url)
}

export function toolPassed(status: string, output: string | undefined): boolean | null {
  if (status === 'running') return null
  const m = (output ?? '').match(/exit code:\s*(-?\d+)/) ?? (output ?? '').match(/انته[تى] برمز\s*(-?\d+)/)
  return m ? Number(m[1]) === 0 : status === 'ok'
}
