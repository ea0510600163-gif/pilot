export interface VerifyWindowPredicate {
  title_contains?: string
  title_equals?: string
}

export interface VerifyElementPredicate {
  name: string
  exists?: boolean
  enabled?: boolean
  offscreen?: boolean
  value_contains?: string
  value_equals?: string
}

export type VerifyPredicate = { window: VerifyWindowPredicate } | { element: VerifyElementPredicate }

export interface VerifyElementSnapshot {
  found: boolean
  enabled?: boolean
  offscreen?: boolean
  value?: string | null
}

export interface VerifySnapshot {
  windowTitle: string
  elements: Map<string, VerifyElementSnapshot>
}

const WINDOW_KEYS = new Set(['title_contains', 'title_equals'])
const ELEMENT_KEYS = new Set(['name', 'exists', 'enabled', 'offscreen', 'value_contains', 'value_equals'])

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

export function validateVerifyPredicates(value: unknown): { ok: true; predicates: VerifyPredicate[] } | { ok: false; error: string } {
  if (!Array.isArray(value) || value.length < 1 || value.length > 8) {
    return { ok: false, error: 'expect must contain 1 to 8 predicate items; split independent assertions into separate items' }
  }
  const predicates: VerifyPredicate[] = []
  for (const [idx, item] of value.entries()) {
    if (!isRecord(item)) return { ok: false, error: `expect[${idx}] must be an object with exactly one of window/element` }
    const keys = Object.keys(item)
    if (keys.length !== 1 || (keys[0] !== 'window' && keys[0] !== 'element')) {
      return { ok: false, error: `expect[${idx}] must contain exactly one window or element object` }
    }
    const body = item[keys[0]]
    if (!isRecord(body)) return { ok: false, error: `expect[${idx}].${keys[0]} must be an object` }
    if (keys[0] === 'window') {
      const bad = Object.keys(body).find((k) => !WINDOW_KEYS.has(k))
      if (bad) return { ok: false, error: `expect[${idx}].window has unknown field '${bad}'` }
      const out: VerifyWindowPredicate = {}
      for (const k of WINDOW_KEYS) {
        const v = body[k]
        if (v === undefined) continue
        if (typeof v !== 'string' || !v) return { ok: false, error: `expect[${idx}].window.${k} must be a non-empty string` }
        out[k as keyof VerifyWindowPredicate] = v
      }
      if (!Object.keys(out).length) return { ok: false, error: `expect[${idx}].window needs title_contains or title_equals` }
      predicates.push({ window: out })
    } else {
      const bad = Object.keys(body).find((k) => !ELEMENT_KEYS.has(k))
      if (bad) return { ok: false, error: `expect[${idx}].element has unknown field '${bad}'` }
      const name = body.name
      if (typeof name !== 'string' || !name.trim()) return { ok: false, error: `expect[${idx}].element.name must be a non-empty string` }
      const out: VerifyElementPredicate = { name: name.trim() }
      for (const k of ['exists', 'enabled', 'offscreen'] as const) {
        const v = body[k]
        if (v === undefined) continue
        if (typeof v !== 'boolean') return { ok: false, error: `expect[${idx}].element.${k} must be a boolean` }
        out[k] = v
      }
      for (const k of ['value_contains', 'value_equals'] as const) {
        const v = body[k]
        if (v === undefined) continue
        if (typeof v !== 'string') return { ok: false, error: `expect[${idx}].element.${k} must be a string` }
        out[k] = v
      }
      predicates.push({ element: out })
    }
  }
  return { ok: true, predicates }
}

export function evaluateVerifyPredicates(predicates: VerifyPredicate[], snapshot: VerifySnapshot): { met: boolean; failures: string[] } {
  const failures: string[] = []
  for (const p of predicates) {
    if ('window' in p) {
      const title = snapshot.windowTitle
      if (p.window.title_contains !== undefined && !title.includes(p.window.title_contains)) {
        failures.push(`window title ${JSON.stringify(title)} does not contain ${JSON.stringify(p.window.title_contains)}`)
      }
      if (p.window.title_equals !== undefined && title !== p.window.title_equals) {
        failures.push(`window title ${JSON.stringify(title)} does not equal ${JSON.stringify(p.window.title_equals)}`)
      }
      continue
    }
    const el = p.element
    const snap = snapshot.elements.get(el.name)
    const found = snap?.found === true
    const wantExists = el.exists ?? true
    if (wantExists && !found) failures.push(`element ${JSON.stringify(el.name)} was not found`)
    if (!wantExists && found && snap?.offscreen !== true) failures.push(`element ${JSON.stringify(el.name)} still exists on screen`)
    if (!found) continue
    if (el.enabled !== undefined && (snap?.enabled === true) !== el.enabled) {
      failures.push(`element ${JSON.stringify(el.name)} enabled=${snap?.enabled === true} but predicate requires ${el.enabled}`)
    }
    if (el.offscreen !== undefined && (snap?.offscreen === true) !== el.offscreen) {
      failures.push(`element ${JSON.stringify(el.name)} offscreen=${snap?.offscreen === true} but predicate requires ${el.offscreen}`)
    }
    if (el.value_contains !== undefined && !(typeof snap?.value === 'string' && snap.value.includes(el.value_contains))) {
      failures.push(`element ${JSON.stringify(el.name)} value does not contain ${JSON.stringify(el.value_contains)}`)
    }
    if (el.value_equals !== undefined && snap?.value !== el.value_equals) {
      failures.push(`element ${JSON.stringify(el.name)} value does not equal ${JSON.stringify(el.value_equals)}`)
    }
  }
  return { met: failures.length === 0, failures }
}

export interface VerifyWaitResult {
  met: boolean
  polls: number
  elapsedMs: number
  failures: string[]
}

export async function waitForVerifyStable(
  probe: () => Promise<VerifySnapshot>,
  predicates: VerifyPredicate[],
  opts: { timeoutMs: number; stableSamples?: number; pollMs?: number; signal?: AbortSignal; sleep?: (ms: number) => Promise<void> }
): Promise<VerifyWaitResult> {
  const timeoutMs = Math.max(0, Math.floor(opts.timeoutMs))
  const stableSamples = Math.max(1, Math.floor(opts.stableSamples ?? 1))
  const pollMs = Math.max(10, Math.floor(opts.pollMs ?? 200))
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const started = Date.now()
  let polls = 0
  let streak = 0
  let failures: string[] = ['not probed yet']
  for (;;) {
    if (opts.signal?.aborted) throw new Error('aborted')
    polls++
    try {
      const snapshot = await probe()
      const verdict = evaluateVerifyPredicates(predicates, snapshot)
      failures = verdict.failures
      streak = verdict.met ? streak + 1 : 0
      if (verdict.met && streak >= stableSamples) return { met: true, polls, elapsedMs: Date.now() - started, failures: [] }
    } catch (e) {
      if (opts.signal?.aborted) throw e
      streak = 0
      failures = [`probe failed: ${e instanceof Error ? e.message : String(e)}`]
    }
    const elapsed = Date.now() - started
    if (elapsed >= timeoutMs) return { met: false, polls, elapsedMs: elapsed, failures }
    await sleep(Math.min(pollMs, timeoutMs - elapsed))
  }
}
