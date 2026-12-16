import { detectAppTargets, PLATFORMS, BUNDLE_ID, PACKAGE_NAME, type Tier } from '@shared/appTargets'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'fs'
import type { Dirent } from 'fs'
import { dirname, join } from 'path'
import { send } from '../bus'
import { exec, resolvePath, underDir } from '../util/index'
import { Tool, fail, ok, schema } from './types'

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'out', 'build', '.dart_tool', 'Pods', '.expo'])
const CONFIG_KEYS = new Set(['name', 'platforms', 'bundleId', 'packageName', 'signing'])
const SIGNING_VALUES = new Set(['missing', 'ready'])

function walk(cwd: string, rel = '', depth = 0, out: string[] = [], state = { truncated: false }): { files: string[]; truncated: boolean } {
  if (depth > 4 || out.length > 3000) {
    state.truncated = true
    return { files: out, truncated: state.truncated }
  }
  let entries: Dirent[] = []
  try {
    entries = readdirSync(rel ? join(cwd, rel) : cwd, { withFileTypes: true })
  } catch {
    return { files: out, truncated: state.truncated }
  }
  for (const e of entries) {
    if (out.length >= 3000) { state.truncated = true; return { files: out, truncated: state.truncated } }
    const childRel = rel ? `${rel}/${e.name}` : e.name
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) walk(cwd, childRel, depth + 1, out, state)
    } else {
      out.push(childRel)
    }
  }
  return { files: out, truncated: state.truncated }
}

export const APP_STATE_REL = join('.agent', 'app.json')

function appStatePath(cwd: string): string {
  return join(cwd, APP_STATE_REL)
}

interface AppConfig {
  name?: string
  platforms?: string[]
  bundleId?: string
  packageName?: string
  signing?: Record<string, string>
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function validateAppConfig(obj: Record<string, unknown>): string | null {
  const unknown = Object.keys(obj).filter((k) => !CONFIG_KEYS.has(k))
  if (unknown.length) return `مفاتيح غير معروفة في إعداد التطبيق: ${unknown.join('، ')}. المسموح: ${[...CONFIG_KEYS].join('، ')}.`
  if (!Object.keys(obj).length) return 'إعداد التطبيق فارغ — حدّد اسماً أو منصة أو معرّفاً واحداً على الأقل.'
  if (obj.name !== undefined && (typeof obj.name !== 'string' || !obj.name.trim() || obj.name.trim().length > 80))
    return 'name يجب أن يكون نصاً غير فارغ لا يتجاوز 80 حرفاً.'
  if (obj.platforms !== undefined) {
    if (!Array.isArray(obj.platforms) || obj.platforms.length < 1 || obj.platforms.length > PLATFORMS.length)
      return `platforms يجب أن تكون قائمة من 1 إلى ${PLATFORMS.length} منصات.`
    if (obj.platforms.some((p) => typeof p !== 'string' || !(PLATFORMS as readonly string[]).includes(p)))
      return `platforms يجب أن تكون من: ${PLATFORMS.join(' | ')}.`
  }
  if (obj.bundleId !== undefined && (typeof obj.bundleId !== 'string' || obj.bundleId.length > 155 || !BUNDLE_ID.test(obj.bundleId)))
    return 'bundleId يجب أن يكون معرّف حزمة بنمط النطاق المقلوب مثل com.example.app.'
  if (obj.packageName !== undefined && (typeof obj.packageName !== 'string' || obj.packageName.length > 255 || !PACKAGE_NAME.test(obj.packageName)))
    return 'packageName يجب أن يكون معرّف حزمة أندرويد صغيراً مثل com.example.app (حروف صغيرة وأرقام وشرطات سفلية فقط).'
  if (obj.signing !== undefined) {
    if (!isPlainObject(obj.signing)) return 'signing يجب أن يكون كائناً بمفاتيح المنصات وقيم missing أو ready.'
    const entries = Object.entries(obj.signing)
    if (!entries.length) return 'signing فارغ — حدّد حالة توقيع منصة واحدة على الأقل أو احذف الحقل.'
    for (const [k, v] of entries) {
      if (!(PLATFORMS as readonly string[]).includes(k)) return `مفتاح توقيع غير معروف: ${k}. المسموح: ${PLATFORMS.join('، ')}.`
      if (typeof v !== 'string' || !SIGNING_VALUES.has(v))
        return `قيمة توقيع ${k} يجب أن تكون missing أو ready فقط — ready تُسجَّل فقط مع بيانات اعتماد توقيع حقيقية موثّقة، لا كادعاء.`
    }
  }
  return null
}

export function writeAppConfigFile(cwd: string, content: string): { ok: boolean; message: string } {
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch (e) {
    return { ok: false, message: `JSON غير صالح: ${(e as Error).message}` }
  }
  if (!isPlainObject(parsed)) return { ok: false, message: 'إعداد التطبيق يجب أن يكون كائناً JSON.' }
  const target = appStatePath(cwd)
  if (!Object.keys(parsed).length) {
    rmSync(target, { force: true })
    send('fs:changed', Date.now())
    return { ok: true, message: `حُذف ملف إعداد التطبيق ${target} (تفريغ كامل مقصود)` }
  }
  const invalid = validateAppConfig(parsed)
  if (invalid) return { ok: false, message: invalid }
  const normalized = normalizeAppConfig(parsed)
  const tmp = `${target}.tmp-${process.pid}`
  try {
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(tmp, `${JSON.stringify(normalized, null, 2)}\n`, 'utf8')
    renameSync(tmp, target)
  } catch (e) {
    try { rmSync(tmp, { force: true }) } catch {}
    return { ok: false, message: `تعذّر حفظ إعداد التطبيق في ${target}: ${(e as Error).message}` }
  }
  send('fs:changed', Date.now())
  return { ok: true, message: `حُفظ إعداد التطبيق في ${target}` }
}

function normalizeAppConfig(obj: Record<string, unknown>): AppConfig {
  const out: AppConfig = {}
  if (typeof obj.name === 'string') out.name = obj.name.trim()
  if (Array.isArray(obj.platforms)) out.platforms = [...new Set(obj.platforms.map((p) => String(p).trim()))]
  if (typeof obj.bundleId === 'string') out.bundleId = obj.bundleId.trim()
  if (typeof obj.packageName === 'string') out.packageName = obj.packageName.trim()
  if (isPlainObject(obj.signing)) {
    out.signing = {}
    for (const [k, v] of Object.entries(obj.signing)) out.signing[k] = String(v).trim()
  }
  return out
}

function readAppConfig(cwd: string): { config: AppConfig | null; problem: string | null } {
  const target = appStatePath(cwd)
  if (!existsSync(target)) return { config: null, problem: null }
  try {
    if (statSync(target).size > 1_000_000) return { config: null, problem: `ملف .agent/app.json ضخم جداً (${statSync(target).size} بايت) — الحد 1000000 بايت` }
  } catch {
    return { config: null, problem: 'تعذّر قراءة ملف .agent/app.json' }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(target, 'utf8'))
  } catch (e) {
    return { config: null, problem: `ملف .agent/app.json تالف (JSON غير صالح: ${(e as Error).message})` }
  }
  if (!isPlainObject(parsed)) return { config: null, problem: 'ملف .agent/app.json ليس كائناً JSON.' }
  const invalid = validateAppConfig(parsed)
  if (invalid) return { config: null, problem: `ملف .agent/app.json غير صالح: ${invalid}` }
  return { config: normalizeAppConfig(parsed), problem: null }
}


export const appTools: Tool[] = [
  {
    name: 'app_targets',
    parallel: true,
    description:
      'Detect the app platform stacks actually present in the project with file evidence per platform, and probe the local toolchains that matter for the detected stacks (Flutter, Node, Java for Android, Cargo for Tauri; Xcode only on macOS). Evidence tiers per platform: detected = real project files for that target (e.g. ios/Podfile, android/app/build.gradle, src-tauri/tauri.conf.json, a web index.html); partial = stack signals (pubspec.yaml, an ios/android folder, an electron dependency, a vite dependency) without generated target files; configured-only = listed in .agent/app.json platforms without matching files; not set up = no files and no config entry. Detection never proves a successful build or store readiness — a ready target still needs a real per-target build, signing credentials, and store accounts. Read-only.',
    schema: schema({ path: { type: 'string', description: 'Optional subfolder inside the project to scan (default project root); paths outside the project are rejected' } }),
    async run(i, ctx) {
      const cwd = ctx.cwd()
      const rel = String(i.path ?? '').trim()
      const base = rel ? resolvePath(cwd, rel) : cwd
      if (!underDir(cwd, base)) return fail(`المسار ${base} خارج المشروع — app_targets يمسح ملفات المشروع فقط. حدّد مجلداً داخله مثل apps/mobile.`)
      if (!existsSync(base)) return fail(`المجلد غير موجود: ${base}`)
      if (!statSync(base).isDirectory()) return fail(`المسار ليس مجلداً: ${base} — حدّد مجلداً يُمسح لا ملفاً.`)
      const { files, truncated } = walk(base)
      const has = (re: RegExp) => files.some((f) => re.test(f))
      const first = (re: RegExp) => files.find((f) => re.test(f))
      let pkg: { dependencies?: unknown; devDependencies?: unknown; main?: unknown } = {}
      let pkgBad = false
      try {
        const parsedPkg: unknown = JSON.parse(readFileSync(join(base, 'package.json'), 'utf8'))
        if (isPlainObject(parsedPkg)) pkg = parsedPkg as typeof pkg
        else pkgBad = true
      } catch {
        pkgBad = existsSync(join(base, 'package.json'))
      }
      const { pkgDeps, pubspecPath, flutter, capacitorDep, capacitorCfg, reactNative, expo, electronDep, tauriConf, stackLabel, tiers } = detectAppTargets(files, pkg)
      const { config: cfg, problem: cfgProblem } = readAppConfig(cwd)
      const configured = new Set(cfg?.platforms ?? [])
      const lines: string[] = []
      const row = (platform: string, key: string, tier: Tier, strongEvidence: string | undefined, partialWhy: string) => {
        const suffix = configured.has(key) && tier !== 'detected' ? ' (مُعدّ أيضاً في .agent/app.json)' : ''
        if (tier === 'detected') lines.push(`✅ ${platform}: مكتشف — ${stackLabel && key !== 'windows' ? `${stackLabel}، ` : ''}دليل الملفات: ${strongEvidence}${suffix}`)
        else if (tier === 'partial') lines.push(`⚠️ ${platform}: جزئي — ${partialWhy}؛ لم تُولَّد ملفات هذا الهدف بعد فلا يُدَّعى اكتشافه${suffix}`)
        else if (configured.has(key)) lines.push(`⚠️ ${platform}: مُعدّ في .agent/app.json فقط دون ملفات دالة في المشروع — إعداد مسجل لا دليل عليه بعد، لا تدّعِ جاهزيته`)
        else lines.push(`⬜ ${platform}: غير مُعدّ في المشروع`)
      }
      row('iOS', 'ios', tiers.ios.tier, tiers.ios.evidence, flutter ? 'pubspec.yaml موجود دون مجلد ios مولّد (Podfile/Xcode project)' : capacitorDep || capacitorCfg ? 'Capacitor موجود دون مجلد ios مولّد — أضفه بـ cap add ios على macOS' : reactNative || expo ? 'React Native/Expo موجود دون مجلد ios مولّد' : 'مجلد ios موجود دون دليل مشروع iOS مكتمل')
      row('Android', 'android', tiers.android.tier, tiers.android.evidence, flutter ? 'pubspec.yaml موجود دون مجلد android مولّد (build.gradle)' : capacitorDep || capacitorCfg ? 'Capacitor موجود دون مجلد android مولّد — أضفه بـ cap add android' : reactNative || expo ? 'React Native/Expo موجود دون مجلد android مولّد' : 'مجلد android موجود دون build.gradle')
      row('Windows', 'windows', tiers.windows.tier, tiers.windows.evidence, electronDep ? 'تبعية electron مثبتة دون نقطة دخول إلكترون واضحة' : has(/(^|\/)src-tauri\//) ? 'مجلد src-tauri موجود دون tauri.conf.json' : 'مجلد windows موجود دون ملفات بناء سطح مكتب')
      row('Web', 'web', tiers.web.tier, tiers.web.evidence, pkgDeps.has('vite') ? 'تبعية vite دون index.html في جذر المسح' : capacitorDep ? 'Capacitor دون index.html في جذر المسح' : 'index.html موجود في مجلد فرعي لا في جذر المسح')
      if (flutter) lines.push(`Flutter: pubspec.yaml في ${pubspecPath}`)
      if (capacitorDep || capacitorCfg) lines.push(`Capacitor: ${capacitorCfg ? first(/(^|\/)capacitor\.config\.[a-z]+$/) : '@capacitor/core في package.json'}`)
      if (reactNative || expo) lines.push(`React Native: ${expo ? 'Expo' : 'react-native'} في package.json${has(/(^|\/)app\.json$/) && expo ? ' مع app.json' : ''}`)
      if (pkgBad) lines.push('⚠️ package.json موجود لكنه غير صالح (JSON تالف أو ليس كائناً) — لم تُقرأ تبعياته فالكشف الناقص عن Electron/RN/Capacitor غير موثوق')
      if (cfgProblem) lines.push(`${cfgProblem} — أصلحه بـ app_config write قبل الاعتماد على منصاته المُعدّة.`)
      else if (cfg?.platforms?.length) lines.push(`منصات مُعدّة في .agent/app.json: ${cfg.platforms.join(', ')}`)
      const probe = async (label: string, cmd: string, args: string[]) => {
        const r = await exec(cmd, args, { cwd, timeout: 15000 })
        const firstLine = (r.stdout || r.stderr).split('\n')[0]?.trim() ?? ''
        lines.push(r.code === 0 ? `${label}: ${firstLine}` : `${label}: غير متاح في PATH على هذا الجهاز`)
      }
      const jsStack = capacitorDep || reactNative || expo || electronDep || pkgDeps.has('vite')
      if (flutter) await probe('Flutter SDK', 'flutter', ['--version'])
      if (jsStack || pkgDeps.size) await probe('Node', 'node', ['--version'])
      if (tiers.android.tier !== 'none') await probe('Java', 'java', ['-version'])
      if (tiers.windows.tier !== 'none' && (tauriConf || has(/(^|\/)src-tauri\//))) await probe('Cargo', 'cargo', ['--version'])
      if (tiers.ios.tier !== 'none' || configured.has('ios')) {
        if (process.platform === 'darwin') await probe('Xcode', 'xcodebuild', ['-version'])
        else lines.push('Xcode: غير متاح على هذا الجهاز (ليس macOS) — بناء iOS يتطلب macOS/Xcode، ولا يُستبدل ببناء ويب أو أندرويد')
      }
      lines.push(`ملفات ممسوحة: ${files.length}${truncated ? ' — ⚠️ اقتُطع المسح عند حدود العمق/العدد، فقد تغيب ملفات دالة أعمق من ذلك' : ''}`)
      lines.push('ملاحظة الأدلة: «مكتشف» تعني ملفات مشروع قائمة على القرص لهذا الهدف، لا بناءً ناجحاً ولا جاهزية متجر — الجاهزية تتطلب بناءاً حقيقياً لكل هدف وتوقيعاً بحسابات مطوّر حقيقية وأصول مراجعة، وتُبلَّغ لكل هدف على حدة.')
      return ok(lines.join('\n'))
    }
  },
  {
    name: 'app_config',
    description:
      'Read or write the shared app configuration at .agent/app.json (name, platforms[], bundleId, packageName, per-platform signing) that the Stage Workbench App matrix reflects. Write validates strictly before saving: unknown keys rejected, platforms only ios|android|windows|web (deduplicated), bundleId/packageName must match their reverse-domain formats, and signing values only missing|ready per platform — record ready only with real signing credentials verified on disk or in CI secrets, never as an aspiration; a corrupt existing file reads back as an explicit error, never silently empty. Saving normalizes the JSON (trimmed strings, deduplicated platforms) and returns a summary.',
    schema: schema(
      {
        action: { type: 'string', enum: ['read', 'write'], description: 'read returns the app config JSON; write saves content' },
        content: { type: 'string', maxLength: 100000, description: 'Full app config JSON text (required for write)' }
      },
      ['action']
    ),
    async run(i, ctx) {
      const action = String(i.action ?? '')
      const target = appStatePath(ctx.cwd())
      if (action === 'read') {
        if (!existsSync(target)) return ok(`لا يوجد إعداد تطبيق بعد في ${target}. أنشئه بـ app_config action=write بعد تأكيد منصات المستخدم.`)
        const { config, problem } = readAppConfig(ctx.cwd())
        if (problem || !config) return fail(`${problem ?? 'ملف .agent/app.json غير صالح'} — أصلحه بكتابة جديدة كاملة عبر app_config write.`)
        return ok(`${JSON.stringify(config, null, 2)}\n`)
      }
      if (action !== 'write') return fail('action يجب أن يكون read أو write.')
      const content = String(i.content ?? '')
      if (!content.trim()) return fail('حدّد content: نص JSON الكامل لإعداد التطبيق.')
      let parsed: unknown
      try {
        parsed = JSON.parse(content)
      } catch (e) {
        return fail(`JSON غير صالح: ${(e as Error).message}`)
      }
      if (!isPlainObject(parsed)) return fail('إعداد التطبيق يجب أن يكون كائناً JSON.')
      const invalid = validateAppConfig(parsed)
      if (invalid) return fail(invalid)
      const normalized = normalizeAppConfig(parsed)
      const wr = writeAppConfigFile(ctx.cwd(), content)
      if (!wr.ok) return fail(wr.message)
      send('ui:focus', 'workbench:app')
      const summary: string[] = [`حُفظ إعداد التطبيق في ${target}`]
      if (normalized.name) summary.push(`الاسم: ${normalized.name}`)
      if (normalized.platforms?.length) summary.push(`المنصات: ${normalized.platforms.join(', ')}`)
      if (normalized.bundleId) summary.push(`bundleId: ${normalized.bundleId}`)
      if (normalized.packageName) summary.push(`packageName: ${normalized.packageName}`)
      if (normalized.signing && Object.keys(normalized.signing).length)
        summary.push(`التوقيع: ${Object.entries(normalized.signing).map(([k, v]) => `${k}=${v}`).join('، ')}`)
      summary.push('تذكير: signing=ready ادعاء يُسجَّل فقط مع بيانات اعتماد حقيقية؛ و«مُعدّ» في المصفوفة لا يعني مكتشفاً في الملفات ولا جاهزاً للمتجر.')
      return ok(summary.join('\n'))
    }
  }
]
