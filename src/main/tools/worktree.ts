import { existsSync, statSync } from 'fs'
import { resolve } from 'path'
import { exec } from '../util/index'
import { createWorktree, listWorktrees, removeWorktree } from '../workspace/projects'
import { Tool, fail, gitResult, schema } from './types'

export const worktreeTools: Tool[] = [
  {
    name: 'worktree_create',
    description: 'Create an isolated Git worktree branch in a sibling folder (<slug>-wt next to the project) for parallel work. The branch name is slugified to a safe folder/branch name.',
    schema: schema({ branch: { type: 'string', description: 'Branch name (slugified to a safe name)' } }, ['branch']),
    async run(i, ctx) {
      const dir = ctx.project()?.dir ?? ctx.cwd()
      const branch = String(i.branch ?? '').trim()
      if (!branch) return fail('اسم فرع غير صالح: حدّد branch غير فارغ.')
      return gitResult(await createWorktree(dir, branch))
    }
  },
  {
    name: 'worktree_list',
    parallel: true,
    description: 'List active Git worktrees for the current project.',
    schema: schema({}),
    async run(_i, ctx) {
      const dir = ctx.project()?.dir ?? ctx.cwd()
      return gitResult(await listWorktrees(dir))
    }
  },
  {
    name: 'worktree_remove',
    description: 'Remove a registered Git worktree directory of the current project. Refuses when the worktree has uncommitted or untracked changes and lists them, so removal never silently discards work — commit or stash inside the worktree first, then retry.',
    schema: schema({ path: { type: 'string', description: 'Worktree directory path (absolute or relative to the project)' } }, ['path']),
    async run(i, ctx) {
      const dir = ctx.project()?.dir ?? ctx.cwd()
      const raw = String(i.path ?? '').trim()
      if (!raw) return fail('مسار worktree مطلوب.')
      const target = resolve(dir, raw)
      if (existsSync(target)) {
        try {
          if (statSync(target).isDirectory()) {
            const st = await exec('git', ['status', '--porcelain=v1', '--untracked-files=all'], { cwd: target, timeout: 60000 })
            if (st.code === 0 && st.stdout.trim()) {
              const dirty = st.stdout.trim().split('\n')
              return fail(`لم يُزل الـ worktree ${target}: فيه تغييرات غير محفوظة ستضيع بإزالته القسرية (${dirty.length} مسار):\n${dirty.slice(0, 20).join('\n')}${dirty.length > 20 ? `\n… و${dirty.length - 20} أخرى` : ''}\nاحفظها أو نظّفها داخل الـ worktree ثم أعد المحاولة.`)
            }
          }
        } catch {}
      }
      return gitResult(await removeWorktree(dir, raw))
    }
  }
]
