import type { ModelCost } from '../../shared/types'
import type { LlmUsage } from './types'

const MILLION = 1_000_000

function finiteNonNegative(v: unknown, fallback = 0): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN
  return Number.isFinite(n) && n >= 0 ? n : fallback
}

export function stepCost(u: LlmUsage, c: ModelCost | undefined): number | undefined {
  if (!c) return undefined
  const at = (tokens: number, price: number) => (tokens / MILLION) * price
  const inPrice = finiteNonNegative(c.input)
  const total =
    at(finiteNonNegative(u.input), inPrice) +
    at(finiteNonNegative(u.output), finiteNonNegative(c.output)) +
    at(finiteNonNegative(u.cachedRead), finiteNonNegative(c.cacheRead, inPrice)) +
    at(finiteNonNegative(u.cacheWrite), finiteNonNegative(c.cacheWrite, inPrice))
  return Number.isFinite(total) ? total : undefined
}

export function addCost(s: { cost?: number }, u: LlmUsage, c: ModelCost | undefined): number | undefined {
  const add = stepCost(u, c)
  if (add === undefined) return s.cost ?? undefined
  const next = Math.round((finiteNonNegative(s.cost) + add) * 1e6) / 1e6
  s.cost = Number.isFinite(next) ? next : finiteNonNegative(s.cost)
  return s.cost
}
