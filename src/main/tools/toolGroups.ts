import type { IntegrationId, PermissionMode, SessionMode } from '@shared/types'
import { PLATFORMS, isIntegrationId, parseIntegrationTool } from '@shared/integrations'
import { parseComposerRefs } from '@shared/composerRefs'
import type { Msg } from '../providers/types'
import { Tool, fail, ok, schema } from './types'

interface Group {
  tools: string[]
  purpose: string
}

export const TOOL_GROUPS: Record<string, Group> = {
  desktop: { tools: ['computer', 'progress', 'verify_file'], purpose: 'real mouse/keyboard control of the Windows desktop on screenshots, launching and arranging apps and windows, the floating HUD checklist, on-disk file proof' },
  voice: { tools: ['voice_list','voice_select','voice_quote','voice_generate','voice_regenerate','voice_library'], purpose: 'Pilot Voice narration, dialects, playable samples, per-segment credit quotes, generation and recovery' },
  montage: { tools: ['stock_videos', 'stock_photos', 'montage_probe', 'montage_analyze', 'montage_frame', 'montage_timeline', 'montage_loudness', 'montage_normalize'], purpose: 'real Pixabay footage and stock photos, media probing, still frames, loudness measurement and the live, editable montage timeline' },
  game: { tools: ['game_create', 'game_library', 'game_inspect', 'game_play', 'game_assets', 'game_scene'], purpose: 'browser games: classic Canvas 2D, stylized third-person 3D and realistic first-person 3D templates, Three.js and Rapier modules, CC0 KayKit and Poly Haven assets, GLB inspection, a local playtest server and a Workbench viewport for the .agent/game.json scene' },
  image: { tools: ['stock_photos', 'generate_image', 'image_quote', 'image_collection'], purpose: 'free real stock photos saved under assets/photos/, plus built-in image generation saved under generated/ with the shared collection at .agent/images.json rendered in the Workbench Image gallery; server-side credit reservation and settlement per image' },
  site: { tools: ['site_audit', 'site_tokens'], purpose: 'website design tokens (.agent/site.json) edited live in the Workbench Website pane and a static audit of a real HTML file' },
  app: { tools: ['app_targets', 'app_config'], purpose: 'per-platform app evidence tiers and the .agent/app.json configuration shown in the Workbench App pane' },
  publish: { tools: ['publish_site'], purpose: "publishing a static site folder to a permanent public URL on the user's GitHub Pages" },
  sessions: { tools: ['list_sessions', 'read_session', 'send_to_session', 'wait_sessions'], purpose: 'reading and messaging other chat sessions' },
  workflows: { tools: ['create_workflow', 'amend_workflow', 'fill_workflow_hole', 'get_workflow_run', 'list_workflow_runs', 'resume_workflow_run', 'stop_workflow', 'resolve_workflow_question', 'save_workflow', 'list_saved_workflows', 'eval_workflow_snippet'], purpose: 'dynamic workflow scripts running in the background' },
  cron: { tools: ['cron_create', 'cron_list', 'cron_run_now', 'cron_delete'], purpose: 'scheduled tasks: cron_create stores a prompt that runs in a fresh studio session on a schedule (every N minutes, daily at HH:MM, or once at an ISO time) while the app is open; cron_list shows jobs and next runs; cron_run_now runs one immediately; cron_delete removes it' },
  worktrees: { tools: ['worktree_create', 'worktree_list', 'worktree_remove'], purpose: 'isolated Git worktrees of the bound project' },
  plan: { tools: ['enter_plan_mode', 'exit_plan_mode'], purpose: 'read-only plan mode and plan approval' },
  skills: { tools: ['skill_list', 'skill_save', 'skill_delete'], purpose: 'listing, creating, editing and deleting skill files (skill_read is always present)' }
}

const SKILL_GROUP: Record<string, string> = {
  'computer-control': 'desktop',
  'pilot-voice': 'voice',
  'video-montage-pro': 'montage',
  'image-studio-pro': 'image',
  'game-3d-pro': 'game',
  'interactive-website': 'site',
  'app-builder': 'app',
  'dynamic-workflows': 'workflows',
  'skill-creator': 'skills'
}

const GROUP_OF = new Map<string, string>()
for (const [g, def] of Object.entries(TOOL_GROUPS)) for (const t of def.tools) GROUP_OF.set(t, g)

export function groupOfTool(name: string): string | null {
  return GROUP_OF.get(name) ?? parseIntegrationTool(name)?.platform ?? null
}

export function activeToolGroups(msgs: Msg[], mode: SessionMode, permission: PermissionMode): Set<string> {
  const on = new Set<string>()
  if (mode === 'agent') on.add('desktop')
  if (permission === 'plan') on.add('plan')
  for (const m of msgs) {
    for (const b of m.content) {
      if (b.type === 'text' && m.role === 'user') {
        const refs = parseComposerRefs(b.text)
        for (const id of refs.skills) if (SKILL_GROUP[id]) on.add(SKILL_GROUP[id])
        for (const id of refs.connectors) if (isIntegrationId(id) || id.startsWith('custom_')) on.add(id)
      }
      if (b.type !== 'tool_use') continue
      const g = groupOfTool(b.name)
      if (g) on.add(g)
      const input = (b.input ?? {}) as { groups?: unknown; id?: unknown }
      if (b.name === 'load_tools' && Array.isArray(input.groups)) for (const x of input.groups) if (typeof x === 'string') on.add(x)
      if (b.name === 'skill_read' && typeof input.id === 'string' && SKILL_GROUP[input.id]) on.add(SKILL_GROUP[input.id])
    }
  }
  if (on.has('montage')) on.add('voice')
  return on
}

export function selectTools(tools: Tool[], active: Set<string>): Tool[] {
  const loaded = new Set([...active].flatMap((g) => TOOL_GROUPS[g]?.tools ?? []))
  return tools.filter((t) => {
    const g = groupOfTool(t.name)
    return !g || active.has(g) || loaded.has(t.name)
  })
}

export function toolGroupsSection(connected: IntegrationId[], active: Set<string>): string {
  const lines = Object.entries(TOOL_GROUPS).map(([g, def]) => `- ${g}${active.has(g) ? ' (loaded)' : ''}: ${def.purpose} — ${def.tools.join(', ')}`)
  for (const id of connected) lines.push(`- ${id}${active.has(id) ? ' (loaded)' : ''}: tools of the connected ${PLATFORMS[id]?.name.en ?? id} platform (${id}_* names)`)
  return `# TOOL GROUPS\nEvery request carries the core tools with their full schemas. The specialised groups below are listed by name only: a tool of a group not marked (loaded) has no parameter schema in the request yet. load_tools brings one or more groups in with their full schemas from the next step onward, and they stay loaded for the rest of the conversation; a group is also loaded when its skill is active, when the user's message selects that skill or connector, or after any of its tools has been called once. A call to an unloaded tool still reaches it by exact name, but without the schema its arguments are guesses and are rejected with the expected shape.\n${lines.join('\n')}`
}

const GROUP_GUIDE = Object.entries(TOOL_GROUPS)
  .map(([g, def]) => `${g} (${def.purpose})`)
  .join('; ')

export const loadToolsTool: Tool = {
  name: 'load_tools',
  parallel: true,
  description: `Load specialised tool groups so their full schemas join the tool list from the next step onward. Groups: ${GROUP_GUIDE}; or the id of a connected platform listed in the TOOL GROUPS section. Returns the tool names that became available.`,
  schema: schema({ groups: { type: 'array', items: { type: 'string' }, minItems: 1 } }, ['groups']),
  async run(input) {
    const asked = (input.groups as string[]).map((g) => g.trim()).filter(Boolean)
    const known = asked.filter((g) => TOOL_GROUPS[g] || PLATFORMS[g as IntegrationId] || g.startsWith('custom_'))
    const unknown = asked.filter((g) => !known.includes(g))
    if (!known.length) return fail(`No such tool group: ${unknown.join(', ')}. Groups: ${Object.keys(TOOL_GROUPS).join(', ')}, or a connected platform id.`)
    const listed = known.map((g) => `${g}: ${TOOL_GROUPS[g]?.tools.join(', ') ?? `${g}_* platform tools`}`)
    return ok(`Loaded — available from the next step:\n${listed.join('\n')}${unknown.length ? `\nUnknown groups ignored: ${unknown.join(', ')}` : ''}`)
  }
}
