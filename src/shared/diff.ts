import type { FileDiff } from './types'

type DiffKind = 'ctx' | 'add' | 'del'
interface DiffLine {
  kind: DiffKind
  text: string
  oldNo: number | null
  newNo: number | null
}
interface DiffStats {
  added: number
  removed: number
}

export const DIFF_MAX_CHARS = 100_000

const LCS_CELL_LIMIT = 4_000_000

const splitLines = (s: string): string[] => (s === '' ? [] : s.split('\n'))

export function diffLines(before: string, after: string): DiffLine[] {
  const a = splitLines(before)
  const b = splitLines(after)
  if (!a.length && !b.length) return []
  if (!a.length) return b.map((text, n) => ({ kind: 'add' as const, text, oldNo: null, newNo: n + 1 }))
  if (!b.length) return a.map((text, n) => ({ kind: 'del' as const, text, oldNo: n + 1, newNo: null }))

  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }
  const midA = a.slice(start, endA)
  const midB = b.slice(start, endB)

  const out: DiffLine[] = []
  let oldNo = 0
  let newNo = 0
  for (let n = 0; n < start; n++) {
    oldNo++
    newNo++
    out.push({ kind: 'ctx', text: a[n], oldNo, newNo })
  }

  if (midA.length * midB.length > LCS_CELL_LIMIT) {
    for (const text of midA) out.push({ kind: 'del', text, oldNo: ++oldNo, newNo: null })
    for (const text of midB) out.push({ kind: 'add', text, oldNo: null, newNo: ++newNo })
    for (let n = endA; n < a.length; n++) {
      oldNo++
      newNo++
      out.push({ kind: 'ctx', text: a[n], oldNo, newNo })
    }
    return out
  }

  const w = midB.length + 1
  const dp = new Uint32Array((midA.length + 1) * w)
  for (let i = midA.length - 1; i >= 0; i--)
    for (let j = midB.length - 1; j >= 0; j--)
      dp[i * w + j] = midA[i] === midB[j] ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1])

  let i = 0
  let j = 0
  while (i < midA.length && j < midB.length) {
    if (midA[i] === midB[j]) {
      oldNo++
      newNo++
      out.push({ kind: 'ctx', text: midA[i], oldNo, newNo })
      i++
      j++
    } else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) {
      out.push({ kind: 'del', text: midA[i], oldNo: ++oldNo, newNo: null })
      i++
    } else {
      out.push({ kind: 'add', text: midB[j], oldNo: null, newNo: ++newNo })
      j++
    }
  }
  while (i < midA.length) out.push({ kind: 'del', text: midA[i++], oldNo: ++oldNo, newNo: null })
  while (j < midB.length) out.push({ kind: 'add', text: midB[j++], oldNo: null, newNo: ++newNo })
  for (let n = endA; n < a.length; n++) {
    oldNo++
    newNo++
    out.push({ kind: 'ctx', text: a[n], oldNo, newNo })
  }
  return out
}

export function diffStats(lines: readonly DiffLine[]): DiffStats {
  let added = 0
  let removed = 0
  for (const l of lines) {
    if (l.kind === 'add') added++
    else if (l.kind === 'del') removed++
  }
  return { added, removed }
}

export function makeDiff(path: string, kind: FileDiff['kind'], before: string, after: string): FileDiff | null {
  if (before.length + after.length > DIFF_MAX_CHARS) return null
  const { added, removed } = diffStats(diffLines(before, after))
  return { path, kind, before, after, added, removed }
}
