import { spawn } from 'child_process'
import { createHash } from 'crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'fs'
import * as nodeModule from 'node:module'
import { join, resolve, sep } from 'path'
import electronPkg from 'electron'
import { send } from '../bus'
import { log } from '../logger'
import { errMsg, resolvePath, uid, underDir } from '../util/index'
import { getSession } from '../agent/session'
import { db } from '../store/db'
import { listProviders } from '../store/providers'
import { isRisky } from './permission'
import { getTool } from './registry'
import { BUILTIN_AGENTS, SubagentRun, createSubagentRun } from './subagent'
import { Tool, ToolContext, fail, ok, schema } from './types'

const SECURITY_NOTICE = `IMPORTANT: Assist with authorized security testing, defensive security, CTF challenges, and educational contexts. Refuse requests for destructive techniques, DoS attacks, mass targeting, supply chain compromise, or detection evasion for malicious purposes. Dual-use security tools (C2 frameworks, credential testing, exploit development) require clear authorization context: pentesting engagements, CTF competitions, security research, or defensive use cases.`

const HARNESS = `# Harness
 - Text you output outside of tool use is displayed to the user as Github-flavored markdown in a terminal.
 - Tools run behind a user-selected permission mode; a denied call means the user declined it — adjust, don't retry verbatim.
 - \`<system-reminder>\` style notices and mid-conversation system turns are injected by the harness, not the user. Hooks may intercept tool calls; treat hook output as user feedback.
 - Prefer the dedicated file/search tools over shell commands when one fits. Independent tool calls can run in parallel in one response.
 - Reference code as \`file_path:line_number\` — it's clickable.`

function workflowActorSystem(name: string, persona?: string): string {
  return [
    `You are a subagent inside a dynamic workflow run${name ? `, named "${name}"` : ''}. A script created you and hands you work one ask at a time; the script — not a person — consumes what you return. There is no user in this conversation to talk to.`,
    persona?.trim() ? `\n${persona.trim()}` : '',
    '',
    SECURITY_NOTICE,
    '',
    HARNESS,
    '',
    `# Working inside a workflow
- You have the regular working tools — reading, searching, editing, running commands. There is no tool that asks a person anything.
- Each ask states what to do. When the ask carries a result schema (structured fields are named), finish by replying with JSON only (no markdown fences, no commentary) conforming to it; otherwise your final message is the result.
- Report outcomes faithfully. If part of the task is impossible, out of scope, or contradicted by what you found, say so in the result instead of filling a field with a plausible guess. Never fake a passing result to satisfy an instruction.
- When you are blocked by something outside your reach — a gate that cannot pass, instructions that contradict each other, a fact only the run's owner knows — begin your reply with "ESCALATE: " followed by the question and any evidence. Questions written in prose without that prefix reach nobody.
- Do not write report or summary files on your own initiative; findings go in the result. When the ask names an output path, write exactly there and return that path in the result — the script publishes it to the user.
- Ground every claim in something you read or ran in this session, or in the material the ask gave you, and say which. Cite code as \`path:line\`. A check counts as passed only if you executed it here; if you could not run it, report it as not run. Run the check an ask names rather than a faster substitute, and say exactly which command you ran.`
  ].join('\n')
}

const stripTypesFn = (nodeModule as unknown as { stripTypeScriptTypes?: (code: string) => string }).stripTypeScriptTypes

export function compileWorkflowScript(source: string): string {
  if (typeof stripTypesFn !== 'function') throw new Error('stripTypeScriptTypes unavailable in this runtime (Node >= 22.13 required)')
  return stripTypesFn(`async function __workflow__() {\n${transformWorkflowSource(source)}\n}`)
}

function skipQuoted(src: string, i: number): number {
  const q = src[i]
  i++
  while (i < src.length) {
    const c = src[i]
    if (c === '\\') { i += 2; continue }
    if (q === '`' && c === '$' && src[i + 1] === '{') {
      let depth = 1
      i += 2
      while (i < src.length && depth > 0) {
        if (src[i] === '{') depth++
        else if (src[i] === '}') depth--
        else if (src[i] === "'" || src[i] === '"' || src[i] === '`') { i = skipQuoted(src, i); continue }
        i++
      }
      continue
    }
    if (c === q) return i + 1
    if (q !== '`' && c === '\n') return i
    i++
  }
  return i
}

function skipComment(src: string, i: number): number {
  if (src[i + 1] === '/') {
    const e = src.indexOf('\n', i)
    return e < 0 ? src.length : e
  }
  const e = src.indexOf('*/', i + 2)
  return e < 0 ? src.length : e + 2
}

function skipWsAndComments(src: string, i: number): number {
  for (;;) {
    while (i < src.length && /\s/.test(src[i])) i++
    if (src[i] === '/' && (src[i + 1] === '/' || src[i + 1] === '*')) { i = skipComment(src, i); continue }
    return i
  }
}

function prevSignificant(src: string, i: number): { ch: string; word: string; start: number } {
  let j = i - 1
  while (j >= 0 && /\s/.test(src[j])) j--
  if (j < 0) return { ch: '', word: '', start: -1 }
  const ch = src[j]
  if (/[A-Za-z0-9_$]/.test(ch)) {
    let k = j
    while (k >= 0 && /[A-Za-z0-9_$]/.test(src[k])) k--
    return { ch, word: src.slice(k + 1, j + 1), start: k + 1 }
  }
  return { ch, word: '', start: j }
}

const REGEX_AFTER_WORDS = new Set(['return', 'typeof', 'case', 'in', 'of', 'new', 'delete', 'void', 'instanceof', 'yield', 'await', 'else', 'do', 'throw'])

function regexAllowedBefore(src: string, i: number): boolean {
  const p = prevSignificant(src, i)
  if (!p.ch) return true
  if (p.word) return REGEX_AFTER_WORDS.has(p.word)
  if ((p.ch === '+' || p.ch === '-') && src[p.start - 1] === p.ch) return false
  return '(,=:[!&|?;{+-*%<>^~'.includes(p.ch)
}

function skipRegexLiteral(src: string, i: number): number {
  let inClass = false
  i++
  while (i < src.length) {
    const c = src[i]
    if (c === '\\') { i += 2; continue }
    if (c === '\n') return i
    if (c === '[') inClass = true
    else if (c === ']') inClass = false
    else if (c === '/' && !inClass) {
      i++
      while (i < src.length && /[A-Za-z_$]/.test(src[i])) i++
      return i
    }
    i++
  }
  return i
}

function scanTemplate(src: string, i: number): { end: number; exprs: Array<{ start: number; end: number }> } {
  const exprs: Array<{ start: number; end: number }> = []
  i++
  while (i < src.length) {
    const c = src[i]
    if (c === '\\') { i += 2; continue }
    if (c === '`') return { end: i + 1, exprs }
    if (c === '$' && src[i + 1] === '{') {
      const start = i + 2
      let depth = 1
      let j = start
      while (j < src.length && depth > 0) {
        const ch = src[j]
        if (ch === "'" || ch === '"' || ch === '`') { j = skipQuoted(src, j); continue }
        if (ch === '/' && (src[j + 1] === '/' || src[j + 1] === '*')) { j = skipComment(src, j); continue }
        if (ch === '/' && regexAllowedBefore(src, j)) { j = skipRegexLiteral(src, j); continue }
        if (ch === '{') depth++
        else if (ch === '}') { depth--; if (depth === 0) break }
        j++
      }
      exprs.push({ start, end: j })
      i = j + 1
      continue
    }
    i++
  }
  return { end: i, exprs }
}

interface CodeTokenVisitor {
  ident?: (word: string, start: number, end: number) => void
  bracketString?: (content: string, start: number) => void
}

function scanCodeTokens(src: string, lo: number, hi: number, visit: CodeTokenVisitor): void {
  let i = lo
  while (i < hi) {
    const c = src[i]
    if (c === "'" || c === '"') { i = skipQuoted(src, i); continue }
    if (c === '`') {
      const t = scanTemplate(src, i)
      for (const e of t.exprs) scanCodeTokens(src, e.start, Math.min(e.end, hi), visit)
      i = t.end
      continue
    }
    if (c === '/' && (src[i + 1] === '/' || src[i + 1] === '*')) { i = skipComment(src, i); continue }
    if (c === '/' && regexAllowedBefore(src, i)) { i = skipRegexLiteral(src, i); continue }
    if (c === '[' && visit.bracketString) {
      const k = skipWsAndComments(src, i + 1)
      if (src[k] === "'" || src[k] === '"') {
        const e = skipQuoted(src, k)
        visit.bracketString(src.slice(k + 1, Math.max(k + 1, e - 1)), i)
        i = e
        continue
      }
    }
    if (/[A-Za-z_$]/.test(c)) {
      let j = i + 1
      while (j < hi && /[A-Za-z0-9_$]/.test(src[j])) j++
      visit.ident?.(src.slice(i, j), i, j)
      i = j
      continue
    }
    i++
  }
}

function scanBalancedAngle(src: string, i: number): { end: number; text: string } | null {
  if (src[i] !== '<') return null
  let depth = 0
  const start = i
  while (i < src.length) {
    const c = src[i]
    if (c === "'" || c === '"' || c === '`') { i = skipQuoted(src, i); continue }
    if (c === '/' && (src[i + 1] === '/' || src[i + 1] === '*')) { i = skipComment(src, i); continue }
    if (c === '/' && regexAllowedBefore(src, i)) { i = skipRegexLiteral(src, i); continue }
    if (c === '<') depth++
    else if (c === '>') {
      depth--
      if (depth === 0) return { end: i + 1, text: src.slice(start + 1, i) }
    }
    i++
  }
  return null
}

function scanBalancedParen(src: string, i: number): number {
  let depth = 0
  while (i < src.length) {
    const c = src[i]
    if (c === "'" || c === '"' || c === '`') { i = skipQuoted(src, i); continue }
    if (c === '/' && (src[i + 1] === '/' || src[i + 1] === '*')) { i = skipComment(src, i); continue }
    if (c === '/' && regexAllowedBefore(src, i)) { i = skipRegexLiteral(src, i); continue }
    if (c === '(') depth++
    else if (c === ')') {
      depth--
      if (depth === 0) return i + 1
    }
    i++
  }
  return -1
}

export function transformWorkflowSource(source: string): string {
  let out = ''
  let i = 0
  const isIdent = (c: string | undefined): boolean => !!c && /[A-Za-z0-9_$]/.test(c)
  while (i < source.length) {
    const c = source[i]
    if (c === '`') {
      const t = scanTemplate(source, i)
      if (!t.exprs.length) out += source.slice(i, t.end)
      else {
        let cur = i
        for (const e of t.exprs) {
          out += source.slice(cur, e.start)
          out += transformWorkflowSource(source.slice(e.start, e.end))
          out += '}'
          cur = e.end + 1
        }
        out += source.slice(cur, t.end)
      }
      i = t.end
      continue
    }
    if (c === "'" || c === '"') {
      const e = skipQuoted(source, i)
      out += source.slice(i, e)
      i = e
      continue
    }
    if (c === '/' && (source[i + 1] === '/' || source[i + 1] === '*')) {
      const e = skipComment(source, i)
      out += source.slice(i, e)
      i = e
      continue
    }
    if (c === '/' && regexAllowedBefore(source, i)) {
      const e = skipRegexLiteral(source, i)
      out += source.slice(i, e)
      i = e
      continue
    }
    if (c === '.' && source.startsWith('ask', i + 1) && !isIdent(source[i + 4])) {
      let j = skipWsAndComments(source, i + 4)
      if (source[j] === '<') {
        const scanned = scanBalancedAngle(source, j)
        if (scanned) {
          let k = skipWsAndComments(source, scanned.end)
          if (source[k] === '(') {
            out += `.__askTyped(${JSON.stringify(scanned.text.trim())}, `
            i = k + 1
            continue
          }
        }
      }
      out += '.ask'
      i += 4
      continue
    }
    if (!isIdent(source[i - 1]) && source[i - 1] !== '.' && source.startsWith('hole', i) && !isIdent(source[i + 4])) {
      let j = skipWsAndComments(source, i + 4)
      let typeText = ''
      let paren = -1
      if (source[j] === '<') {
        const scanned = scanBalancedAngle(source, j)
        if (scanned) {
          typeText = scanned.text.trim()
          let k = skipWsAndComments(source, scanned.end)
          if (source[k] === '(') paren = k
        }
      } else if (source[j] === '(') paren = j
      if (paren >= 0) {
        out += `hole__site(${JSON.stringify(typeText)}, `
        i = paren + 1
        continue
      }
      out += 'hole'
      i += 4
      continue
    }
    if (!isIdent(source[i - 1]) && source[i - 1] !== '.' && source.startsWith('channel', i) && !isIdent(source[i + 7])) {
      let j = skipWsAndComments(source, i + 7)
      if (source[j] === '<') {
        const scanned = scanBalancedAngle(source, j)
        if (scanned) {
          let k = skipWsAndComments(source, scanned.end)
          if (source[k] === '(') {
            out += 'channel('
            i = k + 1
            continue
          }
        }
      }
      out += 'channel'
      i += 7
      continue
    }
    out += c
    i++
  }
  return out
}

export interface TypeField {
  name: string
  optional: boolean
  type: string
  doc: string
}

export interface IfaceDef {
  fields: TypeField[]
}

function parseObjectTypeBody(body: string): TypeField[] {
  const fields: TypeField[] = []
  let i = 0
  let doc = ''
  while (i < body.length) {
    const c = body[i]
    if (c === '/' && body[i + 1] === '*') {
      const e = body.indexOf('*/', i + 2)
      const end = e < 0 ? body.length : e
      doc = body.slice(i + 2, end).replace(/^\s*\*?\s*/gm, '').trim()
      i = e < 0 ? body.length : e + 2
      continue
    }
    if (c === '/' && body[i + 1] === '/') {
      const e = body.indexOf('\n', i)
      i = e < 0 ? body.length : e
      continue
    }
    if (/\s|,|;/.test(c)) { i++; continue }
    const m = /^([A-Za-z_$][\w$]*|'[^']+'|"[^"]+")(\??)\s*:/.exec(body.slice(i))
    if (!m) { i++; continue }
    const name = m[1].replace(/^['"]|['"]$/g, '')
    let j = i + m[0].length
    let depth = 0
    const typeStart = j
    while (j < body.length) {
      const ch = body[j]
      if (ch === "'" || ch === '"' || ch === '`') { j = skipQuoted(body, j); continue }
      if (ch === '<' || ch === '{' || ch === '[' || ch === '(') depth++
      else if (ch === '>' || ch === '}' || ch === ']' || ch === ')') { if (depth === 0) break; depth-- }
      else if ((ch === ';' || ch === '\n') && depth === 0) break
      j++
    }
    fields.push({ name, optional: m[2] === '?', type: body.slice(typeStart, j).trim(), doc })
    doc = ''
    i = j
  }
  return fields
}

export function parseInterfaces(source: string): Map<string, IfaceDef> {
  const map = new Map<string, IfaceDef>()
  const re = /\binterface\s+([A-Za-z_$][\w$]*)\s*(?:extends\s+[^{]+)?\{/g
  let m: RegExpExecArray | null
  while ((m = re.exec(source))) {
    const braceIdx = m.index + m[0].length - 1
    let depth = 0
    let i = braceIdx
    while (i < source.length) {
      const c = source[i]
      if (c === "'" || c === '"' || c === '`') { i = skipQuoted(source, i); continue }
      if (c === '/' && (source[i + 1] === '/' || source[i + 1] === '*')) { i = skipComment(source, i); continue }
      if (c === '{') depth++
      else if (c === '}') {
        depth--
        if (depth === 0) break
      }
      i++
    }
    map.set(m[1], { fields: parseObjectTypeBody(source.slice(braceIdx + 1, i)) })
    re.lastIndex = i + 1
  }
  return map
}

export function parseTypeAliases(source: string): Map<string, string> {
  const map = new Map<string, string>()
  const re = /\btype\s+([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*=\s*/g
  let m: RegExpExecArray | null
  while ((m = re.exec(source))) {
    let depth = 0
    let j = re.lastIndex
    while (j < source.length) {
      const c = source[j]
      if (c === "'" || c === '"' || c === '`') { j = skipQuoted(source, j); continue }
      if (c === '<' || c === '{' || c === '[' || c === '(') depth++
      else if (c === '>' || c === '}' || c === ']' || c === ')') { if (depth > 0) depth-- }
      else if (c === ';' && depth === 0) break
      j++
    }
    map.set(m[1], source.slice(re.lastIndex, j).trim())
  }
  return map
}

function splitTopLevel(s: string, sep: string): string[] {
  const parts: string[] = []
  let depth = 0
  let cur = ''
  let i = 0
  while (i < s.length) {
    const c = s[i]
    if (c === "'" || c === '"' || c === '`') {
      const e = skipQuoted(s, i)
      cur += s.slice(i, e)
      i = e
      continue
    }
    if (c === '<' || c === '{' || c === '[' || c === '(') depth++
    else if (c === '>' || c === '}' || c === ']' || c === ')') depth--
    if (c === sep && depth === 0) {
      parts.push(cur)
      cur = ''
      i++
      continue
    }
    cur += c
    i++
  }
  parts.push(cur)
  return parts.map((p) => p.trim()).filter(Boolean)
}

export function describeType(typeExpr: string, ifaces: Map<string, IfaceDef>, aliases: Map<string, string>, seen: Set<string> = new Set()): string {
  const t = typeExpr.trim()
  if (!t || t === 'string') return 'text'
  const iface = ifaces.get(t)
  if (iface) {
    if (seen.has(t)) return `object (${t})`
    const nextSeen = new Set(seen)
    nextSeen.add(t)
    const lines = iface.fields.map((f) => `- ${f.name}${f.optional ? '?' : ''}: ${f.type}${f.doc ? ` — ${f.doc}` : ''}`)
    return `{\n${lines.join('\n')}\n}`
  }
  const alias = aliases.get(t)
  if (alias !== undefined) {
    if (seen.has(t)) return t
    const nextSeen = new Set(seen)
    nextSeen.add(t)
    return describeType(alias, ifaces, aliases, nextSeen)
  }
  const arr = /^(.+)\[\]$/.exec(t)
  if (arr) return `array of ${describeType(arr[1], ifaces, aliases, seen)}`
  const gen = /^([A-Za-z_$][\w$]*)\s*<([\s\S]+)>$/.exec(t)
  if (gen) return `${gen[1]} of (${splitTopLevel(gen[2], ',').map((p) => describeType(p, ifaces, aliases, seen)).join(', ')})`
  if (t.startsWith('{') && t.endsWith('}')) {
    const fields = parseObjectTypeBody(t.slice(1, -1))
    return `{\n${fields.map((f) => `- ${f.name}${f.optional ? '?' : ''}: ${f.type}${f.doc ? ` — ${f.doc}` : ''}`).join('\n')}\n}`
  }
  return t
}

export function validateTypedValue(typeExpr: string, value: unknown, ifaces: Map<string, IfaceDef>, aliases: Map<string, string>, path = '$', seen: Set<string> = new Set()): string[] {
  const t = typeExpr.trim()
  if (!t || t === 'any' || t === 'unknown') return []
  const union = splitTopLevel(t, '|')
  if (union.length > 1) {
    for (const branch of union) {
      if (validateTypedValue(branch, value, ifaces, aliases, path, new Set(seen)).length === 0) return []
    }
    return [`${path}: expected ${t}, got ${typeof value}`]
  }
  const inter = splitTopLevel(t, '&')
  if (inter.length > 1) return inter.flatMap((branch) => validateTypedValue(branch, value, ifaces, aliases, path, new Set(seen)))
  if (/^('[^']*'|"[^"]*")$/.test(t)) {
    const lit = t.slice(1, -1)
    return value === lit ? [] : [`${path}: expected ${t}, got ${JSON.stringify(value)}`]
  }
  if (/^-?\d+(\.\d+)?$/.test(t) || t === 'true' || t === 'false' || t === 'null') {
    const lit: unknown = t === 'null' ? null : t === 'true' ? true : t === 'false' ? false : Number(t)
    return value === lit ? [] : [`${path}: expected ${t}, got ${JSON.stringify(value)}`]
  }
  if (t === 'string') return typeof value === 'string' ? [] : [`${path}: expected string, got ${typeof value}`]
  if (t === 'number') return typeof value === 'number' && Number.isFinite(value) ? [] : [`${path}: expected number, got ${JSON.stringify(value)}`]
  if (t === 'boolean') return typeof value === 'boolean' ? [] : [`${path}: expected boolean, got ${typeof value}`]
  if (t === 'null') return value === null ? [] : [`${path}: expected null`]
  if (t === 'undefined') return value === undefined ? [] : [`${path}: expected undefined`]
  const arrM = /^([\s\S]+)\[\]$/.exec(t)
  if (arrM) {
    if (!Array.isArray(value)) return [`${path}: expected array, got ${typeof value}`]
    return value.flatMap((v, idx) => validateTypedValue(arrM[1], v, ifaces, aliases, `${path}[${idx}]`, seen))
  }
  const gen = /^([A-Za-z_$][\w$]*)\s*<([\s\S]+)>$/.exec(t)
  if (gen) {
    const args = splitTopLevel(gen[2], ',')
    if (gen[1] === 'Array' && args[0]) {
      if (!Array.isArray(value)) return [`${path}: expected array, got ${typeof value}`]
      return value.flatMap((v, idx) => validateTypedValue(args[0], v, ifaces, aliases, `${path}[${idx}]`, seen))
    }
    if (gen[1] === 'Record') {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return [`${path}: expected object, got ${typeof value}`]
      const vt = args[1] ?? 'unknown'
      return Object.entries(value as Record<string, unknown>).flatMap(([k, v]) => validateTypedValue(vt, v, ifaces, aliases, `${path}.${k}`, seen))
    }
    if (gen[1] === 'Promise' && args[0]) return validateTypedValue(args[0], value, ifaces, aliases, path, seen)
    if (gen[1] === 'Node' && args[0]) return validateTypedValue(args[0], value, ifaces, aliases, path, seen)
    return []
  }
  if (t.startsWith('{') && t.endsWith('}')) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return [`${path}: expected object, got ${typeof value}`]
    return validateFields(parseObjectTypeBody(t.slice(1, -1)), value as Record<string, unknown>, ifaces, aliases, path, seen)
  }
  const iface = ifaces.get(t)
  if (iface) {
    if (seen.has(t)) return []
    if (!value || typeof value !== 'object' || Array.isArray(value)) return [`${path}: expected ${t} object, got ${typeof value}`]
    const nextSeen = new Set(seen)
    nextSeen.add(t)
    return validateFields(iface.fields, value as Record<string, unknown>, ifaces, aliases, path, nextSeen)
  }
  const alias = aliases.get(t)
  if (alias !== undefined) {
    if (seen.has(t)) return []
    const nextSeen = new Set(seen)
    nextSeen.add(t)
    return validateTypedValue(alias, value, ifaces, aliases, path, nextSeen)
  }
  return []
}

function validateFields(fields: TypeField[], obj: Record<string, unknown>, ifaces: Map<string, IfaceDef>, aliases: Map<string, string>, path: string, seen: Set<string>): string[] {
  const errors: string[] = []
  for (const f of fields) {
    const v = obj[f.name]
    if (v === undefined) {
      if (!f.optional) errors.push(`${path}.${f.name}: missing required field`)
      continue
    }
    errors.push(...validateTypedValue(f.type, v, ifaces, aliases, `${path}.${f.name}`, seen))
  }
  return errors
}

interface Diagnostic {
  line: number
  column: number
  message: string
}

function lineCol(src: string, index: number): { line: number; column: number } {
  const upto = src.slice(0, index)
  const lines = upto.split('\n')
  return { line: lines.length, column: lines[lines.length - 1].length + 1 }
}

const HOST_FREE_FORBIDDEN = new Set(['globalThis', 'global', 'process', 'require', 'module', 'exports', 'Buffer', 'Function', 'Reflect'])
const HOST_ANY_FORBIDDEN = new Set(['constructor', '__proto__'])

function scanForbiddenTokens(source: string): Diagnostic[] {
  const diags: Diagnostic[] = []
  const flag = (word: string, idx: number) => {
    const { line, column } = lineCol(source, idx)
    diags.push({ line, column, message: `forbidden host access "${word}" in a workflow script: there is no process/fs/global escape — use the facade (files/git/world.run) instead` })
  }
  scanCodeTokens(source, 0, source.length, {
    ident(word, start, end) {
      const prev = prevSignificant(source, start)
      const nextCh = source[skipWsAndComments(source, end)] ?? ''
      if (HOST_ANY_FORBIDDEN.has(word)) {
        if (prev.ch === '.') flag(word, start)
        return
      }
      if (word === 'eval') {
        if (prev.ch !== '.' && nextCh !== ':') flag(word, start)
        return
      }
      if (word === 'import') {
        if (prev.ch !== '.' && nextCh === '(') flag(word, start)
        return
      }
      if (HOST_FREE_FORBIDDEN.has(word) && !['.', ':', '(', '{', ',', ';'].includes(prev.ch) && !(prev.ch === '>' && source[prev.start - 1] === '=') && !['const', 'let', 'var', 'function', 'class', 'catch'].includes(prev.word) && nextCh !== ':') flag(word, start)
    },
    bracketString(content, start) {
      if (HOST_ANY_FORBIDDEN.has(content)) flag(content, start)
    }
  })
  return diags
}

function hasPhaseCall(source: string): boolean {
  let found = false
  scanCodeTokens(source, 0, source.length, {
    ident(word, start, end) {
      if (found || word !== 'phase') return
      if (prevSignificant(source, start).ch === '.') return
      const k = skipWsAndComments(source, end)
      if (source[k] !== '(') return
      const m = skipWsAndComments(source, k + 1)
      if (source[m] === "'" || source[m] === '"' || source[m] === '`') found = true
    }
  })
  return found
}

export function validateWorkflowScript(source: string, opts: { snippet?: boolean } = {}): Diagnostic[] {
  const diags: Diagnostic[] = []
  const agentNames = new Map<string, number>()
  const nameRe = /\bagent\s*\(\s*(['"`])((?:(?!\1).)*)\1/g
  let m: RegExpExecArray | null
  while ((m = nameRe.exec(source))) {
    const name = m[2]
    if (!name) continue
    if (agentNames.has(name)) {
      const { line, column } = lineCol(source, m.index)
      diags.push({ line, column, message: `duplicate subagent name "${name}" (first at line ${agentNames.get(name)}) — names are identities and must be unique per run` })
    } else agentNames.set(name, lineCol(source, m.index).line)
  }
  scanCodeTokens(source, 0, source.length, {
    ident(word, start, end) {
      if (word !== 'world') return
      if (prevSignificant(source, start).ch === '.') return
      let k = skipWsAndComments(source, end)
      let bracketPath = false
      if (source[k] === '?' && source[k + 1] === '.') k = skipWsAndComments(source, k + 2)
      else if (source[k] === '.') k = skipWsAndComments(source, k + 1)
      else if (source[k] === '[') {
        const q = skipWsAndComments(source, k + 1)
        let close = -1
        if (source[q] === "'" || source[q] === '"') {
          const e = skipQuoted(source, q)
          if (source.slice(q + 1, Math.max(q + 1, e - 1)) !== 'run') return
          close = skipWsAndComments(source, e)
        } else if (source[q] === '`') {
          const t = scanTemplate(source, q)
          if (t.exprs.length || source.slice(q + 1, Math.max(q + 1, t.end - 1)) !== 'run') return
          close = skipWsAndComments(source, t.end)
        } else return
        if (source[close] !== ']') return
        bracketPath = true
        k = skipWsAndComments(source, close + 1)
      } else return
      if (!bracketPath) {
        if (!/[A-Za-z_$]/.test(source[k] ?? '')) return
        let j = k + 1
        while (j < source.length && /[A-Za-z0-9_$]/.test(source[j])) j++
        if (source.slice(k, j) !== 'run') return
        k = skipWsAndComments(source, j)
      }
      if (source[k] !== '(') return
      const first = skipWsAndComments(source, k + 1)
      const fc = source[first]
      if (fc === "'" || fc === '"') return
      if (fc === '`') {
        const t = scanTemplate(source, first)
        if (!t.exprs.length) return
      }
      const { line, column } = lineCol(source, start)
      diags.push({ line, column, message: 'world.run first argument must be a compile-time string literal (runtime values go in the args array)' })
    }
  })
  const holeNames = new Map<string, number>()
  const holeRe = /\bhole\s*(?:<[^>]*>)?\s*\(\s*(['"`])((?:(?!\1).)*)\1/g
  while ((m = holeRe.exec(source))) {
    const name = m[2]
    if (holeNames.has(name)) {
      const { line, column } = lineCol(source, m.index)
      diags.push({ line, column, message: `duplicate hole name "${name}"` })
    } else holeNames.set(name, lineCol(source, m.index).line)
    if (name.length > 128) {
      const { line, column } = lineCol(source, m.index)
      diags.push({ line, column, message: `hole name exceeds 128 characters` })
    }
  }
  if (!opts.snippet && !hasPhaseCall(source)) {
    diags.push({ line: 1, column: 1, message: 'Phases are required: cover the script with phase("...") markers, one at the head of each stage' })
  }
  diags.push(...scanForbiddenTokens(source))
  if (/\bdeclare\s+(interface|const|function|class)\b/.test(source)) {
    const idx = source.search(/\bdeclare\s+(interface|const|function|class)\b/)
    const { line, column } = lineCol(source, idx)
    diags.push({ line, column, message: 'never use the declare modifier in a workflow script: define plain interfaces, the facade is provided by the host' })
  }
  const ifaces = parseInterfaces(source)
  const aliases = parseTypeAliases(source)
  const knownTypes = new Set<string>([...ifaces.keys(), ...aliases.keys()])
  const builtinTypes = new Set(['string', 'number', 'boolean', 'any', 'unknown', 'void', 'null', 'undefined', 'Array', 'Record', 'Promise', 'Node', 'Date', 'object'])
  const typedRe = /(?:\.ask|(?<![\w$.])hole)\s*<([^<>]*)>/g
  while ((m = typedRe.exec(source))) {
    for (const idm of m[1].matchAll(/[A-Z][A-Za-z0-9_$]*/g)) {
      if (!builtinTypes.has(idm[0]) && !knownTypes.has(idm[0])) {
        const { line, column } = lineCol(source, m.index + idm.index)
        diags.push({ line, column, message: `unknown type "${idm[0]}" in <${m[1]}> — define it with a plain interface or type alias in the script` })
        break
      }
    }
  }
  const artifactRe = /\bartifact\.(file|markdown|chart|table|metrics|board)\s*\(\s*(['"`])((?:(?!\2)[\s\S])*?)\2/g
  while ((m = artifactRe.exec(source))) {
    const id = m[3]
    if (!id || id.length > 64 || !/^[A-Za-z0-9_.-]+$/.test(id)) {
      const { line, column } = lineCol(source, m.index)
      diags.push({ line, column, message: `invalid artifact id "${id}" (compile-time literal, max 64 chars of [A-Za-z0-9_.-])` })
    }
  }
  const artifactDynRe = /\bartifact\.(file|markdown|chart|table|metrics|board)\s*\(\s*(?!['"])/g
  while ((m = artifactDynRe.exec(source))) {
    const { line, column } = lineCol(source, m.index)
    diags.push({ line, column, message: 'artifact id must be a compile-time string literal' })
  }
  const reportRe = /\breport\s*\(/g
  while ((m = reportRe.exec(source))) {
    const openIdx = source.indexOf('(', m.index)
    const end = scanBalancedParen(source, openIdx)
    if (end < 0) continue
    const inner = source.slice(openIdx + 1, end - 1)
    const args = splitTopLevel(inner, ',')
    if (args.length >= 2 && !/^\s*(['"])/.test(args[1])) {
      const { line, column } = lineCol(source, m.index)
      diags.push({ line, column, message: 'report artifact tag must be a compile-time string literal naming a declared preset' })
    }
  }
  const fanoutRe = /\.(map|forEach|flatMap)\s*\(/g
  while ((m = fanoutRe.exec(source))) {
    const openIdx = source.indexOf('(', m.index)
    const end = scanBalancedParen(source, openIdx)
    if (end < 0) continue
    const span = source.slice(openIdx, end)
    const phaseIdx = span.search(/\bphase\s*\(/)
    if (phaseIdx >= 0) {
      const { line, column } = lineCol(source, openIdx + phaseIdx)
      diags.push({ line, column, message: 'phase() must not sit inside a fan-out callback: put one marker at the top level around the fan-out' })
    }
    const holeIdx = span.search(/(?<![\w$.])hole\s*(?:<[^>]*>)?\s*\(/)
    if (holeIdx >= 0) {
      const { line, column } = lineCol(source, openIdx + holeIdx)
      diags.push({ line, column, message: 'hole() must not sit inside an array-method fan-out callback (9012)' })
    }
  }
  try {
    compileWorkflowScript(source)
  } catch (e) {
    diags.push({ line: 1, column: 1, message: `type stripping failed: ${errMsg(e)}` })
  }
  return diags
}

function formatDiagnostics(diags: Diagnostic[], pathLabel: string): string {
  return diags.map((d) => `${pathLabel}:L${d.line}:C${d.column} ${d.message}`).join('\n')
}

function stableKey(v: unknown): string {
  try {
    return JSON.stringify(v)
  } catch {
    return String(v)
  }
}

function hashOf(s: string): string {
  return createHash('sha256').update(s).digest('hex').slice(0, 16)
}

class Semaphore {
  private active = 0
  private waiters: Array<() => void> = []
  private getMax: () => number
  constructor(getMax: () => number) {
    this.getMax = getMax
  }
  private tryAcquire(): boolean {
    const max = this.getMax()
    if (max > 0 && this.active >= max) return false
    this.active++
    return true
  }
  pump(): void {
    while (this.waiters.length) {
      const max = this.getMax()
      if (max > 0 && this.active >= max) return
      this.active++
      const next = this.waiters.shift()
      if (next) next()
    }
  }
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (!this.tryAcquire()) await new Promise<void>((r) => this.waiters.push(r))
    try {
      return await fn()
    } finally {
      this.active--
      this.pump()
    }
  }
}

interface PendingHole {
  id: string
  name: string
  prompt: string
  typeExpr: string
  resolve: (v: unknown) => void
  reject: (e: unknown) => void
}

interface PendingQuestion {
  id: string
  agentName: string
  question: string
  resolve: (v: unknown) => void
  reject: (e: unknown) => void
}

interface ArtifactRec {
  id: string
  kind: string
  version: number
  path?: string
  title?: string
  primary?: boolean
  spec?: unknown
}

export interface WorkflowRunRec {
  id: string
  name: string
  status: 'running' | 'completed' | 'errored' | 'stopped' | 'superseded'
  script: string
  scriptPath: string
  args: Record<string, unknown>
  ownerSessionId: string
  ctx: ToolContext
  callId?: string
  resultText?: string
  errorText?: string
  reported: unknown[]
  artifacts: ArtifactRec[]
  phases: string[]
  logs: string[]
  pendingHoles: PendingHole[]
  pendingQuestions: PendingQuestion[]
  journal: Map<string, unknown>
  replay: boolean
  cacheOpen: boolean
  resumedFrom?: string
  maxConcurrency: number
  subagentModel?: string | null
  abort: AbortController
  inFlight: number
  lastActivity: number
  createdAt: number
  updatedAt: number
  promise: Promise<void> | null
  gen: number
  persistedAt: number
  persistErrorAt?: number
}

const runs = new Map<string, WorkflowRunRec>()
const ARTIFACT_ID_RE = /^[A-Za-z0-9_.-]+$/
const REPORT_ITEM_CAP = 65_536
const REPORT_ITEM_BYTES = 1024 * 1024
const REPORT_TOTAL_BYTES = 1024 * 1024 * 1024

function touch(rec: WorkflowRunRec) {
  rec.updatedAt = Date.now()
  rec.lastActivity = Date.now()
  const now = Date.now()
  if (rec.status !== 'running' || now - rec.persistedAt > 2000) persistRun(rec)
}

interface StoredRun {
  id: string
  name: string
  status: WorkflowRunRec['status']
  script: string
  scriptPath: string
  args: Record<string, unknown>
  ownerSessionId: string
  resultText?: string
  errorText?: string
  reported: unknown[]
  artifacts: ArtifactRec[]
  phases: string[]
  logs: string[]
  journal: Array<[string, unknown]>
  replay: boolean
  resumedFrom?: string
  maxConcurrency: number
  subagentModel?: string | null
  createdAt: number
  updatedAt: number
}

function persistRun(rec: WorkflowRunRec): void {
  try {
    const stored: StoredRun = {
      id: rec.id,
      name: rec.name,
      status: rec.status,
      script: rec.script,
      scriptPath: rec.scriptPath,
      args: rec.args,
      ownerSessionId: rec.ownerSessionId,
      resultText: rec.resultText,
      errorText: rec.errorText,
      reported: rec.reported.slice(-200),
      artifacts: rec.artifacts,
      phases: rec.phases,
      logs: rec.logs.slice(-80),
      journal: [...rec.journal.entries()].slice(-400),
      replay: rec.replay,
      resumedFrom: rec.resumedFrom,
      maxConcurrency: rec.maxConcurrency,
      subagentModel: rec.subagentModel ?? null,
      createdAt: rec.createdAt,
      updatedAt: rec.updatedAt
    }
    db().put('workflow_runs', rec.id, stored)
    rec.persistedAt = Date.now()
  } catch (e) {
    const now = Date.now()
    if (!rec.persistErrorAt || now - rec.persistErrorAt > 60_000) {
      rec.persistErrorAt = now
      log.error(`workflow persist failed for ${rec.id}`, errMsg(e))
    }
  }
}

function emitWorkflow(rec: WorkflowRunRec): void {
  send('agent:event', {
    t: 'workflow',
    sessionId: rec.ownerSessionId,
    run: {
      id: rec.id,
      name: rec.name,
      status: rec.status,
      phases: [...rec.phases],
      artifacts: rec.artifacts.map((a) => ({ id: a.id, kind: a.kind, version: a.version, path: a.path, title: a.title, primary: a.primary })),
      reportedCount: rec.reported.length,
      pendingHoles: rec.pendingHoles.map((h) => ({ id: h.id, name: h.name, prompt: h.prompt, typeExpr: h.typeExpr })),
      pendingQuestions: rec.pendingQuestions.map((q) => ({ id: q.id, agentName: q.agentName, question: q.question })),
      scriptPath: rec.scriptPath
    }
  })
}

let runsLoaded = false

function ensureRunsLoaded(): void {
  if (runsLoaded) return
  runsLoaded = true
  try {
    for (const stored of db().all<StoredRun>('workflow_runs')) {
      if (!stored?.id || runs.has(stored.id)) continue
      const rec: WorkflowRunRec = {
        id: stored.id,
        name: stored.name || 'workflow',
        status: stored.status === 'running' ? 'stopped' : stored.status,
        script: stored.script ?? '',
        scriptPath: stored.scriptPath ?? '',
        args: stored.args ?? {},
        ownerSessionId: stored.ownerSessionId ?? '',
        ctx: null as unknown as ToolContext,
        resultText: stored.resultText,
        errorText: stored.status === 'running' ? 'Interrupted by app restart; resume_workflow_run replays the journal.' : stored.errorText,
        reported: stored.reported ?? [],
        artifacts: stored.artifacts ?? [],
        phases: stored.phases ?? [],
        logs: stored.logs ?? [],
        pendingHoles: [],
        pendingQuestions: [],
        journal: new Map(stored.journal ?? []),
        replay: stored.replay ?? false,
        cacheOpen: true,
        resumedFrom: stored.resumedFrom,
        maxConcurrency: stored.maxConcurrency ?? 0,
        subagentModel: stored.subagentModel ?? null,
        abort: new AbortController(),
        inFlight: 0,
        lastActivity: stored.updatedAt ?? Date.now(),
        createdAt: stored.createdAt ?? Date.now(),
        updatedAt: stored.updatedAt ?? Date.now(),
        promise: null,
        gen: 0,
        persistedAt: Date.now()
      }
      runs.set(rec.id, rec)
      if (stored.status === 'running') touch(rec)
    }
  } catch (e) {
    log.error('workflow runs load failed', errMsg(e))
  }
}

function emitProgress(rec: WorkflowRunRec, line: string) {
  rec.logs.push(line)
  if (rec.logs.length > 400) rec.logs.splice(0, rec.logs.length - 400)
  touch(rec)
  if (rec.callId) {
    send('agent:event', {
      t: 'tool_progress',
      sessionId: rec.ownerSessionId,
      callId: rec.callId,
      output: rec.logs.slice(-80).join('\n')
    })
  }
}

function notifyOwner(rec: WorkflowRunRec, text: string, noticeText?: string) {
  try {
    const owner = getSession(rec.ownerSessionId)
    if (owner) owner.pending.push({ text })
  } catch {}
  if (noticeText) send('agent:event', { t: 'notice', sessionId: rec.ownerSessionId, level: 'info', text: noticeText })
}

const WORLD_OUTPUT_CAP = 16 * 1024 * 1024

function killTree(pid: number | undefined): void {
  if (!pid) return
  try {
    if (process.platform === 'win32') spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).unref()
    else process.kill(-pid, 'SIGKILL')
  } catch {
    try { process.kill(pid, 'SIGKILL') } catch {}
  }
}

function execDirect(
  cmd: string,
  args: string[],
  cwd: string,
  signal: AbortSignal,
  timeoutMs: number,
  output?: 'full' | 'discard' | { tail: number }
): Promise<{ exitCode: number; stdout: string; stderr: string; overflow: boolean }> {
  return new Promise((resolvePromise, rejectPromise) => {
    if (signal.aborted) { rejectPromise(new Error('workflow stopped')); return }
    const child = spawn(cmd, args, { cwd, shell: false, windowsHide: true })
    const tailOnly = !!output && typeof output === 'object'
    const keep = output === 'discard' ? 0 : tailOnly ? Math.min(Math.max(0, Math.floor(Number(output.tail)) || 0), WORLD_OUTPUT_CAP) : WORLD_OUTPUT_CAP
    let overflow = false
    let overflowKilled = false
    const append = (current: string, chunk: string): string => {
      if (keep === 0) return ''
      const next = current + chunk
      if (next.length <= keep) return next
      overflow = overflow || !tailOnly
      if (!tailOnly && !overflowKilled) {
        overflowKilled = true
        killTree(child.pid)
        try { child.kill() } catch {}
      }
      return tailOnly ? next.slice(-keep) : next.slice(0, keep)
    }
    let stdout = ''
    let stderr = ''
    let done = false
    const timer = setTimeout(() => {
      if (!done) {
        done = true
        killTree(child.pid)
        try { child.kill() } catch {}
        rejectPromise(new Error(`world.run timed out after ${timeoutMs}ms: ${cmd} ${args.join(' ')}`))
      }
    }, timeoutMs)
    const onAbort = () => {
      if (!done) {
        done = true
        clearTimeout(timer)
        killTree(child.pid)
        try { child.kill() } catch {}
        rejectPromise(new Error('workflow stopped'))
      }
    }
    signal.addEventListener('abort', onAbort, { once: true })
    child.stdout.on('data', (d) => { stdout = append(stdout, d.toString('utf8')) })
    child.stderr.on('data', (d) => { stderr = append(stderr, d.toString('utf8')) })
    child.on('error', (e) => {
      if (done) return
      done = true
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      rejectPromise(e)
    })
    child.on('close', (code) => {
      if (done) return
      done = true
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      resolvePromise({ exitCode: code ?? -1, stdout, stderr, overflow })
    })
  })
}

interface FacadeOpts {
  snippet?: boolean
  snippetTimeoutMs?: number
}

function buildFacade(rec: WorkflowRunRec, opts: FacadeOpts = {}) {
  const ctx = rec.ctx
  const ifaces = parseInterfaces(rec.script)
  const aliases = parseTypeAliases(rec.script)
  const cwd = ctx.cwd()
  const sem = new Semaphore(() => rec.maxConcurrency)
  ;(rec as unknown as { __semaphore?: Semaphore }).__semaphore = sem
  const agentRuns = new Map<string, { run: SubagentRun; cleanup: () => void }>()
  const askCounts = new Map<string, number>()
  let reportBytesTotal = 0
  let reportSeq = 0
  let publishSeq = 0
  let agentSeq = 0
  let askTotal = 0
  const presetArtifacts = new Map<string, string>()
  const channelNames = new Map<object, string>()

  const journalGet = (key: string): { hit: boolean; value?: unknown } => {
    if (!rec.replay) return { hit: false }
    if (rec.journal.has(key)) return { hit: true, value: rec.journal.get(key) }
    return { hit: false }
  }
  const journalSet = (key: string, value: unknown) => {
    rec.journal.set(key, value)
  }

  const logFn = (message: unknown) => {
    emitProgress(rec, String(message ?? ''))
  }

  const phaseFn = (name: unknown) => {
    const n = String(name ?? '').trim()
    if (!n) throw new Error('phase name must be a non-empty string literal')
    if (!rec.phases.includes(n)) rec.phases.push(n)
    emitProgress(rec, `phase: ${n}`)
    emitWorkflow(rec)
  }

  const reportFn = (item: unknown, artifactId?: string) => {
    const seq = reportSeq++
    const jkey = `report:${seq}`
    const jval = stableKey([item, artifactId ?? null])
    if (rec.replay && rec.journal.get(jkey) === jval) {
      touch(rec)
      return
    }
    if (rec.reported.length >= REPORT_ITEM_CAP) throw new Error(`report cap exceeded: ${REPORT_ITEM_CAP} items per run`)
    const visit = (v: unknown, depth: number): void => {
      if (depth > 32) throw new Error('report item is not JSON-serializable (too deep)')
      if (v === null || typeof v === 'string' || typeof v === 'boolean') return
      if (typeof v === 'number') {
        if (!Number.isFinite(v)) throw new Error('report item is not JSON-serializable (non-finite number)')
        return
      }
      if (Array.isArray(v)) {
        for (const x of v) visit(x, depth + 1)
        return
      }
      if (typeof v === 'object') {
        for (const x of Object.values(v as Record<string, unknown>)) visit(x, depth + 1)
        return
      }
      throw new Error(`report item is not JSON-serializable (found ${typeof v})`)
    }
    visit(item, 0)
    const ser = JSON.stringify(item) ?? ''
    if (ser.length > REPORT_ITEM_BYTES) throw new Error('report item exceeds 1 MiB cap')
    reportBytesTotal += ser.length
    if (reportBytesTotal > REPORT_TOTAL_BYTES) throw new Error('report total exceeds 1 GiB cap')
    if (artifactId !== undefined) {
      const kind = presetArtifacts.get(artifactId)
      if (!kind) throw new Error(`report artifact "${artifactId}" is not a declared preset (chart/table/metrics/board)`)
    }
    rec.reported.push(item)
    if (rec.cacheOpen) journalSet(jkey, jval)
    touch(rec)
    emitWorkflow(rec)
  }

  const checkArtifactId = (id: unknown): string => {
    const s = String(id ?? '')
    if (!s || s.length > 64 || !ARTIFACT_ID_RE.test(s)) throw new Error(`invalid artifact id "${s}" (compile-time literal, max 64 chars of [A-Za-z0-9_.-])`)
    return s
  }
  const declarePreset = (kind: string, id: unknown, spec: unknown) => {
    const s = checkArtifactId(id)
    const prev = presetArtifacts.get(s)
    if (prev && prev !== kind) throw new Error(`artifact "${s}" already declared as ${prev}`)
    if (prev === kind) return
    if (presetArtifacts.size >= 32) throw new Error('artifact cap exceeded: 32 ids per run')
    let specText = ''
    try { specText = spec === undefined ? '' : JSON.stringify(spec) ?? '' } catch { throw new Error(`artifact "${s}" spec is not JSON-serializable`) }
    if (specText.length > 256 * 1024) throw new Error(`artifact "${s}" spec exceeds 256 KB cap`)
    if (rec.artifacts.some((a) => a.id === s && a.kind === kind)) { presetArtifacts.set(s, kind); return }
    presetArtifacts.set(s, kind)
    rec.artifacts.push({ id: s, kind, version: 0, spec })
    touch(rec)
    emitWorkflow(rec)
  }
  const publish = async (kind: string, id: unknown, data: { path?: string; content?: string; opts?: Record<string, unknown> }): Promise<{ id: string; version: number }> => {
    const s = checkArtifactId(id)
    const seq = publishSeq++
    const jkey = `artifact.publish:${seq}`
    if (rec.replay) {
      const hit = rec.journal.get(jkey) as { id: string; version: number } | undefined
      if (hit && hit.id === s) { presetArtifacts.set(s, kind); return hit }
    }
    const prevKind = presetArtifacts.get(s)
    if (prevKind && prevKind !== kind) throw new Error(`artifact "${s}" already used as ${prevKind}`)
    const existing = rec.artifacts.find((a) => a.id === s)
    const version = (existing?.version ?? 0) + 1
    if (version > 16) throw new Error(`artifact "${s}" exceeds 16 versions per id`)
    if (!existing && rec.artifacts.length >= 32) throw new Error('artifact cap exceeded: 32 ids per run')
    const o = data.opts ?? {}
    const primary = o.primary === true
    if (primary && rec.artifacts.some((a) => a.id !== s && a.primary)) throw new Error('only one artifact may carry primary: true per run')
    let filePath: string | undefined
    if (kind === 'file') {
      const raw = String(data.path ?? '')
      const abs = resolvePath(cwd, raw)
      const root = resolve(cwd)
      if (!abs.toLowerCase().startsWith(root.toLowerCase() + sep) && abs.toLowerCase() !== root.toLowerCase()) throw new Error(`artifact file escapes the workspace: ${raw}`)
      if (!existsSync(abs) || !statSync(abs).isFile()) throw new Error(`artifact file not found: ${raw}`)
      if (statSync(abs).size > 20 * 1024 * 1024) throw new Error(`artifact file exceeds 20 MiB cap: ${raw}`)
      filePath = abs
    } else if (kind === 'markdown') {
      if ((data.content ?? '').length > 256 * 1024) throw new Error('artifact markdown exceeds 256 KB cap')
    }
    presetArtifacts.set(s, kind)
    if (existing) {
      existing.version = version
      if (primary) existing.primary = true
      if (filePath) existing.path = filePath
    } else rec.artifacts.push({ id: s, kind, version, path: filePath, title: typeof o.title === 'string' ? o.title : undefined, primary: primary || undefined })
    if (rec.cacheOpen) journalSet(jkey, { id: s, version })
    touch(rec)
    emitWorkflow(rec)
    return { id: s, version }
  }

  const artifact = {
    file: (id: string, path: string, o?: Record<string, unknown>) => publish('file', id, { path, opts: o }),
    markdown: (id: string, content: string, o?: Record<string, unknown>) => publish('markdown', id, { content, opts: o }),
    chart: (id: string, spec: unknown) => declarePreset('chart', id, spec),
    table: (id: string, spec: unknown) => declarePreset('table', id, spec),
    metrics: (id: string, spec: unknown) => declarePreset('metrics', id, spec),
    board: (id: string, spec: unknown) => declarePreset('board', id, spec)
  }

  const files = {
    glob: async (pattern: string): Promise<string[]> => {
      const key = `files.glob:${stableKey([pattern])}`
      if (rec.cacheOpen) {
        const hit = journalGet(key)
        if (hit.hit) return hit.value as string[]
      }
      const tool = getTool('glob')
      if (!tool) throw new Error('glob tool unavailable')
      const r = await tool.run({ pattern }, ctx)
      if (r.isError) throw new Error(r.content)
      const lines = r.content.split('\n').filter((l) => l.trim() && !l.startsWith('[...'))
      if (lines.length >= 300) throw new Error(`files.glob over cap (300+ files for "${pattern}"): narrow the pattern`)
      touch(rec)
      if (rec.cacheOpen) journalSet(key, lines)
      return lines
    },
    read: async (path: string): Promise<string> => {
      const key = `files.read:${stableKey([path])}`
      if (rec.cacheOpen) {
        const hit = journalGet(key)
        if (hit.hit) return hit.value as string
      }
      const tool = getTool('read_file')
      if (!tool) throw new Error('read_file tool unavailable')
      const r = await tool.run({ path }, ctx)
      if (r.isError) throw new Error(r.content)
      if (r.content.length > 1024 * 1024) throw new Error(`files.read over cap (1 MiB): ${path}`)
      touch(rec)
      if (rec.cacheOpen) journalSet(key, r.content)
      return r.content
    },
    grep: async (pattern: string, glob?: string): Promise<Array<{ path: string; line: number; text: string }>> => {
      const key = `files.grep:${stableKey([pattern, glob ?? null])}`
      if (rec.cacheOpen) {
        const hit = journalGet(key)
        if (hit.hit) return hit.value as Array<{ path: string; line: number; text: string }>
      }
      const tool = getTool('grep')
      if (!tool) throw new Error('grep tool unavailable')
      const r = await tool.run({ pattern, include: glob, max_results: 400 }, ctx)
      if (r.isError) throw new Error(r.content)
      const out: Array<{ path: string; line: number; text: string }> = []
      for (const line of r.content.split('\n')) {
        const m = /^(.+?):(\d+):\s?(.*)$/.exec(line)
        if (m) out.push({ path: m[1].replace(/\\/g, '/'), line: Number(m[2]), text: m[3] })
      }
      if (out.length >= 400) throw new Error('files.grep over cap (400 matches): narrow the pattern or glob')
      touch(rec)
      if (rec.cacheOpen) journalSet(key, out)
      return out
    }
  }

  const gitRun = async (args: string[]): Promise<string> => {
    const r = await execDirect('git', args, cwd, rec.abort.signal, 60_000)
    if (r.exitCode !== 0) throw new Error(`git ${args[0]} failed outside a repository or without git: ${r.stderr.trim() || r.stdout.trim()}`)
    return r.stdout
  }
  const checkRef = (ref: string) => {
    if (!/^[\w./-]+$/.test(ref) || ref.includes('..') || ref.startsWith('-')) throw new Error(`invalid ref "${ref}" (single ref, no ranges, no leading dash)`)
    return ref
  }
  const git = {
    changedFiles: async (base?: string): Promise<string[]> => {
      const key = `git.changedFiles:${stableKey([base ?? null])}`
      if (rec.cacheOpen) {
        const hit = journalGet(key)
        if (hit.hit) return hit.value as string[]
      }
      let out: string[]
      if (base) {
        const d = await gitRun(['diff', '--name-only', checkRef(base)])
        out = d.split('\n').map((x) => x.trim()).filter(Boolean)
      } else {
        const [d, u] = await Promise.all([gitRun(['diff', '--name-only', 'HEAD']).catch(() => ''), gitRun(['ls-files', '--others', '--exclude-standard'])])
        out = [...new Set([...d.split('\n'), ...u.split('\n')].map((x) => x.trim()).filter(Boolean))]
      }
      touch(rec)
      if (rec.cacheOpen) journalSet(key, out)
      return out
    },
    diff: async (base = 'HEAD', path?: string): Promise<string> => {
      const key = `git.diff:${stableKey([base, path ?? null])}`
      if (rec.cacheOpen) {
        const hit = journalGet(key)
        if (hit.hit) return hit.value as string
      }
      const args = ['diff', checkRef(base), '--']
      if (path) args.push(path)
      const out = await gitRun(args)
      if (out.length > 512 * 1024) throw new Error('git.diff over cap (512 KB): narrow to one path')
      touch(rec)
      if (rec.cacheOpen) journalSet(key, out)
      return out
    },
    status: async (): Promise<{ branch?: string; clean: boolean; staged: string[]; unstaged: string[]; untracked: string[] }> => {
      const key = 'git.status:[]'
      if (rec.cacheOpen) {
        const hit = journalGet(key)
        if (hit.hit) return hit.value as never
      }
      const branchRaw = await gitRun(['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => '')
      const branch = branchRaw.trim()
      const porcelain = await gitRun(['status', '--porcelain'])
      const staged: string[] = []
      const unstaged: string[] = []
      const untracked: string[] = []
      for (const line of porcelain.split('\n')) {
        if (!line.trim()) continue
        const x = line[0]
        const y = line[1]
        const p = line.slice(3).trim().replace(/\\/g, '/')
        if (line.startsWith('??')) untracked.push(p)
        else {
          if (x !== ' ' && x !== '?') staged.push(p)
          if (y !== ' ') unstaged.push(p)
        }
      }
      const out = { branch: branch && branch !== 'HEAD' ? branch : undefined, clean: staged.length === 0 && unstaged.length === 0 && untracked.length === 0, staged, unstaged, untracked }
      touch(rec)
      if (rec.cacheOpen) journalSet(key, out)
      return out
    },
    log: async (count = 20): Promise<Array<{ hash: string; subject: string; author: string; date: string }>> => {
      const n = Math.min(Math.max(1, Math.floor(count) || 20), 100)
      const key = `git.log:${stableKey([n])}`
      if (rec.cacheOpen) {
        const hit = journalGet(key)
        if (hit.hit) return hit.value as never
      }
      const raw = await gitRun(['log', `-${n}`, '--format=%H%x1f%s%x1f%an%x1f%aI%x1e'])
      const out = raw.split('\x1e').map((r) => r.trim()).filter(Boolean).map((r) => {
        const [hash, subject, author, date] = r.split('\x1f')
        return { hash: hash ?? '', subject: subject ?? '', author: author ?? '', date: date ?? '' }
      })
      touch(rec)
      if (rec.cacheOpen) journalSet(key, out)
      return out
    }
  }

  const world = {
    run: async (cmd: string, args: string[] = [], o: { timeoutMs?: number; output?: 'full' | 'discard' | { tail: number } } = {}): Promise<{ exitCode: number; stdout: string; stderr: string }> => {
      if (typeof cmd !== 'string' || !cmd.trim() || cmd.includes('\0')) throw new Error('world.run cmd must be a non-empty string literal')
      const argv = args ?? []
      if (!Array.isArray(argv)) throw new Error('world.run args must be an array of strings')
      for (let ai = 0; ai < argv.length; ai++) if (typeof argv[ai] !== 'string' || argv[ai].includes('\0')) throw new Error(`world.run args[${ai}] must be a string`)
      const opts = o ?? {}
      const key = `world.run:${stableKey([cmd, argv, opts.output ?? 'full'])}`
      if (rec.cacheOpen) {
        const hit = journalGet(key)
        if (hit.hit) return hit.value as never
      }
      const commandLine = [cmd, ...argv].join(' ')
      const risk = isRisky('run_command', { command: commandLine }, cwd)
      if (risk.risky) throw new Error(`world.run refused risky command (${risk.reason}): ${commandLine}. Approve the script without it or run it via run_command.`)
      rec.inFlight++
      touch(rec)
      try {
        const rawTimeout = Number(opts.timeoutMs)
        const timeoutMs = Number.isFinite(rawTimeout) && rawTimeout > 0 ? Math.min(Math.floor(rawTimeout), 1_800_000) : 300_000
        const r = await execDirect(cmd, argv, cwd, rec.abort.signal, timeoutMs, opts.output)
        if (r.overflow) throw new Error(`world.run output over 16 MiB cap: ${cmd} (pass output "discard" or { tail })`)
        const out = { exitCode: r.exitCode, stdout: r.stdout, stderr: r.stderr }
        touch(rec)
        if (rec.cacheOpen && out.stdout.length + out.stderr.length <= 1024 * 1024) journalSet(key, out)
        if (rec.replay) rec.cacheOpen = false
        return out
      } finally {
        rec.inFlight--
      }
    }
  }

  const resolveModelOverride = (raw: unknown): string | null => {
    if (raw && typeof raw === 'object' && '__modelRef' in (raw as Record<string, unknown>)) return resolveModelString(String((raw as Record<string, unknown>).__modelRef))
    if (typeof raw === 'string' && raw.trim()) return resolveModelString(raw.trim())
    return rec.subagentModel ?? null
  }
  const resolveModelString = (s: string): string => {
    const clean = s.replace(/\$[a-z]+$/i, '')
    if (clean.includes('/')) return clean
    for (const p of listProviders() as Array<{ id: string; models?: Array<{ id: string }> }>) {
      if ((p.models ?? []).some((m) => m.id === clean)) return `${p.id}/${clean}`
    }
    const owner = getSession(rec.ownerSessionId)
    const pid = owner?.model?.providerId ?? ctx.settings().defaultModel?.providerId
    return pid ? `${pid}/${clean}` : clean
  }
  const modelFn = (id: unknown): { __modelRef: string } => {
    const s = String(id ?? '').trim()
    if (!s) throw new Error('model() requires a non-empty string literal')
    return { __modelRef: s }
  }

  const agentFn = (name?: unknown, persona?: unknown) => {
    if (++agentSeq > 1024) throw new Error('agent cap exceeded: 1024 subagents per workflow execution')
    const agentName = typeof name === 'string' ? name : ''
    const personaText = typeof persona === 'string' ? persona : persona && typeof persona === 'object' ? String((persona as Record<string, unknown>).system ?? '') : ''
    const personaModel = persona && typeof persona === 'object' ? resolveModelOverride((persona as Record<string, unknown>).model) : resolveModelOverride(undefined)
    if (agentName && agentRuns.has(agentName)) throw new Error(`duplicate subagent name "${agentName}" in this run`)
    const created = createSubagentRun({
      ctx,
      def: BUILTIN_AGENTS[1],
      systemOverride: workflowActorSystem(agentName, personaText),
      modelOverride: personaModel,
      signal: rec.abort.signal,
      onProgress: (line) => emitProgress(rec, `${agentName ? `[${agentName}] ` : ''}${line}`)
    })
    if (created.error || !created.run) throw new Error(created.error ?? 'subagent unavailable')
    const holder = { run: created.run, cleanup: created.cleanup }
    if (agentName) agentRuns.set(agentName, holder)
    else agentRuns.set(`__anon_${uid('a')}`, holder)
    const queueKey = agentName || `anon:${holder.run}`

    const askRaw = async (text: string): Promise<string> => {
      rec.inFlight++
      touch(rec)
      try {
        let escalations = 0
        let current = text
        for (;;) {
          const result = await sem.run(() => holder.run.ask(current))
          if (!result.completed) throw new Error(result.report)
          const reportText = result.report
          if (reportText.startsWith('ESCALATE:')) {
            escalations++
            if (escalations > 3) {
              const proceed = await holder.run.ask('Proceed on your own best judgement and finish with your final result.')
              if (!proceed.completed) throw new Error(proceed.report)
              return proceed.report
            }
            const qid = uid('dwfq_')
            const answer = await new Promise<unknown>((resolvePromise, rejectPromise) => {
              rec.pendingQuestions.push({ id: qid, agentName, question: reportText.slice('ESCALATE:'.length).trim(), resolve: resolvePromise, reject: rejectPromise })
              touch(rec)
              emitWorkflow(rec)
              notifyOwner(rec, `<workflow-question>\nrun: ${rec.id}\nquestion_id: ${qid}\nagent: ${agentName || '(anonymous)'}\n${reportText}\nAnswer with resolve_workflow_question {question_id: "${qid}", answer: "..."}.</workflow-question>`)
            }).catch((e) => { throw e })
            rec.pendingQuestions = rec.pendingQuestions.filter((q) => q.id !== qid)
            current = `The run owner answered your escalation:\n${String(answer ?? '')}\nContinue the original task and finish with your final result.`
            continue
          }
          return reportText
        }
      } finally {
        rec.inFlight--
        touch(rec)
      }
    }

    const askCore = async (instructions: string, typeExpr: string): Promise<unknown> => {
      if (++askTotal > 8192) throw new Error('ask cap exceeded: 8192 subagent asks per workflow execution')
      const idx = (askCounts.get(queueKey) ?? 0) + 1
      askCounts.set(queueKey, idx)
      const journalKey = `agent.ask:${stableKey([agentName, idx, hashOf(instructions), typeExpr])}`
      if (rec.replay && rec.journal.has(journalKey)) {
        return rec.journal.get(journalKey)
      }
      if (rec.replay) rec.cacheOpen = false
      const typed = !!typeExpr
      let current = instructions
      if (typed) {
        const desc = describeType(typeExpr, ifaces, aliases)
        current = `${instructions}\n\nReply with JSON only (no markdown fences, no commentary) conforming to this shape (${typeExpr}):\n${desc}`
      }
      for (let attempt = 1; attempt <= 2; attempt++) {
        const reportText = await askRaw(current)
        const v = parseAskValue(reportText)
        if (!typed) {
          journalSet(journalKey, v)
          return v
        }
        const errors = validateTypedValue(typeExpr, v, ifaces, aliases)
        if (!errors.length) {
          journalSet(journalKey, v)
          return v
        }
        if (attempt === 2) throw new Error(`subagent "${agentName || '(anonymous)'}" result did not conform to ${typeExpr}: ${errors.join('; ')}`)
        current = `Your previous reply did not conform to the required shape (${typeExpr}): ${errors.join('; ')}. Reply again with corrected JSON only, no commentary, conforming to the shape.`
      }
      throw new Error('unreachable ask state')
    }

    return {
      ask: (instructions: unknown): Promise<unknown> => askCore(String(instructions ?? ''), ''),
      __askTyped: (typeExpr: unknown, instructions: unknown): Promise<unknown> => askCore(String(instructions ?? ''), String(typeExpr ?? ''))
    }
  }

  const channelFn = (name?: unknown) => {
    const items: unknown[] = []
    const waiters: Array<(r: IteratorResult<unknown>) => void> = []
    let closed = false
    const ch = {
      send(item: unknown) {
        if (closed) throw new Error('ChannelClosed: send after close()')
        touch(rec)
        const w = waiters.shift()
        if (w) w({ value: item, done: false })
        else items.push(item)
      },
      close() {
        if (closed) return
        closed = true
        touch(rec)
        for (const w of waiters.splice(0)) w({ value: undefined, done: true })
      },
      [Symbol.asyncIterator]() {
        return {
          next(): Promise<IteratorResult<unknown>> {
            if (items.length) return Promise.resolve({ value: items.shift(), done: false })
            if (closed) return Promise.resolve({ value: undefined, done: true })
            return new Promise((r) => waiters.push(r))
          }
        }
      }
    }
    channelNames.set(ch, String(name ?? 'channel'))
    ;(rec as unknown as { __channels?: Map<object, string> }).__channels ??= channelNames
    return ch
  }

  const futureFn = async <T,>(body: () => Promise<T>): Promise<T> => {
    rec.inFlight++
    touch(rec)
    try {
      return await body()
    } finally {
      rec.inFlight--
      touch(rec)
    }
  }

  const validateHoleValue = (typeExpr: string, value: unknown, holeName: string): unknown => {
    if (!typeExpr) return value
    const errors = validateTypedValue(typeExpr, value, ifaces, aliases)
    if (errors.length) throw new Error(`hole "${holeName}" fill did not conform to ${typeExpr}: ${errors.join('; ')}`)
    return value
  }

  const holeSiteFn = async (typeExprRaw: unknown, name: unknown, promptOrBody?: unknown, maybeBody?: unknown): Promise<unknown> => {
    const typeExpr = String(typeExprRaw ?? '')
    const holeName = String(name ?? '').trim()
    if (!holeName) throw new Error('hole name is required')
    const body = typeof maybeBody === 'function' ? maybeBody : typeof promptOrBody === 'function' ? promptOrBody : null
    if (body) return validateHoleValue(typeExpr, await (body as () => Promise<unknown>)(), holeName)
    const prompt = typeof promptOrBody === 'string' ? promptOrBody : ''
    if (rec.pendingHoles.some((h) => h.name === holeName)) throw new Error(`hole "${holeName}" is already waiting (duplicate hole name in this run)`)
    const hid = `hole#${hashOf(holeName).slice(0, 8)}`
    touch(rec)
    const value = await new Promise<unknown>((resolvePromise, rejectPromise) => {
      rec.pendingHoles.push({ id: hid, name: holeName, prompt, typeExpr, resolve: resolvePromise, reject: rejectPromise })
      emitWorkflow(rec)
      notifyOwner(rec, `<workflow-hole>\nrun: ${rec.id}\nhole_id: ${hid}\nname: ${holeName}\nprompt:\n${prompt}\nFill it with fill_workflow_hole {run_id: "${rec.id}", hole_id: "${hid}", script: "..."}.</workflow-hole>`)
    })
    rec.pendingHoles = rec.pendingHoles.filter((h) => h.id !== hid)
    return validateHoleValue(typeExpr, value, holeName)
  }

  const holeFn = async (name: unknown, promptOrBody?: unknown, maybeBody?: unknown): Promise<unknown> => holeSiteFn('', name, promptOrBody, maybeBody)

  const unavailable = (what: string) => () => {
    throw new Error(`${what} is not available in an EvalWorkflowSnippet (no agent(), report(), artifact.*, hole() or phase() there)`)
  }

  return {
    agent: opts.snippet ? unavailable('agent()') : agentFn,
    log: logFn,
    report: opts.snippet ? unavailable('report()') : reportFn,
    phase: opts.snippet ? unavailable('phase()') : phaseFn,
    hole: opts.snippet ? unavailable('hole()') : holeFn,
    hole__site: opts.snippet ? unavailable('hole()') : holeSiteFn,
    __validateHole: (typeExpr: unknown, value: unknown, holeName: unknown) => validateHoleValue(String(typeExpr ?? ''), value, String(holeName ?? '')),
    channel: channelFn,
    future: futureFn,
    files,
    git,
    world,
    artifact: opts.snippet
      ? { file: unavailable('artifact.file()'), markdown: unavailable('artifact.markdown()'), chart: unavailable('artifact.chart()'), table: unavailable('artifact.table()'), metrics: unavailable('artifact.metrics()'), board: unavailable('artifact.board()') }
      : artifact,
    model: modelFn,
    args: rec.args,
    run: { id: rec.id, resumedFrom: rec.resumedFrom },
    __cleanup: () => {
      for (const h of agentRuns.values()) h.cleanup()
    }
  }
}

function stringifyForResult(v: unknown): string {
  if (typeof v === 'string') return v
  try {
    return JSON.stringify(v, null, 2) ?? String(v)
  } catch {
    return String(v)
  }
}

function rejectPending(rec: WorkflowRunRec, err: Error): void {
  const holes = rec.pendingHoles
  const questions = rec.pendingQuestions
  rec.pendingHoles = []
  rec.pendingQuestions = []
  for (const h of holes) h.reject(err)
  for (const q of questions) q.reject(err)
}

function parseAskValue(text: string): unknown {
  const t = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
  try {
    return JSON.parse(t)
  } catch {
    return text
  }
}

const PARAMS = ['agent', 'log', 'report', 'phase', 'hole', 'hole__site', '__validateHole', 'channel', 'future', 'files', 'git', 'world', 'artifact', 'model', 'args', 'run', 'prompt', 'process', 'fetch', 'require', 'module', 'exports', 'global', 'globalThis', 'Buffer', 'Function', 'Reflect']

function compileToFunction(stripped: string): (...a: unknown[]) => Promise<unknown> {
  const factory = new Function(...PARAMS, `"use strict";\n${stripped}\nreturn __workflow__();`) as (...a: unknown[]) => Promise<unknown>
  return factory
}

async function executeScript(rec: WorkflowRunRec, source: string, opts: FacadeOpts = {}): Promise<unknown> {
  const facade = buildFacade(rec, opts)
  try {
    const stripped = compileWorkflowScript(source)
    const fn = compileToFunction(stripped)
    const values = PARAMS.map((p) => {
      if (p === 'process' || p === 'fetch' || p === 'require' || p === 'module' || p === 'exports' || p === 'global') return undefined
      return (facade as Record<string, unknown>)[p]
    })
    return await fn(...values)
  } finally {
    facade.__cleanup()
  }
}

function startRun(rec: WorkflowRunRec): Promise<void> {
  const gen = rec.gen
  rec.status = 'running'
  touch(rec)
  emitWorkflow(rec)
  const watchdog = setInterval(() => {
    if (rec.status !== 'running') return
    if (rec.inFlight > 0 || rec.pendingHoles.length > 0 || rec.pendingQuestions.length > 0) return
    if (Date.now() - rec.lastActivity < 3000) return
    const channels = (rec as unknown as { __channels?: Map<object, string> }).__channels
    const names = channels ? [...channels.values()] : []
    rec.errorText = names.length ? `ChannelDeadlock: receivers wait on channels nothing can send to any more (${names.join(', ')})` : 'ScriptStalled: a promise in the script can never settle'
    rec.abort.abort()
    log.warn(`workflow stalled: ${rec.id} channels=${names.join(',') || '(none)'}`)
  }, 1000)
  const promise = (async () => {
    try {
      const result = await executeScript(rec, rec.script)
      if (rec.gen !== gen) return
      if (rec.abort.signal.aborted && rec.status !== 'superseded') {
        rec.status = 'stopped'
      } else if (rec.status !== 'superseded') {
        rec.status = 'completed'
        rec.resultText = stringifyForResult(result)
      }
    } catch (e) {
      if (rec.gen !== gen) return
      if (rec.status === 'running' && rec.errorText) rec.status = 'errored'
      else if (rec.abort.signal.aborted && rec.status === 'running') rec.status = 'stopped'
      else if (rec.status === 'running') {
        rec.status = 'errored'
        rec.errorText = errMsg(e)
      }
    } finally {
      clearInterval(watchdog)
      if (rec.gen !== gen) return
      touch(rec)
      emitWorkflow(rec)
      const reportedText = rec.reported.length ? `\n\nReported items (${rec.reported.length}):\n${rec.reported.map((r) => JSON.stringify(r)).join('\n')}` : ''
      const artifactsText = rec.artifacts.length ? `\n\nArtifacts:\n${rec.artifacts.map((a) => `- ${a.id} (${a.kind}${a.version ? ` v${a.version}` : ''}${a.path ? ` ${a.path}` : ''}${a.primary ? ' primary' : ''})`).join('\n')}` : ''
      const phasesText = rec.phases.length ? `\n\nPhases: ${rec.phases.join(' → ')}` : ''
      const body = rec.status === 'completed' ? `${rec.resultText ?? '(no return value)'}${reportedText}${artifactsText}${phasesText}` : rec.status === 'stopped' ? `Workflow stopped.${phasesText}${reportedText}${artifactsText}` : rec.status === 'superseded' ? `Workflow superseded by a newer run.${phasesText}${reportedText}${artifactsText}` : `Workflow errored: ${rec.errorText ?? 'unknown error'}${phasesText}${reportedText}${artifactsText}`
      rec.resultText = rec.status === 'completed' ? rec.resultText : body
      notifyOwner(rec, `<workflow-notification>\nrun: ${rec.id}\nname: ${rec.name}\nstatus: ${rec.status}\nscript_path: ${rec.scriptPath}\n${body}\n</workflow-notification>`, `سير العمل «${rec.name}» ${rec.status === 'completed' ? 'اكتمل' : rec.status === 'stopped' ? 'توقّف' : rec.status === 'superseded' ? 'استُبدل بنسخة أحدث' : 'انتهى بخطأ'}`)
    }
  })()
  rec.promise = promise
  return promise
}

function slugOf(name: string): string {
  return name.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'workflow'
}

const SOURCE_CAP_BYTES = 1024 * 1024

function readScriptFile(p: string): { source: string } | { error: string } {
  if (!existsSync(p)) return { error: `script file not found: ${p}` }
  let st: ReturnType<typeof statSync>
  try { st = statSync(p) } catch (e) { return { error: `cannot stat script file ${p}: ${errMsg(e)}` } }
  if (!st.isFile()) return { error: `script path is not a file: ${p}` }
  if (st.size > SOURCE_CAP_BYTES) return { error: `script file exceeds 1 MiB cap: ${p}` }
  return { source: readFileSync(p, 'utf8') }
}

function sourceTooBig(text: string): boolean {
  return Buffer.byteLength(text, 'utf8') > SOURCE_CAP_BYTES
}

function loadScriptSource(ctx: ToolContext, input: { script?: unknown; path?: unknown }): { source: string; scriptPath: string } | { error: string } {
  const hasScript = typeof input.script === 'string' && input.script.length > 0
  const hasPath = typeof input.path === 'string' && input.path.length > 0
  if (hasScript === hasPath) return { error: 'pass exactly one of script or path' }
  if (hasPath) {
    const p = resolvePath(ctx.cwd(), String(input.path))
    const read = readScriptFile(p)
    if ('error' in read) return read
    return { source: read.source, scriptPath: p }
  }
  if (sourceTooBig(String(input.script))) return { error: 'script exceeds 1 MiB cap' }
  const name = `draft-${Date.now().toString(36)}`
  const draftsDir = join(ctx.cwd(), '.agent', 'workflow-drafts')
  mkdirSync(draftsDir, { recursive: true })
  const p = join(draftsDir, `${name}.ts`)
  const tmp = `${p}.tmp-${process.pid}`
  writeFileSync(tmp, String(input.script), 'utf8')
  renameSync(tmp, p)
  return { source: String(input.script), scriptPath: p }
}

interface SavedMeta {
  name: string
  description: string
  whenToUse?: string
  args: Array<{ name: string; type: string; required?: boolean; default?: string }>
  body: string
}

function parseSavedWorkflow(raw: string, fallbackName: string): SavedMeta {
  const meta: SavedMeta = { name: fallbackName, description: '', args: [], body: raw }
  const m = /\/\*\s*pilot-workflow([\s\S]*?)\*\//.exec(raw)
  if (!m) return meta
  meta.body = raw.slice(m.index + m[0].length).replace(/^\s*\n/, '')
  let currentArg: SavedMeta['args'][number] | null = null
  for (const line of m[1].split(/\r?\n/)) {
    const t = line.trim()
    if (t.startsWith('- name:')) {
      currentArg = { name: t.slice('- name:'.length).trim(), type: 'string' }
      meta.args.push(currentArg)
      continue
    }
    if (!t) continue
    const kv = /^([A-Za-z_-]+):\s*(.*)$/.exec(t)
    if (!kv) continue
    const v = kv[2].trim()
    if (currentArg && /^\s/.test(line)) {
      if (kv[1] === 'type') currentArg.type = v
      else if (kv[1] === 'required') currentArg.required = v === 'true'
      else if (kv[1] === 'default') currentArg.default = v
      continue
    }
    if (kv[1] === 'name') meta.name = v
    else if (kv[1] === 'description') meta.description = v
    else if (kv[1] === 'when_to_use' || kv[1] === 'whenToUse') meta.whenToUse = v
  }
  return meta
}

function savedWorkflowsDirs(ctx: ToolContext): Array<{ dir: string; scope: 'project' | 'global' }> {
  const dirs: Array<{ dir: string; scope: 'project' | 'global' }> = [{ dir: join(ctx.cwd(), '.agent', 'workflows'), scope: 'project' }]
  try {
    const app = (electronPkg as unknown as { app?: { getPath: (n: string) => string } }).app
    if (app?.getPath) dirs.push({ dir: join(app.getPath('userData'), 'workflows'), scope: 'global' })
  } catch {}
  return dirs
}

function findSavedWorkflow(ctx: ToolContext, name: string): { meta: SavedMeta; path: string; scope: string } | null {
  const file = `${slugOf(name)}.dwf.ts`
  for (const d of savedWorkflowsDirs(ctx)) {
    const p = join(d.dir, file)
    const read = readScriptFile(p)
    if ('source' in read) {
      const meta = parseSavedWorkflow(read.source, name)
      return { meta, path: p, scope: d.scope }
    }
  }
  return null
}

function validateSavedArgs(meta: SavedMeta, provided: Record<string, unknown>): { args: Record<string, unknown> } | { error: string } {
  const out: Record<string, unknown> = { ...provided }
  for (const decl of meta.args) {
    const v = out[decl.name]
    if (v === undefined) {
      if (decl.default !== undefined) {
        out[decl.name] = decl.type === 'number' ? Number(decl.default) : decl.type === 'boolean' ? decl.default === 'true' : decl.default
        continue
      }
      if (decl.required) return { error: `missing required workflow arg "${decl.name}"` }
      continue
    }
    if (decl.type === 'string' && typeof v !== 'string') return { error: `workflow arg "${decl.name}" must be a string` }
    if (decl.type === 'number' && (typeof v !== 'number' || !Number.isFinite(v))) return { error: `workflow arg "${decl.name}" must be a number` }
    if (decl.type === 'boolean' && typeof v !== 'boolean') return { error: `workflow arg "${decl.name}" must be a boolean` }
  }
  return { args: out }
}

function makeRec(partial: Partial<WorkflowRunRec> & Pick<WorkflowRunRec, 'name' | 'script' | 'scriptPath' | 'ownerSessionId' | 'ctx'>): WorkflowRunRec {
  const now = Date.now()
  return {
    id: uid('dwf_'),
    status: 'running',
    args: {},
    resultText: undefined,
    errorText: undefined,
    reported: [],
    artifacts: [],
    phases: [],
    logs: [],
    pendingHoles: [],
    pendingQuestions: [],
    journal: new Map(),
    replay: false,
    cacheOpen: true,
    maxConcurrency: 0,
    abort: new AbortController(),
    inFlight: 0,
    lastActivity: now,
    createdAt: now,
    updatedAt: now,
    promise: null,
    gen: 0,
    persistedAt: 0,
    ...partial
  }
}

function findHoleInRange(src: string, lo: number, hi: number, holeName: string): { start: number; end: number; typeExpr: string } | null {
  let i = lo
  const isIdent = (c: string | undefined): boolean => !!c && /[A-Za-z0-9_$]/.test(c)
  while (i < hi) {
    const c = src[i]
    if (c === "'" || c === '"') { i = skipQuoted(src, i); continue }
    if (c === '`') {
      const t = scanTemplate(src, i)
      for (const e of t.exprs) {
        const found = findHoleInRange(src, e.start, Math.min(e.end, hi), holeName)
        if (found) return found
      }
      i = t.end
      continue
    }
    if (c === '/' && (src[i + 1] === '/' || src[i + 1] === '*')) { i = skipComment(src, i); continue }
    if (c === '/' && regexAllowedBefore(src, i)) { i = skipRegexLiteral(src, i); continue }
    if (!isIdent(src[i - 1]) && src[i - 1] !== '.' && src.startsWith('hole', i) && !isIdent(src[i + 4])) {
      let j = skipWsAndComments(src, i + 4)
      let typeExpr = ''
      let paren = -1
      if (src[j] === '<') {
        const scanned = scanBalancedAngle(src, j)
        if (scanned) {
          typeExpr = scanned.text.trim()
          let k = skipWsAndComments(src, scanned.end)
          if (src[k] === '(') paren = k
        }
      } else if (src[j] === '(') paren = j
      if (paren >= 0) {
        let k = skipWsAndComments(src, paren + 1)
        if (src[k] === "'" || src[k] === '"' || src[k] === '`') {
          const q = src[k]
          const e = skipQuoted(src, k)
          const lit = src.slice(k + 1, Math.max(k + 1, e - 1))
          if (lit === holeName && !(q === '`' && lit.includes('${'))) {
            const end = scanBalancedParen(src, paren)
            if (end > 0) return { start: i, end, typeExpr }
          }
        }
      }
      i += 4
      continue
    }
    i++
  }
  return null
}

function findHoleSite(source: string, holeName: string): { start: number; end: number; typeExpr: string } | null {
  return findHoleInRange(source, 0, source.length, holeName)
}

function getRun(id: string): WorkflowRunRec | undefined {
  ensureRunsLoaded()
  return runs.get(id)
}

function runSnapshot(rec: WorkflowRunRec) {
  return {
    run_id: rec.id,
    name: rec.name,
    status: rec.status,
    script_path: rec.scriptPath,
    resumed_from: rec.resumedFrom ?? null,
    phases: rec.phases,
    reported_count: rec.reported.length,
    artifacts: rec.artifacts,
    pending_holes: rec.pendingHoles.map((h) => ({ hole_id: h.id, name: h.name, prompt: h.prompt })),
    pending_questions: rec.pendingQuestions.map((q) => ({ question_id: q.id, agent: q.agentName, question: q.question })),
    result: rec.status === 'completed' ? rec.resultText ?? null : null,
    error: rec.errorText ?? null,
    logs: rec.logs.slice(-40)
  }
}

function resolveModelForRun(ctx: ToolContext, raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  const clean = raw.trim().replace(/\$[a-z]+$/i, '')
  if (clean.includes('/')) return clean
  for (const p of listProviders() as Array<{ id: string; models?: Array<{ id: string }> }>) {
    if ((p.models ?? []).some((m) => m.id === clean)) return `${p.id}/${clean}`
  }
  const owner = getSession(ctx.sessionId)
  const pid = owner?.model?.providerId ?? ctx.settings().defaultModel?.providerId
  return pid ? `${pid}/${clean}` : clean
}

export const workflowTools: Tool[] = [
  {
    name: 'create_workflow',
    description: `Start a dynamic workflow run in the background. Only an explicit user request naming workflow as the means makes this mandatory (however small the task); otherwise use spawn_agent or direct work. Before writing a script, load the dynamic-workflows skill with skill_read — it carries the whole authoring contract (facade, topology, phases, holes, artifacts). The run starts in the background; do not poll it — the completion notification arrives on its own with the final return value and every reported item. Fields: pass exactly one source — script (inline; saved to a draft file the result names), path (a script file; the usual form after a diagnostic), or saved {name, args} (a workflow saved with save_workflow). Optional: name (label in the user's language), max_concurrency (only when the user asks to limit parallelism), subagent_model (only when the user asks for a specific model, as providerId/modelId or a bare id).`,
    schema: schema(
      {
        name: { type: 'string', description: 'Short label for the run in the user\'s language' },
        script: { type: 'string', description: 'Inline workflow script (TypeScript against the facade: agent/phase/log/report/hole/channel/future/files/git/world/artifact/model)' },
        path: { type: 'string', description: 'Path to a workflow script file, relative to the working directory or absolute' },
        saved: {
          type: 'object',
          description: 'Run a saved workflow by name',
          properties: {
            name: { type: 'string', description: 'Saved workflow name' },
            args: { type: 'object', description: 'Arguments validated against the saved declaration' }
          }
        },
        args: { type: 'object', description: 'Arguments for a saved workflow loaded by path (its /* pilot-workflow block declares them)' },
        max_concurrency: { type: 'integer', minimum: 1, description: 'Upper bound on how many subagents work at once; only when the user asks' },
        subagent_model: { type: 'string', description: 'Model the subagents run on as providerId/modelId or bare model id; only when the user asked for a specific model' }
      }
    ),
    async run(i, ctx) {
      const savedInput = (i.saved ?? null) as { name?: unknown; args?: unknown } | null
      let source: string
      let scriptPath: string
      let args: Record<string, unknown> = {}
      let runName = String(i.name ?? '').trim()
      if (savedInput) {
        const sname = String(savedInput.name ?? '').trim()
        if (!sname) return fail('saved.name is required')
        const found = findSavedWorkflow(ctx, sname)
        if (!found) return fail(`saved workflow "${sname}" not found. Use list_saved_workflows to see what exists.`)
        const provided = (savedInput.args && typeof savedInput.args === 'object' ? savedInput.args : {}) as Record<string, unknown>
        const checked = validateSavedArgs(found.meta, provided)
        if ('error' in checked) return fail(checked.error)
        args = checked.args
        source = found.meta.body
        scriptPath = found.path
        if (!runName) runName = found.meta.name
      } else if (typeof i.path === 'string' && i.path) {
        const loaded = loadScriptSource(ctx, { path: i.path })
        if ('error' in loaded) return fail(loaded.error)
        source = stripSavedHeader(loaded.source)
        scriptPath = loaded.scriptPath
        const meta = parseSavedWorkflow(loaded.source, runName || 'workflow')
        const provided = (i.args && typeof i.args === 'object' ? i.args : {}) as Record<string, unknown>
        const checked = validateSavedArgs(meta, provided)
        if ('error' in checked) return fail(checked.error)
        args = checked.args
        if (!runName) runName = meta.name
      } else if (typeof i.script === 'string' && i.script) {
        const loaded = loadScriptSource(ctx, { script: i.script })
        if ('error' in loaded) return fail(loaded.error)
        source = loaded.source
        scriptPath = loaded.scriptPath
        if (!runName) runName = 'workflow'
      } else {
        return fail('pass exactly one source: script, path, or saved {name, args}')
      }
      const diags = validateWorkflowScript(source)
      if (diags.length) {
        return fail(`Workflow did not compile — nothing ran. Edit ${scriptPath} and resubmit with path:\n${formatDiagnostics(diags, scriptPath)}`)
      }
      const rec = makeRec({
        name: runName,
        script: source,
        scriptPath,
        args,
        ownerSessionId: ctx.sessionId,
        ctx,
        callId: ctx.callId,
        maxConcurrency: typeof i.max_concurrency === 'number' && i.max_concurrency > 0 ? Math.floor(i.max_concurrency) : 0,
        subagentModel: resolveModelForRun(ctx, i.subagent_model)
      })
      runs.set(rec.id, rec)
      void startRun(rec)
      return ok(`Workflow run started in the background.\nrun_id: ${rec.id}\nname: ${rec.name}\nscript_path: ${scriptPath}\nDo not poll it: the completion notification arrives on its own with the final return value and every reported item.`)
    }
  },
  {
    name: 'amend_workflow',
    description: 'Revise an existing workflow run (errored, stopped, completed, or still running). Starts a new run that supersedes the old one and imports its finished work as a cache, so only what changed is paid for again. Edit the run\'s script file first and pass path (the usual form); a file whose bytes did not change is refused as script_unchanged unless this call also changes max_concurrency or subagent_model. Fields left omitted keep the predecessor\'s value; pass null for max_concurrency/subagent_model to clear them. A call with only run_id plus a setting, against a run still going, retunes it in place. Do not poll the new run.',
    schema: schema(
      {
        run_id: { type: 'string', description: 'Run to amend, from a create_workflow result or get_workflow_run' },
        path: { type: 'string', description: 'Edited script file (the run\'s script_path)' },
        script: { type: 'string', description: 'Whole revised script inline (saved to a draft file the result names)' },
        name: { type: 'string', description: 'New display label; defaults to the predecessor\'s' },
        max_concurrency: { type: 'integer', minimum: 1, description: 'New concurrency bound; omit to keep, null to remove' },
        subagent_model: { type: 'string', description: 'New subagent model as providerId/modelId or bare id; omit to keep, null to put back on the session model' }
      },
      ['run_id']
    ),
    async run(i, ctx) {
      const old = getRun(String(i.run_id ?? ''))
      if (!old) return fail(`workflow run "${String(i.run_id ?? '')}" not found`)
      if (old.status === 'superseded') {
        const successor = [...runs.values()].filter((r) => r.resumedFrom === old.id).sort((a, b) => b.createdAt - a.createdAt)[0]
        return fail(`run ${old.id} was superseded${successor ? ` by ${successor.id}` : ''} — amend that newer run instead, so two amendments never race from one predecessor`)
      }
      const hasPath = typeof i.path === 'string' && i.path.length > 0
      const hasScript = typeof i.script === 'string' && i.script.length > 0
      if (hasPath && hasScript) return fail('pass path or script, never both')
      const settingsOnly = !hasPath && !hasScript
      const newMax = 'max_concurrency' in i ? (i.max_concurrency === null ? 0 : Math.floor(Number(i.max_concurrency)) || 0) : old.maxConcurrency
      const newModel = 'subagent_model' in i ? (i.subagent_model === null ? null : resolveModelForRun(ctx, i.subagent_model)) : old.subagentModel
      if (settingsOnly && old.status === 'running') {
        old.maxConcurrency = newMax
        old.subagentModel = newModel
        touch(old)
        ;(old as unknown as { __semaphore?: Semaphore }).__semaphore?.pump()
        emitWorkflow(old)
        return ok(`Workflow ${old.id} retuned in place (max_concurrency=${newMax || 'unlimited'}, subagent_model=${newModel ?? 'session model'}). Nothing was stopped or re-run.`)
      }
      let source = old.script
      let scriptPath = old.scriptPath
      let loadedRaw = ''
      if (hasPath || hasScript) {
        const loaded = loadScriptSource(ctx, hasPath ? { path: i.path } : { script: i.script })
        if ('error' in loaded) return fail(loaded.error)
        loadedRaw = loaded.source
        source = stripSavedHeader(loaded.source)
        scriptPath = loaded.scriptPath
        const unchanged = hashOf(source) === hashOf(old.script)
        if (unchanged && !settingsOnly && newMax === old.maxConcurrency && newModel === old.subagentModel)
          return fail('script_unchanged: the file bytes equal what the run ran — your edit did not land. Nothing was stopped and nothing was created.')
      }
      if (hasPath || hasScript) {
        const meta = parseSavedWorkflow(loadedRaw, old.name)
        if (meta.args.length) {
          const checked = validateSavedArgs(meta, old.args)
          if ('error' in checked) return fail(checked.error)
        }
      }
      const diags = validateWorkflowScript(source)
      if (diags.length) return fail(`Amendment did not compile — nothing was stopped and nothing was started. Edit ${scriptPath} and call amend_workflow again with path:\n${formatDiagnostics(diags, scriptPath)}`)
      const wasRunning = old.status === 'running'
      if (wasRunning) {
        old.status = 'superseded'
        old.abort.abort()
        rejectPending(old, new Error('__wf_restart'))
        touch(old)
        emitWorkflow(old)
      }
      const rec = makeRec({
        name: String(i.name ?? '').trim() || old.name,
        script: source,
        scriptPath,
        args: old.args,
        ownerSessionId: ctx.sessionId,
        ctx,
        callId: ctx.callId,
        maxConcurrency: newMax,
        subagentModel: newModel,
        journal: new Map(old.journal),
        replay: true,
        resumedFrom: old.id
      })
      runs.set(rec.id, rec)
      void startRun(rec)
      return ok(`Workflow amended. ${wasRunning ? `Superseded run: ${old.id}` : `Previous run: ${old.id} (${old.status})`}\nNew run_id: ${rec.id}\nscript_path: ${scriptPath}\nFinished work imports from the old run's cache (named subagents matched by name, asks by byte-identical instructions). Do not poll it.`)
    }
  },
  {
    name: 'fill_workflow_hole',
    description: 'Write the body of a hole a workflow run is waiting at. The body is spliced into the run\'s script at the hole site, so it sees every binding declared before the hole in the script, and returns the hole\'s value (or ends in a new tail hole). The run restarts from its journal (finished asks and world reads replay at zero tokens) and reaches the filled body in place. Diagnostics mean nothing was spliced and the hole still waits. The run keeps its id.',
    schema: schema(
      {
        run_id: { type: 'string', description: 'Run waiting at the hole' },
        hole_id: { type: 'string', description: 'Site id from the notification (hole#xxxxxxxx)' },
        script: { type: 'string', description: 'Body statements only — no hole(...) call, no arrow wrapper' },
        path: { type: 'string', description: 'File holding the body statements (after an edit)' }
      },
      ['run_id', 'hole_id']
    ),
    async run(i, ctx) {
      ensureRunsLoaded()
      const rec = getRun(String(i.run_id ?? ''))
      if (!rec) return fail(`workflow run "${String(i.run_id ?? '')}" not found`)
      const hole = rec.pendingHoles.find((h) => h.id === String(i.hole_id ?? ''))
      if (!hole) return fail(`hole_not_waiting: run ${rec.id} is not waiting at "${String(i.hole_id ?? '')}" (filled, not yet reached, or unknown id). Resume a stopped run first and the hole asks again.`)
      if (typeof i.path === 'string' && i.path && typeof i.script === 'string' && i.script) return fail('pass path or script, never both')
      let bodySource: string
      if (typeof i.path === 'string' && i.path) {
        const p = resolvePath(ctx.cwd(), i.path)
        if (!underDir(ctx.cwd(), p)) return fail(`fill file escapes the workspace: ${p}`)
        const read = readScriptFile(p)
        if ('error' in read) return fail(read.error)
        bodySource = read.source
      } else if (typeof i.script === 'string' && i.script) {
        if (sourceTooBig(i.script)) return fail('hole body exceeds 1 MiB cap')
        bodySource = i.script
      } else return fail('pass script or path with the hole body')
      try {
        compileWorkflowScript(bodySource)
      } catch (e) {
        return fail(`Fill did not compile — nothing was spliced and the hole still waits. Fix the body and resubmit:\n${errMsg(e)}`)
      }
      const site = findHoleSite(rec.script, hole.name)
      if (!site) return fail(`hole_not_waiting: no hole site for "${hole.name}" remains in the run's script (already filled?)`)
      const replacement = `(async () => { const __v = await (async () => {\n${bodySource}\n})(); __validateHole(${JSON.stringify(site.typeExpr)}, __v, ${JSON.stringify(hole.name)}); return __v; })()`
      const newScript = rec.script.slice(0, site.start) + replacement + rec.script.slice(site.end)
      const diags = validateWorkflowScript(newScript)
      if (diags.length) {
        return fail(`Fill did not compile against the whole script — nothing was spliced and the hole still waits. Fix the body and resubmit:\n${formatDiagnostics(diags, rec.scriptPath)}`)
      }
      const phasesBefore = [...rec.phases]
      rec.script = newScript
      let writeNote = ''
      if (rec.scriptPath && existsSync(rec.scriptPath)) {
        if (underDir(ctx.cwd(), resolvePath(ctx.cwd(), rec.scriptPath))) {
          try { writeFileSync(rec.scriptPath, newScript, 'utf8') } catch (e) { writeNote = `\nWarning: could not update ${rec.scriptPath} on disk (${errMsg(e)}) — the in-memory script has the fill, the file does not.` }
        } else writeNote = `\nNote: ${rec.scriptPath} is outside the workspace, so the filled script was not written back to it.`
      }
      const addedPhases = [...bodySource.matchAll(/\bphase\s*\(\s*(['"`])((?:(?!\1)[\s\S])*?)\1/g)].map((x) => x[2]).filter((n) => !phasesBefore.includes(n))
      rejectPending(rec, new Error('__wf_restart'))
      rec.gen++
      rec.abort.abort()
      rec.abort = new AbortController()
      rec.ctx = ctx
      rec.ownerSessionId = ctx.sessionId
      rec.callId = ctx.callId
      rec.replay = true
      rec.cacheOpen = true
      rec.errorText = undefined
      void startRun(rec)
      return ok(`Hole ${hole.id} ("${hole.name}") spliced into run ${rec.id} at its site; the run restarted from its journal and reached the filled body in place.${addedPhases.length ? `\nPhases added: ${addedPhases.join(', ')}` : ''}\nscript_path: ${rec.scriptPath}${writeNote}`)
    }
  },
  {
    name: 'get_workflow_run',
    parallel: true,
    description: 'Instant snapshot of a workflow run: status (completed/errored/stopped/running/superseded), script_path, phases, reported count, artifacts, pending holes and questions, result or error. Never waits.',
    schema: schema({ run_id: { type: 'string', description: 'Run id from create_workflow or a notification' } }, ['run_id']),
    async run(i) {
      const rec = getRun(String(i.run_id ?? ''))
      if (!rec) return fail(`workflow run "${String(i.run_id ?? '')}" not found`)
      return ok(JSON.stringify(runSnapshot(rec), null, 2))
    }
  },
  {
    name: 'list_workflow_runs',
    parallel: true,
    description: 'List this app\'s workflow runs (id, name, status, script path), newest first.',
    schema: schema({}),
    async run() {
      ensureRunsLoaded()
      const all = [...runs.values()].sort((a, b) => b.createdAt - a.createdAt)
      if (!all.length) return ok('No workflow runs yet.')
      return ok(all.map((r) => `- ${r.id} · ${r.name} · ${r.status} · ${r.scriptPath}`).join('\n'))
    }
  },
  {
    name: 'resume_workflow_run',
    description: 'Resume a stopped workflow run unchanged. Recorded world reads and named-subagent asks replay from the journal at zero tokens where they match. An errored run refuses (replaying it would fail the same way) — amend it instead with amend_workflow.',
    schema: schema({ run_id: { type: 'string', description: 'Stopped run id' } }, ['run_id']),
    async run(i, ctx) {
      const rec = getRun(String(i.run_id ?? ''))
      if (!rec) return fail(`workflow run "${String(i.run_id ?? '')}" not found`)
      if (rec.status === 'errored') return fail(`run ${rec.id} errored — replaying it would fail the same way. Edit its script (${rec.scriptPath}) and call amend_workflow with run_id and path.`)
      if (rec.status === 'running') return fail(`run ${rec.id} is still running`)
      if (rec.status === 'completed' || rec.status === 'superseded') return fail(`run ${rec.id} is ${rec.status} and cannot be resumed; amend it to change it`)
      try { rec.abort.abort() } catch {}
      rec.abort = new AbortController()
      rec.gen++
      rec.replay = true
      rec.ctx = ctx
      rec.ownerSessionId = ctx.sessionId
      rec.callId = ctx.callId
      rec.errorText = undefined
      void startRun(rec)
      return ok(`Workflow run ${rec.id} resumed in the background (replay from journal where calls match). Do not poll it.`)
    }
  },
  {
    name: 'stop_workflow',
    description: 'Stop a running workflow run. Reported items and artifacts are kept and delivered with the stopped notification; the run can be resumed unchanged with resume_workflow_run.',
    schema: schema({ run_id: { type: 'string', description: 'Run id to stop' } }, ['run_id']),
    async run(i) {
      const rec = getRun(String(i.run_id ?? ''))
      if (!rec) return fail(`workflow run "${String(i.run_id ?? '')}" not found`)
      if (rec.status !== 'running') return ok(`run ${rec.id} is not running (status: ${rec.status})`)
      rec.status = 'stopped'
      rec.abort.abort()
      rejectPending(rec, new Error('__wf_restart'))
      touch(rec)
      emitWorkflow(rec)
      return ok(`Workflow run ${rec.id} stopped. Resume it unchanged with resume_workflow_run, or amend it.`)
    }
  },
  {
    name: 'resolve_workflow_question',
    description: 'Answer a subagent escalation from a workflow run. Question ids look like dwfq_... and arrive in <workflow-question> notifications and get_workflow_run pending_questions. Your text becomes the result of the subagent\'s own call, verbatim, and it continues its turn from there.',
    schema: schema(
      {
        question_id: { type: 'string', description: 'Escalation id (dwfq_...)' },
        answer: { type: 'string', description: 'The answer, written for the subagent' }
      },
      ['question_id', 'answer']
    ),
    async run(i) {
      ensureRunsLoaded()
      for (const rec of runs.values()) {
        const q = rec.pendingQuestions.find((x) => x.id === String(i.question_id ?? ''))
        if (q) {
          const answer = String(i.answer ?? '')
          if (answer.length > 256 * 1024) return fail('answer exceeds 256 KB cap')
          q.resolve(answer)
          return ok(`Escalation ${q.id} answered; subagent "${q.agentName || '(anonymous)'}" in run ${rec.id} continues.`)
        }
      }
      return fail(`no pending escalation with id "${String(i.question_id ?? '')}"`)
    }
  },
  {
    name: 'save_workflow',
    description: 'Save a workflow script with its metadata so it can run again by name through create_workflow saved {name, args}. Never call unsolicited: saving writes a file into the user\'s repository — call only after the user agrees or asks directly ("save this workflow"). Saving over an existing name replaces it. scope: "project" when the script references this repository, "global" when it depends on nothing in the project. args: name exactly the values that would change between runs (type string|number|boolean|json, optional required/default).',
    schema: schema(
      {
        name: { type: 'string', description: 'File-safe identifier (letters, digits, dot, dash, underscore)' },
        description: { type: 'string', description: 'One line: what the workflow does, for whoever lists it later' },
        when_to_use: { type: 'string', description: 'When to reach for this workflow' },
        scope: { type: 'string', enum: ['project', 'global'], description: 'project = references this repository; global = project-independent' },
        script: { type: 'string', description: 'Script body only (no metadata block)' },
        script_path: { type: 'string', description: 'Draft file to save without re-emitting it' },
        args: { type: 'array', items: { type: 'object' }, description: 'Declared arguments: [{name, type, required?, default?}]' }
      },
      ['name', 'description', 'scope']
    ),
    async run(i, ctx) {
      const name = String(i.name ?? '').trim()
      if (!name || !/^[A-Za-z0-9._-]+$/.test(name)) return fail(`invalid workflow name "${name}"`)
      const hasScript = typeof i.script === 'string' && i.script.length > 0
      const hasPath = typeof i.script_path === 'string' && i.script_path.length > 0
      if (hasScript === hasPath) return fail('pass exactly one of script or script_path')
      let body: string
      if (hasPath) {
        const p = resolvePath(ctx.cwd(), String(i.script_path))
        const read = readScriptFile(p)
        if ('error' in read) return fail(read.error)
        body = stripSavedHeader(read.source)
      } else {
        if (sourceTooBig(String(i.script))) return fail('script exceeds 1 MiB cap')
        body = String(i.script)
      }
      const diags = validateWorkflowScript(body)
      if (diags.length) return fail(`Workflow did not compile — nothing was written:\n${formatDiagnostics(diags, name)}`)
      const scope = i.scope === 'global' ? 'global' : 'project'
      const dir = scope === 'global' ? savedWorkflowsDirs(ctx).find((d) => d.scope === 'global')?.dir : savedWorkflowsDirs(ctx).find((d) => d.scope === 'project')?.dir
      if (!dir) return fail('global workflows directory unavailable in this host')
      mkdirSync(dir, { recursive: true })
      const target = join(dir, `${slugOf(name)}.dwf.ts`)
      const existed = existsSync(target)
      const headerVal = (v: unknown): string => String(v ?? '').replace(/\*\//g, '* /').replace(/\/\*/g, '/ *').replace(/[\r\n]+/g, ' ')
      const argLines = (Array.isArray(i.args) ? (i.args as unknown[]) : []).map((a) => {
        const o = a as Record<string, unknown>
        const parts = [`  - name: ${headerVal(o.name ?? '')}`, `    type: ${headerVal(o.type ?? 'string')}`]
        if (o.required === true) parts.push('    required: true')
        if (o.default !== undefined) parts.push(`    default: ${headerVal(o.default)}`)
        if (typeof o.description === 'string') parts.push(`    description: ${headerVal(o.description)}`)
        return parts.join('\n')
      })
      const header = [
        '/* pilot-workflow',
        `name: ${name}`,
        `description: ${headerVal(i.description ?? '')}`,
        ...(typeof i.when_to_use === 'string' && i.when_to_use ? [`when_to_use: ${headerVal(i.when_to_use)}`] : []),
        ...(argLines.length ? ['args:', ...argLines] : []),
        '*/',
        ''
      ].join('\n')
      const tmp = `${target}.tmp-${process.pid}`
      writeFileSync(tmp, `${header}${body.endsWith('\n') ? body : `${body}\n`}`, 'utf8')
      renameSync(tmp, target)
      return ok(`Saved workflow "${name}" (${scope}) to ${target}${existed ? ' (replaced existing)' : ''}. Run it with create_workflow saved {name: "${name}", args: {...}}.`)
    }
  },
  {
    name: 'list_saved_workflows',
    parallel: true,
    description: 'List saved workflows (project .agent/workflows and global) with name, description and declared args. Check here before writing a workflow from scratch: a saved workflow the user kept beats a rebuilt one.',
    schema: schema({}),
    async run(_i, ctx) {
      const out: string[] = []
      for (const d of savedWorkflowsDirs(ctx)) {
        let files: string[] = []
        try {
          files = readdirSync(d.dir).filter((f) => f.endsWith('.dwf.ts')).sort()
        } catch {
          continue
        }
        for (const f of files) {
          try {
            const fp = join(d.dir, f)
            if (statSync(fp).size > SOURCE_CAP_BYTES) continue
            const meta = parseSavedWorkflow(readFileSync(fp, 'utf8'), f.replace(/\.dwf\.ts$/, ''))
            out.push(`- ${meta.name} [${d.scope}]${meta.description ? `: ${meta.description}` : ''}${meta.args.length ? ` (args: ${meta.args.map((a) => a.name).join(', ')})` : ''}`)
          } catch {}
        }
      }
      return ok(out.length ? `Saved workflows:\n${out.join('\n')}` : 'No saved workflows yet.')
    }
  },
  {
    name: 'eval_workflow_snippet',
    description: 'Compile and run a small workflow snippet synchronously and return the result in this call. Nothing persists: no journal, no run. For testing fixed logic (what a glob returns, whether a grep pattern overruns its cap, how a gate parses output) before committing it to a workflow — the non-subagent part only: files.*, git.*, world.run, log, channel, future. agent()/report()/artifact.*/hole()/phase() do not exist here. Pass code inline or path to a file; timeoutMs default 60000, max 600000. Risky world.run commands are refused outright in every mode, never confirmed; the snippet itself prompts in ask/edit modes only — unprompted in guarded/full, denied in plan. Host-access tokens (process, globalThis, eval, constructor and similar) are rejected by the snippet scanner.',
    schema: schema(
      {
        code: { type: 'string', description: 'Snippet source (plain interfaces, top-level await, final return)' },
        path: { type: 'string', description: 'File holding the snippet, read whole' },
        timeoutMs: { type: 'integer', minimum: 1, description: 'Wall clock for the whole snippet in milliseconds (default 60000, max 600000)' }
      }
    ),
    async run(i, ctx) {
      const hasCode = typeof i.code === 'string' && i.code.length > 0
      const hasPath = typeof i.path === 'string' && i.path.length > 0
      if (hasCode === hasPath) return fail('pass exactly one of code or path')
      let source: string
      if (hasPath) {
        const p = resolvePath(ctx.cwd(), String(i.path))
        const read = readScriptFile(p)
        if ('error' in read) return fail(read.error)
        source = read.source
      } else {
        if (sourceTooBig(String(i.code))) return fail('snippet exceeds 1 MiB cap')
        source = String(i.code)
      }
      const diags = validateWorkflowScript(source, { snippet: true })
      if (diags.length) return fail(`Snippet did not compile — nothing ran:\n${diags.map((d) => `L${d.line}:C${d.column} ${d.message}`).join('\n')}`)
      const timeoutMs = Math.min(Math.max(1, Math.floor(Number(i.timeoutMs) || 60_000)), 600_000)
      const rec = makeRec({
        name: 'eval-snippet',
        script: source,
        scriptPath: hasPath ? String(i.path) : '(inline snippet)',
        ownerSessionId: ctx.sessionId,
        ctx,
        callId: ctx.callId
      })
      rec.id = `dwfeval-${uid('')}`
      const execPromise = executeScript(rec, source, { snippet: true })
      let timer: ReturnType<typeof setTimeout> | undefined
      const result = await Promise.race([
        execPromise,
        new Promise<never>((_res, rej) => { timer = setTimeout(() => { rec.abort.abort(); rej(new Error(`snippet timed out after ${timeoutMs}ms`)) }, timeoutMs) })
      ]).finally(() => { if (timer) clearTimeout(timer) })
      const text = stringifyForResult(result)
      if (text.length > 256 * 1024) return fail('snippet result exceeds 256 KB — return a summary, not a dump')
      const logText = rec.logs.length ? `\n\nlog:\n${rec.logs.join('\n')}` : ''
      return ok(`${text}${logText}`)
    }
  }
]

function stripSavedHeader(raw: string): string {
  const m = /\/\*\s*pilot-workflow[\s\S]*?\*\//.exec(raw)
  if (!m) return raw
  return raw.slice(m.index + m[0].length).replace(/^\s*\n/, '')
}

export function listWorkflowRunsForTest() {
  return [...runs.values()]
}

export { BUILTIN_AGENTS }
