function normalizeUiName(v: string): string {
  return v
    .replace(/[\u064B-\u065F\u0670\u0640\u200E\u200F]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/^ال/, '')
    .toLowerCase()
    .trim()
}

export function closestUiNames(query: string, names: string[], limit: number): string[] {
  const q = normalizeUiName(query)
  if (!q) return []
  const grams = (t: string) => {
    const out = new Set<string>()
    for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2))
    return out
  }
  const qg = grams(q)
  const seen = new Set<string>()
  return names
    .filter((n) => n && !seen.has(n) && seen.add(n))
    .map((n) => {
      const t = normalizeUiName(n)
      let score = t && (t.includes(q) || q.includes(t)) ? 10 : 0
      for (const g of grams(t)) if (qg.has(g)) score += 1
      return { n, score }
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.n)
}

export function activeWindowLabel(title: string, proc: string): string {
  if (title) return title
  return proc ? `قائمة أو نافذة منبثقة بلا عنوان تابعة لـ${proc}` : 'سطح المكتب'
}
