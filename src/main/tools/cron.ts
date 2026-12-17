import { db } from '../store/db'
import { getSettings } from '../store/providers'
import { log } from '../logger'
import { errMsg, uid } from '../util/index'
import { fail, ok, schema, type Tool, type ToolResult } from './types'

export type CronKind = 'every' | 'daily' | 'once'

export interface CronJob {
  id: string
  name: string
  prompt: string
  kind: CronKind
  minutes?: number
  time?: string
  at?: string
  enabled: boolean
  createdAt: number
  nextRunAt: number | null
  lastRunAt: number | null
  lastError: string | null
}

const COLLECTION = 'cronJobs'
const MAX_JOBS = 50
const MAX_PROMPT_CHARS = 4000
const TICK_MS = 30_000
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/

export function nextCronRun(job: Pick<CronJob, 'kind' | 'minutes' | 'time' | 'at'>, fromMs: number): number | null {
  if (job.kind === 'every') {
    const m = Math.floor(Number(job.minutes ?? 0))
    return m >= 1 ? fromMs + m * 60_000 : null
  }
  if (job.kind === 'daily') {
    if (!job.time || !TIME_RE.test(job.time)) return null
    const [h, min] = job.time.split(':').map(Number)
    const d = new Date(fromMs)
    d.setHours(h, min, 0, 0)
    if (d.getTime() <= fromMs) d.setDate(d.getDate() + 1)
    return d.getTime()
  }
  const t = job.at ? Date.parse(job.at) : NaN
  return Number.isFinite(t) && t > fromMs ? t : null
}

export function listCronJobs(): CronJob[] {
  return db().all<CronJob>(COLLECTION).sort((a, b) => a.createdAt - b.createdAt)
}

function saveCronJob(job: CronJob): void {
  db().put(COLLECTION, job.id, job)
}

export function createCronJob(input: { name: string; prompt: string; kind: CronKind; minutes?: number; time?: string; at?: string }): CronJob {
  const now = Date.now()
  const job: CronJob = {
    id: uid('cron_'),
    name: input.name,
    prompt: input.prompt,
    kind: input.kind,
    minutes: input.minutes,
    time: input.time,
    at: input.at,
    enabled: true,
    createdAt: now,
    nextRunAt: null,
    lastRunAt: null,
    lastError: null
  }
  job.nextRunAt = nextCronRun(job, now)
  saveCronJob(job)
  return job
}

export function deleteCronJob(id: string): boolean {
  if (!db().get<CronJob>(COLLECTION, id)) return false
  db().del(COLLECTION, id)
  return true
}

export async function runCronJobNow(job: CronJob): Promise<ToolResult> {
  try {
    const { createSession } = await import('../agent/session')
    const { runAgent } = await import('../agent/loop')
    const s = createSession('studio')
    s.title = job.name.slice(0, 80)
    s.save()
    job.lastRunAt = Date.now()
    job.lastError = null
    saveCronJob(job)
    void runAgent(s, { userText: job.prompt }).catch((e) => log.warn(`cron job failed: ${job.id}`, errMsg(e)))
    return ok(`بدأت المهمة المجدولة «${job.name}» في محادثة جديدة.`)
  } catch (e) {
    job.lastError = errMsg(e).slice(0, 300)
    saveCronJob(job)
    return fail(`تعذّر تشغيل المهمة المجدولة: ${job.lastError}`)
  }
}

function describeJob(job: CronJob): string {
  const schedule =
    job.kind === 'every'
      ? `كل ${job.minutes ?? '?'} دقيقة`
      : job.kind === 'daily'
        ? `يومياً في ${job.time ?? '?'}`
        : `مرة واحدة في ${job.at ?? '?'}`
  const next = job.nextRunAt ? new Date(job.nextRunAt).toLocaleString('ar-EG') : '—'
  const last = job.lastRunAt ? new Date(job.lastRunAt).toLocaleString('ar-EG') : 'لم يُشغَّل بعد'
  return `[${job.id}] ${job.name} — ${schedule} — التالي: ${next} — آخر تشغيل: ${last}${job.enabled ? '' : ' (معطّل)'}\nالمحتوى: ${job.prompt.slice(0, 200)}`
}

let schedulerTimer: ReturnType<typeof setInterval> | null = null
let tickRunning = false

export async function cronTick(nowMs: number = Date.now()): Promise<void> {
  if (tickRunning) return
  tickRunning = true
  try {
    if (getSettings().cronEnabled === false) return
    for (const job of listCronJobs()) {
      if (!job.enabled || job.nextRunAt === null || job.nextRunAt > nowMs) continue
      job.nextRunAt = job.kind === 'once' ? null : nextCronRun(job, nowMs)
      if (job.kind === 'once') job.enabled = false
      saveCronJob(job)
      await runCronJobNow(job)
    }
  } catch (e) {
    log.warn('cron tick failed', errMsg(e))
  } finally {
    tickRunning = false
  }
}

export function startCronScheduler(): void {
  if (schedulerTimer) return
  schedulerTimer = setInterval(() => void cronTick(), TICK_MS)
  schedulerTimer.unref?.()
}

export const cronTools: Tool[] = [
  {
    name: 'cron_create',
    description:
      'Create a scheduled task: the agent runs the prompt in a fresh studio session at the chosen times. schedule_kind="every" needs minutes (>=1); "daily" needs time "HH:MM" (local clock); "once" needs at (ISO datetime). The job stores in the app database and runs while the app is open (enable/disable in Settings > System). Returns the job id and next run time.',
    schema: schema(
      {
        name: { type: 'string', description: 'Short job name shown in chat titles' },
        prompt: { type: 'string', description: 'Instruction the agent runs at each scheduled time' },
        schedule_kind: { type: 'string', enum: ['every', 'daily', 'once'], description: 'Schedule type' },
        minutes: { type: 'integer', description: 'For every: interval in minutes, at least 1' },
        time: { type: 'string', description: 'For daily: time of day "HH:MM"' },
        at: { type: 'string', description: 'For once: ISO datetime, e.g. 2026-12-20T09:00:00' }
      },
      ['name', 'prompt', 'schedule_kind']
    ),
    async run(i) {
      const name = String(i.name ?? '').trim()
      const prompt = String(i.prompt ?? '').trim()
      if (!name) return fail('حدّد name للاسم القصير.')
      if (!prompt) return fail('حدّد prompt: التعليمات التي ستُشغَّل.')
      if (prompt.length > MAX_PROMPT_CHARS) return fail(`المحتوى أطول من الحد الأقصى ${MAX_PROMPT_CHARS} حرفاً.`)
      if (listCronJobs().length >= MAX_JOBS) return fail(`بلغت المهام المجدولة الحد الأقصى (${MAX_JOBS}). احذف مهمة أولاً.`)
      const kind = (['every', 'daily', 'once'] as const).includes(i.schedule_kind) ? (i.schedule_kind as CronKind) : null
      if (!kind) return fail('schedule_kind يجب أن تكون every أو daily أو once.')
      const minutes = i.minutes === undefined ? undefined : Math.floor(Number(i.minutes))
      if (kind === 'every' && (minutes === undefined || minutes < 1)) return fail('for every حدّد minutes عدد دقائق صحيحاً >= 1.')
      const time = i.time === undefined ? undefined : String(i.time)
      if (kind === 'daily' && (!time || !TIME_RE.test(time))) return fail('for daily حدّد time بالشكل "HH:MM".')
      const at = i.at === undefined ? undefined : String(i.at)
      if (kind === 'once' && (!at || !Number.isFinite(Date.parse(at)))) return fail('for once حدّد at بتاريخ ISO صالح.')
      const job = createCronJob({ name, prompt, kind, minutes, time, at })
      if (job.nextRunAt === null) {
        deleteCronJob(job.id)
        return fail('الموعد المحسوب غير صالح أو في الماضي — راجع الجدول.')
      }
      return ok(`أُنشئت المهمة المجدولة.\n${describeJob(job)}`)
    }
  },
  {
    name: 'cron_list',
    parallel: true,
    description: 'List scheduled tasks (cron_create): id, name, schedule, next run, last run. Use cron_run_now to run one immediately, cron_delete to remove it.',
    schema: schema({}, []),
    async run() {
      const jobs = listCronJobs()
      if (!jobs.length) return ok('لا توجد مهام مجدولة.')
      return ok(jobs.map(describeJob).join('\n'))
    }
  },
  {
    name: 'cron_run_now',
    description: 'Run one scheduled task immediately in a fresh studio session. Give the job id from cron_create/cron_list.',
    schema: schema({ id: { type: 'string', description: 'Job id, e.g. cron_...' } }, ['id']),
    async run(i) {
      const job = db().get<CronJob>(COLLECTION, String(i.id ?? ''))
      if (!job) return fail(`لا توجد مهمة بهذا المعرّف: ${String(i.id ?? '')}`)
      return runCronJobNow(job)
    }
  },
  {
    name: 'cron_delete',
    description: 'Delete a scheduled task by id so it never runs again. Give the job id from cron_create/cron_list.',
    schema: schema({ id: { type: 'string', description: 'Job id to delete' } }, ['id']),
    async run(i) {
      if (!deleteCronJob(String(i.id ?? ''))) return fail(`لا توجد مهمة بهذا المعرّف: ${String(i.id ?? '')}`)
      return ok(`حُذفت المهمة المجدولة ${String(i.id)}.`)
    }
  }
]
