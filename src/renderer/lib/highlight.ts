export type Hljs = typeof import('highlight.js/lib/common').default

const HL_MAX = 400 * 1024
const AUTO_HL_MAX = 120 * 1024

let hljsPromise: Promise<Hljs> | null = null

export function loadHljs(): Promise<Hljs> {
  if (!hljsPromise) {
    hljsPromise = import('highlight.js/lib/common').then((m) => m.default).catch((e: unknown) => {
      hljsPromise = null
      throw e
    })
  }
  return hljsPromise
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

export function highlightCode(hl: Hljs | null, src: string, language?: string): { html: string; degraded: boolean } {
  if (!hl) return { html: escapeHtml(src), degraded: false }
  if (src.length > HL_MAX) return { html: escapeHtml(src), degraded: true }
  try {
    const lang = language?.trim().toLowerCase()
    if (lang) {
      if (!hl.getLanguage(lang)) return { html: escapeHtml(src), degraded: false }
      return { html: hl.highlight(src, { language: lang }).value, degraded: false }
    }
    if (src.length > AUTO_HL_MAX) return { html: escapeHtml(src), degraded: true }
    return { html: hl.highlightAuto(src).value, degraded: false }
  } catch {
    return { html: escapeHtml(src), degraded: false }
  }
}
