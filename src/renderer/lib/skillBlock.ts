export interface SkillBlock {
  label: string
  id: string
  content: string
  rest: string
}

const BLOCK_PATTERN = /^\[(?:المهارة المفعّلة|Active skill): (.+?) \((.+?)\)\]\n([\s\S]*?)\n\[\/(?:المهارة|Active skill)\](?:\n\n|$)/

const CLOSING_AT_LINE = /(^|\n)\[\/(المهارة|Active skill)\]/g
const DEFANGED_AT_LINE = /(^|\n)\[\/ (المهارة|Active skill)\]/g

const headerSafe = (s: string): string => s.replace(/[\r\n]+/g, ' ').trim()

export function formatSkillBlock(label: string, id: string, content: string, lang: 'ar' | 'en' = 'ar'): string {
  const safeContent = content.replace(CLOSING_AT_LINE, '$1[/ $2]')
  const safeLabel = headerSafe(label)
  const safeId = headerSafe(id)
  return lang === 'en' ? `[Active skill: ${safeLabel} (${safeId})]\n${safeContent}\n[/Active skill]` : `[المهارة المفعّلة: ${safeLabel} (${safeId})]\n${safeContent}\n[/المهارة]`
}

export function splitSkillBlock(text: string): SkillBlock | null {
  const m = BLOCK_PATTERN.exec(text)
  if (!m) return null
  return { label: m[1], id: m[2], content: m[3].replace(DEFANGED_AT_LINE, '$1[/$2]'), rest: text.slice(m[0].length) }
}
