import type { IntegrationId } from '@shared/types'
import { namespacedToolName } from '@shared/integrations'

export interface IntegrationToolEntry {
  fullName: string
  platform: IntegrationId
  tool: string
  title: string
  description: string
  schema: Record<string, unknown>
  readOnly: boolean
  destructive: boolean
}

export type IntegrationToolSeed = Omit<IntegrationToolEntry, 'fullName' | 'platform'>

const index = new Map<string, IntegrationToolEntry>()
let version = 0

function uniqueName(platform: IntegrationId, tool: string): string {
  const base = namespacedToolName(platform, tool)
  if (!index.has(base)) return base
  for (let n = 2; ; n++) {
    const suffix = `_${n}`
    const candidate = `${base.slice(0, Math.max(1, 64 - suffix.length))}${suffix}`
    if (!index.has(candidate)) return candidate
  }
}

function sameEntries(a: IntegrationToolEntry[], b: IntegrationToolEntry[]): boolean {
  if (a.length !== b.length) return false
  return a.every((entry, i) => {
    const other = b[i]
    return (
      entry.fullName === other.fullName &&
      entry.tool === other.tool &&
      entry.title === other.title &&
      entry.description === other.description &&
      entry.readOnly === other.readOnly &&
      entry.destructive === other.destructive &&
      JSON.stringify(entry.schema) === JSON.stringify(other.schema)
    )
  })
}

export function setPlatformTools(platform: IntegrationId, seeds: IntegrationToolSeed[]): void {
  const before = [...index.values()].filter((entry) => entry.platform === platform)
  for (const [key, entry] of index) if (entry.platform === platform) index.delete(key)
  for (const seed of seeds) {
    const fullName = uniqueName(platform, seed.tool)
    index.set(fullName, { ...seed, fullName, platform })
  }
  const after = [...index.values()].filter((entry) => entry.platform === platform)
  if (!sameEntries(before, after)) version++
}

export function clearPlatformTools(platform: IntegrationId): void {
  let changed = false
  for (const [key, entry] of index) {
    if (entry.platform !== platform) continue
    index.delete(key)
    changed = true
  }
  if (changed) version++
}

export const integrationToolEntry = (name: string): IntegrationToolEntry | undefined => index.get(name)
export const allIntegrationToolEntries = (): IntegrationToolEntry[] => [...index.values()]
export const toolIndexVersion = (): number => version
