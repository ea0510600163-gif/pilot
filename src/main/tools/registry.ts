import type { IntegrationId } from '@shared/types'
import type { ToolSchema } from '../providers/types'
import { integrationTools } from '../integrations/tools'
import { toolIndexVersion } from '../integrations/toolIndex'
import { browserTools } from './browser'
import { computerTools } from './computer'
import { cronTools } from './cron'
import { fileTools } from './files'
import { memoryTools } from './memory'
import { appTools } from './app'
import { gameTools } from './game'
import { voiceTools } from './voice'
import { imageTools } from './image'
import { montageTools } from './montage'
import { siteTools } from './site'
import { planModeTools } from './planMode'
import { projectTools } from './project'
import { publishTools } from './publish'
import { shellTools } from './shell'
import { skillTools } from './skills'
import { subagentTools } from './subagent'
import { systemTools } from './system'
import type { Tool } from './types'
import { uploadTools } from './upload'
import { verifyTools } from './verify'
import { webTools } from './web'
import { workflowTools } from './workflow'
import { worktreeTools } from './worktree'
import { loadToolsTool } from './toolGroups'

export const ALL_TOOLS: Tool[] = [
  ...computerTools,
  ...memoryTools,
  ...projectTools,
  ...fileTools,
  ...shellTools,
  ...systemTools,
  ...webTools,
  ...publishTools,
  ...browserTools,
  ...uploadTools,
  ...verifyTools,
  ...skillTools,
  ...worktreeTools,
  ...subagentTools,
  ...planModeTools,
  ...workflowTools,
  ...cronTools,
  ...montageTools,
  ...gameTools,
  ...imageTools,
  ...voiceTools,
  ...siteTools,
  ...appTools,
  loadToolsTool
]

const BY_NAME = new Map<string, Tool>()
for (const t of ALL_TOOLS) {
  if (BY_NAME.has(t.name)) throw new Error(`Duplicate tool name: ${t.name}`)
  BY_NAME.set(t.name, t)
}

export const allTools = (integrations?: IntegrationId[] | null): Tool[] => [...ALL_TOOLS, ...integrationTools(integrations)]

let integrationCache: { version: number; byName: Map<string, Tool> } | null = null

function integrationTool(name: string): Tool | undefined {
  const version = toolIndexVersion()
  if (integrationCache?.version !== version) integrationCache = { version, byName: new Map(integrationTools().map((t) => [t.name, t])) }
  return integrationCache.byName.get(name)
}

export const getTool = (name: string): Tool | undefined => BY_NAME.get(name) ?? integrationTool(name)

export const toSchemas = (tools: Tool[]): ToolSchema[] =>
  tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.schema }))
