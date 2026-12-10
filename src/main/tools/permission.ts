import { existsSync } from 'fs'
import { join } from 'path'
import electronPkg from 'electron'
import type { ApprovalRequest, IntegrationApproval, PermissionMode } from '@shared/types'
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

const EDIT_TOOLS = new Set(['write_file', 'edit_file', 'apply_patch'])

const READ_TOOLS = new Set(['read_file', 'list_dir', 'glob', 'grep', 'git_status', 'git_diff', 'todo_read', 'todo_write', 'session_context', 'verify_file', 'system_info', 'web_search', 'web_fetch', 'web_open', 'ask_user', 'spawn_agent', 'preview_open', 'preview_reload', 'progress'])

const BROWSER_READ_TOOLS = new Set(['browser_snapshot', 'browser_screenshot', 'browser_console', 'browser_audit', 'browser_nav'])

const COMPUTER_READ_ACTIONS = new Set([
  'screenshot',
  'inspect_ui',
  'ui_map',
  'zoom',
  'wait',
  'wait_for',
  'cursor_position',
  'list_apps',
  'get_app_state',
  'request_access'
])

const READONLY_COMMAND = /^(git\s+(status|log|diff|show|remote(\s+-v)?|tag|rev-parse|ls-files)|git\s+branch(\s+--list)?|ls(\s|$)|dir(\s|$)|Get-ChildItem\b|Get-Location\b|pwd\b|cat\s|Get-Content\b|type\s|head\s|tail\s|wc\s|rg\s|grep\s|findstr\s|Test-Path\b|Resolve-Path\b|whoami\b|hostname\b|Get-Process\b|tasklist\b|Get-Date\b|Get-Command\b|where(\.exe)?\s|node\s+--version|npm\s+(--version|-v\b|list\b|ls\b)|npx\s+--version|python3?\s+--version|dotnet\s+--version|cargo\s+--version|rustc\s+--version|java\s+-version|go\s+version|tsc\s+--version|echo\s)/i

function isReadonlyCommand(command: string): boolean {
  const c = command.trim()
  if (!c || /[\n\r;|>&<`$()]/.test(c)) return false
  if (/\b(set-content|out-file|tee-object|new-item|remove-item|move-item|copy-item|start-process|invoke-expression|iex)\b/i.test(c)) return false
  return READONLY_COMMAND.test(c)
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
  grep: ['path'],
  list_dir: ['path'],
  make_dir: ['path'],
  glob: ['path', 'pattern'],
  browser_upload: ['paths'],
  preview_open: ['path', 'url'],
  git_status: ['path'],
  git_diff: ['path'],
  apply_patch: ['path']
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
  { re: /\bgit\s+restore\b/i, reason: 'استعادة ملفات Git فوق النسخة الحالية', critical: false }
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

function sensitiveHit(args: Record<string, unknown>, tool: string): string | null {
  for (const p of pathStrings(args, PATH_KEYS[tool] ?? [])) if (isSensitivePath(p)) return p
  return null
}

function resolved(args: Record<string, unknown>, key: string, cwd?: string): string {
  const raw = String(args[key] ?? '').trim()
  if (!raw) return ''
  return cwd ? resolvePath(cwd, raw) : raw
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
  if (toolName === 'create_workflow' || toolName === 'amend_workflow')
    return { risky: true, reason: `تشغيل سكربت سير عمل («${String(a.name ?? '')}») قد يُنفّذ أوامر ويُشغّل وكلاء فرعيين بأدوات كاملة`, destructive: false, critical: false }
  if (toolName === 'run_command') return commandRisk(String(a.command ?? ''))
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
  const secret = sensitiveHit(a, toolName)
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
    } catch {}
  }
  return SAFE
}

function capabilityOf(toolName: string, args: unknown, verdict: RiskVerdict): Capability {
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
  const computerRead = toolName === 'computer' && (COMPUTER_READ_ACTIONS.has(String(a.action ?? '')) || (String(a.action ?? '') === 'batch' && (Array.isArray(a.steps) ? (a.steps as Record<string, unknown>[]) : []).every((s) => COMPUTER_READ_ACTIONS.has(String((s ?? {}).action ?? '')))))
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
    return `workflow: ${String(a.name ?? '')}${a.path ? ` (${String(a.path)})` : ''}`
  if (toolName === 'run_command') return clip(String(a.command ?? ''), 600, 0.7)
  if (toolName === 'browser_eval') return clip(String(a.js ?? ''), 300, 0.7)
  if (toolName === 'computer') return `action: ${String(a.action ?? '')}`
  if (toolName === 'publish_site') return `المجلد «${String(a.dir ?? '')}» ← المستودع «${String(a.repo ?? '')}»`
  if (toolName === 'system_info') return String(a.section ?? '')
  if (toolName === 'skill_delete') return String(a.id ?? '')
  if (toolName === 'memory' && String(a.action ?? '') === 'forget') return String(a.query ?? '')
  const paths = pathStrings(a, PATH_KEYS[toolName] ?? [])
  if (paths.length) return clip(paths.map((p) => (cwd ? resolvePath(cwd, p) : p)).join(' ، '), 500, 0.7)
  return ''
}

const pending = new Map<string, (v: boolean) => void>()

export function answerApproval(requestId: string, ok: boolean): void {
  pending.get(requestId)?.(ok === true)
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
  integration?: IntegrationApproval
): Promise<boolean> {
  if (!windowAlive()) return Promise.resolve(false)
  return new Promise<boolean>((resolve) => {
    const requestId = uid('apv_')
    const done = (v: boolean) => {
      pending.delete(requestId)
      signal?.removeEventListener('abort', onAbort)
      resolve(v)
    }
    const onAbort = () => done(false)
    if (signal?.aborted) return done(false)
    pending.set(requestId, done)
    if (signal) signal.addEventListener('abort', onAbort, { once: true })
    const req: ApprovalRequest = {
      requestId,
      sessionId,
      tool: toolName,
      target: describeTarget(toolName, args, cwd),
      reason,
      danger,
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
  const cap = capabilityOf(o.toolName, o.args, verdict)
  const ask = async (): Promise<string | null> => {
    o.setPhase?.('waiting')
    const approved = await requestApproval(o.sessionId, o.toolName, o.args, verdict.reason || 'يتطلب هذا الإجراء موافقتك', o.cwd, o.signal, verdict.destructive || verdict.critical || cap.riskLevel === 'high' || cap.riskLevel === 'critical', verdict.integration)
    o.setPhase?.('acting')
    return approved ? null : DENIED
  }
  if (mode === 'full') {
    if (o.toolName === 'exit_plan_mode') return PLAN_EXIT_DENIED
    return null
  }
  if (mode === 'guarded') {
    if (o.toolName === 'exit_plan_mode') return PLAN_EXIT_DENIED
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
  if (o.allowedTools?.includes(o.toolName) || (o.toolName === 'edit_file' && o.allowedTools?.includes('write_file'))) return null
  if (mode === 'edit' && cap.edit && cap.scope === 'workspace' && !verdict.critical) return null
  if (cap.readOnly && !cap.destructive && !cap.needsApproval) return null
  if (cap.riskLevel === 'critical') return ask()
  if (cap.riskLevel === 'high' && o.autoApproveHighRisk !== true) return ask()
  if (cap.scope === 'session' && cap.riskLevel === 'low' && !cap.destructive && !cap.needsApproval) return null
  if (cap.needsApproval || cap.destructive || cap.scope !== 'none') return ask()
  return null
}
