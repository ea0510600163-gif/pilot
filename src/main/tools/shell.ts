import { clip, resolvePath, sleep, abortError } from '../util/index'
import { detectUrls, processes } from './processes'
import { arabicPathAdvice, commandNotFoundAdvice, installNote, powerShellParseAdvice } from './shellAdvice'
import { Tool, fail, ok, schema } from './types'

const waitFor = async (cond: () => boolean, ms: number, signal: AbortSignal, step = 150) => {
  const end = Date.now() + ms
  while (!cond() && Date.now() < end) await sleep(step, signal)
}

export const shellTools: Tool[] = [
  {
    name: 'run_command',
    phase: 'acting',
    description:
      'Execute a PowerShell command with full privileges. Returns exit code and output for foreground commands, or process_id and initial output when background=true.',
    schema: schema(
      {
        command: { type: 'string', description: 'PowerShell command string (chain with ";")' },
        cwd: { type: 'string', description: 'Working directory (default: active project/workspace root)' },
        background: { type: 'boolean', description: 'Run as a background process (for dev servers or watchers)' },
        name: { type: 'string', description: 'Optional label for the process' },
        description: { type: 'string', description: 'Optional short human description of what this command does (shown in process lists/history)' },
        input: { type: 'string', description: 'Optional initial stdin text written immediately after spawn (background=true only)' },
        timeout_sec: { type: 'number', description: 'Foreground timeout in seconds (5–1800)' }
      },
      ['command']
    ),
    async run(i, ctx) {
      if (ctx.signal.aborted) throw abortError()
      if (i.input != null && !i.background) return fail('حقل input يعمل فقط مع background=true (يُكتب في stdin فور التشغيل).')
      const cwd = resolvePath(ctx.cwd(), i.cwd ?? '.')
      const p = processes.spawn(String(i.command), cwd, i.name ?? i.description, ctx.sessionId)
      if (i.background && i.input != null) p.write(String(i.input))
      const onAbort = () => p.kill()
      ctx.signal.addEventListener('abort', onAbort, { once: true })
      try {
        if (i.background) {
          await waitFor(() => !p.running || detectUrls(p.buf).length > 0, 5000, ctx.signal)
          const peeked = processes.readNew(p, false)
          const out = peeked.length > 4000 ? peeked.slice(0, 4000) + '\n[... المخرجات أطول من 4000 حرف — التفاصيل الكاملة عبر read_process_output ...]' : peeked
          const urls = detectUrls(p.buf)
          const head =
            `process_id: ${p.id}  (${p.running ? 'يعمل' : `انتهى برمز ${p.exitCode}`})\n` +
            (urls.length ? `urls: ${urls.join(', ')}\n` : '') +
            `--- أول مخرجات (معاينة غير مُستهلِكة — read_process_output يعيدها كاملة) ---\n${out || '(لا مخرجات بعد؛ استخدم read_process_output)'}`
          if (!p.running && p.exitCode !== 0) return fail(head)
          return ok(head)
        }
        const limit = Math.min(Math.max(Number(i.timeout_sec) || ctx.settings().commandTimeoutSec || 600, 5), 1800) * 1000
        await waitFor(() => !p.running, limit, ctx.signal, 100)
        if (ctx.signal.aborted) throw abortError()
        const rawOut = processes.readNew(p)
        const out = clip(rawOut, 50000)
        if (p.running) {
          const urls = detectUrls(p.buf)
          p.kill()
          return fail(
            `⏱ تجاوز المهلة (${limit / 1000}ث) وتم إيقاف الأمر. إن كان خادماً مستمراً فاستخدم background=true. ${urls.length ? 'لوحظت الروابط: ' + urls.join(', ') : ''}\n--- المخرجات حتى الآن ---\n${out}`
          )
        }
        const body = `exit code: ${p.exitCode}\nstatus: ${p.exitCode === 0 ? 'completed' : 'failed'}${rawOut.length > 50000 ? '\ntruncated: output exceeded 50000 chars (excerpt head/tail shown)' : ''}\n--- output ---\n${out || '(لا مخرجات)'}`
        if (p.exitCode === 0) {
          const notes = [installNote(String(i.command)), arabicPathAdvice(String(i.command))].filter(Boolean)
          return ok(notes.length ? `${body}\n\n${notes.join('\n\n')}` : body)
        }
        const sections = [commandNotFoundAdvice(String(i.command), out), powerShellParseAdvice(String(i.command), out), arabicPathAdvice(String(i.command))].filter(Boolean)
        return fail(sections.length ? `${body}\n\n--- تشخيص ---\n${sections.join('\n\n')}` : body)
      } finally {
        ctx.signal.removeEventListener('abort', onAbort)
      }
    }
  },
  {
    name: 'read_process_output',
    description: 'Read new stdout/stderr output and status from a background process started by run_command. peek=true returns the pending output without consuming it, so it can be re-read.',
    schema: schema(
      {
        id: { type: 'string', description: 'process_id returned by run_command' },
        wait_ms: { type: 'number', description: 'Milliseconds to wait for new output (default 1000, max 30000)' },
        peek: { type: 'boolean', description: 'Return pending output without advancing the read cursor (default false: consume)' }
      },
      ['id']
    ),
    async run(i, ctx) {
      const p = processes.get(String(i.id))
      if (!p || p.owner !== ctx.sessionId) return fail(`لا توجد عملية بالمعرّف ${i.id}. استخدم list_processes.`)
      const start = p.total
      await waitFor(() => p.total > start || !p.running, Math.min(Number(i.wait_ms) || 1000, 30000), ctx.signal)
      const out = clip(processes.readNew(p, !i.peek), 30000)
      const urls = detectUrls(p.buf)
      const body = `${p.running ? 'يعمل' : `انتهى برمز ${p.exitCode}`}${urls.length ? ' | ' + urls.join(', ') : ''}\n--- ${i.peek ? 'معاينة (غير مُستهلَكة)' : 'جديد'} ---\n${out || '(لا جديد)'}`
      if (!p.running && p.exitCode !== 0) return fail(body)
      return ok(body)
    }
  },
  {
    name: 'send_process_input',
    description: 'Send stdin text to a running background process.',
    schema: schema(
      {
        id: { type: 'string', description: 'process_id' },
        input: { type: 'string', description: 'Text to send' },
        press_enter: { type: 'boolean', description: 'Append Enter key (default true)' }
      },
      ['id', 'input']
    ),
    async run(i, ctx) {
      if (ctx.signal.aborted) return fail('أُوقف: هذه الجلسة متوقفة.')
      const p = processes.get(String(i.id))
      if (!p || p.owner !== ctx.sessionId || !p.running) return fail('العملية غير موجودة أو انتهت.')
      const sent = p.write(String(i.input) + (i.press_enter === false ? '' : '\r'))
      if (!sent) return fail('تعذّر الكتابة في إدخال العملية (انتهت أو أُغلق stdin). تحقق بـ read_process_output/list_processes.')
      return ok('أُرسل.')
    }
  },
  {
    name: 'stop_process',
    description: 'Terminate a background process and its child tree.',
    schema: schema({ id: { type: 'string', description: 'process_id to stop' } }, ['id']),
    async run(i, ctx) {
      const p = processes.get(String(i.id))
      if (!p || p.owner !== ctx.sessionId) return fail('عملية غير موجودة.')
      processes.stop(p.id)
      await waitFor(() => !p.running, 3000, ctx.signal)
      if (p.running) return fail(`لم تتوقف العملية ${p.id} خلال 3 ثوانٍ — قد يبقى ابنها يعمل. تحقق عبر list_processes وأعد stop_process إن لزم.`)
      return ok('أُوقفت وتحقّق توقفها.')
    }
  },
  {
    name: 'list_processes',
    parallel: true,
    description: 'List all processes started in this session with their id, running status, exit code, and command.',
    schema: schema({}),
    async run(_i, ctx) {
      const l = processes.list(ctx.sessionId)
      return ok(l.length ? l.map((p) => `${p.id}  ${p.running ? 'يعمل' : 'انتهى(' + p.exitCode + ')'}  ${p.name}  —  ${p.command.slice(0, 100)}`).join('\n') : 'لا عمليات.')
    }
  }
]
