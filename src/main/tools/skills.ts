import { app } from 'electron'
import { existsSync, readdirSync, realpathSync, statSync } from 'fs'
import { join } from 'path'
import { send } from '../bus'
import { deleteSkill, ensureSkillsDir, getSkill, listSkills, saveSkill } from '../agent/skills'
import { clip, errMsg } from '../util/index'
import { Tool, ToolContext, fail, ok, schema } from './types'

export const skillsDir = () => ensureSkillsDir(join(app.getPath('userData'), 'skills'))

const projectSkillsDirs = (ctx: ToolContext): string[] => [join(ctx.cwd(), '.agent', 'skills'), join(ctx.cwd(), '.agents', 'skills')]

export const skillTools: Tool[] = [
  {
    name: 'skill_read',
    parallel: true,
    description: 'Read one domain guide by id (returns its markdown content, capped). Project-local skills in the bound project\'s .agent/skills (then .agents/skills) take precedence over the application skills library.',
    schema: schema({ id: { type: 'string', description: 'Skill id (file name without .md)' } }, ['id']),
    async run(i, ctx) {
      const dir = skillsDir()
      const id = String(i.id ?? '').trim().toLowerCase()
      const pds = projectSkillsDirs(ctx).filter((d) => existsSync(d))
      const s = pds.map((pd) => getSkill(pd, id)).find((x) => x !== undefined) ?? getSkill(dir, id)
      if (!s) {
        const ids = [...new Set([...pds.flatMap((pd) => listSkills(pd)), ...listSkills(dir)].map((x) => x.id))]
        return fail(`مهارة غير موجودة: "${id}". المتاح: ${ids.join(', ') || '(لا مهارات بعد)'}\nالمجلد: ${dir}`)
      }
      let support = ''
      if (s.dir) {
        try {
          const files: string[] = []
          const seenDirs = new Set<string>()
          const stack: { base: string; prefix: string; depth: number }[] = [{ base: s.dir, prefix: '', depth: 0 }]
          let budget = 200
          while (stack.length && budget > 0) {
            const cur = stack.pop()
            if (!cur) break
            try {
              const real = realpathSync(cur.base)
              if (seenDirs.has(real)) continue
              seenDirs.add(real)
            } catch {}
            let names: string[] = []
            try {
              names = readdirSync(cur.base)
            } catch {
              continue
            }
            for (const name of names) {
              if (budget-- <= 0) break
              const full = join(cur.base, name)
              const rel = cur.prefix ? `${cur.prefix}/${name}` : name
              let isDir = false
              try {
                isDir = statSync(full).isDirectory()
              } catch {}
              if (isDir) {
                if (cur.depth < 4) stack.push({ base: full, prefix: rel, depth: cur.depth + 1 })
              } else if (name !== 'SKILL.md') files.push(rel)
            }
          }
          const capped = files.slice(0, 40)
          if (capped.length) support = `\n\n[Supporting files in the skill directory ${s.dir} — read them with read_file as the skill directs:]\n${capped.join('\n')}`
        } catch {}
      }
      return ok(clip(`# Skill: ${s.id} — ${s.label}\n${s.content}${support}`, 24000))
    }
  },
  {
    name: 'skill_list',
    parallel: true,
    description: 'List all skills: project-local skills (.agent/skills, then .agents/skills, in the bound project) first, then the application skills library.',
    schema: schema({}),
    async run(_i, ctx) {
      const dir = skillsDir()
      const local: ReturnType<typeof listSkills> = []
      const localSeen = new Set<string>()
      for (const pd of projectSkillsDirs(ctx)) {
        if (!existsSync(pd)) continue
        for (const s of listSkills(pd)) {
          const k = s.id.toLowerCase()
          if (localSeen.has(k)) continue
          localSeen.add(k)
          local.push(s)
        }
      }
      const global = listSkills(dir).filter((s) => !localSeen.has(s.id.toLowerCase()))
      const fmt = (s: { id: string; label: string; description: string }, tag: string) => `- ${s.id} (${s.label})${tag}: ${s.description}`
      const parts: string[] = []
      if (local.length) parts.push(`مهارات المشروع (.agent/skills):\n${local.map((s) => fmt(s, ' [مشروع]')).join('\n')}`)
      if (global.length) parts.push(`مكتبة التطبيق:\n${global.map((s) => fmt(s, '')).join('\n')}`)
      if (!local.length && !global.length) return ok(`لا مهارات بعد — المجلد: ${dir}`)
      return ok(clip(`${parts.join('\n\n')}\n\nالمجلد: ${dir}`, 20000))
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
      const id = String(i.id ?? '').trim()
      const label = String(i.label ?? '').trim()
      const description = String(i.description ?? '').trim()
      const content = String(i.content ?? '')
      if (!id || !label || !description || !content.trim())
        return fail('حقول id وlabel وdescription وcontent مطلوبة غير فارغة لحفظ مهارة.')
      if (Buffer.byteLength(content, 'utf8') > 512 * 1024)
        return fail(`محتوى المهارة يتجاوز حد القراءة الأقصى (512KB) — اختصر المحتوى ثم أعد الحفظ.`)
      const dir = skillsDir()
      let saved: ReturnType<typeof saveSkill>
      try {
        saved = saveSkill(dir, {
          id,
          label,
          labelAr: String(i.labelAr ?? ''),
          description,
          descriptionAr: String(i.descriptionAr ?? ''),
          content
        })
      } catch (e) {
        return fail(`تعذّر حفظ المهارة: ${errMsg(e)}`)
      }
      send('skills:changed', null)
      return ok(`✓ حُفظت المهارة في التطبيق: ${saved.label} (${saved.id})\nالمسار: ${join(dir, `${saved.id}.md`)}`)
    }
  },
  {
    name: 'skill_delete',
    phase: 'acting',
    description: 'Delete a skill by id from the application skills library.',
    schema: schema({ id: { type: 'string', description: 'Skill id to remove' } }, ['id']),
    async run(i, ctx) {
      const dir = skillsDir()
      const id = String(i.id ?? '').trim().toLowerCase()
      const removed = deleteSkill(dir, id)
      if (!removed) {
        const existing = getSkill(dir, id)
        if (existing?.dir)
          return fail(`المهارة «${id}» مهارة مجلدات (SKILL.md داخل ${existing.dir}) — هذه الأداة تحذف ملفات المهارة المفردة من مكتبة التطبيق فقط. احذف مجلدها يدوياً إن أردت إزالتها.`)
        for (const pd of projectSkillsDirs(ctx)) {
          if (existsSync(pd) && getSkill(pd, id))
            return fail(`المهارة «${id}» موجودة محلياً في المشروع (${pd}) وليست في مكتبة التطبيق — احذف ملفها من هناك يدوياً إن أردت إزالتها.`)
        }
        return fail(`لم يُعثر على مهارة بالمعرّف "${id}".`)
      }
      send('skills:changed', null)
      return ok(`✓ حُذفت المهارة: ${id}`)
    }
  }
]
