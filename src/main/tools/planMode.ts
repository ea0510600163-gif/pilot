import { createHash } from 'crypto'
import { mkdirSync, renameSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { PermissionMode } from '@shared/types'
import { getSession } from '../agent/session'
import { send } from '../bus'
import { errMsg } from '../util/index'
import { Tool, fail, ok, schema } from './types'

const enterMode = (ctx: Parameters<Tool['run']>[1]): PermissionMode => ctx.permissionMode()

function emitMode(sessionId: string, mode: PermissionMode | null) {
  send('agent:event', { t: 'permission_mode', sessionId, mode })
}

export const planModeTools: Tool[] = [
  {
    name: 'enter_plan_mode',
    timeoutMs: 30_000,
    description: `Use this tool proactively when you're about to start a non-trivial implementation task. Getting user sign-off on your approach before writing code prevents wasted effort and ensures alignment. This tool transitions you into plan mode where you can explore the codebase and design an implementation approach for user approval.

## When to Use This Tool

**Prefer using enter_plan_mode** for implementation tasks unless they're simple. Use it when ANY of these conditions apply:

1. **New Feature Implementation**: Adding meaningful new functionality
   - Example: "Add a logout button" - where should it go? What should happen on click?
   - Example: "Add form validation" - what rules? What error messages?

2. **Multiple Valid Approaches**: The task can be solved in several different ways
   - Example: "Add caching to the API" - could use Redis, in-memory, file-based, etc.
   - Example: "Improve performance" - many optimization strategies possible

3. **Code Modifications**: Changes that affect existing behavior or structure
   - Example: "Update the login flow" - what exactly should change?
   - Example: "Refactor this component" - what's the target architecture?

4. **Architectural Decisions**: The task requires choosing between patterns or technologies
   - Example: "Add real-time updates" - WebSockets vs SSE vs polling
   - Example: "Implement state management" - Redux vs Context vs custom solution

5. **Multi-File Changes**: The task will likely touch more than 2-3 files
   - Example: "Refactor the authentication system"
   - Example: "Add a new API endpoint with tests"

6. **Unclear Requirements**: You need to explore before understanding the full scope
   - Example: "Make the app faster" - need to profile and identify bottlenecks
   - Example: "Fix the bug in checkout" - need to investigate root cause

7. **User Preferences Matter**: The implementation could reasonably go multiple ways
   - If you would use ask_user to clarify the approach, use enter_plan_mode instead
   - Plan mode lets you explore first, then present options with context

## When NOT to Use This Tool

Only skip enter_plan_mode for simple tasks:
- Single-line or few-line fixes (typos, obvious bugs, small tweaks)
- Adding a single function with clear requirements
- Tasks where the user has given very specific, detailed instructions
- Pure research/exploration tasks (use the spawn_agent tool instead)

## What Happens in Plan Mode

In plan mode, you'll:
1. Thoroughly explore the codebase using glob, grep, and read_file
2. Identify similar features and architectural approaches and consider their trade-offs
3. Use ask_user if you need to clarify the approach
4. Design a concrete implementation strategy
5. When ready, use exit_plan_mode to present your plan for approval

Remember: DO NOT write or edit any files yet. This is a read-only exploration and planning phase.`,
    schema: schema({}),
    async run(_i, ctx) {
      const s = getSession(ctx.sessionId)
      const previousMode = enterMode(ctx)
      if (previousMode === 'plan') {
        return ok(`Already in plan mode. You should now focus on exploring the codebase and designing an implementation approach.

In plan mode, you should:
1. Thoroughly explore the codebase to understand existing patterns
2. Identify similar features and architectural approaches
3. Consider multiple approaches and their trade-offs
4. Use ask_user if you need to clarify the approach
5. Design a concrete implementation strategy
6. When ready, use exit_plan_mode to present your plan for approval

Remember: DO NOT write or edit any files yet. This is a read-only exploration and planning phase.`)
      }
      if (s) s.setPermissionOverride('plan', previousMode)
      emitMode(ctx.sessionId, 'plan')
      return ok(`Entered plan mode. You should now focus on exploring the codebase and designing an implementation approach.

In plan mode, you should:
1. Thoroughly explore the codebase to understand existing patterns
2. Identify similar features and architectural approaches
3. Consider multiple approaches and their trade-offs
4. Use ask_user if you need to clarify the approach
5. Design a concrete implementation strategy
6. When ready, use exit_plan_mode to present your plan for approval

Remember: DO NOT write or edit any files yet. This is a read-only exploration and planning phase.`)
    }
  },
  {
    name: 'exit_plan_mode',
    description: `Use this tool when you are in plan mode and have finished writing your plan and are ready for user approval.

## How This Tool Works
- You should have already explored the codebase and finalized the plan you want the user to review
- This tool DOES take the plan content as the required plan parameter in Pilot
- Pass the complete plan in the plan field; the user will review that content before approving implementation
- This tool simply signals that you're done planning and ready for the user to review and approve
- The user will see the contents of the plan parameter when they review it

## When to Use This Tool
IMPORTANT: Only use this tool when the task requires planning the implementation steps of a task that requires writing code. For research tasks where you're gathering information, searching files, reading files or in general trying to understand the codebase - do NOT use this tool.

## Before Using This Tool
Ensure your plan is complete and unambiguous:
- If you have unresolved questions about requirements or approach, use ask_user before finalizing your plan
- Once your plan is finalized, use THIS tool to request approval

**Important:** Do NOT use ask_user to ask "Is this plan okay?" or "Should I proceed?" - that's exactly what THIS tool does. exit_plan_mode inherently requests user approval of your plan.

## Examples

1. Initial task: "Search for and understand the implementation of vim mode in the codebase" - Do not use the exit plan mode tool because you are not planning the implementation steps of a task.
2. Initial task: "Help me implement yank mode for vim" - Use the exit plan mode tool after you have finished planning the implementation steps of the task.
3. Initial task: "Add a new feature to handle user authentication" - If unsure about auth method (OAuth, JWT, etc.), use ask_user first, then use exit plan mode tool after clarifying the approach.`,
    schema: schema(
      {
        plan: { type: 'string', description: 'The complete implementation plan for the user to review and approve' },
        allowed_prompts: { type: 'array', items: { type: 'string' }, description: 'Shell prompt descriptions the plan expects to need, e.g. "run the test suite"' }
      },
      ['plan']
    ),
    async run(i, ctx) {
      const plan = String(i.plan ?? '').trim()
      if (!plan) return fail('ExitPlanMode plan cannot be empty')
      if (enterMode(ctx) !== 'plan')
        return fail('You are not in plan mode. This tool is only for exiting plan mode after writing a plan. If your plan was already approved, continue with implementation.')
      const s = getSession(ctx.sessionId)
      const hash = createHash('sha256').update(ctx.sessionId).digest('hex').slice(0, 16)
      const planDir = join(ctx.cwd(), '.agent', 'plans')
      const planPath = join(planDir, `plan-${hash}.md`)
      try {
        mkdirSync(planDir, { recursive: true })
        const tmp = `${planPath}.tmp-${process.pid}`
        writeFileSync(tmp, plan.endsWith('\n') ? plan : `${plan}\n`, 'utf8')
        renameSync(tmp, planPath)
      } catch (e) {
        return fail(`تعذّر حفظ ملف الخطة: ${errMsg(e)}`)
      }
      const answer = await ctx.ask(`خطة بانتظار اعتمادك (محفوظة في ${planPath}):\n\n${plan}\n\nاعتماد الخطة والبدء بالتنفيذ؟`, ['اعتماد الخطة والتنفيذ', 'رفض الخطة'])
      if (answer !== 'اعتماد الخطة والتنفيذ') {
        return fail(`رفض المستخدم الخطة. ابقَ في وضع الخطة، راجع ملاحظاته، وعدّل الخطة ثم استدعِ exit_plan_mode مجدداً إن لزم.`)
      }
      const previousMode = s?.permissionModePrev ?? 'ask'
      if (s) s.setPermissionOverride(null, null)
      emitMode(ctx.sessionId, null)
      return ok(`User has approved your plan. You can now start coding. Start with updating your todo list if applicable.

## Approved Plan:
${plan}

Exited plan mode; current permission mode: ${previousMode}.`)
    }
  }
]
