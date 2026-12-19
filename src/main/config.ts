import { homedir } from 'os'
import { join, resolve } from 'path'
import { isBrowserId } from '@shared/browsers'
import {
  DEFAULT_COMMAND_TIMEOUT_SEC,
  DEFAULT_COMPACT_AT_PERCENT,
  DEFAULT_MAX_OUTPUT_TOKENS,
  DEFAULT_MAX_RUN_MS,
  DEFAULT_MAX_STEPS,
  DEFAULT_MAX_TOTAL_STEPS,
  type ModelRef,
  type Settings
} from '@shared/types'

function defaultWorkspaceRoot(): string {
  const testUserData = process.env.NT_STUDIO_TEST_USER_DATA?.trim()
  if (testUserData) return resolve(testUserData, 'workspace')
  return join(homedir(), 'nt')
}

export const DEFAULT_SETTINGS = (): Settings => ({
  language: 'ar',
  languageOnboardingComplete: false,
  welcomeTourPending: false,
  workspaceRoot: defaultWorkspaceRoot(),
  maxSteps: DEFAULT_MAX_STEPS,
  commandTimeoutSec: DEFAULT_COMMAND_TIMEOUT_SEC,
  maxOutputTokens: DEFAULT_MAX_OUTPUT_TOKENS,
  compactAtPercent: DEFAULT_COMPACT_AT_PERCENT,
  defaultModel: null,
  fallbackModel: null,
  permissionMode: 'ask',
  autoApproveHighRisk: false,
  permissionAllowedTools: [],
  permissionDisallowedTools: [],
  autoArchiveDays: 0,
  externalBrowser: '',
  externalBrowserPrivate: false,
  robotVoice: true,
  cronEnabled: true,
  persona: '',
  studioPrompt: '',
  agentPrompt: '',
  maxRunMs: DEFAULT_MAX_RUN_MS,
  maxTotalStepsAcrossResumes: DEFAULT_MAX_TOTAL_STEPS
})

const bounded = (value: unknown, fallback: number, min: number, max: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback

function toolList(v: unknown): string[] {
  if (!Array.isArray(v)) return []
  const out: string[] = []
  for (const x of v) {
    if (typeof x !== 'string') continue
    const t = x.trim()
    if (t && !out.includes(t)) out.push(t)
    if (out.length >= 200) break
  }
  return out
}

export function normalizeSettings(s: Settings): Settings {
  const src = (s && typeof s === 'object' ? s : {}) as Settings
  const d = DEFAULT_SETTINGS()
  const text = (value: unknown, fallback: string, max?: number): string => {
    if (typeof value !== 'string') return fallback
    const t = value.trim()
    return max !== undefined && t.length > max ? t.slice(0, max) : t
  }
  const ref = (value: unknown): ModelRef | null => {
    if (!value || typeof value !== 'object') return null
    const r = value as { providerId?: unknown; modelId?: unknown }
    return typeof r.providerId === 'string' && r.providerId.trim() && typeof r.modelId === 'string' && r.modelId.trim() ? { providerId: r.providerId, modelId: r.modelId } : null
  }
  return {
    language: src.language === 'en' ? 'en' : 'ar',
    languageOnboardingComplete: src.languageOnboardingComplete === true,
    welcomeTourPending: src.welcomeTourPending === true,
    workspaceRoot: text(src.workspaceRoot, d.workspaceRoot, 4096) || d.workspaceRoot,
    maxSteps: Math.floor(bounded(src.maxSteps, d.maxSteps, 1, 100_000)),
    commandTimeoutSec: Math.floor(bounded(src.commandTimeoutSec, d.commandTimeoutSec, 1, 86_400)),
    maxOutputTokens: Math.floor(bounded(src.maxOutputTokens, d.maxOutputTokens, 256, 2_000_000)),
    compactAtPercent: Math.floor(bounded(src.compactAtPercent, d.compactAtPercent, 10, 99)),
    maxRunMs: Math.floor(bounded(src.maxRunMs, d.maxRunMs, 60_000, 86_400_000)),
    maxTotalStepsAcrossResumes: Math.floor(bounded(src.maxTotalStepsAcrossResumes, d.maxTotalStepsAcrossResumes, 1, 1_000_000)),
    defaultModel: ref(src.defaultModel),
    fallbackModel: ref(src.fallbackModel),
    permissionMode: (['plan', 'ask', 'edit', 'guarded', 'full'] as const).includes(src.permissionMode) ? src.permissionMode : 'ask',
    autoApproveHighRisk: src.autoApproveHighRisk === true,
    permissionAllowedTools: toolList(src.permissionAllowedTools),
    permissionDisallowedTools: toolList(src.permissionDisallowedTools),
    autoArchiveDays: Math.floor(bounded(src.autoArchiveDays, d.autoArchiveDays ?? 0, 0, 3650)),
    externalBrowser: isBrowserId(src.externalBrowser) ? src.externalBrowser : '',
    externalBrowserPrivate: src.externalBrowserPrivate === true,
    robotVoice: src.robotVoice !== false,
    cronEnabled: src.cronEnabled !== false,
    persona: text(src.persona, '', 100_000),
    studioPrompt: text(src.studioPrompt, '', 100_000),
    agentPrompt: text(src.agentPrompt, '', 100_000)
  }
}

export const LIMITS = {
  toolOutputChars: 120000,
  uiOutputChars: 16000,
  llmConnectMs: 40_000,
  llmIdleMs: 180_000,
  llmTotalMs: 420_000,
  thinkingChars: 100_000,
  retryAttempts: 10
}

export const PRIMARY_ATTEMPTS = 8
export const FALLBACK_ATTEMPTS = 3
export const SUMMARIZER_ATTEMPTS = 4

const IDLE_MS_FIRST_ATTEMPTS = 90_000
export const IDLE_MS_PATIENT = 180_000

export function idleMsForAttempt(attempt: number): number {
  return attempt <= 2 ? IDLE_MS_FIRST_ATTEMPTS : IDLE_MS_PATIENT
}

export function compactAtThreshold(contextWindow: number, basePercent: number): number {
  if (contextWindow < 64_000) return Math.min(basePercent, 75)
  if (contextWindow < 128_000) return Math.min(basePercent, 80)
  return basePercent
}
