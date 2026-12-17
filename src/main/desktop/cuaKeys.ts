export const MAX_SYNTHETIC_TEXT_UTF16_UNITS = 1024
export const MAX_CLICK_COUNT = 3
export const MAX_SCROLL_AMOUNT = 100
export const MAX_KEY_CHORD_UTF8_BYTES = 128
export const MAX_KEY_CHORD_KEYS = 8

export const KEY_CHORD_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  return: 'enter',
  escape: 'esc',
  cmd: 'command',
  '⌘': 'command',
  option: 'alt',
  control: 'ctrl'
})

export const BROKER_KEY_CHORD_KEYS: ReadonlySet<string> = new Set([
  ...'abcdefghijklmnopqrstuvwxyz0123456789'.split(''),
  '=',
  '*',
  '-',
  ']',
  '[',
  "'",
  ';',
  '\\',
  ',',
  '/',
  '.',
  '`',
  'enter',
  'tab',
  'space',
  'backspace',
  'delete',
  'esc',
  'command',
  'win',
  'meta',
  'cmd',
  'super',
  'shift',
  'capslock',
  'alt',
  'ctrl',
  'help',
  'home',
  'pageup',
  'forwarddelete',
  'end',
  'pagedown',
  'left',
  'right',
  'down',
  'up',
  ...Array.from({ length: 16 }, (_, index) => `f${index + 1}`)
])

export const KEY_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  return: 'return',
  enter: 'return',
  kp_enter: 'return',
  control_l: 'ctrl',
  control_r: 'ctrl',
  control: 'ctrl',
  ctrl: 'ctrl',
  alt_l: 'alt',
  alt_r: 'alt',
  alt: 'alt',
  shift_l: 'shift',
  shift_r: 'shift',
  shift: 'shift',
  escape: 'esc',
  esc: 'esc',
  prior: 'pageup',
  next: 'pagedown',
  period: '.',
  comma: ',',
  slash: '/',
  minus: '-',
  equal: '='
})

export function normalizeKeyChord(chord: string, platform: string): string {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of typeof chord === 'string' ? chord.split('+') : []) {
    const token = raw.trim()
    const lower = token.toLowerCase()
    if (!lower) continue
    const mapped =
      lower === 'super_l' || lower === 'super_r' || lower === 'super' || lower === 'meta_l' || lower === 'meta_r' || lower === 'meta'
        ? platform === 'darwin'
          ? 'cmd'
          : platform === 'win32'
            ? 'win'
            : 'super'
        : KEY_ALIASES[lower] ?? lower
    if (!seen.has(mapped)) {
      seen.add(mapped)
      out.push(mapped)
    }
  }
  return out.join('+')
}

export interface KeyChordVerdict {
  ok: boolean
  chord: string
  error?: string
  token?: string
}

export function validateKeyChord(value: string, _method: string): KeyChordVerdict {
  const chord = typeof value === 'string' ? value : ''
  if (!chord || chord.length > MAX_KEY_CHORD_UTF8_BYTES) {
    return {
      ok: false,
      chord,
      error: `key must contain 1..${MAX_KEY_CHORD_KEYS} keys and at most ${MAX_KEY_CHORD_UTF8_BYTES} UTF-8 bytes. action_sent=false.`
    }
  }
  const utf8Length = new TextEncoder().encode(chord).length
  const keys = chord
    .split('+')
    .map((key) => key.trim())
    .filter((key) => key && key.toLowerCase() !== 'none')
  if (utf8Length > MAX_KEY_CHORD_UTF8_BYTES || keys.length < 1 || keys.length > MAX_KEY_CHORD_KEYS) {
    return {
      ok: false,
      chord,
      error: `key must contain 1..${MAX_KEY_CHORD_KEYS} keys and at most ${MAX_KEY_CHORD_UTF8_BYTES} UTF-8 bytes. action_sent=false.`
    }
  }
  const deduped: string[] = []
  for (const key of keys) {
    const lowered = key.toLowerCase()
    const canonical = KEY_CHORD_ALIASES[lowered] ?? lowered
    if (!deduped.includes(canonical)) deduped.push(canonical)
  }
  const normalized = deduped
  const unknown = normalized.find((key) => !BROKER_KEY_CHORD_KEYS.has(key))
  if (unknown) {
    return { ok: false, chord, error: `key contains unsupported key token '${unknown}'. action_sent=false.`, token: unknown }
  }
  return { ok: true, chord: normalized.join('+') }
}

export interface SyntheticTextVerdict {
  ok: boolean
  text: string
  error?: string
}

function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true
      i++
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}

export function validateSyntheticText(value: string, _method: string): SyntheticTextVerdict {
  const text = typeof value === 'string' ? value : ''
  if (typeof value !== 'string') {
    return {
      ok: false,
      text,
      error: 'text must be a string. action_sent=false.'
    }
  }
  if (hasLoneSurrogate(text)) {
    return {
      ok: false,
      text,
      error: 'text contains an unpaired surrogate. action_sent=false.'
    }
  }
  if (text.length > MAX_SYNTHETIC_TEXT_UTF16_UNITS) {
    return {
      ok: false,
      text,
      error: `text exceeds ${MAX_SYNTHETIC_TEXT_UTF16_UNITS} UTF-16 code units; use an accessibility value-set or clipboard path for longer content.`
    }
  }
  return { ok: true, text }
}

export interface ScrollAmountVerdict {
  ok: boolean
  amount: number
  error?: string
}

export function validateScrollAmount(value: unknown): ScrollAmountVerdict {
  const amount = value === undefined ? 3 : value
  if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount < 0 || amount > MAX_SCROLL_AMOUNT) {
    return { ok: false, amount: 0, error: `scroll amount must be an integer from 0 to ${MAX_SCROLL_AMOUNT}.` }
  }
  return { ok: true, amount }
}

export interface ModifiersVerdict {
  ok: boolean
  chord: string
  error?: string
  token?: string
}

const MODIFIER_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  cmd: 'cmd',
  command: 'cmd',
  super: 'cmd',
  meta: 'cmd',
  shift: 'shift',
  opt: 'opt',
  option: 'opt',
  alt: 'opt',
  ctrl: 'ctrl',
  control: 'ctrl'
})

export function normalizeModifiers(value: unknown, _method: string): ModifiersVerdict {
  if (value === undefined || value === null) return { ok: true, chord: '' }
  if (typeof value !== 'string') {
    return {
      ok: false,
      chord: '',
      error: `modifiers must be a '+'-separated chord of cmd/shift/opt/ctrl. action_sent=false.`
    }
  }
  const raw = value
  const parts = raw
    .split('+')
    .map((p) => p.trim().toLowerCase())
    .filter((p) => p.length > 0 && p !== 'none')
  if (parts.length === 0) return { ok: true, chord: '' }
  const normalized: string[] = []
  const seen = new Set<string>()
  for (const part of parts) {
    const canonical = MODIFIER_ALIASES[part]
    if (!canonical) {
      return {
        ok: false,
        chord: '',
        error: `modifiers must be a '+'-separated chord of cmd/shift/opt/ctrl (got '${part}'). action_sent=false.`,
        token: part
      }
    }
    if (!seen.has(canonical)) {
      seen.add(canonical)
      normalized.push(canonical)
    }
  }
  const chord = normalized.join('+')
  if (chord.length > MAX_KEY_CHORD_UTF8_BYTES || normalized.length > MAX_KEY_CHORD_KEYS) {
    return {
      ok: false,
      chord: '',
      error: `modifiers must contain 1..${MAX_KEY_CHORD_KEYS} keys and at most ${MAX_KEY_CHORD_UTF8_BYTES} UTF-8 bytes. action_sent=false.`
    }
  }
  return { ok: true, chord }
}

export type SelectionType = 'text' | 'cursor_before' | 'cursor_after'

export interface TextRangeVerdict {
  ok: boolean
  range?: [number, number]
  error?: string
  code?: string
  matches?: number
}

export function resolveTextRange(
  elementValue: string | null | undefined,
  text: string | { start: number; length?: number },
  options?: { prefix?: string; suffix?: string; selectionType?: SelectionType }
): TextRangeVerdict {
  if (text && typeof text === 'object' && 'start' in text) {
    const start = text.start
    const length = text.length ?? 0
    if (!Number.isInteger(start) || start < 0 || !Number.isInteger(length) || length < 0) {
      return { ok: false, error: 'selectText range start and length must be non-negative integers', code: 'INVALID_APP' }
    }
    return { ok: true, range: [start, length] }
  }
  if (typeof text !== 'string' || text.length === 0) {
    return { ok: false, error: 'selectText requires the text to locate', code: 'INTERNAL' }
  }
  if (typeof elementValue !== 'string') {
    return {
      ok: false,
      error: 'selectText cannot locate text in element: the latest accessibility state exposed no value for it. Observe again, or use a range { start, length }.',
      code: 'NOT_SELECTABLE'
    }
  }
  const needle = `${options?.prefix ?? ''}${text}${options?.suffix ?? ''}`
  const hits: number[] = []
  for (let at = elementValue.indexOf(needle); at !== -1; at = elementValue.indexOf(needle, at + 1)) {
    hits.push(at)
  }
  if (hits.length === 0) {
    return { ok: false, error: 'selectText found no occurrence of the requested text in element', code: 'NOT_SELECTABLE' }
  }
  if (hits.length > 1) {
    return {
      ok: false,
      error: `selectText matched ${hits.length} occurrences in element; disambiguate with prefix/suffix`,
      code: 'NOT_SELECTABLE',
      matches: hits.length
    }
  }
  const start = hits[0] + (options?.prefix?.length ?? 0)
  const selectionType = options?.selectionType ?? 'text'
  if (selectionType === 'cursor_before') return { ok: true, range: [start, 0] }
  if (selectionType === 'cursor_after') return { ok: true, range: [start + text.length, 0] }
  return { ok: true, range: [start, text.length] }
}

export function textRangeSplitsUtf16SurrogatePair(value: string, range: [number, number]): boolean {
  const start = range[0]
  const end = range[0] + range[1]
  const splits = (at: number) => {
    if (at <= 0 || at >= value.length) return false
    const before = value.charCodeAt(at - 1)
    const after = value.charCodeAt(at)
    return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff
  }
  return splits(start) || splits(end)
}

const REOBSERVE_CODES: ReadonlySet<string> = new Set(['ELEMENT_UNAVAILABLE', 'STALE_STATE', 'STRUCTURED_STATE_UNAVAILABLE'])

const NEVER_RETRY_CODES: ReadonlySet<string> = new Set([
  'CONTROLLER_BUSY',
  'CONTROL_STOPPED',
  'PERMISSION_DENIED',
  'NOT_AUTHORIZED',
  'VERSION_MISMATCH',
  'ACTION_UNAVAILABLE',
  'NOT_SETTABLE',
  'NOT_SELECTABLE'
])

export function retryGuidanceFor(code: string, actionSent: boolean): string {
  if (actionSent) return 'reobserve'
  if (NEVER_RETRY_CODES.has(code)) return 'never'
  if (REOBSERVE_CODES.has(code)) return 'reobserve'
  return 'retry'
}

export function cuaErrorLine(code: string, actionSent: boolean | 'unknown'): string {
  const sent = actionSent === 'unknown' ? 'unknown' : actionSent ? 'true' : 'false'
  const retry = actionSent === 'unknown' ? 'screenshot_first' : retryGuidanceFor(code, actionSent)
  return `[code=${code} actionSent=${sent} retry=${retry}]`
}

export type CuaStrategy = 'auto' | 'a11y' | 'event'

export function normalizeStrategy(value: unknown): CuaStrategy {
  return value === 'a11y' || value === 'event' ? value : 'auto'
}

export type ReturnState = 'compact' | 'full' | 'none'

export function normalizeReturnState(value: unknown): ReturnState {
  return value === 'compact' || value === 'full' ? value : 'none'
}

export interface AppRef {
  name?: string
  bundle_id?: string
  pid?: number
  window_id?: number
}

export class RequestReplayGuard {
  private seenIds = new Set<string>()
  private order: string[] = []
  private readonly cap: number
  constructor(cap = 4096) {
    this.cap = cap
  }
  seen(id: string): boolean {
    return this.seenIds.has(id)
  }
  checkAndMark(id?: string | null): boolean {
    if (!id) return false
    if (this.seenIds.has(id)) return true
    this.seenIds.add(id)
    this.order.push(id)
    while (this.order.length > this.cap) {
      const oldest = this.order.shift()
      if (oldest !== undefined) this.seenIds.delete(oldest)
    }
    return false
  }
}
