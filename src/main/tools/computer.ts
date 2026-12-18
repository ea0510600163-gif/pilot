import { shell } from 'electron'
import { ROBOT_POSES, type RobotPoseName } from '@shared/types'
import { ROBOT_ACTION_POSE } from '@shared/robotPoseMap'
import { externalUrlVerdict } from '../util/externalUrl'
import { validateVerifyPredicates } from '../desktop/verifyState'
import { normalizeKeyChord, validateKeyChord, validateScrollAmount } from '../desktop/cuaKeys'
import { desktopController, desktopFailure, type ComputerStepInput } from '../desktop/controller'
import { writeTodoFile } from '../workspace/projects'
import { sleep } from '../util/index'
import { Tool, fail, ok, schema, type ToolContext } from './types'

const poseProperty = {
  type: 'string',
  enum: [...ROBOT_POSES],
  description: 'Robot pose displayed during this action. Leave unset to auto-select the pose for this action.'
}

const ACTIONS = [
  'screenshot',
  'inspect_ui',
  'ui_map',
  'invoke_element',
  'set_value',
  'wait_for',
  'left_click',
  'click',
  'double_click',
  'triple_click',
  'right_click',
  'middle_click',
  'repeat_click',
  'move_sequence',
  'click_sequence',
  'mouse_move',
  'left_click_drag',
  'drag',
  'left_mouse_down',
  'left_mouse_up',
  'type',
  'key',
  'hold_key',
  'scroll',
  'wait',
  'cursor_position',
  'zoom',
  'batch',
  'clipboard_read',
  'clipboard_write',
  'open_app',
  'open_url',
  'focus_window',
  'list_windows',
  'minimize_studio',
  'restore_studio',
  'list_apps',
  'get_app_state',
  'perform_action',
  'select_text',
  'paste',
  'request_access',
  'stop_control',
  'find_text',
  'verify_state',
  'set_window_frame'
]
const SINGLE_ONLY = new Set(['batch', 'focus_window', 'list_windows', 'minimize_studio', 'restore_studio', 'find_text', 'stop_control'])
const STEP_ACTIONS = ACTIONS.filter(action => !SINGLE_ONLY.has(action))

function inputProblem(step: ComputerStepInput, nested = false): string | undefined {
  if (!step || !(nested ? STEP_ACTIONS : ACTIONS).includes(step.action)) return 'Unsupported action: ' + step?.action
  if (step.action === 'batch') {
    if (!step.steps?.length || step.steps.length > 25) return 'batch requires 1–25 steps'
    for (const [index, sub] of step.steps.entries()) {
      const issue = inputProblem(sub, true)
      if (issue) return 'steps[' + index + '] ' + issue
    }
    return
  }
  if (step.steps != null) return 'steps requires action=batch'
  const pair = (p: unknown) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)
  if ((step.coordinate && !pair(step.coordinate)) || (step.start_coordinate && !pair(step.start_coordinate)) ||
      (step.x == null) !== (step.y == null) || (step.start_x == null) !== (step.start_y == null)) return 'Expected a complete [x, y] pair'
  if (step.text_range && (!pair(step.text_range) || step.text_range.some(n => !Number.isInteger(n) || n < 0))) return 'Invalid text_range'
  if (step.element_index != null && (!Number.isInteger(step.element_index) || step.element_index < 0)) return 'Invalid element_index'
  const element = !!step.element_ref || step.element_index != null
  if (element && (step.coordinate || step.x != null || (step.element_ref && step.element_index != null))) return 'Mixed selectors'
  if (step.path && (!step.path.every(pair) || step.path.length > (step.action.includes('drag') ? 12 : 24))) return 'Invalid path'
  if (['move_sequence', 'click_sequence'].includes(step.action) && !step.path?.length) return 'Missing path'
  if (step.action.includes('drag') && (step.path ? step.path.length < 2 : !step.coordinate && step.x == null && !step.target)) return 'Missing drag destination'
  if (['wait_for', 'invoke_element', 'set_value', 'perform_action'].includes(step.action) && !element && !step.target?.trim()) return 'Missing element selector'
  if (step.action === 'set_value' && step.value == null && step.text == null) return 'Missing value'
  if (step.action === 'type' && !step.text) return 'Missing text'
  if (step.action === 'open_app' && !step.app?.trim()) return 'Missing app'
  if (step.action === 'open_url') {
    const verdict = externalUrlVerdict(step.url?.trim() ?? '')
    if (!verdict.ok) return verdict.reason
  }
  if (step.action === 'key' || step.action === 'hold_key') {
    const key = validateKeyChord(normalizeKeyChord(step.key ?? step.text ?? '', 'win32'), step.action)
    if (!key.ok) return key.error || 'Invalid key'
  }
  if (step.action === 'scroll') {
    const scroll = validateScrollAmount(step.amount)
    if (!scroll.ok) return scroll.error
  }
  if (step.action === 'verify_state') {
    const verdict = validateVerifyPredicates(step.expect)
    if (!verdict.ok) return verdict.error
  }
}

const OBSERVE_ACTIONS: ReadonlySet<string> = new Set(['zoom', 'inspect_ui', 'screenshot', 'list_windows', 'cursor_position', 'get_app_state'])
let observeStreak = 0

export const computerTools: Tool[] = [
  {
    name: 'computer',
    phase: 'acting',
    description:
      'Operate the real Windows desktop. Screen actions return a screenshot (physical screen scaled to the ENVIRONMENT image size; red/cyan crosshair = the user physical system cursor, pink corner brackets = the robot hand tip, plus 100px rulers). The robot itself is the agent pointer: its tip glides to every target without moving the user system cursor; mouse_move moves only the robot; accessibility patterns, background PostMessage delivery and find_text never touch the system cursor; when a physical click/scroll is the only route, the system cursor is borrowed only once the user hand has been still for a moment, the user own mouse motion during the few-millisecond borrow is absorbed and re-applied, and the cursor returns to wherever the user hand moved it; drags borrow it only for the drag itself; if the user keeps moving the mouse, the physical action is not sent and the result says so; results say which cursor was used and also report when the target could not be reached or the user moved the mouse during the action — such results state that the action did not complete or may have missed and leave the user cursor where the user put it. ' +
      'Actions: screenshot, inspect_ui (list interactive UI Automation elements of the active window with role, bounds, enabled state, supported patterns invoke/setValue, current value, and a short-lived element_ref), invoke_element (activate via InvokePattern when supported, without moving the system cursor), set_value (assign a field value via ValuePattern when writable, without typing or Enter; a changed value does not prove app handlers ran — verify the dependent UI before continuing, and re-observe before retrying input so text is never inserted twice), wait_for (wait until an element exists/is enabled/disappears within timeout_ms), verify_state (wait until ALL expect predicates hold together — each item exactly one of {window:{title_contains|title_equals}} or {element:{name, exists, enabled, offscreen, value_contains, value_equals}} — for stable_samples consecutive polls within timeout_ms; sends nothing), set_window_frame (move/resize one window by app_ref/window_id/window title: x/y/width/height in physical pixels, omitted width/height preserve the live size, result is read back from the OS), left/double/triple/right/middle click, repeat_click (same left click repeated N times with repeat_gap_ms), move_sequence/click_sequence (visit or click up to 24 path points sequentially in ONE call with a small gap between points), mouse_move, left_click_drag (straight or polyline via path:[[x,y],...] up to 12 points), left_mouse_down/up, type (Unicode text with optional clear and submit), key/hold_key, scroll, wait, cursor_position (system cursor position; does not move the hand), zoom (enlarged region crop plus a quantized color grid with a legend mapping each color code to its exact full-screen center coordinate — use it to click canvas swatches/palette colors precisely instead of re-zooming to estimate percentages), batch (up to 25 sequential steps in ONE call with a single final screenshot — e.g. open_app, wait_for, click, type, key. Malformed steps are checked before execution. Unmet waits and failed deliveries end the sequence; per-step delay_ms waits before that step, repeat+repeat_gap_ms repeats a step, fast:true skips robot glide/settle waits between steps for macro speed; failures report the step index, repeat index, and how many steps completed), find_text (Windows OCR over the screen or region:[x1,y1,x2,y2]; with text:"label" it returns every on-screen occurrence with its center in screenshot pixels and a bounding box, without it returns all visible text lines with centers — it reads canvas, images, games, web content and custom-drawn UIs that UI Automation cannot see, and never moves anything), clipboard_read, clipboard_write, open_app (launch any Windows application by name/alias/path, e.g. Paint), open_url, focus_window, list_windows, minimize_studio, restore_studio. ' +
      'target:"visible element label" resolves the element through Windows UI Automation; element_ref comes from the latest inspect_ui and is valid only for that scan and window; coordinate:[x,y] refers to the screenshot pixel space. Results report the execution method, whether the system cursor was used, what could be verified, and timing (find/exec/screenshot/total). ' +
      'App-scoped (ZCode Computer Use semantics): get_app_state binds one app/window via app_ref {name|bundle_id|pid|window_id} (a bare name is the Start-menu display name, never a window title), transparently launches an exactly-matched installed app when it is not running, and returns a state_id observation (full tree, delta against the last shown tree, or no_change) plus a frame_id raster for that window; element_index addresses the latest observation of the bound app; coordinates are pixels of the latest raster for that app and frames are validated before dispatch (a moved/resized/replaced window refuses with STALE_STATE and sends nothing). strategy auto (default) prefers accessibility patterns, then background PostMessage delivery, then foreground SendInput inside an activate-then-restore scope; strategy a11y forces element patterns and works on background apps; strategy event forces global foreground input and is refused with FOREGROUND_REQUIRED on a background window. perform_action runs an advertised element action (AXPress/AXToggle/AXSelect/AXExpand/AXShowMenu) through a pattern ladder; select_text selects a text_range or locates text with prefix/suffix/selection_type (ambiguous matches are refused, never first-hit); paste atomically swaps the clipboard, sends Ctrl+V, and restores the user clipboard; return_state compact|full appends the post-action state in the same call; request_access is a read-only readiness snapshot; stop_control releases desktop control for the session. Mutating results carry a delivery receipt (attempts with sent/not_sent/possibly_sent per path ax/post_message/foreground_send_input) and failures carry [code=... actionSent=... retry=...]: retry a non-idempotent action only when actionSent=false, otherwise observe first; CONTROLLER_BUSY is never retryable. list_apps lists live applications; list_windows lists open windows (enumeration stops at the first 40 visible titled windows — a window missing from the list may simply be beyond that cap) and accepts app_ref to scope one app.',
    schema: schema(
      {
        action: {
          type: 'string',
          enum: ACTIONS,
          description: 'Desktop action to perform'
        },
        coordinate: {
          type: 'array',
          items: { type: 'number' },
          description: '[x, y] target coordinates in screenshot pixel space'
        },
        target: {
          type: 'string',
          description: 'Optional UI element label/name to target directly via Windows UI Automation using its accessible name; when no UIA element has that name, the visible on-screen text is located by OCR (several occurrences are refused with their positions). Can be used alone or alongside coordinate:[x,y] as fallback.'
        },
        element_ref: {
          type: 'string',
          description: 'Short-lived reference from the latest inspect_ui output (e.g. "e3-5"), bound to that scan and window. Use for invoke_element/set_value/wait_for when names repeat. A stale ref is refused without executing on any substitute element.'
        },
        value: {
          type: 'string',
          description: 'For action="set_value": the complete value to assign via ValuePattern (no typing, no Enter). Distinct from text used by type.'
        },
        condition: {
          type: 'string',
          enum: ['exists', 'enabled', 'gone'],
          description: 'For action="wait_for": condition to wait for (default "exists")'
        },
        timeout_ms: {
          type: 'number',
          description: 'For action="wait_for": max wait in milliseconds (default 8000, max 60000)'
        },
        window: {
          type: 'string',
          description: 'Optional title/name of the window that must be active before this action (e.g. "chrome", "الرسام").'
        },
        start_coordinate: {
          type: 'array',
          items: { type: 'number' },
          description: '[start_x, start_y] starting coordinates for left_click_drag in screenshot space'
        },
        x: {
          type: 'number',
          description: 'X coordinate in screenshot space — alternative to coordinate[0]'
        },
        y: {
          type: 'number',
          description: 'Y coordinate in screenshot space — alternative to coordinate[1]'
        },
        region: {
          type: 'array',
          items: { type: 'number' },
          description: 'For action="zoom" or "find_text": [x1, y1, x2, y2] region in screenshot space'
        },
        start_x: {
          type: 'number',
          description: 'Start X coordinate for drag in screenshot space'
        },
        start_y: {
          type: 'number',
          description: 'Start Y coordinate for drag in screenshot space'
        },
        text: {
          type: 'string',
          description: 'Text to type (used by action="type", "clipboard_write", the text to locate for "find_text", and as an instant follow-up after "left_click", "triple_click" or "key" within the same call)'
        },
        key: {
          type: 'string',
          description: 'Key or shortcut to press for action="key" or "hold_key" (e.g. "Return", "Escape", "Tab", "BackSpace", "ctrl+l", "ctrl+s", "ctrl+a", "ctrl+c", "ctrl+v", "alt+tab", "win")'
        },
        clear: {
          type: 'boolean',
          description: 'Select all and clear existing field text (Ctrl+A then Backspace) before typing'
        },
        submit: {
          type: 'boolean',
          description: 'Press Enter automatically after typing or key combo'
        },
        from_zoom: {
          type: 'boolean',
          description: 'Set true when coordinate comes from the last zoom crop so it is mapped back to screen space'
        },
        direction: {
          type: 'string',
          enum: ['up', 'down', 'left', 'right'],
          description: 'Scroll direction for action="scroll"'
        },
        amount: {
          type: 'number',
          description: 'Scroll amount (wheel notches, default 3, max 60) for action="scroll"'
        },
        duration: {
          type: 'number',
          description: 'Duration in seconds for action="wait" (up to 60) or "hold_key"'
        },
        steps: {
          type: 'array',
          maxItems: 25,
          items: {
            type: 'object',
            properties: {
              action: { type: 'string', enum: STEP_ACTIONS },
              coordinate: { type: 'array', items: { type: 'number' }, maxItems: 2 },
              start_coordinate: { type: 'array', items: { type: 'number' }, maxItems: 2 },
              x: { type: 'number' },
              y: { type: 'number' },
              start_x: { type: 'number' },
              start_y: { type: 'number' },
              target: { type: 'string' },
              element_ref: { type: 'string' },
              element_index: { type: 'number' },
              element_action: { type: 'string' },
              app_ref: { type: 'object' },
              window_id: { type: 'number' },
              frame_id: { type: 'string' },
              strategy: { type: 'string', enum: ['auto', 'a11y', 'event'] },
              return_state: { type: 'string', enum: ['compact', 'full', 'none'] },
              app: { type: 'string' },
              url: { type: 'string' },
              args: { type: 'array', items: { type: 'string' } },
              capabilities: { type: 'array', items: { type: 'string' } },
              reason: { type: 'string' },
              mouse_button: { type: 'string', enum: ['left', 'right', 'middle'] },
              click_count: { type: 'number' },
              modifiers: { type: 'string' },
              format: { type: 'string', enum: ['text', 'md', 'html'] },
              text_range: { type: 'array', items: { type: 'number' }, maxItems: 2 },
              prefix: { type: 'string' },
              suffix: { type: 'string' },
              selection_type: { type: 'string', enum: ['text', 'cursor_before', 'cursor_after'] },
              include_screenshot: { type: 'boolean' },
              disable_diffing: { type: 'boolean' },
              value: { type: 'string' },
              condition: { type: 'string', enum: ['exists', 'enabled', 'gone'] },
              timeout_ms: { type: 'number', minimum: 0, maximum: 60000 },
              expect: { type: 'array', items: { type: 'object' } },
              stable_samples: { type: 'integer', minimum: 1, maximum: 10 },
              width: { type: 'number' },
              height: { type: 'number' },
              window: { type: 'string' },
              text: { type: 'string' },
              key: { type: 'string' },
              direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] },
              amount: { type: 'number' },
              duration: { type: 'number' },
              submit: { type: 'boolean' },
              clear: { type: 'boolean' },
              from_zoom: { type: 'boolean' },
              thought: { type: 'string' },
              pose: poseProperty,
              region: { type: 'array', items: { type: 'number' }, maxItems: 4 },
              delay_ms: { type: 'number', minimum: 0, maximum: 60000 },
              repeat: { type: 'number', minimum: 1, maximum: 20 },
              repeat_gap_ms: { type: 'number', minimum: 0, maximum: 5000 },
              fast: { type: 'boolean' },
              path: { type: 'array', items: { type: 'array', items: { type: 'number' } }, maxItems: 24 },
              regions: { type: 'array', items: { type: 'array', items: { type: 'number' } }, maxItems: 6 }
            },
            required: ['action'],
            additionalProperties: false
          },
          description: 'Optional sequence of desktop steps to execute in a single turn (for action="batch", max 25 steps). Each step may carry delay_ms (wait before it), repeat (1-20 executions), repeat_gap_ms (pause between repeats), fast (skip glide/settle waits)'
        },
        delay_ms: {
          type: 'number',
          description: 'For batch steps: wait this many ms before the step (max 60000). For repeat_click: default gap between clicks when repeat_gap_ms is absent'
        },
        repeat: {
          type: 'number',
          description: 'For batch steps: execute this step N times (1-20). For repeat_click: number of clicks (1-20, default 3); amount is also accepted as count'
        },
        repeat_gap_ms: {
          type: 'number',
          description: 'Pause in ms between repeats of a batch step, or between repeat_click clicks (0-5000, default 300 for repeat_click)'
        },
        fast: {
          type: 'boolean',
          description: 'For batch (applies to all steps unless a step overrides): skip robot glide and settle waits between steps for macro speed. The final screenshot still arrives'
        },
        path: {
          type: 'array',
          items: { type: 'array', items: { type: 'number' } },
          description: 'Polyline of [x,y] points in screenshot space. For drag: 2-12 points, first is press point, last is release point (overrides straight interpolation; coordinate may be omitted). For move_sequence/click_sequence: up to 24 sequential points visited/clicked in ONE call with repeat_gap_ms (or delay_ms) pause between points'
        },
        regions: {
          type: 'array',
          items: { type: 'array', items: { type: 'number' } },
          description: 'For zoom or screenshot: multiple [x1,y1,x2,y2] regions (2-6) captured in ONE call and returned as one labeled montage image with a color-grid legend and coordinates per region — instead of one zoom/screenshot call per place'
        },
        thought: {
          type: 'string',
          description: 'Short status line shown to the user in the HUD while this action runs'
        },
        pose: poseProperty,
        app: {
          type: 'string',
          description: 'For open_app: Application name or executable path (e.g. "mspaint", "الرسام", "photoshop", "figma", "notepad", "chrome", "calc", "explorer")'
        },
        url: {
          type: 'string',
          description: 'For open_url: full http(s) link to open directly in the default browser'
        },
        args: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional command-line arguments for open_app'
        },
        window_title: {
          type: 'string',
          description: 'For focus_window: Partial window title or process name to bring to front'
        },
        maximize: {
          type: 'boolean',
          description: 'Maximize the target window when focusing it'
        },
        minimize_studio: {
          type: 'boolean',
          description: 'Minimize Pilot into the floating desktop mini-HUD so the desktop is unobstructed (default: true)'
        },
        app_ref: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Windows Start-menu display name (not a window title)' },
            bundle_id: { type: 'string', description: 'Executable path or exe name identifying the application' },
            pid: { type: 'number', description: 'Live process id from list_apps' },
            window_id: { type: 'number', description: 'Window handle (hwnd) from list_windows; binds one window' }
          },
          description: 'Binds an action/observation to one app/window. get_app_state transparently launches an installed app matched exactly by name when it is not running.'
        },
        window_id: {
          type: 'number',
          description: 'Window handle to bind (shortcut for app_ref.window_id)'
        },
        element_index: {
          type: 'number',
          description: 'Index into the latest get_app_state/inspect_ui observation of the bound app (or the most recent observation). Element indices are per-window and renumbered by each observation.'
        },
        element_action: {
          type: 'string',
          description: 'For perform_action: an action the element advertises in its actions list (AXPress, AXToggle, AXSelect, AXExpand, AXShowMenu, AXScroll) or press/invoke/toggle/select/expand/show_menu. Never guess an unlisted action.'
        },
        frame_id: {
          type: 'string',
          description: 'Frame id returned by get_app_state. Coordinates are integer pixels of that raster; omit it and the session latest raster for that app is bound internally. Element/window bounds are diagnostic global points, never coordinates.'
        },
        strategy: {
          type: 'string',
          enum: ['auto', 'a11y', 'event'],
          description: 'Delivery strategy (default auto). auto prefers accessibility patterns, then background PostMessage delivery, then foreground SendInput (activating then restoring the previous foreground window). a11y forces element patterns/hit-test invoke and works on background apps. event forces global foreground input, requires the target window already frontmost, and is refused with FOREGROUND_REQUIRED otherwise; it never activates anything.'
        },
        return_state: {
          type: 'string',
          enum: ['compact', 'full', 'none'],
          description: 'Return the app state in the same call (default none): compact returns the delta against the previous observation, full returns the whole tree.'
        },
        modifiers: {
          type: 'string',
          description: 'Plus-separated modifier chord held during a click/drag (e.g. "ctrl+shift"). NOTE: held-modifier click/drag delivery is unavailable in this build — the engine refuses such actions (ACTION_UNAVAILABLE, nothing sent). Use element activation (perform_action/invoke_element) or keyboard shortcuts (key/type) for modified activation instead.'
        },
        mouse_button: {
          type: 'string',
          enum: ['left', 'right', 'middle'],
          description: 'Mouse button for click kinds via element/frame targets (default left).'
        },
        click_count: {
          type: 'number',
          description: 'Click count 1-3 for left_click via element/frame targets.'
        },
        format: {
          type: 'string',
          enum: ['text', 'md', 'html'],
          description: 'For paste: clipboard payload format (default text). md requires the provided-paste path and is refused when unavailable.'
        },
        text_range: {
          type: 'array',
          items: { type: 'number' },
          maxItems: 2,
          description: 'For select_text: [start, length] into the element current value. Omit to select the whole value (or the text found via text+prefix/suffix).'
        },
        prefix: {
          type: 'string',
          description: 'For select_text: disambiguate repeated matches by the text immediately before the target.'
        },
        suffix: {
          type: 'string',
          description: 'For select_text: disambiguate repeated matches by the text immediately after the target.'
        },
        selection_type: {
          type: 'string',
          enum: ['text', 'cursor_before', 'cursor_after'],
          description: 'For select_text with text: select the match, or collapse the selection to a cursor before/after it.'
        },
        include_screenshot: {
          type: 'boolean',
          description: 'For get_app_state: include the bound window raster (default true). A minimized window tree stays fully usable without pixels.'
        },
        disable_diffing: {
          type: 'boolean',
          description: 'For get_app_state/inspect_ui: force a full tree instead of a delta against the last shown observation.'
        },
        capabilities: {
          type: 'array',
          items: { type: 'string' },
          description: 'For request_access: requested capability names (accessibility/input/keyboard/mouse/a11y, screen/screen_recording/screenshot/capture). Read-only status snapshot.'
        },
        reason: {
          type: 'string',
          description: 'For stop_control: why control is being stopped.'
        },
        expect: {
          type: 'array',
          items: { type: 'object' },
          description: 'For verify_state: 1-8 predicates, each exactly one of {window:{title_contains|title_equals}} or {element:{name, exists?, enabled?, offscreen?, value_contains?, value_equals?}}'
        },
        stable_samples: {
          type: 'integer',
          description: 'For verify_state: consecutive polls that must all satisfy the predicates (1-10, default 1)'
        },
        width: {
          type: 'number',
          description: 'For set_window_frame: window width in physical pixels (>=1); omit to preserve the live width'
        },
        height: {
          type: 'number',
          description: 'For set_window_frame: window height in physical pixels (>=1); omit to preserve the live height'
        }
      },
      ['action']
    ),
    async run(i, ctx) {
      const issue = inputProblem(i)
      if (issue) return fail(issue + ' [code=INVALID_INPUT actionSent=false retry=correct_input]')
      const conflict = desktopController.startSession(ctx.sessionId)
      if (conflict) return fail(conflict)
      await desktopController.waitWhilePaused(ctx.signal)
      const act = String(i.action)
      if (act !== 'stop_control' && act !== 'restore_studio') {
        const activating = await desktopController.engage(ctx.sessionId)
        await desktopController.waitWhilePaused(ctx.signal)
        if (ctx.signal?.aborted) return fail('أُلغي الإجراء.')
        const minStudio = i.minimize_studio !== false && (act !== 'batch' || i.steps?.[0]?.minimize_studio !== false)
        if (activating && minStudio && act !== 'minimize_studio') desktopController.minimizeStudio()
      }
      const truncParts: string[] = []
      if (Array.isArray(i.regions) && i.regions.length > 6) truncParts.push(`regions: عُرضت أول 6 مناطق من ${i.regions.length} (${i.regions.length - 6} أُسقطت)`)
      observeStreak = OBSERVE_ACTIONS.has(act) ? observeStreak + 1 : 0
      const streakNote =
        observeStreak >= 3
          ? `\nℹ ${observeStreak} نداءات ملاحظة متتالية بلا فعل. ما قُرئ سابقاً ما زال صالحاً ما لم تتحرك النافذة: إحداثيات logical في inspect_ui وخريطة ألوان zoom تكفي لتخطيط دفعة كاملة بنداء واحد.`
          : ''
      const truncNote =
        (truncParts.length ? `\n⚠ اقتطاع صامت مُصلَح الآن: ${truncParts.join('؛ ')}.` : '') + streakNote
      if (['open_app', 'open_url', 'focus_window', 'list_windows', 'minimize_studio', 'restore_studio'].includes(act)) {
        return runAppAction(i, ctx, act)
      }
      if (act === 'find_text') {
        try {
          desktopController.setStatus('acting')
          desktopController.setPose(i.pose ?? ROBOT_ACTION_POSE.find_text, act)
          return ok(await desktopController.findText(i.text != null ? String(i.text).trim() : '', Array.isArray(i.region) ? i.region.map((n: unknown) => Number(n)) : undefined))
        } catch (e) {
          return fail(`find_text: Windows OCR failed (${(e as Error).message}). Nothing was changed on screen. [code=OCR_UNAVAILABLE actionSent=false retry=never]`)
        }
      }

      try {
        const res = await desktopController.executeComputerAction(
          {
            action: String(i.action),
            pose: i.pose,
            coordinate: Array.isArray(i.coordinate) ? [Number(i.coordinate[0]), Number(i.coordinate[1])] : undefined,
            start_coordinate: Array.isArray(i.start_coordinate)
              ? [Number(i.start_coordinate[0]), Number(i.start_coordinate[1])]
              : undefined,
            x: i.x != null ? Number(i.x) : undefined,
            y: i.y != null ? Number(i.y) : undefined,
            start_x: i.start_x != null ? Number(i.start_x) : undefined,
            start_y: i.start_y != null ? Number(i.start_y) : undefined,
            target: i.target != null ? String(i.target) : undefined,
            element_ref: i.element_ref != null ? String(i.element_ref) : undefined,
            element_index: i.element_index != null ? Number(i.element_index) : undefined,
            element_action: i.element_action != null ? String(i.element_action) : undefined,
            app_ref:
              i.app_ref && typeof i.app_ref === 'object'
                ? {
                    ...(i.app_ref.name != null ? { name: String(i.app_ref.name) } : {}),
                    ...(i.app_ref.bundle_id != null ? { bundle_id: String(i.app_ref.bundle_id) } : {}),
                    ...(i.app_ref.pid != null ? { pid: Number(i.app_ref.pid) } : {}),
                    ...(i.app_ref.window_id != null ? { window_id: Number(i.app_ref.window_id) } : {})
                  }
                : undefined,
            window_id: i.window_id != null ? Number(i.window_id) : undefined,
            frame_id: i.frame_id != null ? String(i.frame_id) : undefined,
            strategy: i.strategy === 'a11y' || i.strategy === 'event' ? i.strategy : i.strategy === 'auto' ? 'auto' : undefined,
            return_state: i.return_state === 'compact' || i.return_state === 'full' ? i.return_state : undefined,
            modifiers: i.modifiers != null ? String(i.modifiers) : undefined,
            mouse_button: i.mouse_button != null ? String(i.mouse_button) : undefined,
            click_count: i.click_count != null ? Number(i.click_count) : undefined,
            format: i.format != null ? String(i.format) : undefined,
            text_range: Array.isArray(i.text_range) && i.text_range.length >= 2 ? [Number(i.text_range[0]), Number(i.text_range[1])] : undefined,
            prefix: i.prefix != null ? String(i.prefix) : undefined,
            suffix: i.suffix != null ? String(i.suffix) : undefined,
            selection_type: i.selection_type === 'cursor_before' || i.selection_type === 'cursor_after' || i.selection_type === 'text' ? i.selection_type : undefined,
            include_screenshot: i.include_screenshot != null ? !!i.include_screenshot : undefined,
            disable_diffing: i.disable_diffing != null ? !!i.disable_diffing : undefined,
            capabilities: Array.isArray(i.capabilities) ? i.capabilities.map(String) : undefined,
            reason: i.reason != null ? String(i.reason) : undefined,
            expect: Array.isArray(i.expect) ? i.expect : undefined,
            stable_samples: i.stable_samples != null ? Number(i.stable_samples) : undefined,
            width: i.width != null ? Number(i.width) : undefined,
            height: i.height != null ? Number(i.height) : undefined,
            value: i.value != null ? String(i.value) : undefined,
            condition: i.condition === 'enabled' || i.condition === 'gone' ? i.condition : i.condition === 'exists' ? 'exists' : undefined,
            timeout_ms: i.timeout_ms != null ? Number(i.timeout_ms) : undefined,
            window: i.window != null ? String(i.window) : undefined,
            region: Array.isArray(i.region) ? i.region.map((n: unknown) => Number(n)) : undefined,
            text: i.text != null ? String(i.text) : undefined,
            key: i.key != null ? String(i.key) : undefined,
            clear: !!i.clear,
            submit: !!i.submit,
            from_zoom: !!i.from_zoom,
            direction: i.direction,
            amount: i.amount != null ? Number(i.amount) : undefined,
            duration: i.duration != null ? Number(i.duration) : undefined,
            steps: Array.isArray(i.steps) ? (i.steps as ComputerStepInput[]) : undefined,
            delay_ms: i.delay_ms != null ? Number(i.delay_ms) : undefined,
            repeat: i.repeat != null ? Number(i.repeat) : undefined,
            repeat_gap_ms: i.repeat_gap_ms != null ? Number(i.repeat_gap_ms) : undefined,
            fast: !!i.fast,
            regions: Array.isArray(i.regions)
              ? (i.regions as unknown[])
                  .filter((r) => Array.isArray(r) && r.length >= 4)
                  .slice(0, 6)
                  .map((r) => (r as unknown[]).slice(0, 4).map((v) => Number(v)) as number[])
                  .filter((r) => r.every((v) => Number.isFinite(v)))
              : undefined,
            path: Array.isArray(i.path)
              ? (i.path as unknown[])
                  .filter((p) => Array.isArray(p) && p.length >= 2)
                  .slice(0, 24)
                  .map((p) => [Number((p as unknown[])[0]), Number((p as unknown[])[1])] as [number, number])
                  .filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]))
              : undefined,
            thought: i.thought != null ? String(i.thought) : undefined
          },
          ctx.signal,
          true,
          { requestId: ctx.callId }
        )

        const takeoverNote = desktopController.consumeTakeoverReturned()
          ? '\n⚠ ملاحظة هامة: استلم المستخدم التحكم بالماوس والكيبورد مؤقتاً وأجرى تغييرات على سطح المكتب. افحص اللقطة الجديدة المرفقة بعناية وأعد تقييم الشاشة قبل الخطوة التالية.'
          : ''

        if (desktopFailure(res.summary)) {
          return {
            content: res.summary + takeoverNote + truncNote,
            isError: true,
            images: res.shot.unchanged ? undefined : [{ mediaType: res.shot.mediaType, data: res.shot.data }]
          }
        }

        if (res.shot.unchanged) {
          return ok(
            res.summary +
              takeoverNote +
              truncNote +
              '\n(الشاشة لم تتغيّر عن اللقطة السابقة — لم تُرفق صورة جديدة، اعتمد على الصورة السابقة.)'
          )
        }

        return ok(res.summary + takeoverNote + truncNote, [{ mediaType: res.shot.mediaType, data: res.shot.data }])
      } catch (e) {
        const msg = (e as Error).message
        if (/action_?sent=false/i.test(msg)) return fail(`تعذّر تنفيذ أمر سطح المكتب (${msg}). لم يُرسل أي أثر — صحّح المدخلات ولا تُعد النداء نفسه.`)
        const timedOut = /مهلة|timeout/i.test(msg)
        return fail(`تعذّر تنفيذ أمر سطح المكتب (${msg}). خذ screenshot جديدة للتحقق من حالة الشاشة.\n[code=${timedOut ? 'UIA_TIMEOUT' : 'DESKTOP_ERROR'} actionSent=unknown retry=screenshot_first]`)
      }
    }
  },

  {
    name: 'progress',
    description:
      'Update the task checklist shown in the floating HUD: the plan step titles and which indexes are completed. Writes the same plan store as todo_write (readable via todo_read), but unlike todo_write it creates no Git checkpoint — use todo_write for project milestones and progress for live desktop task checklists.',
    schema: schema(
      {
        plan: {
          type: 'array',
          items: { type: 'string' },
          description: 'Short plan step titles'
        },
        done: {
          type: 'array',
          items: { type: 'number' },
          description: '0-based indexes of completed steps'
        },
        pose: poseProperty
      },
      ['plan', 'done']
    ),
    async run(i, ctx) {
      const conflict = desktopController.controlConflict(ctx.sessionId)
      if (conflict) return fail(conflict)
      const rawPlan: string[] = Array.isArray(i.plan) ? i.plan.map((s: unknown) => String(s).trim()).filter(Boolean) : []
      const rawDone: number[] = Array.isArray(i.done)
        ? i.done.map((n: unknown) => Number(n)).filter((n: number) => !isNaN(n))
        : []
      if (!rawPlan.length) return fail('أرسل مصفوفة plan تحتوي خطوات العمل.')

      const doneSet = new Set(rawDone.filter((idx) => Number.isInteger(idx) && idx >= 0 && idx < rawPlan.length))
      let doingAssigned = false
      const todoItems = rawPlan.map((text: string, idx: number) => {
        const isDone = doneSet.has(idx)
        const status = isDone
          ? ('done' as const)
          : !doingAssigned
            ? ((doingAssigned = true), ('doing' as const))
            : ('pending' as const)
        return { id: String(idx + 1), text, status }
      })
      const proj = ctx.project()
      if (proj && !writeTodoFile(proj.dir, todoItems)) return fail('تعذّر حفظ TODO.md في مجلد المشروع — لم تُحدَّث الخطة.')
      if (i.pose) desktopController.setPose(i.pose as RobotPoseName)
      desktopController.updatePlan(rawPlan, rawDone)
      ctx.setPlan(todoItems)

      return ok(`حُدّثت خطة العمل (${doneSet.size}/${rawPlan.length} مكتمل).`)
    }
  }
]

async function runAppAction(i: Record<string, any>, ctx: ToolContext, act: string) {
  if (i.thought) desktopController.setThought(String(i.thought))
  else {
    const activity: Record<string, string> = {
      open_app: i.app ? `يفتح «${String(i.app).slice(0, 40)}»` : 'يفتح تطبيقاً',
      open_url: 'يفتح الرابط في المتصفح',
      focus_window: i.window_title || i.app ? `يركّز نافذة «${String(i.window_title || i.app).slice(0, 40)}»` : 'يركّز نافذة',
      list_windows: 'يعدّ النوافذ المفتوحة',
      minimize_studio: 'يُصغّر الاستوديو للعمل على سطح المكتب',
      restore_studio: 'يُظهر نافذة الاستوديو'
    }
    desktopController.setThought(activity[act] ?? 'ينفّذ إجراء تطبيق')
  }
  desktopController.setStatus('acting')
  const minStudio = i.minimize_studio !== false
  desktopController.setPose((i.pose as RobotPoseName | undefined) ?? ROBOT_ACTION_POSE[act] ?? 'hero', act)
  if (ctx.signal?.aborted) return fail('أُلغي الإجراء.')
      try {
        if (act === 'list_windows') {
          const wins = await desktopController.listWindows()
          const formatted = wins.length
            ? wins
                .map(
                  (w, idx) =>
                    `${idx + 1}. «${w.title}» (${w.process}, pid=${w.pid}) @ ${w.x},${w.y} ${w.width}×${w.height}${w.minimized ? ' [مصغّرة]' : ''}${w.maximized ? ' [مكبّرة]' : ''}`
                )
                .join('\n')
            : '(لا توجد نوافذ مفتوحة مرئية حالياً)'
          const shot = await desktopController.screenshot(true)
          return ok(`النوافذ المفتوحة على سطح المكتب (${wins.length}):\n${formatted}${wins.length >= 40 ? '\n(ملاحظة: تعداد النوافذ يتوقف عند أول 40 نافذة مرئية بعنوان؛ نافذة غائبة من هذه القائمة قد تكون بعد هذا الحد — لا تعاملها كمكتملة.)' : ''}`, [
            { mediaType: shot.mediaType, data: shot.data }
          ])
        }

        if (act === 'minimize_studio') {
          desktopController.minimizeStudio()
          const shot = await desktopController.screenshot(true)
          return ok('صُغّرت نافذة Pilot. اللقطة تعرض سطح المكتب بعد التصغير.', [
            { mediaType: shot.mediaType, data: shot.data }
          ])
        }

        if (act === 'restore_studio') {
          desktopController.restoreStudio()
          return ok('أُعيد إظهار نافذة Pilot.')
        }

        if (act === 'focus_window') {
          const q = String(i.window_title ?? i.app ?? '').trim()
          if (!q) return fail('حدّد window_title للتركيز على النافذة.')
          const res = await desktopController.focusWindow(q, !!i.maximize, minStudio)
          const shot = await desktopController.screenshot(true)
          if (!res.found) {
            return {
              content: `لم يُعثر على نافذة تطابق «${q}» — لم يُغيَّر التركيز. استخدم list_windows لرؤية النوافذ المفتوحة أو open_app لتشغيل البرنامج.`,
              isError: true,
              images: [{ mediaType: shot.mediaType, data: shot.data }]
            }
          }
          if (!res.ok) {
            return fail(
              `عُثر على نافذة «${q}» لكنها لم تصبح النافذة النشطة (ويندوز رفض نقل التركيز).\n` +
                `النافذة النشطة الآن فعلاً: «${res.activeTitle || 'سطح المكتب'}»${res.activeProc ? ` (${res.activeProc})` : ''}.\n` +
                'جرّب: انقر داخل النافذة مباشرة عبر computer left_click، أو أعد focus_window.'
            )
          }
          return ok(
            `تم التركيز على «${res.activeTitle || q}»${i.maximize ? ' وتكبيرها' : ''} — تحقق فعلي: النافذة النشطة الآن «${res.activeTitle}»${res.activeProc ? ` (${res.activeProc})` : ''}.`,
            [{ mediaType: shot.mediaType, data: shot.data }]
          )
        }

        if (act === 'open_url') {
          const url = String(i.url ?? '').trim()
          if (!url) return fail('حدّد url: الرابط المطلوب فتحه.')
          const verdict = externalUrlVerdict(url)
          if (!verdict.ok) return fail(`${verdict.reason}: ${url}`)
          const beforeTitle = await desktopController.foregroundTitle()
          try {
            await shell.openExternal(verdict.url)
          } catch (e) {
            return fail(`تعذّر فتح الرابط: ${(e as Error).message}`)
          }
          const openDeadline = Date.now() + 2500
          await sleep(250, ctx.signal).catch(() => {})
          while (Date.now() < openDeadline) {
            if (ctx.signal?.aborted) break
            const t = await desktopController.foregroundTitle()
            if (t && t !== beforeTitle) break
            await sleep(200, ctx.signal).catch(() => {})
          }
          if (ctx.signal?.aborted) return fail('أُلغي فتح الرابط.')
          const shot = await desktopController.screenshot(true)
          return ok(`فُتح الرابط مباشرة في المتصفح: ${url} | النافذة النشطة: «${shot.activeTitle || 'سطح المكتب'}»`, [
            { mediaType: shot.mediaType, data: shot.data }
          ])
        }

        if (act === 'open_app') {
          const appName = String(i.app ?? '').trim()
          if (!appName) return fail('حدّد اسم البرنامج أو مساره في حقل app.')
          const res = await desktopController.openApp(
            appName,
            Array.isArray(i.args) ? i.args.map(String) : [],
            !!i.maximize,
            minStudio
          )
          if (!res.ok) return fail(res.message)
          const shot = await desktopController.screenshot(true)
          return ok(res.message, [{ mediaType: shot.mediaType, data: shot.data }])
        }

        return fail(`إجراء غير معروف: ${act}`)
      } catch (e) {
        return fail(`تعذّر تنفيذ إجراء التطبيق (${(e as Error).message}).`)
      }
}
