export interface ComposerRefs {
  skills: string[]
  connectors: string[]
  rest: string
}

const SKILLS_LINE = /^\[Selected skills: ([^\]\n]+?) — [^\]\n]*\]\n?/
const CONNECTORS_LINE = /^\[Selected connectors: ([^\]\n]+?) — [^\]\n]*\]\n?/

const cleanId = (id: string): string => id.replace(/[,\]\[\n\r—]/g, ' ').replace(/\s+/g, ' ').trim()

const uniqueIds = (ids: string[]): string[] => [...new Set(ids.map(cleanId).filter(Boolean))]

const splitIds = (list: string): string[] => list.split(',').map((x) => x.trim()).filter(Boolean)

export function formatComposerRefs(skills: string[], connectors: string[]): string {
  const lines: string[] = []
  const s = uniqueIds(skills)
  const c = uniqueIds(connectors)
  if (s.length) lines.push(`[Selected skills: ${s.join(', ')} — read ${s.length > 1 ? 'each one' : 'it'} with skill_read before starting and work by ${s.length > 1 ? 'them' : 'it'}]`)
  if (c.length) lines.push(`[Selected connectors: ${c.join(', ')} — the user picked these platforms for this request; their tools are named ${c.map((x) => `${x}_*`).join(', ')}]`)
  return lines.join('\n')
}

export function parseComposerRefs(text: string): ComposerRefs {
  let rest = text
  let skills: string[] = []
  let connectors: string[] = []
  const s = SKILLS_LINE.exec(rest)
  if (s) {
    skills = splitIds(s[1])
    rest = rest.slice(s[0].length)
  }
  const c = CONNECTORS_LINE.exec(rest)
  if (c) {
    connectors = splitIds(c[1])
    rest = rest.slice(c[0].length)
  }
  return { skills, connectors, rest: skills.length || connectors.length ? rest.replace(/^\n+/, '') : text }
}
