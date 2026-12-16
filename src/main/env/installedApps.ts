export const APPS_PS_COMMAND = [
  '$keys = @(',
  "  'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',",
  "  'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',",
  "  'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'",
  ')',
  'Get-ItemProperty $keys -ErrorAction SilentlyContinue |',
  '  Where-Object { $_.DisplayName } |',
  '  Sort-Object DisplayName -Unique |',
  '  ForEach-Object { [pscustomobject]@{ name = [string]$_.DisplayName; version = [string]$_.DisplayVersion; publisher = [string]$_.Publisher } } |',
  '  ConvertTo-Json -Compress'
].join('\n')

interface AppRow {
  name: string
  version: string
  publisher: string
}

const cleanField = (v: unknown, max: number): string => {
  const s = typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : ''
  const cleaned = s.normalize('NFC').replace(/[\u0000-\u001f\u007f|]+/g, ' ').replace(/\s+/g, ' ').trim()
  return [...cleaned].slice(0, max).join('')
}

const stripAppExt = (name: string): string => name.replace(/\.(exe|lnk)$/i, '').trim()

const appKey = (row: AppRow): string => {
  const name = stripAppExt(row.name).toLowerCase()
  const publisher = row.publisher.toLowerCase()
  return `${name}|${publisher}`
}

function jsonRows(text: string): AppRow[] | null {
  const trimmed = text.trim()
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null
  try {
    const root: unknown = JSON.parse(trimmed)
    const list: unknown[] = Array.isArray(root)
      ? root
      : root && typeof root === 'object' && !Array.isArray(root) && Array.isArray((root as Record<string, unknown>).value)
        ? (root as Record<string, unknown>).value as unknown[]
        : root && typeof root === 'object' && !Array.isArray(root)
          ? [root]
          : []
    return list.map((item) => {
      const m = item && typeof item === 'object' && !Array.isArray(item) ? (item as Record<string, unknown>) : {}
      return { name: cleanField(m.name, 200), version: cleanField(m.version, 60), publisher: cleanField(m.publisher, 120) }
    })
  } catch {
    return null
  }
}

function pipeRows(text: string): AppRow[] {
  const rows: AppRow[] = []
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    const parts = line.split('|')
    rows.push({
      name: cleanField(parts[0] ?? '', 200),
      version: cleanField(parts[1] ?? '', 60),
      publisher: cleanField(parts.slice(2).join(' '), 120)
    })
  }
  return rows
}

export function parseInstalledApps(text: string, cap = 400): string[] {
  const limit = Number.isFinite(cap) && cap > 0 ? Math.floor(cap) : 400
  const rows = jsonRows(String(text ?? '')) ?? pipeRows(String(text ?? ''))
  const seen = new Set<string>()
  const out: string[] = []
  for (const row of rows) {
    if (!row.name) continue
    const key = appKey(row)
    if (seen.has(key)) continue
    seen.add(key)
    const displayName = stripAppExt(row.name)
    if (!displayName) continue
    out.push(`${displayName} | ${row.version} | ${row.publisher}`.trim())
    if (out.length >= limit) break
  }
  return out
}
