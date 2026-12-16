export interface AxNode {
  role: string
  title?: string | null
  description?: string | null
  value?: string | null
  focused?: boolean
  enabled?: boolean
  editable?: boolean
  bounds: [number, number, number, number]
  actions?: string[]
  hasMenu?: boolean
  children?: AxNode[]
  ownerPid?: number
  ref?: string
}

export interface AxSnapshotLike {
  window?: { title?: string | null; window_id?: number | null; bounds?: [number, number, number, number] }
  elements: AxNode[]
}

export const DELTA_NODE_RATIO = 0.4

export function flattenElements(elements: AxNode[]): Array<{ element: AxNode; index: number }> {
  const out: Array<{ element: AxNode; index: number }> = []
  const stack: AxNode[] = []
  for (let i = elements.length - 1; i >= 0; i--) stack.push(elements[i])
  while (stack.length > 0) {
    const el = stack.pop() as AxNode
    out.push({ element: el, index: out.length })
    const children = el.children ?? []
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i])
  }
  return out
}

export function flattenAxTreeWithDepth(
  roots: AxNode[],
  limit = 6000
): { elements: AxNode[]; depths: number[] } {
  const out: AxNode[] = []
  const depths: number[] = []
  const stack: Array<{ el: AxNode; depth: number }> = []
  for (let i = roots.length - 1; i >= 0; i--) stack.push({ el: roots[i], depth: 0 })
  while (stack.length > 0 && out.length < limit) {
    const { el, depth } = stack.pop() as { el: AxNode; depth: number }
    out.push(el)
    depths.push(depth)
    const children = el.children ?? []
    for (let i = children.length - 1; i >= 0; i--) stack.push({ el: children[i], depth: depth + 1 })
  }
  return { elements: out, depths }
}

function stableNodeId(el: AxNode, windowTitle: string): string {
  const role = (el.role || '').trim().toLowerCase()
  const title = (el.title || '').trim().toLowerCase()
  const win = (windowTitle || '').trim().toLowerCase()
  return `${win}\0${role}\0${title}`
}

function materialFieldDiff(oldEl: AxNode, newEl: AxNode): Record<string, unknown> {
  const changes: Record<string, unknown> = {}
  if ((oldEl.value || '') !== (newEl.value || '')) changes.value = newEl.value ?? ''
  const oldLabel = oldEl.title ?? oldEl.description ?? ''
  const newLabel = newEl.title ?? newEl.description ?? ''
  if (oldLabel !== newLabel) changes.label = newLabel
  if ((oldEl.focused ?? false) !== (newEl.focused ?? false)) changes.focused = newEl.focused
  if ((oldEl.enabled ?? true) !== (newEl.enabled ?? true)) changes.enabled = newEl.enabled
  if ((oldEl.editable ?? false) !== (newEl.editable ?? false)) changes.editable = newEl.editable
  const o = oldEl.bounds
  const n = newEl.bounds
  if (o && n && (o[0] !== n[0] || o[1] !== n[1] || o[2] !== n[2] || o[3] !== n[3])) changes.bounds = n
  const oldA = (oldEl.actions || []).join(',')
  const newA = (newEl.actions || []).join(',')
  if (oldA !== newA) changes.actions = newEl.actions ?? []
  return changes
}

function groupByStableId(
  flat: Array<{ element: AxNode; index: number }>,
  windowTitle: string
): Map<string, Array<{ element: AxNode; index: number }>> {
  const map = new Map<string, Array<{ element: AxNode; index: number }>>()
  for (const entry of flat) {
    const sid = stableNodeId(entry.element, windowTitle)
    const list = map.get(sid)
    if (list) list.push(entry)
    else map.set(sid, [entry])
  }
  return map
}

function findFocusedTitle(snap: AxSnapshotLike): string | null {
  const flat = flattenElements(snap.elements)
  const focused = flat.find((e) => e.element.focused)
  return focused?.element.title ?? focused?.element.value ?? null
}

export interface AxDiff {
  added: Array<{ index: number; role: string; title?: string | null }>
  updated: Array<{ index: number; role: string; title?: string | null; changes: Record<string, unknown> }>
  removed: Array<{ role: string; title?: string | null }>
  added_count: number
  updated_count: number
  removed_count: number
  focus_changed: boolean
  focused_title: string | null
}

export function diffAxSnapshots(oldSnap: AxSnapshotLike | null | undefined, newSnap: AxSnapshotLike): AxDiff {
  const newFlat = flattenElements(newSnap.elements)
  const newWin = newSnap.window?.title ?? ''
  if (!oldSnap) {
    return {
      added: newFlat.map((e, i) => ({ index: i, role: e.element.role, title: e.element.title })),
      updated: [],
      removed: [],
      added_count: newFlat.length,
      updated_count: 0,
      removed_count: 0,
      focus_changed: false,
      focused_title: findFocusedTitle(newSnap)
    }
  }
  const oldWin = oldSnap.window?.title ?? ''
  const oldFlat = flattenElements(oldSnap.elements)
  const oldMap = groupByStableId(oldFlat, oldWin)
  const newMap = groupByStableId(newFlat, newWin)
  const added: AxDiff['added'] = []
  const updated: AxDiff['updated'] = []
  const removed: AxDiff['removed'] = []
  for (const [sid, newList] of newMap.entries()) {
    const oldList = oldMap.get(sid) ?? []
    if (oldList.length === 0) {
      for (const { element, index } of newList) added.push({ index, role: element.role, title: element.title })
    } else {
      const paired = Math.min(oldList.length, newList.length)
      for (let i = 0; i < paired; i++) {
        const changes = materialFieldDiff(oldList[i].element, newList[i].element)
        if (Object.keys(changes).length > 0) {
          updated.push({ index: newList[i].index, role: newList[i].element.role, title: newList[i].element.title, changes })
        }
      }
      for (let i = paired; i < newList.length; i++) {
        added.push({ index: newList[i].index, role: newList[i].element.role, title: newList[i].element.title })
      }
      for (let i = paired; i < oldList.length; i++) {
        removed.push({ role: oldList[i].element.role, title: oldList[i].element.title })
      }
    }
  }
  for (const [sid, oldList] of oldMap.entries()) {
    if (!newMap.has(sid)) {
      for (const { element } of oldList) removed.push({ role: element.role, title: element.title })
    }
  }
  const oldFocused = findFocusedTitle(oldSnap)
  const newFocused = findFocusedTitle(newSnap)
  return {
    added: added.slice(0, 50),
    updated: updated.slice(0, 50),
    removed: removed.slice(0, 50),
    added_count: added.length,
    updated_count: updated.length,
    removed_count: removed.length,
    focus_changed: oldFocused !== newFocused,
    focused_title: newFocused
  }
}

export type SnapshotMode = 'full' | 'delta' | 'no_change'

export interface SnapshotModeOpts {
  previousWindowTitle: string | null
  newWindowTitle: string | null
  previousWindowId: number | null
  newWindowId: number | null
  previousWindowBounds: [number, number, number, number] | null
  newWindowBounds: [number, number, number, number] | null
  totalElements: number
}

export function decideSnapshotMode(diff: AxDiff | null, opts: SnapshotModeOpts): SnapshotMode {
  if (diff === null) return 'full'
  if (opts.previousWindowTitle !== opts.newWindowTitle) return 'full'
  if (opts.previousWindowId !== opts.newWindowId) return 'full'
  if (!sameBounds(opts.previousWindowBounds ?? undefined, opts.newWindowBounds ?? undefined)) return 'full'
  const changed = diff.added_count + diff.removed_count + diff.updated_count
  if (changed === 0 && !diff.focus_changed) return 'no_change'
  if (changed > 0 && (opts.totalElements === 0 || changed / opts.totalElements > DELTA_NODE_RATIO)) return 'full'
  return 'delta'
}

function sameBounds(
  previous: [number, number, number, number] | undefined,
  next: [number, number, number, number] | undefined
): boolean {
  if (previous === undefined && next === undefined) return true
  if (!previous || !next) return previous === next
  return previous.every((value, index) => value === next[index])
}

export function snapshotWindowKey(window: { window_id?: number | null; bounds?: [number, number, number, number]; title?: string | null }): string {
  if (typeof window.window_id === 'number' && Number.isSafeInteger(window.window_id)) {
    return `window-id:${window.window_id}`
  }
  return `bounds:${(window.bounds ?? []).join(',')}|title:${window.title ?? ''}`
}

export class AxSnapshotCache {
  private cache = new Map<number, Map<string, { snapshot: AxSnapshotLike; stateId: string }>>()

  get(pid: number, window?: AxSnapshotLike['window']): { snapshot: AxSnapshotLike; stateId: string } | undefined {
    const windows = this.cache.get(pid)
    if (!windows) return undefined
    if (window) return windows.get(snapshotWindowKey(window))
    let latest: { snapshot: AxSnapshotLike; stateId: string } | undefined
    for (const cached of windows.values()) latest = cached
    return latest
  }

  set(pid: number, snapshot: AxSnapshotLike, stateId: string): void {
    let windows = this.cache.get(pid)
    if (!windows) {
      windows = new Map()
      this.cache.set(pid, windows)
    }
    const key = snapshotWindowKey(snapshot.window ?? {})
    windows.delete(key)
    windows.set(key, { snapshot, stateId })
    while (windows.size > 8) {
      const oldest = windows.keys().next().value
      if (oldest === undefined) break
      windows.delete(oldest)
    }
  }

  clear(): void {
    this.cache.clear()
  }
}

function nonEmpty(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.trim().length > 0
}

function hasNodeDescriptiveAttributes(node: AxNode): boolean {
  if (nonEmpty(node.title) || nonEmpty(node.description) || nonEmpty(node.value)) return true
  return node.role === 'AXImage' || node.role === 'Image'
}

function isInteractiveLike(node: AxNode): boolean {
  return (node.actions?.length ?? 0) > 0 || node.editable === true || node.focused === true || node.hasMenu === true
}

function subtreeHasDescriptiveAttributes(root: AxNode): boolean {
  const stack: AxNode[] = [root]
  while (stack.length > 0) {
    const node = stack.pop() as AxNode
    if (hasNodeDescriptiveAttributes(node)) return true
    const children = node.children ?? []
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i])
  }
  return false
}

function subtreeHasInteractive(root: AxNode): boolean {
  const stack: AxNode[] = [root]
  while (stack.length > 0) {
    const node = stack.pop() as AxNode
    if (isInteractiveLike(node)) return true
    const children = node.children ?? []
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i])
  }
  return false
}

function collectPreorder(roots: AxNode[]): AxNode[] {
  const out: AxNode[] = []
  const stack: AxNode[] = []
  for (let i = roots.length - 1; i >= 0; i--) stack.push(roots[i])
  while (stack.length > 0) {
    const node = stack.pop() as AxNode
    out.push(node)
    const children = node.children ?? []
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i])
  }
  return out
}

function isTextOnly(node: AxNode): boolean {
  return (
    (node.role === 'AXStaticText' || node.role === 'Text') &&
    !isInteractiveLike(node) &&
    (node.children ?? []).length === 0
  )
}

function isAbsorbableInteractiveShred(node: AxNode): boolean {
  return (
    (node.role === 'AXButton' || node.role === 'AXImage' || node.role === 'Button' || node.role === 'Image') &&
    !(nonEmpty(node.title) || nonEmpty(node.description) || nonEmpty(node.value)) &&
    isInteractiveLike(node) &&
    (node.children ?? []).length === 0
  )
}

function textRunSeparator(role: string): string {
  if (role === 'AXStaticText' || role === 'Text') return ' '
  if (role === 'AXRadioButton' || role === 'AXRow' || role === 'RadioButton' || role === 'ListItem') return '; '
  return ' '
}

function withChildren(node: AxNode, children: AxNode[] | undefined): AxNode {
  if (children && children.length > 0) return { ...node, children }
  const clone = { ...node }
  delete clone.children
  return clone
}

export function normalizeAxTree(roots: AxNode[]): AxNode[] {
  let tree: AxNode[] = roots.map((node) => ({ ...node, children: node.children?.slice() }))
  tree = pruneNonDescriptive(tree)
  tree = mergeTextOnlySiblings(tree)
  tree = flattenRedundantHierarchy(tree)
  tree = pruneNonDescriptive(tree)
  return tree
}

function pruneNonDescriptive(roots: AxNode[]): AxNode[] {
  const order = collectPreorder(roots)
  const kept = new Map<AxNode, AxNode>()
  for (let i = order.length - 1; i >= 0; i--) {
    const node = order[i]
    const children = node.children
      ? node.children.map((child) => kept.get(child)).filter((child): child is AxNode => child !== undefined)
      : undefined
    const keep =
      isInteractiveLike(node) ||
      subtreeHasDescriptiveAttributes(children ? { ...node, children } : node) ||
      (children ?? []).some(subtreeHasInteractive)
    if (keep) kept.set(node, withChildren(node, children))
  }
  return roots.map((root) => kept.get(root)).filter((node): node is AxNode => node !== undefined)
}

function mergeRunList(nodes: AxNode[]): AxNode[] {
  const out: AxNode[] = []
  let run: AxNode[] = []
  const flushRun = () => {
    if (run.length === 0) return
    if (run.length === 1) {
      out.push(run[0])
    } else {
      const separator = textRunSeparator(run[0].role)
      const mergedTitle = run
        .map((n) => (isTextOnly(n) ? n.title ?? n.value ?? '' : ''))
        .filter((part) => part.length > 0)
        .join(separator)
      const merged: AxNode = { ...run[0], title: mergedTitle, value: null }
      for (const n of run) {
        if (n.actions?.length && !merged.actions?.length) merged.actions = [...n.actions]
        if (n.focused) merged.focused = true
        if (n.editable) merged.editable = true
        if (n.hasMenu) merged.hasMenu = true
      }
      out.push(merged)
    }
    run = []
  }
  for (const node of nodes) {
    if (isTextOnly(node) || isAbsorbableInteractiveShred(node)) {
      run.push(node)
      continue
    }
    flushRun()
    out.push(node)
  }
  flushRun()
  return out
}

function mergeTextOnlySiblings(roots: AxNode[]): AxNode[] {
  const order = collectPreorder(roots)
  const merged = new Map<AxNode, AxNode>()
  for (let i = order.length - 1; i >= 0; i--) {
    const node = order[i]
    if (isTextOnly(node) || isAbsorbableInteractiveShred(node)) {
      merged.set(node, node)
      continue
    }
    const children = node.children?.length
      ? mergeRunList(node.children.map((child) => merged.get(child) as AxNode))
      : undefined
    merged.set(node, withChildren(node, children))
  }
  return mergeRunList(roots.map((root) => merged.get(root) as AxNode))
}

function flattenRedundantHierarchy(roots: AxNode[]): AxNode[] {
  const order = collectPreorder(roots)
  const flattened = new Map<AxNode, AxNode>()
  for (let i = order.length - 1; i >= 0; i--) {
    const node = order[i]
    let current = node
    for (
      let guard = 0;
      guard < 16 && !hasNodeDescriptiveAttributes(current) && !isInteractiveLike(current) && (current.children?.length ?? 0) === 1;
      guard += 1
    ) {
      current = current.children?.[0] as AxNode
    }
    const children = current.children?.length
      ? current.children.map((child) => flattened.get(child) as AxNode)
      : undefined
    flattened.set(node, withChildren(current, children))
  }
  return roots.map((root) => flattened.get(root) as AxNode)
}

export interface DeliveryAttempt {
  path: string
  dispatch_status: string
  reason?: string
}

export interface DeliveryReceipt {
  path: string
  effect: string
  attempts: DeliveryAttempt[]
  escalated: boolean
  readback?: { verify: string; focus_unchanged?: boolean; idempotent?: boolean; axEchoDemoted?: boolean }
}

export function appendAttempt(delivery: DeliveryReceipt | null, attempt: DeliveryAttempt): DeliveryReceipt {
  if (!delivery) {
    return { path: attempt.path, effect: 'unverifiable', attempts: [attempt], escalated: false }
  }
  delivery.attempts.push(attempt)
  return delivery
}

export function finalizeDelivery(delivery: DeliveryReceipt | null): DeliveryReceipt | null {
  if (!delivery) return null
  const sentAttempts = delivery.attempts.filter(
    (a) => a.dispatch_status === 'sent' || a.dispatch_status === 'possibly_sent'
  )
  const last = sentAttempts[sentAttempts.length - 1]
  if (last) delivery.path = last.path
  let foregroundAttempt: DeliveryAttempt | undefined
  for (let i = delivery.attempts.length - 1; i >= 0; i--) {
    const a = delivery.attempts[i]
    if (a.path === 'foreground_send_input' && (a.dispatch_status === 'sent' || a.dispatch_status === 'possibly_sent')) {
      foregroundAttempt = a
      break
    }
  }
  if (!foregroundAttempt) {
    delivery.escalated = false
    return delivery
  }
  const predecessorIndex = delivery.attempts.indexOf(foregroundAttempt)
  const backgroundPredecessors = delivery.attempts.slice(0, predecessorIndex).filter((a) => a.path !== 'foreground_send_input')
  const predecessorsAllNotSent =
    backgroundPredecessors.length > 0 && backgroundPredecessors.every((a) => a.dispatch_status === 'not_sent')
  delivery.escalated = predecessorsAllNotSent && foregroundAttempt.dispatch_status === 'sent'
  return delivery
}

export function classifyInsertionReadback(
  before: string | null,
  after: string | null,
  requested: string
): { verify: string; effect: string } {
  if (before === null || after === null) return { verify: 'unreadable', effect: 'unverifiable' }
  if (before !== after && requested.length > 0 && after.includes(requested)) return { verify: 'changed_contains', effect: 'unverifiable' }
  return { verify: 'unchanged', effect: 'unverifiable' }
}

export function classifyReplacementReadback(
  before: string | null,
  after: string | null,
  requested: string
): { verify: string; effect: string; idempotent?: boolean } {
  if (after === null) return { verify: 'unreadable', effect: 'unverifiable' }
  if (after === requested) {
    return before === requested
      ? { verify: 'confirmed', effect: 'confirmed', idempotent: true }
      : { verify: 'confirmed', effect: 'confirmed' }
  }
  if (before !== null && after === before) return { verify: 'pending', effect: 'suspected_noop' }
  return { verify: 'pending', effect: 'unverifiable' }
}

export function applyAxEchoSurfaceTrust(
  verdict: { verify: string; effect: string; idempotent?: boolean },
  chromiumHost: boolean
): { verify: string; effect: string; idempotent?: boolean; axEchoDemoted?: boolean } {
  if (!chromiumHost || verdict.effect !== 'confirmed') return verdict
  return { ...verdict, effect: 'unverifiable', axEchoDemoted: true }
}

export const CONTROL_TYPE_TO_KIND: Readonly<Record<string, string>> = Object.freeze({
  Button: 'button',
  SplitButton: 'button',
  MenuItem: 'menuitem',
  Menu: 'menuitem',
  MenuBar: 'menuitem',
  Edit: 'textfield',
  Document: 'textarea',
  Password: 'securefield',
  ComboBox: 'combobox',
  CheckBox: 'checkbox',
  RadioButton: 'radio',
  Hyperlink: 'link',
  Slider: 'slider',
  Spinner: 'stepper',
  ProgressBar: 'slider',
  Text: 'text',
  StatusBar: 'text',
  Image: 'image',
  ListItem: 'row',
  DataItem: 'row',
  TreeItem: 'row',
  TabItem: 'tab',
  Custom: '',
  Pane: '',
  Window: '',
  Group: ''
})

export function uiaControlTypeToKind(controlType: string): string {
  return CONTROL_TYPE_TO_KIND[controlType] ?? ''
}
