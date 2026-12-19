import { existsSync, realpathSync } from 'fs'
import { join } from 'path'
import electronPkg from 'electron'
import type { ApprovalAnswer, ApprovalRequest, IntegrationApproval, PermissionMode } from '@shared/types'
import { describeOperation } from '@shared/integrations'
import { getWindow, send } from '../bus'
import { integrationToolEntry } from '../integrations/toolIndex'
import { clip, resolvePath, uid } from '../util/index'
import { isSensitivePath } from '../util/sensitive'
import { isLocalUrl } from '../../shared/trusted'
import { normalizeWebTarget } from '../util/webUrl'

export const DENIED = 'رفض المستخدم تنفيذ هذا الإجراء'

export const PLAN_DENIED = 'وضع الخطة للفحص والقراءة فقط — هذا الإجراء يغيّر الحالة ولا يُنفَّذ. اعرض خطة واضحة على المستخدم وانتظر اعتماده بدل تنفيذه.'

export const RULE_DENIED = 'هذه الأداة ممنوعة في قائمة منع الصلاحيات بإعدادات التطبيق.'

export const PLAN_EXIT_DENIED = 'ExitPlanMode can only be used while plan mode is active'

const EDIT_TOOLS = new Set(['stock_videos', 'write_file', 'edit_file', 'apply_patch', 'make_dir', 'move_path', 'create_project', 'montage_frame', 'montage_timeline', 'montage_normalize', 'game_assets', 'game_scene', 'game_create', 'game_library', 'site_tokens', 'app_config', 'generate_image', 'stock_photos', 'voice_generate', 'voice_regenerate'])

const READ_TOOLS = new Set(['read_file', 'list_dir', 'glob', 'grep', 'git_status', 'git_diff', 'todo_read', 'todo_write', 'session_context', 'verify_file', 'system_info', 'web_search', 'web_fetch', 'web_open', 'ask_user', 'suggest_next', 'preview_open', 'preview_reload', 'preview_close', 'progress', 'montage_probe','montage_analyze', 'montage_loudness', 'site_audit', 'app_targets', 'game_inspect', 'game_play', 'list_projects', 'open_project', 'memory_read', 'list_sessions', 'read_session', 'wait_sessions', 'skill_read', 'skill_list', 'load_tools', 'worktree_list', 'list_processes', 'read_process_output', 'task_output', 'free_port', 'get_workflow_run', 'list_workflow_runs', 'list_saved_workflows', 'image_quote', 'image_collection', 'voice_list', 'voice_select', 'voice_quote', 'voice_library', 'cron_list'])

const AGENT_JSON_TOOLS: Record<string, string> = {
  montage_timeline: 'montage.json',
  game_scene: 'game.json',
  site_tokens: 'site.json',
  app_config: 'app.json'
}

const BROWSER_READ_TOOLS = new Set(['browser_snapshot', 'browser_screenshot', 'browser_audit', 'browser_nav', 'visual_check', 'browser_wait', 'browser_scroll', 'browser_resize'])

const COMPUTER_READ_ACTIONS = new Set([
  'screenshot',
  'inspect_ui',
  'ui_map',
  'zoom',
  'find_text',
  'wait',
  'wait_for',
  'verify_state',
  'cursor_position',
  'list_apps',
  'get_app_state',
  'request_access'
])

const READONLY_COMMAND = /^(git\s+(status|log|diff|show|remote(\s+-v)?|tag|rev-parse|ls-files)|git\s+branch(\s+--list)?|ls(\s|$)|dir(\s|$)|Get-ChildItem\b|Get-Location\b|pwd\b|cat\s|Get-Content\b|type\s|head\s|tail\s|wc\s|rg\s|grep\s|findstr\s|Test-Path\b|Resolve-Path\b|whoami\b|hostname\b|Get-Process\b|tasklist\b|Get-Date\b|Get-Command\b|where(\.exe)?\s|node\s+--version|npm\s+(--version|-v\b|list\b|ls\b)|npx\s+--version|python3?\s+--version|dotnet\s+--version|cargo\s+--version|rustc\s+--version|java\s+-version|go\s+version|tsc\s+--version|echo\s)/i

const CONTENT_SEARCH_COMMAND = /\b(?:rg|grep|findstr)\b/i
const READONLY_GIT_SUBCOMMANDS = new Set(['status', 'log', 'diff', 'show', 'remote', 'tag', 'rev-parse', 'ls-files', 'branch'])

function readonlyGitArgs(rest: string): boolean {
  const [sub, ...args] = rest.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (!READONLY_GIT_SUBCOMMANDS.has(sub)) return false
  if (args.some((arg) => arg.startsWith('--output'))) return false
  if (sub === 'remote') return args.length === 0 || (args.length === 1 && args[0] === '-v')
  if (sub === 'tag') return args.length === 0 || (args.length <= 2 && (args[0] === '-l' || args[0] === '--list' || /^-l./.test(args[0])))
  if (sub === 'branch') return args.length === 0 || (args.length <= 2 && args[0] === '--list')
  return true
}

function isReadonlyCommand(command: string): boolean {
  const c = command.trim()
  if (!c || /[\n\r;|>&<`$()]/.test(c)) return false
  if (/\b(set-content|out-file|tee-object|new-item|remove-item|move-item|copy-item|start-process|invoke-expression|iex)\b/i.test(c)) return false
  if (CONTENT_SEARCH_COMMAND.test(c)) return false
  if (!READONLY_COMMAND.test(c)) return false
  const git = /^git\s+(.+)$/i.exec(c)
  return !git || readonlyGitArgs(git[1])
}

type RiskLevel = 'low' | 'medium' | 'high' | 'critical'
type SideEffectScope = 'none' | 'session' | 'workspace' | 'network'

interface Capability {
  readOnly: boolean
  destructive: boolean
  needsApproval: boolean
  riskLevel: RiskLevel
  scope: SideEffectScope
  edit: boolean
  mcp: boolean
}

interface RiskVerdict {
  risky: boolean
  reason: string
  destructive: boolean
  critical: boolean
  integration?: IntegrationApproval
}

const SAFE: RiskVerdict = { risky: false, reason: '', destructive: false, critical: false }

function skillFileExists(id: string): boolean {
  const clean = String(id ?? '').trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-')
  if (!clean) return false
  try {
    const app = (electronPkg as unknown as { app?: { getPath: (name: string) => string } }).app
    if (!app?.getPath) return false
    return existsSync(join(app.getPath('userData'), 'skills', `${clean}.md`))
  } catch {
    return false
  }
}

const PATH_KEYS: Record<string, string[]> = {
  read_file: ['path', 'paths'],
  write_file: ['path'],
  edit_file: ['path'],
  delete_path: ['path'],
  worktree_remove: ['path'],
  move_path: ['from', 'to'],
  verify_file: ['path'],
  montage_probe: ['path'],
  montage_analyze: ['path'],
  montage_frame: ['path', 'out'],
  montage_loudness: ['path'],
  montage_normalize: ['path', 'out'],
  site_audit: ['path'],
  game_assets: ['path'],
  game_inspect: ['path'],
  game_create: ['dir'],
  game_library: ['dir'],
  game_play: ['dir'],
  app_targets: ['path'],
  grep: ['path'],
  list_dir: ['path'],
  make_dir: ['path'],
  glob: ['path', 'pattern'],
  browser_upload: ['paths'],
  preview_open: ['path', 'url'],
  git_status: ['path'],
  git_diff: ['path'],
  apply_patch: ['path'],
  create_workflow: ['path'],
  amend_workflow: ['path'],
  fill_workflow_hole: ['path'],
  eval_workflow_snippet: ['path'],
  save_workflow: ['script_path']
}

const SYSTEM_PROCESS =
  /\b(system|csrss|wininit|winlogon|lsass|services|smss|svchost|dwm|explorer|msdtc|fontdrvhost|wudfhost|registry|searchhost|sihost|taskhostw|ctfmon|spoolsv|wmiprvse|audiodg)\b/i

interface CommandRule {
  re: RegExp
  reason: string
  critical?: boolean
}

const COMMAND_RULES: CommandRule[] = [
  { re: /\breg(?:istry)?\s+(?:delete|remove)\b|\bremove-itemproperty\b|\bclear-itemproperty\b/i, reason: 'حذف قيم أو مفاتيح من تسجيل النظام' },
  { re: /\breg(?:istry)?\s+(?:add|import|restore|save)\b|\bset-itemproperty\b.*\bhklm\b|\bnew-itemproperty\b.*\bhklm\b/i, reason: 'تعديل تسجيل النظام على مستوى الجهاز' },
  { re: /\bformat-volume\b|\bformat(?:\.com)?\s+[a-z]:/i, reason: 'تهيئة قرص أو وحدة تخزين' },
  { re: /\bdiskpart\b/i, reason: 'تعديل تقسيم الأقراص' },
  { re: /\bbcdedit\b/i, reason: 'تعديل إعدادات الإقلاع' },
  { re: /\bshutdown\b|\brestart-computer\b|\bstop-computer\b/i, reason: 'إيقاف الجهاز أو إعادة تشغيله' },
  { re: /\b(?:stop|set)-service\b|\b(?:enable|disable)-windowsoptionalfeature\b|\bset-executionpolicy\b|\b(?:sc(?:\.exe)?\s+config)\b/i, reason: 'تعديل خدمة أو سياسة أو ميزة من مزايا ويندوز' },
  { re: /\b(?:net\s+(?:user|localgroup)\b.*\/(?:add|delete)|new-localuser\b|remove-localuser\b|add-localgroupmember\b|remove-localgroupmember\b)/i, reason: 'تعديل حسابات المستخدمين أو مجموعاتهم' },
  { re: /\b(?:start-process\b[^\r\n]*\b-verb\s+runas\b|runas(?:\.exe)?\b)/i, reason: 'طلب تشغيل بصلاحيات مرتفعة' },
  { re: /\binvoke-expression\b|\biex\b|(?:^|[\s;|&(])(?:-|--)(?:enc|encodedcommand)\b|\bfrombase64string\b/i, reason: 'تنفيذ كود مُولَّد أو مشفّر أثناء التشغيل (Invoke-Expression / EncodedCommand / Base64) — يتجاوز الفحص النصي' },
  { re: /\badd-type\b[^\r\n]*-\s*typedefinition\b|\badd-type\b[^\r\n]*-\s*memberdefinition\b/i, reason: 'ترجمة وتحميل كود C# مضمّن داخل الأمر نفسه' },
  { re: /assembly\]?::load(?:from|file)?\b/i, reason: 'تحميل تجميع كود (Assembly) في الذاكرة وتنفيذه مباشرة' },
  { re: /\bset-mppreference\b[^\r\n]*disable/i, reason: 'تعطيل مكونات حماية ويندوز (Defender)' },
  { re: /\bschtasks\b[^\r\n]*\/create\b|\bregister-scheduledtask\b|\bnew-scheduledtask\b/i, reason: 'إنشاء مهمة مجدولة تُنفَّذ لاحقًا بصلاحيات النظام' },
  { re: /\bremove-item\b|\brm\b|\bdel\b|\berase\b|\brmdir\b|\brd\b|\bri\b|\bclear-content\b|\bclear-item\b|::delete\s*\(/i, reason: 'حذف ملفات أو مجلدات أو إفراغ محتواها' },
  { re: /\bgit\s+(?:reset\s+--hard|checkout\s+--\s|clean\b.*\s-\w*f|push\b.*\s--force)/i, reason: 'إلغاء تغييرات Git أو حذف ملفات غير متتبعة أو كتابة فوق الفرع البعيد' },
  { re: /\bgit\s+push\b[^\r\n]*(?:--force-with-lease|--mirror|\s\+\S*:\S*)/i, reason: 'دفع قسري لفرع بعيد (force-with-lease أو mirror أو مرجع +)' },
  { re: /\bgit\s+stash\s+clear\b/i, reason: 'مسح مخزن stash نهائياً' },
  { re: /\b(?:vssadmin|wbadmin)\b[^\r\n]*\bdelete\b|\bclear-recyclebin\b|\bunregister-scheduledtask\b|\bschtasks\b[^\r\n]*\/delete\b|\bremove-(?:mppreference|windowsimage)\b/i, reason: 'حذف نسخ احتياطي أو ظلّي أو مهمة مجدولة من النظام' },
  { re: /\bgit\s+push\b|\bnpm\s+publish\b|\bcurl(?:\.exe)?\b[^\r\n]*(?:\s-(?:T|F|d|D)\b|\s--(?:upload-file|form|data(?:-binary)?))|\binvoke-(?:webrequest|restmethod)\b[^\r\n]*(?:-method\s+(?:post|put|patch)|-infile\b|-body\b)|\b(?:scp|sftp|azcopy|start-bitstransfer|bitsadmin)\b/i, reason: 'رفع بيانات أو نشرها إلى خدمة خارجية' },
  { re: /\$env:\w*(?:key|secret|token|password|passwd|credential)\w*/i, reason: 'قراءة متغير بيئة قد يحوي مفتاحاً أو سراً' },
  { re: /\bnet\s+stop\b|\bset-netfirewallprofile\b[^\r\n]*-enabled\s+(?:\$false|false|0)\b|\bnetsh\b[^\r\n]*\bfirewall\b[^\r\n]*(?:\boff\b|state\s+off)/i, reason: 'إيقاف خدمة نظام أو تعطيل جدار حماية ويندوز' },
  { re: /\bset-content\b|\bout-file\b|\btee-object\b[^\r\n]*-filepath\b/i, reason: 'كتابة فوق ملف عبر أمر (قد تستبدل محتواه)', critical: false },
  { re: /\b(?:copy-item|move-item)\b[^\r\n]*\s-force\b/i, reason: 'نسخ أو نقل فوق ملف موجود بالقوة', critical: false },
  { re: /\bgit\s+restore\b/i, reason: 'استعادة ملفات Git فوق النسخة الحالية', critical: false },
  { re: /\bgit\s+(?:branch\b[^\r\n]*(?:\s-d\b|\s-D\b|\s-m\b|\s-M\b|\s-f\b|--delete|--move|--force)|tag\b[^\r\n]*(?:\s-d\b|--delete|\s-f\b|--force)|remote\b[^\r\n]*(?:\bremove\b|\brm\b|set-url|\bprune\b|\brename\b))/i, reason: 'تعديل مراجع Git أو إعداداته (حذف فرع/وسم أو تغيير remote)' },
  { re: /\bgit\s+[^\r\n]*--output(?:=|\s)/i, reason: 'كتابة مخرجات Git إلى ملف' }
]

const KILL_RE = /\bstop-process\b|\btaskkill\b|\bkill\b/i

function commandRisk(command: string): RiskVerdict {
  if (!command.trim()) return SAFE
  if (isSensitivePath(command))
    return { risky: true, reason: 'أمر يلمس ملفاً حساساً (مفاتيح أو أسرار أو كلمات سر)', destructive: false, critical: true }
  if (KILL_RE.test(command) && SYSTEM_PROCESS.test(command))
    return { risky: true, reason: 'إنهاء عملية نظام حرجة', destructive: true, critical: true }
  if (/set-itemproperty/i.test(command) && /\bhklm\b/i.test(command))
    return { risky: true, reason: 'تعديل تسجيل النظام على مستوى الجهاز (HKLM)', destructive: true, critical: true }
  for (const rule of COMMAND_RULES)
    if (rule.re.test(command)) return { risky: true, reason: rule.reason, destructive: true, critical: rule.critical ?? true }
  return SAFE
}

function pathStrings(args: Record<string, unknown>, keys: string[]): string[] {
  const out: string[] = []
  for (const k of keys) {
    const v = args[k]
    if (typeof v === 'string' && v.trim()) out.push(v)
    else if (Array.isArray(v)) for (const x of v) if (typeof x === 'string' && x.trim()) out.push(x)
  }
  return out
}

function canonicalPath(p: string): string {
  if (!p || !existsSync(p)) return p
  try {
    return realpathSync(p)
  } catch {
    return p
  }
}

function sensitiveHit(args: Record<string, unknown>, tool: string, cwd?: string): string | null {
  for (const p of pathStrings(args, PATH_KEYS[tool] ?? [])) {
    const canonical = canonicalPath(cwd ? resolvePath(cwd, p) : p)
    if (isSensitivePath(canonical)) return canonical
    if (isSensitivePath(p)) return p
  }
  return null
}

function resolved(args: Record<string, unknown>, key: string, cwd?: string): string {
  const raw = String(args[key] ?? '').trim()
  if (!raw) return ''
  return canonicalPath(cwd ? resolvePath(cwd, raw) : raw)
}

function assess(toolName: string, args: unknown, cwd?: string): RiskVerdict {
  const a = (args ?? {}) as Record<string, unknown>
  const integration = integrationToolEntry(toolName)
  if (integration) {
    if (integration.readOnly) return SAFE
    return {
      risky: true,
      reason: '',
      destructive: integration.destructive,
      critical: integration.destructive,
      integration: {
        platform: integration.platform,
        tool: integration.tool,
        ...describeOperation(integration.platform, { name: integration.tool, title: integration.title, readOnly: integration.readOnly, destructive: integration.destructive }, args)
      }
    }
  }
  if (toolName === 'create_workflow' || toolName === 'amend_workflow') {
    const secretPath = sensitiveHit(a, toolName, cwd)
    if (secretPath) return { risky: true, reason: `ملف حساس (مفاتيح أو أسرار أو كلمات سر): ${secretPath}`, destructive: false, critical: true }
    return { risky: true, reason: `تشغيل سكربت سير عمل («${String(a.name ?? '')}») قد يُنفّذ أوامر ويُشغّل وكلاء فرعيين بأدوات كاملة`, destructive: false, critical: false }
  }
  if (toolName === 'run_command') return commandRisk(String(a.command ?? ''))
  if (toolName === 'montage_normalize' && cwd) {
    const dest = resolved(a, 'out', cwd)
    if (dest && existsSync(dest)) return { risky: true, reason: `استبدال ملف وسائط موجود بعد التطبيع: ${dest}`, destructive: false, critical: false }
  }
  if (AGENT_JSON_TOOLS[toolName] && String(a.action ?? '') === 'write' && cwd) {
    const target = join(cwd, '.agent', AGENT_JSON_TOOLS[toolName])
    if (existsSync(target)) return { risky: true, reason: `استبدال ملف الحالة الموجود بالكامل: ${target}`, destructive: false, critical: false }
  }
  if (toolName === 'cron_delete')
    return { risky: true, reason: `حذف مهمة مجدولة نهائياً فلن تُشغَّل بعد اليوم: ${String(a.id ?? '')}`, destructive: false, critical: false }
  if (toolName === 'delete_path')
    return { risky: true, reason: `حذف نهائي لا يمكن التراجع عنه: ${resolved(a, 'path', cwd)}`, destructive: true, critical: true }
  if (toolName === 'worktree_remove')
    return { risky: true, reason: `إزالة قسرية لمجلد worktree مع تجاهل تغييراته غير المحفوظة: ${resolved(a, 'path', cwd)}`, destructive: true, critical: true }
  if (toolName === 'skill_delete')
    return { risky: true, reason: `حذف مهارة نهائياً من مكتبة التطبيق: ${String(a.id ?? '')}`, destructive: true, critical: true }
  if (toolName === 'skill_save') {
    const existing = skillFileExists(String(a.id ?? ''))
    if (existing) return { risky: true, reason: `استبدال مهارة موجودة بالكامل: ${String(a.id ?? '')}`, destructive: false, critical: false }
  }
  if (toolName === 'apply_patch') {
    const files = Array.isArray(a.files) ? (a.files as Record<string, unknown>[]) : []
    for (const f of files) {
      const fp = resolved(f, 'path', cwd)
      if (fp && isSensitivePath(fp)) return { risky: true, reason: `apply_patch يلمس ملفاً حساساً: ${fp}`, destructive: false, critical: true }
    }
    const target = files.length ? resolved(files[0], 'path', cwd) : resolved(a, 'path', cwd)
    if (target && existsSync(target)) return { risky: true, reason: `تعديل ملفات موجودة عبر apply_patch (أول هدف: ${target})`, destructive: false, critical: false }
  }
  if (toolName === 'memory' && String(a.action ?? '') === 'forget')
    return { risky: true, reason: `حذف ملاحظات من الذاكرة الدائمة: ${String(a.query ?? '')}`, destructive: true, critical: true }
  if (toolName === 'system_info' && String(a.section ?? '') === 'env')
    return { risky: true, reason: 'قراءة متغيرات البيئة قد تكشف أسراراً أو مفاتيح', destructive: false, critical: true }
  const secret = sensitiveHit(a, toolName, cwd)
  if (secret) return { risky: true, reason: `ملف حساس (مفاتيح أو أسرار أو كلمات سر): ${secret}`, destructive: false, critical: true }
  if (toolName === 'write_file' && !a.append) {
    const p = resolved(a, 'path', cwd)
    if (p && existsSync(p)) return { risky: true, reason: `استبدال محتوى ملف موجود بالكامل: ${p}`, destructive: false, critical: false }
  }
  if (toolName === 'move_path') {
    const dest = resolved(a, 'to', cwd)
    if (dest && existsSync(dest)) return { risky: true, reason: `استبدال ملف موجود بالنقل فوقه: ${dest}`, destructive: false, critical: false }
  }
  if (toolName === 'publish_site')
    return { risky: true, reason: `نشر عام على الإنترنت عبر مستودع GitHub باسم «${String(a.repo ?? '')}»`, destructive: false, critical: true }
  if (toolName === 'browser_upload')
    return { risky: true, reason: 'رفع ملف من هذا الجهاز إلى صفحة ويب خارجية', destructive: false, critical: true }
  if (toolName === 'browser_eval')
    return { risky: true, reason: 'تنفيذ JavaScript تعسفي داخل الصفحة المفتوحة (قد تقرأ الجلسة المخزّنة فيها)', destructive: false, critical: false }
  if (toolName === 'computer' && String(a.action ?? '') === 'clipboard_read')
    return { risky: true, reason: 'قراءة محتوى الحافظة — قد تحوي كلمة سر أو نصاً حساساً منسوخاً', destructive: false, critical: true }
  if (toolName === 'computer') {
    const directName = (o: Record<string, unknown>) => {
      const act = String(o.action ?? '')
      if (act !== 'invoke_element' && act !== 'set_value') return null
      const label = String(o.target ?? o.element_ref ?? '').trim()
      return act === 'invoke_element'
        ? `تفعيل مباشر لعنصر${label ? ` «${label}»` : ''} عبر InvokePattern دون مؤشر النظام`
        : `تعيين قيمة مباشر لحقل${label ? ` «${label}»` : ''} عبر ValuePattern دون كتابة فيزيائية`
    }
    const direct = directName(a)
    if (direct) return { risky: true, reason: direct, destructive: false, critical: false }
    const steps = Array.isArray(a.steps) ? (a.steps as Record<string, unknown>[]) : []
    for (const step of steps) {
      const d = directName(step ?? {})
      if (d) return { risky: true, reason: `${d} (ضمن دفعة)`, destructive: false, critical: false }
    }
  }
  if (toolName === 'web_open') {
    try {
      const target = normalizeWebTarget(String(a.target ?? ''))
      if (isLocalUrl(target)) return { risky: true, reason: `فتح عنوان محلي أو خاص بالشبكة: ${target}`, destructive: false, critical: true }
    } catch {
      return { risky: true, reason: `وجهة مرفوضة أو غير صالحة (لا يمكن إثبات أنها صفحة ويب عامة): ${String(a.target ?? '')}`, destructive: false, critical: true }
    }
  }
  if (toolName === 'web_fetch') {
    try {
      const target = normalizeWebTarget(String(a.url ?? ''))
      if (isLocalUrl(target)) return { risky: true, reason: `جلب عنوان محلي أو خاص بالشبكة: ${target}`, destructive: false, critical: true }
    } catch {
      return { risky: true, reason: `رابط مرفوض أو غير صالح (لا يمكن إثبات أنه رابط ويب عام): ${String(a.url ?? '')}`, destructive: false, critical: true }
    }
  }
  return SAFE
}

function capabilityOf(toolName: string, args: unknown, verdict: RiskVerdict, targetAgentName?: string): Capability {
  const a = (args ?? {}) as Record<string, unknown>
  const integration = integrationToolEntry(toolName)
  if (integration) return { readOnly: integration.readOnly, destructive: integration.destructive, needsApproval: !integration.readOnly, riskLevel: integration.destructive ? 'high' : integration.readOnly ? 'low' : 'medium', scope: 'network', edit: false, mcp: true }
  const risk: RiskLevel = verdict.critical ? (verdict.destructive ? 'critical' : 'high') : verdict.risky ? (verdict.destructive ? 'high' : 'medium') : 'low'
  if (toolName === 'run_command') {
    const cmd = String(a.command ?? '')
    if (!verdict.risky && isReadonlyCommand(cmd)) return { readOnly: true, destructive: false, needsApproval: false, riskLevel: 'low', scope: 'none', edit: false, mcp: false }
    return { readOnly: false, destructive: verdict.destructive, needsApproval: true, riskLevel: verdict.risky ? risk : 'high', scope: 'workspace', edit: false, mcp: false }
  }
  if (toolName === 'memory') {
    if (String(a.action ?? '') === 'recall' && !verdict.risky) return { readOnly: true, destructive: false, needsApproval: false, riskLevel: 'low', scope: 'none', edit: false, mcp: false }
    if (verdict.risky) return { readOnly: false, destructive: verdict.destructive, needsApproval: true, riskLevel: risk, scope: 'session', edit: false, mcp: false }
    return { readOnly: false, destructive: false, needsApproval: false, riskLevel: 'low', scope: 'session', edit: false, mcp: false }
  }
  if (toolName === 'memory_write') return { readOnly: false, destructive: false, needsApproval: false, riskLevel: 'low', scope: 'session', edit: false, mcp: false }
  if (toolName === 'spawn_agent' && String(a.agent ?? '').trim().toLowerCase() === 'explore' && !verdict.risky) return { readOnly: true, destructive: false, needsApproval: false, riskLevel: 'low', scope: 'none', edit: false, mcp: false }
  if (toolName === 'send_message' && String(targetAgentName ?? '').trim().toLowerCase() === 'explore' && !verdict.risky) return { readOnly: true, destructive: false, needsApproval: false, riskLevel: 'low', scope: 'none', edit: false, mcp: false }
  if (toolName === 'browser_console' && !a.clear && !verdict.risky) return { readOnly: true, destructive: false, needsApproval: false, riskLevel: 'low', scope: 'none', edit: false, mcp: false }
  const batchSteps = Array.isArray(a.steps) ? (a.steps as Record<string, unknown>[]) : []
  const computerRead = toolName === 'computer' && (COMPUTER_READ_ACTIONS.has(String(a.action ?? '')) || (String(a.action ?? '') === 'batch' && batchSteps.length > 0 && batchSteps.every((s) => COMPUTER_READ_ACTIONS.has(String((s ?? {}).action ?? '')))))
  if ((AGENT_JSON_TOOLS[toolName] && a.action === 'read' || toolName === 'montage_timeline' && (a.action === 'media'||a.action==='review')) && !verdict.risky) return { readOnly: true, destructive: false, needsApproval: false, riskLevel: 'low', scope: 'none', edit: false, mcp: false }
  if (toolName === 'game_assets' && String(a.action ?? '') === 'scan' && !verdict.risky) return { readOnly: true, destructive: false, needsApproval: false, riskLevel: 'low', scope: 'none', edit: false, mcp: false }
  if (toolName === 'game_library' && String(a.action ?? '') === 'search' && !verdict.risky) return { readOnly: true, destructive: false, needsApproval: false, riskLevel: 'low', scope: 'none', edit: false, mcp: false }
  if (READ_TOOLS.has(toolName) || BROWSER_READ_TOOLS.has(toolName) || computerRead) return { readOnly: true, destructive: false, needsApproval: verdict.risky, riskLevel: risk, scope: 'none', edit: false, mcp: false }
  const edit = EDIT_TOOLS.has(toolName)
  return { readOnly: false, destructive: verdict.destructive, needsApproval: true, riskLevel: verdict.risky ? risk : 'medium', scope: toolName === 'publish_site' || toolName === 'browser_upload' ? 'network' : 'workspace', edit, mcp: false }
}

export function isRisky(toolName: string, args: unknown, cwd?: string): { risky: boolean; reason: string } {
  const v = assess(toolName, args, cwd)
  return { risky: v.risky, reason: v.reason }
}

export function isDestructive(toolName: string, args: unknown, cwd?: string): boolean {
  return assess(toolName, args, cwd).destructive
}

export function describeTarget(toolName: string, args: unknown, cwd?: string): string {
  const a = (args ?? {}) as Record<string, unknown>
  if (toolName === 'create_workflow' || toolName === 'amend_workflow')
    return `workflow: ${String(a.name ?? '')}${a.path ? ` (${canonicalPath(cwd ? resolvePath(cwd, String(a.path)) : String(a.path))})` : ''}`
  if (toolName === 'run_command') return clip(`${String(a.command ?? '')}${cwd ? ` (cwd: ${cwd})` : ''}`, 600, 0.7)
  if (toolName === 'browser_eval') return clip(String(a.js ?? ''), 300, 0.7)
  if (toolName === 'computer') return `action: ${String(a.action ?? '')}`
  if (AGENT_JSON_TOOLS[toolName]) return `.agent/${AGENT_JSON_TOOLS[toolName]} (${String(a.action ?? '')})`
  if (toolName === 'publish_site') return `المجلد «${String(a.dir ?? '')}» ← المستودع «${String(a.repo ?? '')}»`
  if (toolName === 'system_info') return String(a.section ?? '')
  if (toolName === 'skill_delete') return String(a.id ?? '')
  if (toolName === 'memory' && String(a.action ?? '') === 'forget') return String(a.query ?? '')
  const paths = pathStrings(a, PATH_KEYS[toolName] ?? [])
  if (paths.length) return clip(paths.map((p) => canonicalPath(cwd ? resolvePath(cwd, p) : p)).join(' ، '), 500, 0.7)
  return ''
}

const pending = new Map<string, (v: ApprovalAnswer) => void>()

const sessionGrants = new Map<string, Set<string>>()

const ALWAYS_ASK_TOOLS = new Set(['publish_site', 'browser_upload', 'delete_path', 'worktree_remove', 'skill_delete', 'cron_delete'])

function grantKey(toolName: string, args: unknown, cwd?: string): string {
  const a = (args ?? {}) as Record<string, unknown>
  if (toolName === 'run_command') {
    const cmd = String(a.command ?? '').trim().replace(/\s+/g, ' ')
    return cmd ? `run_command\n${cmd}` : ''
  }
  const paths = pathStrings(a, PATH_KEYS[toolName] ?? [])
  if (paths.length) return `${toolName}\n${paths.map((p) => canonicalPath(cwd ? resolvePath(cwd, p) : p)).join('\n')}`
  const target = describeTarget(toolName, args, cwd)
  return target ? `${toolName}\n${target}` : ''
}

function canGrant(verdict: RiskVerdict, cap: Capability): boolean {
  return !verdict.critical && !verdict.destructive && !cap.destructive && !verdict.integration?.destructive
}

export function answerApproval(requestId: string, answer: unknown): void {
  const resolve = pending.get(requestId)
  if (!resolve) return
  if (typeof answer === 'boolean') return resolve({ ok: answer })
  const a = (answer ?? {}) as Record<string, unknown>
  resolve({
    ok: a.ok === true,
    scope: a.scope === 'session' ? 'session' : undefined,
    feedback: typeof a.feedback === 'string' && a.feedback.trim() ? a.feedback.trim().slice(0, 500) : undefined
  })
}

function windowAlive(): boolean {
  const w = getWindow()
  return !!w && !w.isDestroyed() && !w.webContents.isDestroyed()
}

function requestApproval(
  sessionId: string,
  toolName: string,
  args: unknown,
  reason: string,
  cwd?: string,
  signal?: AbortSignal,
  danger = false,
  integration?: IntegrationApproval,
  canScope = false
): Promise<ApprovalAnswer> {
  if (!windowAlive()) return Promise.resolve({ ok: false })
  return new Promise<ApprovalAnswer>((resolve) => {
    const requestId = uid('apv_')
    const done = (v: ApprovalAnswer) => {
      pending.delete(requestId)
      signal?.removeEventListener('abort', onAbort)
      resolve(v)
    }
    const onAbort = () => done({ ok: false })
    if (signal?.aborted) return done({ ok: false })
    pending.set(requestId, done)
    if (signal) signal.addEventListener('abort', onAbort, { once: true })
    const req: ApprovalRequest = {
      requestId,
      sessionId,
      tool: toolName,
      target: describeTarget(toolName, args, cwd),
      reason,
      danger,
      canScope: canScope || undefined,
      integration
    }
    send('permission:request', req)
  })
}

interface GateOptions {
  permissionMode: PermissionMode
  autoApproveHighRisk?: boolean
  allowedTools?: string[]
  disallowedTools?: string[]
  targetAgentName?: string
  sessionId: string
  toolName: string
  args: unknown
  cwd?: string
  signal?: AbortSignal
  setPhase?: (phase: 'waiting' | 'acting') => void
}

export async function gateTool(o: GateOptions): Promise<string | null> {
  const mode = (o.permissionMode ?? 'ask') as PermissionMode
  const verdict = assess(o.toolName, o.args, o.cwd)
  const cap = capabilityOf(o.toolName, o.args, verdict, o.targetAgentName)
  const ask = async (): Promise<string | null> => {
    o.setPhase?.('waiting')
    const key = grantKey(o.toolName, o.args, o.cwd)
    const grantable = mode !== 'guarded' && canGrant(verdict, cap) && !!key
    const ans = await requestApproval(o.sessionId, o.toolName, o.args, verdict.reason || 'يتطلب هذا الإجراء موافقتك', o.cwd, o.signal, verdict.destructive || verdict.critical || cap.riskLevel === 'high' || cap.riskLevel === 'critical', verdict.integration, grantable)
    o.setPhase?.('acting')
    if (!ans.ok) return ans.feedback ? `${DENIED} — ${ans.feedback}` : DENIED
    if (ans.scope === 'session' && grantable) {
      let grants = sessionGrants.get(o.sessionId)
      if (!grants) {
        grants = new Set()
        sessionGrants.set(o.sessionId, grants)
      }
      grants.add(key)
    }
    return null
  }
  if (mode === 'full') {
    if (o.toolName === 'exit_plan_mode') return PLAN_EXIT_DENIED
    return null
  }
  if (mode === 'guarded') {
    if (o.toolName === 'exit_plan_mode') return PLAN_EXIT_DENIED
    if (ALWAYS_ASK_TOOLS.has(o.toolName) || verdict.integration?.destructive) return ask()
    if (o.toolName === 'run_command' && verdict.risky) return ask()
    return null
  }
  if (o.disallowedTools?.includes(o.toolName)) return RULE_DENIED
  if (o.toolName === 'exit_plan_mode' && mode !== 'plan') return PLAN_EXIT_DENIED
  if (o.toolName === 'enter_plan_mode' || o.toolName === 'exit_plan_mode') return null
  if (mode === 'plan') {
    if (cap.readOnly && !cap.destructive && !cap.needsApproval) return null
    if (cap.mcp && !cap.destructive) return ask()
    return PLAN_DENIED
  }
  const existingGrant = grantKey(o.toolName, o.args, o.cwd)
  if (existingGrant && sessionGrants.get(o.sessionId)?.has(existingGrant) && canGrant(verdict, cap)) return null
  if (o.allowedTools?.includes(o.toolName) || (o.toolName === 'edit_file' && o.allowedTools?.includes('write_file'))) return null
  if (mode === 'edit' && cap.edit && cap.scope === 'workspace' && !verdict.critical) return null
  if (cap.readOnly && !cap.destructive && !cap.needsApproval) return null
  if (cap.riskLevel === 'critical') return ask()
  if (cap.riskLevel === 'high' && o.autoApproveHighRisk !== true) return ask()
  if (cap.scope === 'session' && cap.riskLevel === 'low' && !cap.destructive && !cap.needsApproval) return null
  if (cap.needsApproval || cap.destructive || cap.scope !== 'none') return ask()
  return null
}
