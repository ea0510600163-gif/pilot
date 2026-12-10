import { app } from 'electron'
import { existsSync, readdirSync, statSync } from 'fs'
import { join } from 'path'
import { send } from '../bus'
import { deleteSkill, ensureSkillsDir, getSkill, listSkills, saveSkill } from '../agent/skills'
import { Tool, ToolContext, fail, ok, schema } from './types'

export const skillsDir = () => ensureSkillsDir(join(app.getPath('userData'), 'skills'))

const projectSkillsDir = (ctx: ToolContext) => join(ctx.cwd(), '.agent', 'skills')

export const skillTools: Tool[] = [
  {
    name: 'skill_read',
    parallel: true,
    description: 'Read one domain guide by id (returns its full markdown content). Project-local skills in the bound project\'s .agent/skills take precedence over the application skills library.',
    schema: schema({ id: { type: 'string', description: 'Skill id (file name without .md)' } }, ['id']),
    async run(i, ctx) {
      const dir = skillsDir()
      const id = String(i.id ?? '').trim().toLowerCase()
      const pd = projectSkillsDir(ctx)
      const s = (existsSync(pd) ? getSkill(pd, id) : undefined) ?? getSkill(dir, id)
      if (!s) {
        const ids = [...(existsSync(pd) ? listSkills(pd) : []), ...listSkills(dir)].map((x) => x.id)
        return fail(`مهارة غير موجودة: "${id}". المتاح: ${ids.join(', ') || '(لا مهارات بعد)'}\nالمجلد: ${dir}`)
      }
      let support = ''
      if (s.dir) {
        try {
          const files: string[] = []
          const walk = (base: string, prefix: string): void => {
            for (const name of readdirSync(base)) {
              const full = join(base, name)
              const rel = prefix ? `${prefix}/${name}` : name
              let isDir = false
              try {
                isDir = statSync(full).isDirectory()
              } catch {}
              if (isDir) walk(full, rel)
              else if (name !== 'SKILL.md') files.push(rel)
            }
          }
          walk(s.dir, '')
          const capped = files.slice(0, 40)
          if (capped.length) support = `\n\n[Supporting files in the skill directory ${s.dir} — read them with read_file as the skill directs:]\n${capped.join('\n')}`
        } catch {}
      }
      return ok(`# Skill: ${s.id} — ${s.label}\n${s.content}${support}`)
    }
  },
  {
    name: 'skill_list',
    parallel: true,
    description: 'List all skills: project-local skills (.agent/skills in the bound project) first, then the application skills library.',
    schema: schema({}),
    async run(_i, ctx) {
      const dir = skillsDir()
      const pd = projectSkillsDir(ctx)
      const local = existsSync(pd) ? listSkills(pd) : []
      const localIds = new Set(local.map((s) => s.id.toLowerCase()))
      const global = listSkills(dir).filter((s) => !localIds.has(s.id.toLowerCase()))
      const fmt = (s: { id: string; label: string; description: string }, tag: string) => `- ${s.id} (${s.label})${tag}: ${s.description}`
      const parts: string[] = []
      if (local.length) parts.push(`مهارات المشروع (.agent/skills):\n${local.map((s) => fmt(s, ' [مشروع]')).join('\n')}`)
      if (global.length) parts.push(`مكتبة التطبيق:\n${global.map((s) => fmt(s, '')).join('\n')}`)
      if (!local.length && !global.length) return ok(`لا مهارات بعد — المجلد: ${dir}`)
      return ok(`${parts.join('\n\n')}\n\nالمجلد: ${dir}`)
    }
  },
  {
    name: 'skill_save',
    phase: 'acting',
    description: 'Create or update a reusable skill in the application skills library so the user and agent can use it anytime.',
    schema: schema(
      {
        id: { type: 'string', description: 'English kebab-case skill identifier (e.g. "cyber-ui-design")' },
        label: { type: 'string', description: 'Short professional English display title (e.g. "futuristic UI architect")' },
        labelAr: { type: 'string', description: 'Optional Arabic display title shown only in the Arabic UI' },
        description: { type: 'string', description: 'Concise 1-line English summary of what the skill does' },
        descriptionAr: { type: 'string', description: 'Optional Arabic 1-line summary shown only in the Arabic UI' },
        content: { type: 'string', description: 'Full English markdown guide/instructions of the skill' }
      },
      ['id', 'label', 'description', 'content']
    ),
    async run(i) {
      const dir = skillsDir()
      const saved = saveSkill(dir, {
        id: String(i.id ?? ''),
        label: String(i.label ?? ''),
        labelAr: String(i.labelAr ?? ''),
        description: String(i.description ?? ''),
        descriptionAr: String(i.descriptionAr ?? ''),
        content: String(i.content ?? '')
      })
      send('skills:changed', null)
      return ok(`✓ حُفظت المهارة في التطبيق: ${saved.label} (${saved.id})\nالمسار: ${join(dir, `${saved.id}.md`)}`)
    }
  },
  {
    name: 'skill_delete',
    phase: 'acting',
    description: 'Delete a skill by id from the application skills library.',
    schema: schema({ id: { type: 'string', description: 'Skill id to remove' } }, ['id']),
    async run(i) {
      const dir = skillsDir()
      const id = String(i.id ?? '').trim()
      const removed = deleteSkill(dir, id)
      if (!removed) return fail(`لم يُعثر على مهارة بالمعرّف "${id}".`)
      send('skills:changed', null)
      return ok(`✓ حُذفت المهارة: ${id}`)
    }
  }
]
