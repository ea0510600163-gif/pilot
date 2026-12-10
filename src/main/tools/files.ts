import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync, appendFileSync } from 'fs'
import { readFile as readFileAsync, stat as statAsync } from 'fs/promises'
import { dirname, extname, join, relative } from 'path'
import { send } from '../bus'
import { SKIP_DIRS, invalidateRepoMap, walkAsync } from '../workspace/projects'
import { clip, resolvePath } from '../util/index'
import { isSensitivePath } from '../util/sensitive'
import { makeDiff } from '@shared/diff'
import { IMAGE_EXT, imageDimensions } from './imageMeta'
import { log } from '../logger'
import { Tool, fail, ok, schema } from './types'

const changed = () => {
  invalidateRepoMap()
  send('fs:changed', Date.now())
}
const MAX_READ_BYTES = 16_000_000
const MAX_EDIT_BYTES = 24 * 1024 * 1024
const DIFF_READ_LIMIT = 200_000

const IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp'
}

function readForDiff(p: string): string | undefined {
  try {
    const st = statSync(p)
    if (!st.isFile() || st.size > DIFF_READ_LIMIT) return undefined
    return readFileSync(p, 'utf8')
  } catch (e) {
    log.warn(`تعذّرت قراءة الملف للفروقات: ${p}`, String(e))
    return undefined
  }
}

function isBinary(buf: Buffer): boolean {
  const n = Math.min(buf.length, 4000)
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true
  return false
}

function writeTextAtomic(p: string, data: string): void {
  const tmp = `${p}.${process.pid}-${Date.now()}.tmp`
  writeFileSync(tmp, data)
  try {
    renameSync(tmp, p)
  } catch {
    rmSync(tmp, { force: true })
    writeFileSync(p, data)
  }
  try { rememberRead('', p, statSync(p)) } catch {}
}

function globFragment(glob: string): string {
  let re = ''
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i++
        if (glob[i + 1] === '/') { i++; re += '(?:.*/)?' } else re += '.*'
      } else re += '[^/]*'
    } else if (c === '?') re += '[^/]'
    else if (c === '[') {
      const j = glob.indexOf(']', i + 1)
      if (j > i + 1) {
        re += '[' + glob.slice(i + 1, j).replace(/\\/g, '\\\\') + ']'
        i = j
      } else re += '\\['
    } else if (c === '{') {
      const j = glob.indexOf('}', i)
      if (j > 0) { re += '(?:' + glob.slice(i + 1, j).split(',').map((s) => globFragment(s)).join('|') + ')'; i = j } else re += '\\{'
    } else re += /[.+^$()|[\]\\]/.test(c) ? '\\' + c : c
  }
  return re
}

function globToRegex(glob: string): RegExp {
  return new RegExp('^' + globFragment(glob) + '$', 'i')
}

function decodeUtf8Strict(buf: Buffer): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf)
  } catch {
    return null
  }
}

function decodeWithEncoding(buf: Buffer, encoding?: string): string | null {
  if (encoding === 'utf-16le') return new TextDecoder('utf-16le').decode(buf)
  if (encoding === 'windows-1256') return new TextDecoder('windows-1256').decode(buf)
  return decodeUtf8Strict(buf)
}

const readState = new Map<string, { mtimeMs: number; size: number }>()

function rememberRead(sessionId: string, p: string, st: { mtimeMs: number; size: number }): void {
  if (readState.size > 1000) readState.clear()
  readState.set(`${sessionId}|${p.toLowerCase()}`, { mtimeMs: st.mtimeMs, size: st.size })
}

function staleSinceRead(sessionId: string, p: string): boolean {
  const hit = readState.get(`${sessionId}|${p.toLowerCase()}`)
  if (!hit) return false
  try {
    const st = statSync(p)
    return st.mtimeMs !== hit.mtimeMs || st.size !== hit.size
  } catch {
    return true
  }
}

const STALE_GUIDANCE = 'تغيّر الملف منذ قرأتَه آخر مرة (بيد المستخدم أو أداة أخرى) — أعد قراءته بـ read_file ثم أعد المحاولة على النسخة الحالية كي لا تُفقد تعديلات خارجية.'

const rel = (base: string, p: string) => relative(base, p).replace(/\\/g, '/')

function stripLineGutter(s: string): string {
  const lines = s.split(/\r?\n/)
  const hasGutter = lines.some((l) => /^\s*\d+│\s?/.test(l))
  if (hasGutter) {
    return lines.map((l) => l.replace(/^\s*\d+│\s?/, '')).join('\n')
  }
  return s
}

function findTrimmedEndMatch(src: string, needle: string, eol: string): string | null {
  const srcLines = src.split(/\r?\n/)
  const nLines = needle.split(/\r?\n/).map((l) => l.trimEnd())
  if (!nLines.length || nLines.length > srcLines.length) return null
  const matches: string[] = []
  for (let i = 0; i <= srcLines.length - nLines.length; i++) {
    let ok = true
    for (let j = 0; j < nLines.length; j++) {
      if (srcLines[i + j].trimEnd() !== nLines[j]) {
        ok = false
        break
      }
    }
    if (ok) {
      matches.push(srcLines.slice(i, i + nLines.length).join(eol))
      if (matches.length > 1) return null
    }
  }
  if (matches.length === 1) return matches[0]

  const nTrimmed = needle.split(/\r?\n/).map((l) => l.trim())
  if (!nTrimmed.some(Boolean)) return null
  const indentMatches: string[] = []
  for (let i = 0; i <= srcLines.length - nTrimmed.length; i++) {
    let ok = true
    for (let j = 0; j < nTrimmed.length; j++) {
      if (srcLines[i + j].trim() !== nTrimmed[j]) {
        ok = false
        break
      }
    }
    if (ok) {
      indentMatches.push(srcLines.slice(i, i + nTrimmed.length).join(eol))
      if (indentMatches.length > 1) return null
    }
  }
  return indentMatches.length === 1 ? indentMatches[0] : null
}

function applyOneEdit(src: string, rawOld: string, rawNew: string, replaceAll: boolean, eol: string): { ok: true; next: string; count: number } | { ok: false; error: string } {
  const norm = (s: string) => s.replace(/\r?\n/g, eol)
  let oldS = norm(String(rawOld))
  let newS = norm(String(rawNew))
  if (!oldS) return { ok: false, error: 'old_str فارغ.' }

  let count = src.split(oldS).length - 1
  if (count === 0) {
    const strippedOld = norm(stripLineGutter(String(rawOld)))
    if (strippedOld !== oldS && src.includes(strippedOld)) {
      oldS = strippedOld
      newS = norm(stripLineGutter(String(rawNew)))
      count = src.split(oldS).length - 1
    }
  }
  if (count === 0) {
    const fuzzy = findTrimmedEndMatch(src, stripLineGutter(oldS), eol)
    if (fuzzy) {
      oldS = fuzzy
      newS = norm(stripLineGutter(String(rawNew)))
      count = 1
    }
  }

  if (count === 0) {
    const srcLines = src.split(/\r?\n/)
    const first = stripLineGutter(String(rawOld)).split(/\r?\n/).find((l) => l.trim())?.trim() ?? ''
    const at = first ? srcLines.findIndex((l) => l.includes(first)) : -1
    if (at >= 0) {
      const sLine = Math.max(0, at - 4)
      const eLine = Math.min(srcLines.length, at + 15)
      const snippet = srcLines.slice(sLine, eLine).map((l, k) => `${String(sLine + k + 1).padStart(5)}│ ${l}`).join('\n')
      return { ok: false, error: `old_str غير موجود حرفياً. أقرب تطابق للسطر الأول عند السطر ${at + 1}؛ إليك الأسطر المحيطة الفعلية (${sLine + 1}-${eLine}) لتنسخ منها old_str بدقة:\n${snippet}` }
    }
    return { ok: false, error: 'old_str غير موجود حرفياً ولم يوجد حتى السطر الأول؛ اقرأ الجزء المطلوب عبر read_file.' }
  }
  if (count > 1 && !replaceAll) {
    const locs: number[] = []
    let from = 0
    while (locs.length < 5) {
      const at = src.indexOf(oldS, from)
      if (at < 0) break
      locs.push(src.slice(0, at).split(/\r?\n/).length)
      from = at + Math.max(1, oldS.length)
    }
    return { ok: false, error: `old_str يتكرر ${count} مرات عند الأسطر ${locs.join(', ')}${count > 5 ? '…' : ''}. أضف سطوراً محيطة ليصبح فريداً أو استخدم replace_all=true.` }
  }
  const next = replaceAll ? src.split(oldS).join(newS) : src.replace(oldS, () => newS)
  return { ok: true, next, count: replaceAll ? count : 1 }
}

export const fileTools: Tool[] = [
  {
    name: 'read_file',
    parallel: true,
    description: 'Read a text or image file from disk (1-based line numbers with optional start_line/end_line, batch reading via paths array where each entry is a path string or {path,start_line,end_line} with its own range, and an encoding option for UTF-16LE / windows-1256 files).',
    schema: schema(
      {
        path: { type: 'string', description: 'File path (relative to active project/workspace or absolute)' },
        paths: {
          type: 'array',
          items: { type: ['string', 'object'], properties: { path: { type: 'string' }, start_line: { type: 'number' }, end_line: { type: 'number' } }, required: ['path'], additionalProperties: false },
          description: 'Optional list of paths (strings, or {path,start_line,end_line} objects with per-file ranges) to read in a single call'
        },
        start_line: { type: 'number', description: 'First line to read (1-based, default 1)' },
        end_line: { type: 'number', description: 'Last line inclusive (default start_line + 3999)' },
        encoding: { type: 'string', enum: ['utf-8', 'utf-16le', 'windows-1256'], description: 'Text encoding for non-UTF-8 files (default utf-8 strict)' }
      },
      []
    ),
    async run(i, ctx) {
      const entries: Array<{ raw: string; start?: unknown; end?: unknown }> = (Array.isArray(i.paths) && i.paths.length ? i.paths : i.path != null && String(i.path).trim() ? [i.path] : []).map((x: unknown) =>
        typeof x === 'string' || x == null ? { raw: String(x ?? '') } : { raw: String((x as { path?: unknown }).path ?? ''), start: (x as { start_line?: unknown }).start_line, end: (x as { end_line?: unknown }).end_line }
      )
      const list = entries.map((e) => e.raw)
      if (!list.length) return fail('حدّد مسار الملف في path أو قائمة مسارات في paths.')

      if (list.length > 1) {
        const sections: string[] = []
        for (const entry of entries.slice(0, 12)) {
          const raw = entry.raw
          const p = resolvePath(ctx.cwd(), raw)
          if (!existsSync(p)) {
            sections.push(`═══ ${p} (غير موجود) ═══`)
            continue
          }
          const st = statSync(p)
          if (st.isDirectory()) {
            sections.push(`═══ ${p} (مجلد) ═══`)
            continue
          }
          if (st.size > MAX_READ_BYTES) {
            sections.push(`═══ ${p} (ملف كبير — ${(st.size / 1e6).toFixed(1)}MB) ═══`)
            continue
          }
          const buf = readFileSync(p)
          if (!i.encoding && isBinary(buf)) {
            sections.push(`═══ ${p} (ملف ثنائي — ${st.size}B) ═══`)
            continue
          }
          const text = decodeWithEncoding(buf, i.encoding ? String(i.encoding) : undefined)
          if (text === null) {
            sections.push(`═══ ${p} (ترميز غير UTF-8 — مرّر encoding="utf-16le" أو "windows-1256" إن كان ملف ويندوز، أو اقرأه عبر run_command) ═══`)
            continue
          }
          rememberRead(ctx.sessionId, p, st)
          const lines = text.split(/\r?\n/)
          const s0 = Math.max(1, Number(entry.start ?? i.start_line) || 1)
          const e0 = Math.min(lines.length, Number(entry.end ?? i.end_line) || s0 + 999)
          if (s0 > lines.length) {
            sections.push(`═══ ${p} (الأسطر ${s0}-${e0} خارج النطاق — الملف ${lines.length} سطراً) ═══`)
            continue
          }
          const body = lines.slice(s0 - 1, e0).map((l, k) => `${String(s0 + k).padStart(5)}│ ${l}`).join('\n')
          const tail = e0 < lines.length ? `\n[... الأسطر ${e0 + 1}-${lines.length} لم تُعرض — تابع بـ start_line=${e0 + 1} ...]` : ''
          sections.push(`═══ ${p} — الأسطر ${s0}-${e0} من ${lines.length} ═══\n${clip(body, 25000, 0.7)}${tail}`)
        }
        if (list.length > 12) sections.push(`[... عُرضت أول 12 مساراً فقط من ${list.length} — أعد النداء ببقية المسارات: ${list.slice(12).join(', ')} ...]`)
        return ok(sections.join('\n\n'))
      }

      const raw = list[0].trim()
      if (!raw) return fail('مسار فارغ.')
      const p = resolvePath(ctx.cwd(), raw)
      if (!existsSync(p)) return fail(`الملف غير موجود: ${p}`)
      const st = statSync(p)
      if (st.isDirectory()) return fail('هذا مجلد؛ استخدم list_dir.')
      if (st.size > MAX_READ_BYTES) return fail(`الملف كبير (${(st.size / 1e6).toFixed(1)}MB). استخدم grep للبحث داخله.`)
      const buf = readFileSync(p)
      const ext = extname(p).toLowerCase()
      if (IMAGE_EXT.has(ext) && st.size <= 4 * 1024 * 1024) {
        const dim = imageDimensions(buf)
        const mime = IMAGE_MIME[ext] || 'image/png'
        return ok(
          `صورة: ${p} (${st.size} بايت${dim ? `، ${dim.w}×${dim.h} ${dim.type}` : ''})`,
          ctx.vision ? [{ mediaType: mime, data: buf.toString('base64') }] : undefined
        )
      }
      if (IMAGE_EXT.has(ext)) return fail(`صورة كبيرة للعرض المباشر (${(st.size / 1e6).toFixed(1)}MB > 4MB): ${p}. قلّص حجمها أو استخدم browser_snapshot/visual_check إن كانت معروضة في المتصفح.`)
      if (!i.encoding && isBinary(buf)) return fail('ملف ثنائي، لا يمكن عرضه كنص.')
      const text = decodeWithEncoding(buf, i.encoding ? String(i.encoding) : undefined)
      if (text === null) return fail(`الملف ليس UTF-8 صالحاً (ربما UTF-16 أو ترميز آخر): ${p} — مرّر encoding="utf-16le"/"windows-1256" أو اقرأه عبر run_command بـ Get-Content.`)
      rememberRead(ctx.sessionId, p, st)
      const lines = text.split(/\r?\n/)
      const s = Math.max(1, Number(entries[0]?.start ?? i.start_line) || 1)
      if (s > lines.length) return fail(`start_line=${s} خارج نطاق الملف (${lines.length} سطراً): ${p}`)
      const e = Math.min(lines.length, Number(entries[0]?.end ?? i.end_line) || s + 3999)
      const body = lines.slice(s - 1, e).map((l, k) => `${String(s + k).padStart(5)}│ ${l}`).join('\n')
      const tail = e < lines.length ? `\n[... الأسطر ${e + 1}-${lines.length} لم تُعرض — تابع بـ start_line=${e + 1} ...]` : ''
      return ok(`${p}  (${lines.length} سطراً، معروض ${s}-${e})\n${clip(body, 100000, 0.7)}${tail}`)
    }
  },
  {
    name: 'write_file',
    phase: 'acting',
    description: 'Create or overwrite a file (parent directories created automatically). Set append=true to append to an existing file.',
    schema: schema(
      {
        path: { type: 'string', description: 'Target file path' },
        content: { type: 'string', description: 'File content to write (or append when append=true)' },
        append: { type: 'boolean', description: 'Append content instead of overwriting' }
      },
      ['path', 'content']
    ),
    async run(i, ctx) {
      const p = resolvePath(ctx.cwd(), String(i.path))
      const content = String(i.content ?? '')
      const existed = existsSync(p)
      if (existed && !i.append && staleSinceRead(ctx.sessionId, p)) return fail(`write_file: ${STALE_GUIDANCE} (${p})`)
      mkdirSync(dirname(p), { recursive: true })
      const before = existed ? readForDiff(p) : ''
      if (i.append) { appendFileSync(p, content); try { rememberRead(ctx.sessionId, p, statSync(p)) } catch {} }
      else writeTextAtomic(p, content)
      changed()
      const lines = content.split('\n').length
      const kind = i.append ? (existed ? 'append' : 'create') : existed ? 'modify' : 'create'
      const diff = before !== undefined ? makeDiff(p, kind, before, i.append ? before + content : content) : null
      return ok(`${i.append ? 'أُلحق' : existed ? 'استُبدل' : 'أُنشئ'}: ${p} (${lines} سطراً، ${Buffer.byteLength(content)} بايت)`, undefined, diff ?? undefined)
    }
  },
  {
    name: 'edit_file',
    phase: 'acting',
    description: 'Replace an exact text block (old_str) with new_str in an existing file, or apply multiple replacements in one call via edits:[{old_str,new_str}]. Set replace_all=true to replace all occurrences.',
    schema: schema(
      {
        path: { type: 'string', description: 'File path' },
        old_str: { type: 'string', description: 'Existing text block to replace (without line-number gutter)' },
        new_str: { type: 'string', description: 'Replacement text block' },
        replace_all: { type: 'boolean', description: 'Replace all occurrences instead of requiring a unique match' },
        edits: {
          type: 'array',
          description: 'Optional list of sequential {old_str, new_str, replace_all} edits to apply in one call',
          items: {
            type: 'object',
            properties: {
              old_str: { type: 'string' },
              new_str: { type: 'string' },
              replace_all: { type: 'boolean' }
            },
            required: ['old_str', 'new_str'],
            additionalProperties: false
          }
        }
      },
      ['path']
    ),
    async run(i, ctx) {
      const p = resolvePath(ctx.cwd(), String(i.path))
      if (!existsSync(p)) return fail(`الملف غير موجود: ${p}`)
      const st = statSync(p)
      if (!st.isFile()) return fail(`ليس ملفاً: ${p}`)
      if (st.size > MAX_EDIT_BYTES)
        return fail(`الملف كبير جداً للتعديل (${(st.size / 1048576).toFixed(1)}MB > ${MAX_EDIT_BYTES / 1048576}MB). استخدم أوامر PowerShell دقيقة على مقاطع منه أو قسّمه أولاً.`)
      if (staleSinceRead(ctx.sessionId, p)) return fail(`edit_file: ${STALE_GUIDANCE} (${p})`)
      const rawBuf = readFileSync(p)
      if (isBinary(rawBuf)) return fail(`الملف ثنائي أو غير نصي — edit_file يحرّر ملفات UTF-8 نصية فقط: ${p}`)
      const decoded = decodeUtf8Strict(rawBuf)
      if (decoded === null) return fail(`الملف ليس UTF-8 صالحاً (ربما UTF-16 أو ترميز آخر) — حوّله إلى UTF-8 قبل edit_file: ${p}`)
      let src = decoded
      const before = src
      const eol = src.includes('\r\n') ? '\r\n' : '\n'

      const editList: Array<{ old_str: string; new_str: string; replace_all?: boolean }> = Array.isArray(i.edits) && i.edits.length
        ? i.edits
        : i.old_str !== undefined && i.new_str !== undefined
          ? [{ old_str: String(i.old_str), new_str: String(i.new_str), replace_all: !!i.replace_all }]
          : []

      if (!editList.length) return fail('حدّد old_str و new_str أو مصفوفة edits.')

      let totalCount = 0
      for (const ed of editList) {
        const res = applyOneEdit(src, ed.old_str, ed.new_str, !!(ed.replace_all ?? i.replace_all), eol)
        if (!res.ok) return fail(res.error)
        src = res.next
        totalCount += res.count
      }

      writeTextAtomic(p, src)
      try { rememberRead(ctx.sessionId, p, statSync(p)) } catch {}
      changed()
      const diff = makeDiff(p, 'modify', before, src)
      return ok(`عُدّل: ${p} (${totalCount} موضع)`, undefined, diff ?? undefined)
    }
  },
  {
    name: 'apply_patch',
    phase: 'acting',
    description: 'Apply a multi-file patch atomically: every file is staged and verified with the same exact/fuzzy edit matching as edit_file, and nothing is written unless all files succeed. Each entry is one of: {path, edits:[{old_str,new_str,replace_all?}]} to modify an existing file, {path, content} to create or overwrite a file, or {path, delete:true} to delete a file.',
    schema: schema(
      {
        files: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string' },
              content: { type: 'string' },
              delete: { type: 'boolean' },
              edits: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: { old_str: { type: 'string' }, new_str: { type: 'string' }, replace_all: { type: 'boolean' } },
                  required: ['old_str', 'new_str'],
                  additionalProperties: false
                }
              }
            },
            required: ['path'],
            additionalProperties: false
          },
          description: 'Files to patch (1-20), applied all-or-nothing'
        }
      },
      ['files']
    ),
    async run(i, ctx) {
      const files = Array.isArray(i.files) ? (i.files as Array<Record<string, unknown>>) : []
      if (!files.length || files.length > 20) return fail('apply_patch يحتاج ما بين 1 و20 ملفاً في files.')
      interface Staged { p: string; before: string | undefined; next: string | null; label: string }
      const staged: Staged[] = []
      const seen = new Set<string>()
      for (const entry of files) {
        const rawPath = String(entry.path ?? '').trim()
        if (!rawPath) return fail('apply_patch: إدخال بلا path.')
        const p = resolvePath(ctx.cwd(), rawPath)
        const key = p.toLowerCase()
        if (seen.has(key)) return fail(`apply_patch: المسار مكرر في الرقعة: ${p}`)
        seen.add(key)
        const isDelete = entry.delete === true
        const hasContent = typeof entry.content === 'string'
        const edits = Array.isArray(entry.edits) ? (entry.edits as Array<{ old_str: string; new_str: string; replace_all?: boolean }>) : []
        if (isDelete && (hasContent || edits.length)) return fail(`apply_patch: ${p} يجمع delete مع محتوى/تعديلات — اختر واحداً.`)
        if (!isDelete && !hasContent && !edits.length) return fail(`apply_patch: ${p} يحتاج edits أو content أو delete:true.`)
        if (isDelete) {
          if (!existsSync(p)) return fail(`apply_patch: الملف المراد حذفه غير موجود: ${p} — لم يُكتب شيء.`)
          staged.push({ p, before: readForDiff(p), next: null, label: 'حُذف' })
          continue
        }
        if (hasContent) {
          const before = existsSync(p) ? readForDiff(p) : undefined
          staged.push({ p, before, next: String(entry.content), label: before === undefined && !existsSync(p) ? 'أُنشئ' : 'عُدّل' })
          continue
        }
        if (!existsSync(p)) return fail(`apply_patch: الملف المراد تعديله غير موجود: ${p} — لم يُكتب شيء.`)
        if (staleSinceRead(ctx.sessionId, p)) return fail(`apply_patch: ${STALE_GUIDANCE} (${p}) — لم يُكتب شيء.`)
        const rawBuf = readFileSync(p)
        if (isBinary(rawBuf)) return fail(`apply_patch: ${p} ثنائي أو غير نصي — لم يُكتب شيء.`)
        const decoded = decodeUtf8Strict(rawBuf)
        if (decoded === null) return fail(`apply_patch: ${p} ليس UTF-8 صالحاً — لم يُكتب شيء.`)
        const eol = decoded.includes('\r\n') ? '\r\n' : '\n'
        let src = decoded
        for (const ed of edits) {
          const res = applyOneEdit(src, String(ed.old_str ?? ''), String(ed.new_str ?? ''), !!ed.replace_all, eol)
          if (!res.ok) return fail(`apply_patch: فشل التعديل في ${p}: ${res.error} — لم يُكتب شيء.`)
          src = res.next
        }
        staged.push({ p, before: readForDiff(p), next: src, label: 'عُدّل' })
      }
      for (const s of staged) {
        if (s.next === null) rmSync(s.p, { recursive: true, force: true })
        else {
          mkdirSync(dirname(s.p), { recursive: true })
          writeTextAtomic(s.p, s.next)
          try { rememberRead(ctx.sessionId, s.p, statSync(s.p)) } catch {}
        }
      }
      changed()
      const diff = staged[0] ? makeDiff(staged[0].p, staged[0].next === null ? 'delete' : staged[0].before === undefined ? 'create' : 'modify', staged[0].before ?? '', staged[0].next ?? '') : null
      const lines = staged.map((s) => `${s.label}: ${s.p}`).join('\n')
      return ok(`طُبّقت الرقعة على ${staged.length} ملفاً (ذرياً — الكل أو لا شيء):\n${lines}`, undefined, diff ?? undefined)
    }
  },
  {
    name: 'delete_path',
    description: 'Delete a file or directory recursively (absolute path, or relative to the active project/workspace).',
    schema: schema({ path: { type: 'string', description: 'Path to delete' } }, ['path']),
    async run(i, ctx) {
      const p = resolvePath(ctx.cwd(), String(i.path))
      if (!existsSync(p)) return ok('غير موجود أصلاً.')
      const before = readForDiff(p)
      rmSync(p, { recursive: true, force: true })
      changed()
      const diff = before !== undefined ? makeDiff(p, 'delete', before, '') : null
      return ok(`حُذف: ${p}`, undefined, diff ?? undefined)
    }
  },
  {
    name: 'move_path',
    description: 'Move or rename a file or directory (creates parent directories as needed).',
    schema: schema({ from: { type: 'string', description: 'Source path' }, to: { type: 'string', description: 'Destination path' } }, ['from', 'to']),
    async run(i, ctx) {
      const a = resolvePath(ctx.cwd(), String(i.from))
      const b = resolvePath(ctx.cwd(), String(i.to))
      if (!existsSync(a)) return fail('المصدر غير موجود.')
      mkdirSync(dirname(b), { recursive: true })
      let crossDevice = false
      try {
        renameSync(a, b)
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e
        crossDevice = true
        cpSync(a, b, { recursive: true })
        rmSync(a, { recursive: true, force: true })
      }
      changed()
      return ok(crossDevice ? `نُقل إلى ${b} (عبر نسخ ثم حذف)` : `نُقل إلى ${b}`)
    }
  },
  {
    name: 'make_dir',
    description: 'Create a directory recursively.',
    schema: schema({ path: { type: 'string', description: 'Directory path' } }, ['path']),
    async run(i, ctx) {
      const p = resolvePath(ctx.cwd(), String(i.path))
      mkdirSync(p, { recursive: true })
      changed()
      return ok('تم.')
    }
  },
  {
    name: 'list_dir',
    parallel: true,
    description: 'List directory contents as a tree (depth 1–4, default 2).',
    schema: schema({ path: { type: 'string', description: 'Directory path (default ".")' }, depth: { type: 'number', description: 'Tree depth 1–4 (default 2)' } }),
    async run(i, ctx) {
      const root = resolvePath(ctx.cwd(), String(i.path ?? '.'))
      if (!existsSync(root)) return fail(`غير موجود: ${root}`)
      const maxDepth = Math.min(Math.max(Number(i.depth) || 2, 1), 4)
      const out: string[] = [root]
      let n = 0
      const rec = (dir: string, depth: number, prefix: string) => {
        let ents: import('fs').Dirent[]
        try { ents = readdirSync(dir, { withFileTypes: true }) } catch { return }
        ents.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
        for (const e of ents) {
          if (++n > 400) return
          if (e.isDirectory()) {
            if (SKIP_DIRS.has(e.name) && e.name !== '.agent') { out.push(`${prefix}${e.name}/  (مخفي)`); continue }
            out.push(`${prefix}${e.name}/`)
            if (depth < maxDepth) rec(join(dir, e.name), depth + 1, prefix + '  ')
          } else {
            let size = ''
            try { size = ` (${statSync(join(dir, e.name)).size}B)` } catch {}
            out.push(`${prefix}${e.name}${size}`)
          }
        }
      }
      rec(root, 1, '  ')
      return ok(clip(out.join('\n'), 16000))
    }
  },
  {
    name: 'glob',
    parallel: true,
    description: 'Find files matching a glob pattern (skips node_modules, .git, dist).',
    schema: schema({ pattern: { type: 'string', description: 'Glob pattern (e.g. "src/**/*.tsx")' }, path: { type: 'string', description: 'Base directory (default ".")' } }, ['pattern']),
    async run(i, ctx) {
      const base = resolvePath(ctx.cwd(), String(i.path ?? '.'))
      if (!existsSync(base)) return fail(`غير موجود: ${base}`)
      const re = globToRegex(String(i.pattern).replace(/\\/g, '/'))
      const hits: string[] = []
      let walked = 0
      for await (const f of walkAsync(base, 20000, ctx.signal)) {
        walked++
        const r = rel(base, f)
        if (re.test(r) || (!String(i.pattern).includes('/') && re.test(r.split('/').pop()!))) hits.push(r)
        if (hits.length >= 300) break
      }
      const capped = hits.length >= 300 || walked >= 20000
      const note = capped ? `\n[... توقّف الفحص بعد ${walked} ملفاً (${hits.length} نتيجة) — قد توجد نتائج أخرى؛ ضيّق النمط أو استخدم مساراً أخص ...]` : ''
      return ok((hits.length ? hits.join('\n') : 'لا نتائج.') + note)
    }
  },
  {
    name: 'grep',
    parallel: true,
    description: 'Search file contents. Default mode is regex; literal mode treats the pattern as plain text; files mode returns only matching file paths. Returns matching file:line: text with optional surrounding context lines.',
    schema: schema(
      {
        pattern: { type: 'string', description: 'Search pattern (regex, or plain text when mode="literal")' },
        path: { type: 'string', description: 'Directory or file to search (default ".")' },
        include: { type: 'string', description: 'Optional glob filter for file paths' },
        mode: { type: 'string', enum: ['regex', 'literal', 'files'], description: 'regex (default), literal plain-text, or files (matching paths only)' },
        multiline: { type: 'boolean', description: 'Allow the pattern to span multiple lines (regex mode)' },
        ignore_case: { type: 'boolean', description: 'Case-insensitive match' },
        context: { type: 'number', description: 'Optional number of context lines before/after each match (0–5)' },
        max_results: { type: 'number', description: 'Maximum matches to return (default 100, max 400)' }
      },
      ['pattern']
    ),
    async run(i, ctx) {
      const base = resolvePath(ctx.cwd(), String(i.path ?? '.'))
      if (!existsSync(base)) return fail(`غير موجود: ${base}`)
      const mode = i.mode === 'literal' ? 'literal' : i.mode === 'files' ? 'files' : 'regex'
      const patternText = mode === 'literal' ? String(i.pattern).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : String(i.pattern)
      let re: RegExp
      try { re = new RegExp(patternText, (i.ignore_case ? 'i' : '') + (i.multiline && mode === 'regex' ? 's' : '')) } catch (e) { return fail(`تعبير نمطي غير صالح: ${(e as Error).message}`) }
      const displayLine = (text: string, matchText?: string): string => {
        const t = text.trim()
        if (t.length <= 220) return t
        const idx = matchText ? t.indexOf(matchText) : -1
        if (idx < 0) return t.slice(0, 220)
        const start = Math.max(0, Math.min(idx - 90, t.length - 220))
        return `${start > 0 ? '…' : ''}${t.slice(start, start + 220)}${start + 220 < t.length ? '…' : ''}`
      }
      const include = String(i.include ?? '')
      const inc = include ? globToRegex(include) : null
      const max = Math.min(Number(i.max_results) || 100, 400)
      const ctxLines = Math.min(Math.max(Number(i.context) || 0, 0), 5)
      const hits: string[] = []
      const isSingleFile = statSync(base).isFile()
      let skippedSensitive = 0
      let skippedSize = 0
      let scanned = 0
      const iter = isSingleFile ? (async function* () { yield base })() : walkAsync(base, 20000, ctx.signal)
      for await (const f of iter) {
        if (ctx.signal.aborted) break
        if (!isSingleFile && isSensitivePath(f)) {
          skippedSensitive++
          continue
        }
        if (inc) {
          const r = rel(base, f) || f.replace(/\\/g, '/').split('/').pop()!
          if (!inc.test(r) && !(!include.includes('/') && inc.test(r.split('/').pop()!))) continue
        }
        let buf: Buffer
        try {
          const st = await statAsync(f)
          if (st.size > 2_000_000) {
            skippedSize++
            continue
          }
          buf = await readFileAsync(f)
        } catch { continue }
        scanned++
        if (isBinary(buf)) continue
        const text = buf.toString('utf8')
        const lines = text.split(/\r?\n/)
        const fileLabel = rel(base, f) || f
        if (mode === 'files') {
          const hit = lines.some((l) => re.test(l))
          if (hit) {
            hits.push(fileLabel)
            if (hits.length >= max) return ok(hits.join('\n') + `\n[... توقف عند ${max} ملفاً بعد فحص ${scanned} ملفاً]`)
          }
          continue
        }
        if (i.multiline && mode === 'regex') {
          const gre = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g')
          for (const m of text.matchAll(gre)) {
            const lineNo = text.slice(0, m.index).split('\n').length
            hits.push(`${fileLabel}:${lineNo}: ${displayLine(lines[lineNo - 1] ?? '', m[0].split('\n')[0])}`)
            if (hits.length >= max) return ok(hits.join('\n') + `\n[... توقف عند ${max} نتيجة بعد فحص ${scanned} ملفاً]`)
          }
          continue
        }
        for (let k = 0; k < lines.length; k++) {
          const m = lines[k].match(re)
          if (!m) continue
          if (ctxLines > 0) {
            const s = Math.max(0, k - ctxLines)
            const e = Math.min(lines.length - 1, k + ctxLines)
            const block: string[] = []
            for (let c = s; c <= e; c++) {
              block.push(`${fileLabel}:${c + 1}${c === k ? ':' : '-'} ${c === k ? displayLine(lines[c], m[0]) : lines[c].trim().slice(0, 220)}`)
            }
            hits.push(block.join('\n'))
          } else {
            hits.push(`${fileLabel}:${k + 1}: ${displayLine(lines[k], m[0])}`)
          }
          if (hits.length >= max) return ok(hits.join('\n') + `\n[... توقف عند ${max} نتيجة بعد فحص ${scanned} ملفاً]`)
        }
      }
      const notes: string[] = [`فُحص ${scanned} ملفاً`]
      if (skippedSize) notes.push(`تُخطّي ${skippedSize} ملفاً أكبر من 2MB`)
      if (scanned + skippedSize >= 20000) notes.push('بلغ فحص الحد الأقصى (20000 ملف) — قد توجد نتائج أخرى')
      if (skippedSensitive) notes.push(`تُخطّي ${skippedSensitive} ملفاً حساساً (أسرار/مفاتيح) — مرّر مساره مباشرة إن احتجت قراءته بموافقتك`)
      return ok((hits.length ? hits.join('\n') : 'لا نتائج.') + `\n[${notes.join('؛ ')}]`)
    }
  }
]
