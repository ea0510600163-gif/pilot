import { tr } from '../i18n'
import { normalizeTodoStatus } from '@shared/types'
import { outputBudget } from '@shared/models'
import type { AgentEvent, AskRequest, BudgetStopReason, ImageAttachment, IntegrationId, ModelInfo, ModelRef, Phase, ProjectInfo, RunEndReason, Settings, TodoItem } from '@shared/types'
import { compactAtThreshold, FALLBACK_ATTEMPTS, IDLE_MS_PATIENT, LIMITS, PRIMARY_ATTEMPTS, SUMMARIZER_ATTEMPTS, idleMsForAttempt } from '../config'
import { send } from '../bus'
import { log, redact } from '../logger'
import { isLocalBaseUrl } from '../../shared/trusted'
import { isMadarEndpoint } from '../../shared/endpoint'
import { PLATFORMS, isConnectorEnabled, parseIntegrationTool } from '@shared/integrations'
import { integrationToolEntry, toolIndexVersion } from '../integrations/toolIndex'
import { callLlm } from '../providers/llm'
import { withRetry } from '../providers/retry'
import { Block, LlmError, LlmResult, Msg, ToolSchema } from '../providers/types'
import { ResolvedTarget, getSettings, listVisionModel, resolveModel } from '../store/providers'
import { db } from '../store/db'
import { readGlobalMemory } from '../store/globalMemory'
import { allTools, getTool, toSchemas } from '../tools/registry'
import { integrationTools } from '../integrations/tools'
import { activeToolGroups, selectTools } from '../tools/toolGroups'
import type { ToolContext, ToolResult } from '../tools/types'
import { abortError, clip, errMsg, isAbort, resolvePath, uid } from '../util/index'
import { checkpoint, logToolCallTrimmed, touchProject } from '../workspace/projects'
import { buildCompacted, contextTokensOf, dropStaleImages, estimateTokens, persistable, persistableAll, shrinkOld } from './context'
import { LoopGuard, normalizeTarget } from './loopGuard'
import { actionsDigest, agentMemorySection, createAgentMemory, recordAction, recordAgentFile, setAgentGoal } from './agentMemory'
import { longTermSection, recordTaskOutcome } from './agentNotes'
import { pickModelRef } from './modelRef'
import { buildSystemPrompt } from './prompt'
import { parseComposerRefs } from '@shared/composerRefs'
import { Session, anyOtherAgentRunning, isDefaultSessionTitle, isRewindLocked } from './session'
import { addCost } from '../providers/cost'
import { promoteReasoningAnswer } from './chatItems'
import { opencodeSessionKey } from '../providers/opencode/sessionKey'
import { desktopController } from '../desktop/controller'
import { executeTool } from './toolExecutor'
import { DENIED, PLAN_DENIED, PLAN_EXIT_DENIED, RULE_DENIED } from '../tools/permission'
import { scheduleChatPush } from '../accountSync'

const emit = (e: AgentEvent) => send('agent:event', e)

function memoryFor(s: Session): string | undefined {
  if (s.mode !== 'agent') return undefined
  return [s.memory ? agentMemorySection(s.memory) : '', longTermSection()].filter(Boolean).join('\n\n') || undefined
}

function describeUse(u: { name: string; input?: unknown }): string {
  const i = (u.input ?? {}) as Record<string, unknown>
  const c = Array.isArray(i.coordinate) ? ` (${Math.round(Number(i.coordinate[0]))},${Math.round(Number(i.coordinate[1]))})` : i.x != null && i.y != null ? ` (${Math.round(Number(i.x))},${Math.round(Number(i.y))})` : ''
  const detail = i.text != null ? ` [typed ${String(i.text).length} chars]` : i.key != null ? ` ${String(i.key)}` : i.app != null ? ` ${String(i.app)}` : i.window_title != null ? ` ${String(i.window_title)}` : ''
  return `${u.name}:${String(i.action ?? '')}${c}${detail}`
}

function shotStateText(sh: { width: number; height: number; cursorX: number; cursorY: number; handX: number; handY: number; activeTitle?: string }): string {
  return `[حالة سطح المكتب الآن (${sh.width}×${sh.height}) | مؤشر النظام عند (${sh.cursorX}, ${sh.cursorY}) | يد الروبوت عند (${sh.handX}, ${sh.handY}) | النافذة النشطة: «${sh.activeTitle || 'سطح المكتب'}»]`
}

function lastAssistantText(s: Session): string {
  for (let k = s.messages.length - 1; k >= 0; k--) {
    const m = s.messages[k]
    if (m.role !== 'assistant') continue
    const t = m.content.map((b) => (b.type === 'text' ? b.text : '')).join(' ').replace(/\s+/g, ' ').trim()
    if (t) return t
  }
  return ''
}

function askPlainText(req: AskRequest): string {
  const head = req.title?.trim()
  const lines = req.questions.map((q, idx) => {
    const rows = [`${idx + 1}. ${q.question}`]
    for (const o of q.options ?? []) rows.push(`   - ${o.label}${o.description ? ` — ${o.description}` : ''}`)
    return rows.join('\n')
  })
  return [head, ...lines].filter(Boolean).join('\n')
}

const SYNTHETIC_TOOL = '__invalid_call'
const TRUNCATION_STALL_LIMIT = 5
const PENDING_CAP = 20

function makeCtx(s: Session, signal: AbortSignal, vision: boolean, model: () => ModelInfo): ToolContext {
  return {
    sessionId: s.id,
    signal,
    vision,
    project: () => s.project,
    cwd: () => s.project?.dir ?? getSettings().workspaceRoot,
    model,
    settings: getSettings,
    plan: () => s.plan,
    bind(p: ProjectInfo) {
      s.project = p
      s.projectId = p.id
      s.title = p.name
      s.save()
      emit({ t: 'project_bound', sessionId: s.id, project: p })
    },
    setPlan(items: TodoItem[]) {
      s.plan = items.map((t) => ({ id: t.id, text: t.text, status: normalizeTodoStatus(t.status) }))
      s.save()
      emit({ t: 'plan', sessionId: s.id, items: s.plan })
    },
    setPhase(phase: Phase, label?: string) {
      emit({ t: 'status', sessionId: s.id, phase, label })
    },
    permissionMode() {
      return s.permissionModeOverride ?? getSettings().permissionMode
    },
    ask(req) {
      return new Promise<string>((resolve) => {
        const askId = uid('ask_')
        const done = (v: string) => {
          s.asks.delete(askId)
          signal.removeEventListener('abort', onAbort)
          resolve(v)
        }
        const onAbort = () => done('')
        if (signal.aborted) return done('')
        s.asks.set(askId, done)
        signal.addEventListener('abort', onAbort, { once: true })
        emit({ t: 'status', sessionId: s.id, phase: 'waiting', label: 'بانتظار إجابتك' })
        emit({
          t: 'ask',
          sessionId: s.id,
          askId,
          question: askPlainText(req),
          title: req.title,
          questions: req.questions,
          options: req.questions[0]?.options?.map((o) => o.label)
        })
      })
    }
  }
}

function clipInput(v: unknown, max = 1200, depth = 0): unknown {
  if (depth > 3) return '…'
  if (typeof v === 'string') return v.length > max ? `${v.slice(0, max)}… [${v.length} حرفاً]` : v
  if (Array.isArray(v)) return v.slice(0, 20).map((x) => clipInput(x, max, depth + 1))
  if (v && typeof v === 'object') {
    const o: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v)) o[k] = clipInput(x, max, depth + 1)
    return o
  }
  return v
}

const SOFT_SHRINK_RATIO = 0.5

async function runOne(s: Session, use: Extract<Block, { type: 'tool_use' }>, ctx: ToolContext): Promise<ToolResult> {
  const tool = getTool(use.name)
  const connector = integrationToolEntry(use.name)
  const started = Date.now()
  emit({ t: 'tool_start', sessionId: s.id, callId: use.id, name: use.name, input: clipInput(use.input) })
  let res: ToolResult
  if (use.name === SYNTHETIC_TOOL) res = { content: `استدعاء أداة غير صالح: ${use.input?.__parse_error ?? ''}\nصيغة JSON الصحيحة مطلوبة لتنفيذ أي أداة.`, isError: true }
  else if (connector && !isConnectorEnabled(s.integrations, connector.platform)) res = { content: `الموصل «${PLATFORMS[connector.platform]?.name.ar ?? connector.platform}» غير مفعّل في هذه المحادثة. فعّله من قائمة الموصلات في صندوق الكتابة ثم أعد المحاولة.`, isError: true }
  else if (!tool) res = { content: `الأداة "${use.name}" غير متاحة. المتاح: ${allTools(s.integrations).map((t) => t.name).join(', ')}`, isError: true }
  else res = await executeTool(tool, use.input, ctx, use.id)
  const cap = tool?.maxOutputChars ?? LIMITS.toolOutputChars
  res = { ...res, content: redact(clip(res.content, cap)) }
  const denied = res.content === DENIED || res.content === PLAN_DENIED || res.content === RULE_DENIED || res.content === PLAN_EXIT_DENIED
  const ms = Date.now() - started
  emit({
    t: 'tool_end',
    sessionId: s.id,
    callId: use.id,
    ok: !res.isError,
    denied: denied || undefined,
    output: clip(res.content, LIMITS.uiOutputChars, 0.5),
    ms,
    image: res.images?.[0] ? `data:${res.images[0].mediaType};base64,${res.images[0].data}` : undefined,
    diff: res.diff
  })
  if (s.project) logToolCallTrimmed(s.project.dir, { tool: use.name, input: JSON.stringify(use.input).slice(0, 400), ok: !res.isError, ms })
  return res
}

const PARALLEL_FILE_MUTATIONS = new Set(['write_file', 'edit_file', 'make_dir'])
async function execTools(s: Session, calls: Extract<Block, { type: 'tool_use' }>[], ctx: ToolContext): Promise<Map<string, ToolResult>> {
  const out = new Map<string, ToolResult>()
  const isReadPar = (c: (typeof calls)[number]) => !!getTool(c.name)?.parallel
  const isFileMut = (c: (typeof calls)[number]) => PARALLEL_FILE_MUTATIONS.has(c.name)
  const runBatch = async (list: typeof calls) => {
    for (let k = 0; k < list.length; k += 8) await Promise.all(list.slice(k, k + 8).map(async (c) => out.set(c.id, await runOne(s, c, ctx))))
  }

  let i = 0
  while (i < calls.length) {
    if (ctx.signal.aborted) break
    if (isReadPar(calls[i])) {
      let j = i
      while (j < calls.length && isReadPar(calls[j])) j++
      await runBatch(calls.slice(i, j))
      i = j
    } else if (calls[i].name === 'spawn_agent' && (calls[i].input as { agent?: unknown } | undefined)?.agent === 'explore') {
      let j = i
      while (j < calls.length && calls[j].name === 'spawn_agent' && (calls[j].input as { agent?: unknown } | undefined)?.agent === 'explore') j++
      await runBatch(calls.slice(i, j))
      i = j
    } else if (isFileMut(calls[i])) {
      const seenTargets = new Set<string>()
      let j = i
      while (j < calls.length && isFileMut(calls[j])) {
        const target = normalizeTarget(calls[j].input)
        const key = target ? resolvePath(ctx.cwd(), target).toLowerCase() : target
        if (!key || seenTargets.has(key)) break
        seenTargets.add(key)
        j++
      }
      if (j > i + 1) {
        await runBatch(calls.slice(i, j))
        i = j
      } else {
        out.set(calls[i].id, await runOne(s, calls[i], ctx))
        i++
      }
    } else {
      out.set(calls[i].id, await runOne(s, calls[i], ctx))
      i++
    }
  }
  return out
}

interface Active {
  fallback: ResolvedTarget | null
  current: ResolvedTarget
  sessionId: string
}

function toolGroupsFor(s: Session): { active: Set<string>; connected: IntegrationId[] } {
  const perm = s.permissionModeOverride ?? getSettings().permissionMode
  const connected = [...new Set(integrationTools(s.integrations).map((t) => parseIntegrationTool(t.name)?.platform).filter((p): p is IntegrationId => !!p))]
  return { active: activeToolGroups(s.messages, s.mode, perm), connected }
}

function stopNotice(e: unknown, t: ResolvedTarget, msg: string): string {
  const who = `«${t.model.id}» (${t.provider.name})`
  const detail = tr(`\nتفاصيل المزوّد: ${msg}`, `\nProvider details: ${msg}`)
  const generic = tr(`توقف الوكيل: ${msg}. عملك محفوظ ويمكنك الاستئناف.`, `The agent stopped: ${msg}. Your work is saved — you can resume.`)
  if (!(e instanceof LlmError)) return generic
  if (e.kind === 'model') return tr(`النموذج ${who} لم يعد متاحاً. اختر نموذجاً آخر ثم استأنف — عملك محفوظ.`, `The model ${who} is no longer available. Pick another model, then resume — your work is saved.`) + detail
  if (e.kind === 'auth') return tr(`رفض ${t.provider.name} مفتاح الوصول. حدّث المفتاح من الإعدادات ← النماذج أو اختر نموذجاً آخر ثم استأنف.`, `${t.provider.name} rejected the access key. Update it in Settings → Models or pick another model, then resume.`) + detail
  if (e.kind === 'billing') return msg.startsWith('HTTP') ? tr(`رصيدك لدى ${t.provider.name} لا يكفي لهذا الطلب. اشحنه أو اختر نموذجاً آخر ثم استأنف.`, `Your ${t.provider.name} balance is not enough for this request. Top it up or pick another model, then resume.`) + detail : msg
  if (e.status === 429) return tr(`النموذج ${who} مزدحم الآن. انتظر دقيقة أو اختر نموذجاً آخر ثم استأنف — عملك محفوظ.`, `The model ${who} is busy right now. Wait a minute or pick another model, then resume — your work is saved.`) + detail
  if (e.retryable) return tr(`انقطع الاتصال بالنموذج ${who} أكثر من مرة. تحقق من الإنترنت ثم استأنف — عملك محفوظ.`, `The connection to ${who} dropped repeatedly. Check your internet, then resume — your work is saved.`) + detail
  return generic
}

function sameTarget(a: ResolvedTarget, b: ResolvedTarget): boolean {
  return a.provider.id === b.provider.id && a.model.id === b.model.id
}

async function llmTurn(s: Session, a: Active, system: string, schemas: ToolSchema[], signal: AbortSignal) {
  emit({ t: 'text_reset', sessionId: s.id })
  emit({ t: 'thinking_reset', sessionId: s.id })
  const attemptWith = (t: ResolvedTarget, maxAttempts?: number) => {
    const maxTokens = outputBudget(t.model, getSettings().maxOutputTokens)
    let committed = false
    return withRetry(
      async (attempt) => {
        committed = false
        const idleMs = idleMsForAttempt(attempt)
        if (attempt > 1) {
          emit({ t: 'text_reset', sessionId: s.id })
          emit({ t: 'thinking_reset', sessionId: s.id })
        }
        emit({ t: 'status', sessionId: s.id, phase: 'thinking' })
        const thinkId = uid('thk_')
        let thinkStarted = false
        const tSend = Date.now()
        let ttfbMs = 0
        let thinkChars = 0
        try {
          const r = capThinking(
            await callLlm(
              {
                system,
                messages: s.messages,
                tools: schemas,
                target: t,
                signal,
                maxTokens,
                sessionId: a.sessionId,
                idleMs,
                connectMs: LIMITS.llmConnectMs
              },
              {
                onText: (d) => {
                  if (!ttfbMs) ttfbMs = Date.now() - tSend
                  if (d) committed = true
                  emit({ t: 'text_delta', sessionId: s.id, text: d })
                },
                onThinking: (d) => {
                  if (!ttfbMs) ttfbMs = Date.now() - tSend
                  if (thinkChars >= LIMITS.thinkingChars || !d) return
                  committed = true
                  if (!thinkStarted) {
                    thinkStarted = true
                    emit({ t: 'thinking_start', sessionId: s.id, id: thinkId })
                  }
                  thinkChars += d.length
                  emit({ t: 'thinking_delta', sessionId: s.id, id: thinkId, text: d })
                },
                onToolStart: (id, name) => {
                  committed = true
                  emit({ t: 'tool_pending', sessionId: s.id, callId: id, name })
                  if (name === 'computer') desktopController.engage(s.id)
                }
              }
            )
          )
          addCost(s, r.usage, t.model.cost)
          const totalMs = Date.now() - tSend
          log.info(`llm ok: ${t.model.id} (محاولة ${attempt}) blocks=${r.content.length} ttfb=${Math.round(ttfbMs / 1000)}s total=${Math.round(totalMs / 1000)}s`)
          return r
        } catch (e) {
          log.warn(`llm fail: ${t.model.id} (محاولة ${attempt}) ${errMsg(e)}`)
          throw e
        }
      },
      {
        signal,
        maxAttempts,
        committed: () => committed,
        onRetry: ({ attempt }) => {
          emit({ t: 'text_reset', sessionId: s.id })
          emit({ t: 'thinking_reset', sessionId: s.id })
          emit({ t: 'status', sessionId: s.id, phase: 'retrying', label: `إعادة الاتصال ${attempt}` })
        }
      }
    )
  }
  try {
    return await attemptWith(a.current, PRIMARY_ATTEMPTS)
  } catch (e) {
    if (isAbort(e) || !(e instanceof LlmError)) throw e
    const retryableFail = e.retryable || e.status === 404 || e.kind === 'auth'
    const needsVision = s.mode === 'agent' || s.messages.some((m) => m.content.some((b) => b.type === 'image' || (b.type === 'tool_result' && !!b.images?.length)))
    if (e.kind !== 'context' && retryableFail && a.fallback && (!needsVision || a.fallback.model.vision) && !sameTarget(a.current, a.fallback)) {
      a.current = a.fallback
      a.sessionId = opencodeSessionKey(a.current.provider.id, s.projectId)
      emit({ t: 'notice', sessionId: s.id, level: 'warn', text: tr(`فشل النموذج الأساسي بشكل متكرر؛ التحويل إلى النموذج الاحتياطي (${a.fallback.model.id}).`, `The main model kept failing; switched to the fallback model (${a.fallback.model.id}).`) })
      emit({ t: 'text_reset', sessionId: s.id })
      emit({ t: 'thinking_reset', sessionId: s.id })
      system = await buildSystemPrompt({
        settings: getSettings(),
        permissionMode: s.permissionModeOverride ?? getSettings().permissionMode,
        project: s.project,
        plan: s.plan,
        model: a.current.model,
        mode: s.mode,
        memory: memoryFor(s),
        display: desktopController.displayFacts(),
        integrations: s.integrations,
        toolGroups: toolGroupsFor(s)
      })
      return await attemptWith(a.current, FALLBACK_ATTEMPTS)
    }
    throw e
  }
}

function capThinking(r: LlmResult): LlmResult {
  const max = LIMITS.thinkingChars
  if (!r.content.some((b) => b.type === 'thinking' && b.text.length > max)) return r
  return {
    ...r,
    content: r.content.map((b) =>
      b.type === 'thinking' && b.text.length > max ? { type: 'thinking' as const, text: `${b.text.slice(0, max)}\n[… اختُصر التفكير المحفوظ …]` } : b
    )
  }
}

async function summarizer(s: Session, a: Active, signal: AbortSignal) {
  return async (prompt: string, text: string): Promise<string> => {
    if (a.current.provider.tool === 'opencode')
      throw new Error('هدف OpenCode لا يصلح للتلخيص (وكيل خادم قد ينفّذ نص السجل كمهام) — سيُستخدم التقليص القوي بدلاً منه')
    const r = await withRetry(
      () => callLlm({ system: prompt, messages: [{ role: 'user', content: [{ type: 'text', text }] }], tools: [], target: a.current, signal, maxTokens: 3000, sessionId: a.sessionId, idleMs: IDLE_MS_PATIENT, connectMs: LIMITS.llmConnectMs }, { onText: () => {}, onThinking: () => {} }),
      { signal, onRetry: () => {}, maxAttempts: SUMMARIZER_ATTEMPTS }
    )
    addCost(s, r.usage, a.current.model.cost)
    return r.content.map((b) => (b.type === 'text' ? b.text : '')).join('').trim() || '(ملخص فارغ)'
  }
}

const TITLE_SYSTEM = 'You name conversations for a chat list. Reply with only a short title: at most 7 words, in the same language as the conversation, no quotes, no trailing punctuation, no explanation.'

function cleanTitle(raw: string): string {
  const line = raw.split('\n').map((x) => x.trim()).find(Boolean) ?? ''
  return line.replace(/^["'`\u201c\u201d\u00ab\u00bb\s]+/, '').replace(/["'`\u201c\u201d\u00ab\u00bb\s.\u060c,]+$/, '').replace(/\s+/g, ' ').slice(0, 60).trim()
}

async function generateTitle(s: Session, a: Active, userText: string, signal: AbortSignal): Promise<string> {
  if (a.current.provider.tool === 'opencode') return ''
  const r = await callLlm(
    { system: TITLE_SYSTEM, messages: [{ role: 'user', content: [{ type: 'text', text: userText.slice(0, 1200) }] }], tools: [], target: a.current, signal, maxTokens: 80, sessionId: a.sessionId, idleMs: 45_000, connectMs: LIMITS.llmConnectMs },
    { onText: () => {}, onThinking: () => {} }
  )
  addCost(s, r.usage, a.current.model.cost)
  return cleanTitle(r.content.map((b) => (b.type === 'text' ? b.text : '')).join(''))
}

function persistPush(s: Session, msgs: Msg[]) {
  if (msgs.some((m) => m.content.some((b) => b.type === 'image'))) {
    const combined = [...s.messages, ...msgs]
    db().msgReplace(s.id, persistableAll(combined))
    s.messages = combined
    s.save()
    return
  }
  db().msgAppend(s.id, msgs.map(persistable))
  s.messages.push(...msgs)
  s.save()
}

function drainPending(s: Session) {
  if (!s.pending.length) return
  const items = s.pending.splice(0)
  const kept = items.length > PENDING_CAP ? items.slice(-PENDING_CAP) : items
  if (kept.length < items.length) emit({ t: 'notice', sessionId: s.id, level: 'warn', text: tr(`أُسقطت ${items.length - kept.length} رسائل موجّهة قديمة أثناء العمل (تجاوزت حد ${PENDING_CAP}) وبقيت الأحدث.`, `Dropped ${items.length - kept.length} older notes sent during work (over the ${PENDING_CAP} limit); the newest were kept.`) })
  const blocks: Block[] = []
  for (const item of kept) {
    const t = typeof item === 'string' ? item : item.text
    if (t?.trim()) blocks.push({ type: 'text', text: `[توجيه من المستخدم أثناء العمل]\n${t.trim()}` })
    const imgs = typeof item === 'string' ? undefined : item.images
    if (imgs?.length) {
      for (const im of imgs) blocks.push({ type: 'image', mediaType: im.mediaType, data: im.data })
    }
  }
  if (!blocks.length) return
  persistPush(s, [{ role: 'user', origin: 'human', content: blocks }])
}

function truncationAdvice(times: number): string {
  const base =
    'قُطع الرد عند حد الإخراج قبل اكتماله، فلم يُنفَّذ استدعاء الأداة. ' +
    'حد الإخراج ينطبق على كل استدعاء على حدة. الإمكانات المتاحة في الأدوات: كتابة الملف الأساسي بحجم صغير، ' +
    'ثم الإضافة على دفعات عبر write_file مع append=true، أو توزيع المحتوى على أكثر من ملف أو وحدة واستيرادها.'
  return times >= 3
    ? `${base} (تكرر القطع ${times} مرات في هذه الجولة، وحجم كل استدعاء يحتاج إلى النصف على الأقل.)`
    : base
}

function toolCallBudgetReminder(count: number): string {
  return [
    `This turn has already made ${count} tool calls.`,
    'Do not keep calling tools reflexively. Use the gathered results to choose a different next step, summarize the blocker, or ask the user for guidance if you are stuck.'
  ].join('\n')
}

class RunBudgetStop extends Error {
  constructor(
    readonly reason: BudgetStopReason,
    message: string
  ) {
    super(message)
  }
}

function enforceRunBudget(s: Session, settings: Settings, step: number, runStartedAt: number): void {
  if (step > settings.maxSteps)
    throw new RunBudgetStop('max_steps', tr(`بلغ الوكيل حد الخطوات لهذه الجولة (${settings.maxSteps}). استأنف للمتابعة.`, `The agent reached this run's step limit (${settings.maxSteps}). Resume to continue.`))
  if (s.cumulativeSteps > settings.maxTotalStepsAcrossResumes)
    throw new RunBudgetStop('max_total_steps', tr(`بلغت المهمة حد الخطوات الإجمالي (${settings.maxTotalStepsAcrossResumes}). ارفع الحد من الإعدادات ثم استأنف.`, `The task reached its total step limit (${settings.maxTotalStepsAcrossResumes}). Raise it in Settings, then resume.`))
  if (Date.now() - runStartedAt >= settings.maxRunMs)
    throw new RunBudgetStop('max_run_ms', tr(`بلغت الجولة حد الزمن (${Math.round(settings.maxRunMs / 60_000)} دقيقة). استأنف للمتابعة.`, `This run reached its time limit (${Math.round(settings.maxRunMs / 60_000)} min). Resume to continue.`))
}

interface RunOptions {
  userText?: string
  model?: ModelRef
  images?: ImageAttachment[]
}

export async function runAgent(s: Session, opts: RunOptions): Promise<void> {
  if (s.running) {
    if (opts.userText || opts.images?.length) {
      if (s.pending.length >= PENDING_CAP) {
        s.pending.splice(0, s.pending.length - PENDING_CAP + 1)
        emit({ t: 'notice', sessionId: s.id, level: 'warn', text: tr(`تجمعت رسائل موجّهة كثيرة أثناء العمل؛ أُبقيت الأحدث (بحد ${PENDING_CAP}).`, `Many notes piled up during work; the newest ${PENDING_CAP} were kept.`) })
      }
      s.pending.push({ text: opts.userText ?? '', images: opts.images })
    }
    return
  }
  if (isRewindLocked(s)) {
    emit({ t: 'notice', sessionId: s.id, level: 'warn', text: tr('جارٍ التراجع عن هذه المحادثة (استعادة الملفات) — انتظر انتهاء التراجع ثم أعد الإرسال.', 'This chat is being rewound (restoring files) — wait for it to finish, then send again.') })
    emit({ t: 'run_end', sessionId: s.id, reason: 'error' })
    return
  }
  if (s.mode === 'agent' && anyOtherAgentRunning(s.id)) {
    emit({ t: 'notice', sessionId: s.id, level: 'warn', text: tr('جلسة تحكم أخرى تعمل الآن على سطح المكتب — انتظر انتهاءها قبل بدء هذه.', 'Another computer-control session is running — wait for it to finish first.') })
    emit({ t: 'run_end', sessionId: s.id, reason: 'error' })
    return
  }
  const settings = getSettings()
  const primary = pickModelRef([opts.model, s.model, settings.defaultModel], resolveModel)
  if (!primary) {
    emit({ t: 'notice', sessionId: s.id, level: 'error', text: tr('لم يُحدَّد نموذج. أضف مزوداً واختر نموذجاً من الإعدادات.', 'No model selected. Add a provider and pick a model in Settings.') })
    emit({ t: 'run_end', sessionId: s.id, reason: 'error' })
    return
  }
  if (!primary.provider.apiKey && !primary.provider.keyless && !isLocalBaseUrl(primary.provider.baseUrl) && !isMadarEndpoint(primary.provider.baseUrl)) {
    emit({ t: 'notice', sessionId: s.id, level: 'error', text: tr(`مفتاح API غير محفوظ للمزود «${primary.provider.name}».`, `No API key saved for “${primary.provider.name}”.`) })
    emit({ t: 'run_end', sessionId: s.id, reason: 'error' })
    return
  }
  s.model = { providerId: primary.provider.id, modelId: primary.model.id }
  const sessionKey = opencodeSessionKey(primary.provider.id, s.projectId)
  const fallbackTarget = resolveModel(settings.fallbackModel)
  const fallback = fallbackTarget && (fallbackTarget.provider.apiKey || fallbackTarget.provider.keyless || isLocalBaseUrl(fallbackTarget.provider.baseUrl) || isMadarEndpoint(fallbackTarget.provider.baseUrl)) ? fallbackTarget : null
  const active: Active = { fallback, current: primary, sessionId: sessionKey }
  log.info(`run start: ${active.current.provider.name}/${active.current.model.id} رسائل=${s.messages.length} مشروع=${s.projectId ?? 'لا'} session=${sessionKey}`)
  const images = (opts.images ?? []).filter((im) => im.mediaType.startsWith('image/') && im.data)
  if ((images.length || s.mode === 'agent') && !active.current.model.vision) {
    const visionFallback = active.fallback?.model.vision && (active.fallback.provider.apiKey || active.fallback.provider.keyless || isLocalBaseUrl(active.fallback.provider.baseUrl) || isMadarEndpoint(active.fallback.provider.baseUrl)) ? active.fallback : null
    const visionPrimary = listVisionModel()
    const visionTarget = visionFallback ?? visionPrimary
    if (visionTarget && !sameTarget(active.current, visionTarget)) {
      active.current = visionTarget
      active.sessionId = opencodeSessionKey(visionTarget.provider.id, s.projectId)
      emit({ t: 'notice', sessionId: s.id, level: 'info', text: tr(`النموذج الأساسي لا يرى الصور — تم التحويل تلقائياً إلى ${visionTarget.model.id} لقراءتها.`, `The main model can't see images — switched to ${visionTarget.model.id} to read them.`) })
      s.model = { providerId: visionTarget.provider.id, modelId: visionTarget.model.id }
    } else {
      emit({ t: 'notice', sessionId: s.id, level: 'warn', text: tr('النموذج المختار لا يرى الصور — أُرفقت لكنه قد يتجاهلها. اختر نموذجاً يدعم الرؤية لقراءتها.', 'The selected model can’t see images — it may ignore them. Pick a vision model to read them.') })
    }
  }

  s.running = true
  s.resumable = true
  s.abort = new AbortController()
  const signal = s.abort.signal
  const guard = new LoopGuard()
  const runStartedAt = Date.now()
  let reason: RunEndReason = 'done'
  let emptyRetries = 0
  let truncations = 0
  let truncStalls = 0
  let brokenStalls = 0
  let planOpenAtEnd = false
  let budgetWarned = false
  let toolCallsTotal = 0
  let compactFailAt = -1
  let compactFailures = 0
  let compactBreakerOpen = false
  let titlePromise: Promise<string> | null = null
  let derivedTitle = ''
  let cachedSystem = ''
  let cachedSystemKey = ''
  let cachedSchemas: ToolSchema[] | null = null
  let cachedToolsChars = 0
  let cachedSchemasKey = ''

  const schemasFor = (): ToolSchema[] => {
    const groups = toolGroupsFor(s).active
    const k = `${[...groups].sort().join(',')}|${(s.integrations ?? []).join(',')}#${toolIndexVersion()}`
    if (!cachedSchemas || k !== cachedSchemasKey) {
      cachedSchemas = toSchemas(selectTools(allTools(s.integrations), groups))
      cachedToolsChars = JSON.stringify(cachedSchemas).length
      cachedSchemasKey = k
    }
    return cachedSchemas
  }

  const systemFor = async (): Promise<string> => {
    const memAgent = memoryFor(s)
    const toolGroups = toolGroupsFor(s)
    const disp = desktopController.displayFacts()
    const perm = s.permissionModeOverride ?? settings.permissionMode
    const key = JSON.stringify([
      s.mode,
      perm,
      active.current.model.id,
      active.current.model.contextWindow,
      active.current.model.vision,
      active.current.model.tools,
      active.current.model.maxOutput,
      settings.workspaceRoot,
      settings.persona ?? '',
      settings.studioPrompt ?? '',
      settings.agentPrompt ?? '',
      settings.maxOutputTokens,
      s.project?.id ?? '',
      s.project?.dir ?? '',
      s.project?.name ?? '',
      s.project?.stack ?? '',
      s.plan,
      disp.logical.w,
      disp.logical.h,
      disp.physical.w,
      disp.physical.h,
      (s.integrations ?? []).join(','),
      toolIndexVersion(),
      [...toolGroups.active].sort().join(','),
      memAgent ?? longTermSection(),
      JSON.stringify(readGlobalMemory().prefs)
    ])
    if (cachedSystem && key === cachedSystemKey) return cachedSystem
    cachedSystem = await buildSystemPrompt({ settings, permissionMode: perm, project: s.project, plan: s.plan, model: active.current.model, mode: s.mode, memory: memAgent, display: disp, integrations: s.integrations, toolGroups })
    cachedSystemKey = key
    return cachedSystem
  }

  try {
    if (s.mode === 'agent') {
      desktopController.startSession(s.id, opts.userText)
    }

    if (s.mode === 'agent' && opts.userText?.trim()) {
      if (!s.memory) s.memory = createAgentMemory(opts.userText)
      else setAgentGoal(s.memory, opts.userText)
      s.save()
    }

    repairDangling(s)

    if (opts.userText || images.length) {
      if (opts.userText && isDefaultSessionTitle(s.title)) {
        derivedTitle = (parseComposerRefs(opts.userText).rest || opts.userText).replace(/\s+/g, ' ').slice(0, 60)
        s.title = derivedTitle
        if (opts.userText.trim().length >= 10) titlePromise = generateTitle(s, active, opts.userText, signal).catch(() => '')
      }
      const blocks: Block[] = []
      if (opts.userText) blocks.push({ type: 'text', text: opts.userText })
      for (const im of images) blocks.push({ type: 'image', mediaType: im.mediaType, data: im.data })
      if (s.mode === 'agent' && !images.length) {
        try {
          const initShot = await desktopController.screenshot(true)
          blocks.push({ type: 'text', text: shotStateText(initShot), context: true })
          if (active.current.model.vision) blocks.push({ type: 'image', mediaType: initShot.mediaType, data: initShot.data, context: true })
        } catch (e) {
          log.warn('تعذّر التقاط لقطة سطح المكتب عند بدء الجلسة', errMsg(e))
        }
      }
      persistPush(s, [{ role: 'user', origin: 'human', content: blocks, at: Date.now() }])
    } else if (s.mode === 'agent') {
      const digest = s.memory ? actionsDigest(s.memory) : ''
      const blocks: Block[] = [{ type: 'text', text: `[استئناف العمل]\n${digest ? `${digest}\n` : ''}حالة الشاشة الحالية في النص والصورة التاليين إن وُجدا.` }]
      try {
        const shot = await desktopController.screenshot(true)
        blocks.push({ type: 'text', text: shotStateText(shot), context: true })
        if (active.current.model.vision) blocks.push({ type: 'image', mediaType: shot.mediaType, data: shot.data, context: true })
      } catch (e) {
        log.warn('تعذّر التقاط لقطة سطح المكتب عند الاستئناف', errMsg(e))
      }
      persistPush(s, [{ role: 'user', origin: 'system', content: blocks, at: Date.now() }])
    } else s.save()

    for (let step = 1; ; step++) {
      if (signal.aborted) throw abortError()
      if (desktopController.ownsSession(s.id)) {
        await desktopController.waitWhilePaused(signal)
        if (signal.aborted) throw abortError()
        if (desktopController.consumeTakeoverReturned()) {
          const takeoverBlocks: Block[] = [
            {
              type: 'text',
              text: 'The human has taken over and made changes. A fresh screenshot reflects the current screen state.\n[استلم المستخدم التحكم بالماوس والكيبورد مؤقتاً وأجرى تعديلات على الشاشة. اللقطة المرفقة تعرض الحالة الحالية.]'
            }
          ]
          try {
            const fresh = await desktopController.screenshot(true)
            takeoverBlocks.push({ type: 'text', text: shotStateText(fresh), context: true })
            if (active.current.model.vision) takeoverBlocks.push({ type: 'image', mediaType: fresh.mediaType, data: fresh.data, context: true })
          } catch (e) {
            log.warn('تعذّر التقاط لقطة بعد استلام التحكم', errMsg(e))
          }
          persistPush(s, [{ role: 'user', origin: 'system', content: takeoverBlocks }])
        }
        desktopController.incrementStep()
        desktopController.setStatus('thinking')
      }
      s.cumulativeSteps++
      drainPending(s)
      enforceRunBudget(s, settings, step, runStartedAt)
      const toolSchemas = schemasFor()
      const toolsChars = cachedToolsChars

      let system = await systemFor()
      let trimmed = dropStaleImages(s.messages)
      let win = active.current.model.contextWindow
      let tokens = estimateTokens(system, s.messages, toolsChars)
      if (tokens > win * SOFT_SHRINK_RATIO) {
        trimmed = shrinkOld(s.messages) || trimmed
        tokens = estimateTokens(system, s.messages, toolsChars)
      }
      emit({ t: 'usage', sessionId: s.id, contextTokens: tokens, contextWindow: win, step, cost: s.cost })
      const compactAt = win * (compactAtThreshold(win, settings.compactAtPercent) / 100)
      if (tokens > compactAt) {
        if (compactBreakerOpen || (compactFailAt >= 0 && s.messages.length < compactFailAt + 6)) {
          trimmed = shrinkOld(s.messages, 4, true) || trimmed
        } else {
          const compacted = await compactNow(s, active, signal)
          if (!compacted) {
            compactFailAt = s.messages.length
            compactFailures++
            if (compactFailures >= 3) compactBreakerOpen = true
            trimmed = shrinkOld(s.messages, 4, true) || trimmed
            emit({ t: 'notice', sessionId: s.id, level: 'warn', text: compactBreakerOpen ? tr('تعذّر تلخيص السياق ثلاث مرات؛ توقّف الضغط التلقائي لهذه الجولة ويُستخدم التقليص القوي بدلاً منه.', 'Summarizing the context failed three times; older messages are trimmed instead for this run.') : tr('تعذّر تلخيص السياق؛ قُلّصت الرسائل القديمة بقوة بدلاً من ذلك.', 'Could not summarize the context; older messages were trimmed instead.') })
          } else {
            compactFailAt = -1
            compactFailures = 0
          }
        }
        system = await systemFor()
        tokens = estimateTokens(system, s.messages, toolsChars)
      }

      let result
      try {
        result = await llmTurn(s, active, system, toolSchemas, signal)
      } catch (e) {
        if (e instanceof LlmError && e.kind === 'context') {
          enforceRunBudget(s, settings, step, runStartedAt)
          emit({ t: 'notice', sessionId: s.id, level: 'warn', text: tr('تجاوز السياق حد النموذج؛ جارٍ التلخيص ثم المحاولة مجدداً.', 'The context exceeded the model limit; summarizing and retrying.') })
          trimmed = shrinkOld(s.messages, 4, true) || trimmed
          const compacted = compactBreakerOpen ? false : await compactNow(s, active, signal, 6)
          if (!compacted) {
            compactFailAt = s.messages.length
            if (!compactBreakerOpen) {
              compactFailures++
              if (compactFailures >= 3) compactBreakerOpen = true
            }
            shrinkOld(s.messages, 4, true)
            emit({ t: 'notice', sessionId: s.id, level: 'warn', text: tr('فشل تلخيص السياق؛ قُلّص السجل بقوة قبل إعادة المحاولة.', 'Summarizing failed; the history was trimmed before retrying.') })
          } else {
            compactFailAt = -1
            compactFailures = 0
          }
          system = await systemFor()
          result = await llmTurn(s, active, system, toolSchemas, signal)
        } else throw e
      }

      const ctx = makeCtx(s, signal, active.current.model.vision, () => active.current.model)
      const uses = result.content.filter((b): b is Extract<Block, { type: 'tool_use' }> => b.type === 'tool_use')
      const seenUseIds = new Set<string>()
      for (const m of s.messages) for (const b of m.content) if (b.type === 'tool_use') seenUseIds.add(b.id)
      for (const u of uses) {
        let id = String(u.id ?? '').replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 64)
        if (!id) id = uid('call_')
        if (seenUseIds.has(id)) id = `${id.slice(0, 48)}_${uid('d')}`
        seenUseIds.add(id)
        u.id = id
      }
      result.content = promoteReasoningAnswer(result.content)
      const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('').trim()
      if (s.mode === 'agent' && text && desktopController.ownsSession(s.id)) {
        desktopController.setThought(text)
      }
      emit({ t: 'assistant_done', sessionId: s.id, text })
      const reported = contextTokensOf(result.usage)
      if (reported > 0) tokens = reported
      win = active.current.model.contextWindow
      emit({ t: 'usage', sessionId: s.id, contextTokens: tokens, contextWindow: win, step, cost: s.cost })

      const broken = uses.filter((u) => (u.input as { __parse_error?: string } | undefined)?.__parse_error)
      if (broken.length && result.truncated) brokenStalls++
      else brokenStalls = 0
      if (result.truncated) {
        truncations++
        emit({
          t: 'notice',
          sessionId: s.id,
          level: 'warn',
          text:
            tr('قُطع رد النموذج عند حد الإخراج قبل اكتماله', 'The model reply hit its output limit before finishing') +
            (broken.length ? tr(` قبل اكتمال استدعاء «${broken[0].name}» — فلم يُنفَّذ.`, ` before “${broken[0].name}” was complete — it did not run.`) : '.')
        })
      }

      if (!uses.length && !text) {
        if (result.truncated) {
          if (++truncStalls >= TRUNCATION_STALL_LIMIT)
            throw new LlmError(
              `تكرر قطع رد النموذج عند حد الإخراج (${truncations} مرات) دون إتمام أي استدعاء. ` +
                `ارفع «أقصى tokens للرد» من إعدادات «البيئة والحدود»، أو قسّم الطلب على خطوات أصغر، أو اختر نموذجًا بسعة إخراج أكبر ثم أعد المحاولة.`
            )
          persistPush(s, [{ role: 'user', origin: 'system', content: [{ type: 'text', text: truncationAdvice(truncStalls) }] }])
          continue
        }
        if (++emptyRetries > 2) throw new LlmError('أعاد النموذج ردوداً فارغة متكررة. جرّب نموذجاً آخر.')
        persistPush(s, [{ role: 'user', origin: 'system', content: [{ type: 'text', text: 'الرد السابق كان فارغاً؛ لا تغييرات جديدة في الحالة.' }] }])
        continue
      }
      truncStalls = 0
      emptyRetries = 0

      if (!uses.length) {
        persistPush(s, [{ role: 'assistant', content: result.content }])
        if (result.truncated) {
          persistPush(s, [{ role: 'user', origin: 'system', content: [{ type: 'text', text: truncationAdvice(truncations) }] }])
          continue
        }
        if (s.pending.length) continue
        const openPlan = s.plan.filter((t) => t.status !== 'done')
        if (openPlan.length) planOpenAtEnd = true
        reason = 'done'
        break
      }

      const assistantMsg: Msg = { role: 'assistant', content: result.content }
      persistPush(s, [assistantMsg])
      const results = await execTools(s, uses, ctx)
      const blocks: Block[] = uses.map((u) => {
        if (broken.some((b) => b.id === u.id))
          return {
            type: 'tool_result',
            tool_use_id: u.id,
            content: `قُطع هذا الاستدعاء عند حد الإخراج قبل اكتمال JSON، فلم يُنفَّذ. ${truncationAdvice(truncations)}`,
            is_error: true
          }
        const r = results.get(u.id) ?? { content: 'لم تُنفَّذ (أُوقفت العملية).', isError: true }
        const images = ctx.vision ? r.images : undefined
        return { type: 'tool_result', tool_use_id: u.id, content: r.content, is_error: !!r.isError, images }
      })
      const verdict = guard.check(uses, results)
      if (verdict.warning) {
        blocks.push({ type: 'text', text: verdict.warning })
      }
      toolCallsTotal += uses.length
      if (!budgetWarned && settings.maxSteps > 0 && step >= Math.ceil(settings.maxSteps * 0.8)) {
        budgetWarned = true
        blocks.push({ type: 'text', text: toolCallBudgetReminder(toolCallsTotal) })
      }

      if (s.mode === 'agent' && s.memory) {
        const mem = s.memory
        for (const u of uses) {
          const r = results.get(u.id)
          if (r && u.name === 'computer') {
            recordAction(mem, step, describeUse(u), String(r.content ?? '').split('\n')[0], !r.isError)
          }
          if (!r || r.isError) continue
          const inp = (u.input ?? {}) as { path?: unknown; to?: unknown; files?: unknown }
          if (u.name === 'write_file' || u.name === 'edit_file') {
            recordAgentFile(mem, String(inp.path ?? ''), u.name === 'edit_file' ? 'edit' : 'write', step)
          } else if (u.name === 'move_path') {
            recordAgentFile(mem, String(inp.to ?? ''), 'move', step)
          } else if (u.name === 'delete_path') {
            recordAgentFile(mem, String(inp.path ?? ''), 'delete', step)
          } else if (u.name === 'apply_patch' && Array.isArray(inp.files)) {
            for (const f of inp.files as Array<{ path?: unknown }>) recordAgentFile(mem, String(f?.path ?? ''), 'edit', step)
          }
        }
      }

      const resultMsg: Msg = { role: 'user', origin: 'tool', content: blocks }
      persistPush(s, [resultMsg])
      if (brokenStalls >= 4)
        throw new LlmError(
          `تكرّر قطع استدعاءات الأدوات عند حد الإخراج ${brokenStalls} مرات متتالية دون اكتمال JSON واحد. ` +
            'قسّم المحتوى إلى دفعات أصغر (write_file مع append=true على أجزاء)، أو ارفع «أقصى tokens للرد» من إعدادات «البيئة والحدود»، ثم اضغط «استئناف».'
        )
      const dropped = dropStaleImages(s.messages)
      const shrunk = estimateTokens(system, s.messages, toolsChars) > win * SOFT_SHRINK_RATIO && shrinkOld(s.messages)
      if (dropped || shrunk || trimmed) db().msgReplace(s.id, persistableAll(s.messages))
      if (s.project) touchProject(s.project.id)
      if (signal.aborted) throw abortError()
    }
  } catch (e) {
    if (e instanceof RunBudgetStop) {
      reason = e.reason
      emit({ t: 'notice', sessionId: s.id, level: 'warn', text: e.message })
    } else if (isAbort(e)) reason = 'stopped'
    else {
      reason = 'error'
      if (e instanceof LlmError && e.code === 'credit_exhausted') {
        emit({
          t: 'credit_exhausted',
          sessionId: s.id,
          available: Math.max(0, e.credit?.available ?? 0),
          charged: e.credit?.charged,
          unpaid: e.credit?.unpaid,
          requestId: e.credit?.requestId,
          resumable: true
        })
      }
      const msg = e instanceof LlmError ? e.message : errMsg(e)
      log.error('انتهت جولة الوكيل بخطأ', msg)
      emit({ t: 'notice', sessionId: s.id, level: 'error', text: stopNotice(e, active.current, msg) })
    }
  } finally {
    s.running = false
    s.abort = null
    s.resumable = planOpenAtEnd || (reason !== 'done' && reason !== 'stopped')
    const pendingAsks = [...s.asks.values()]
    s.asks.clear()
    for (const resolve of pendingAsks) resolve('')
    try {
      s.save()
      scheduleChatPush(s.id)
    } catch (e) {
      log.warn('تعذّر حفظ الجلسة عند إنهاء الجولة', errMsg(e))
    }
    try {
      desktopController.endSession(s.id, reason)
    } catch (e) {
      log.warn('تعذّر إنهاء جلسة سطح المكتب', errMsg(e))
    }
    if (s.mode === 'agent' && reason === 'done' && !planOpenAtEnd && !s.plan.some((t) => t.status !== 'done') && s.memory?.goal) {
      try {
        recordTaskOutcome(s.memory.goal, lastAssistantText(s), s.memory.files.map((f) => f.path))
      } catch (e) {
        log.warn('تعذّر تسجيل نتيجة المهمة', errMsg(e))
      }
    }
    if (reason === 'done' && s.project) void checkpoint(s.project.dir, 'نهاية المهمة').catch((e) => log.warn('تعذّر حفظ نقطة استرجاع نهاية المهمة', errMsg(e)))
    if (titlePromise && reason === 'done' && derivedTitle) {
      try {
        const generated = await Promise.race([titlePromise, new Promise<string>((resolve) => setTimeout(() => resolve(''), 12000))])
        if (generated && s.title === derivedTitle) s.title = generated
      } catch (e) {
        log.warn('تعذّر توليد عنوان المحادثة', errMsg(e))
      }
    }
    emit({ t: 'status', sessionId: s.id, phase: 'idle' })
    emit({ t: 'run_end', sessionId: s.id, reason })
  }
}

async function compactNow(s: Session, a: Active, signal: AbortSignal, keep = 10): Promise<boolean> {
  emit({ t: 'status', sessionId: s.id, phase: 'compacting', label: 'تلخيص السياق' })
  try {
    const summarize = await summarizer(s, a, signal)
    let summary = ''
    const compacted = await buildCompacted(s.messages, async (prompt, text) => (summary = await summarize(prompt, text)), keep)
    if (!compacted) return false
    if (!summary.trim() || summary.trim() === '(ملخص فارغ)') {
      log.warn('فشل التلخيص: ملخص فارغ — أُبقي السجل كما هو')
      return false
    }
    if (s.mode === 'agent' && s.memory) {
      const digest = actionsDigest(s.memory)
      const first = compacted[0]?.content[0]
      if (digest && first && first.type === 'text') first.text += `\n\n${digest}`
    }
    db().msgReplace(s.id, persistableAll(compacted))
    s.messages = compacted
    emit({ t: 'notice', sessionId: s.id, level: 'info', text: tr('جرى تلخيص الجزء القديم من المحادثة للحفاظ على السياق.', 'Older parts of the chat were summarized to keep the context.') })
    return true
  } catch (e) {
    if (isAbort(e)) throw e
    log.warn('فشل التلخيص', errMsg(e))
    return false
  }
}

function repairDangling(s: Session) {
  const answered = new Set<string>()
  for (const m of s.messages)
    for (const b of m.content)
      if (b.type === 'tool_result') answered.add(b.tool_use_id)
  const rebuilt: Msg[] = []
  let repaired = false
  for (const m of s.messages) {
    rebuilt.push(m)
    if (m.role !== 'assistant') continue
    const stubs: Block[] = []
    for (const b of m.content) {
      if (b.type !== 'tool_use' || answered.has(b.id)) continue
      answered.add(b.id)
      stubs.push({
        type: 'tool_result',
        tool_use_id: b.id,
        content: 'انقطع التنفيذ قبل اكتمال هذه الأداة (إغلاق أو إيقاف)؛ الحالة الفعلية غير مؤكدة.',
        is_error: true
      })
    }
    if (stubs.length) {
      rebuilt.push({ role: 'user', origin: 'tool', content: stubs })
      repaired = true
    }
  }
  if (repaired) {
    s.messages = rebuilt
    db().msgReplace(s.id, persistableAll(rebuilt))
    s.save()
  }
}

export function answerAsk(s: Session, askId: string, value: string) {
  const resolve = s.asks.get(askId)
  if (!resolve) return
  resolve(value)
  emit({ t: 'ask_answered', sessionId: s.id, askId, value })
}
