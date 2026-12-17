import type { ResolvedTarget } from '../store/providers'

export interface ImageData {
  mediaType: string
  data: string
}

export type Block =
  | { type: 'text'; text: string; context?: boolean }
  | { type: 'thinking'; text: string; signature?: string; opaque?: string }
  | { type: 'tool_use'; id: string; name: string; input: any }
  | { type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean; images?: ImageData[] }
  | { type: 'image'; mediaType: string; data: string; context?: boolean }

export type MsgOrigin = 'human' | 'tool' | 'system' | 'compaction'

export interface Msg {
  role: 'user' | 'assistant'
  content: Block[]
  at?: number
  origin?: MsgOrigin
}

export interface ToolSchema {
  name: string
  description: string
  input_schema: Record<string, unknown>
}

export interface LlmRequest {
  system: string
  messages: Msg[]
  tools: ToolSchema[]
  target: ResolvedTarget
  signal: AbortSignal
  maxTokens: number
  sessionId?: string
  idleMs?: number
  connectMs?: number
}

export interface LlmUsage {
  input: number
  output: number
  cachedRead?: number
  cacheWrite?: number
}

export interface LlmResult {
  content: Block[]
  stop: 'end' | 'tool_use' | 'max_tokens'
  truncated: boolean
  usage: LlmUsage
}

export interface LlmHandlers {
  onText(delta: string): void
  onThinking(delta: string): void
  onToolStart?(id: string, name: string): void
}

export type LlmErrorKind = 'context' | 'auth' | 'billing' | 'credit_exhausted' | 'model' | 'other'

export class LlmError extends Error {
  status?: number
  retryable: boolean
  retryAfterMs?: number
  kind: LlmErrorKind
  code?: string
  credit?: { available?: number; charged?: number; unpaid?: number; requestId?: string }
  constructor(
    message: string,
    status?: number,
    retryable = false,
    retryAfterMs?: number,
    kind: LlmErrorKind = 'other',
    credit?: { available?: number; charged?: number; unpaid?: number; requestId?: string }
  ) {
    super(message)
    this.name = 'LlmError'
    this.status = status
    this.retryable = retryable
    this.retryAfterMs = typeof retryAfterMs === 'number' && retryAfterMs >= 0 ? retryAfterMs : undefined
    this.kind = kind
    this.credit = credit
  }
}

const OPAQUE_REASONING = /^[A-Za-z0-9+/=._-]+$/

export function opaqueReasoning(s: string): boolean | null {
  if (!OPAQUE_REASONING.test(s)) return false
  return s.length >= 48 && /\d/.test(s) && /[A-Z]/.test(s) && /[a-z]/.test(s) ? true : null
}
