import { ROBOT_ACTION_POSE } from '@shared/robotPoseMap'
import { robotContact } from '@shared/robotContact'

export const HUD_LINGER_MS = 2400

export function hudShouldShow(controlling: boolean, lingerUntil: number, now: number): boolean {
  return controlling || now < lingerUntil
}

export interface HudPoint { x: number; y: number }
type Rect = HudPoint & { width: number; height: number }

export const PET_WIDTH = 136
export const PET_HEIGHT = 148
export const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

export function hudLayout(work: Rect, point: HudPoint, panel: number, reach = false) {
  const ww = Math.max(0, work.width)
  const wh = Math.max(0, work.height)
  const p = Math.max(0, panel)
  const body = Math.min(PET_HEIGHT, wh)
  const width = Math.min(ww, p ? 264 : PET_WIDTH)
  const height = Math.min(wh, body + p)
  const half = Math.min(ww, PET_WIDTH) / 2
  const reachHalf = Math.min(half, 26)
  const cx = clamp(point.x, work.x + (reach ? reachHalf : half), work.x + ww - (reach ? reachHalf : half))
  const cy = clamp(point.y, work.y + body / 2, work.y + wh - body / 2)
  const panelBelow = cy - work.y < height - body / 2 && cy < work.y + wh / 2
  const x = Math.round(clamp(cx - width / 2, work.x, work.x + ww - width))
  const y = Math.round(clamp(cy - body / 2 - (panelBelow ? 0 : height - body), work.y, work.y + wh - height))
  return { bounds: { x, y, width, height }, centerX: Math.round(cx - x), panelBelow }
}

export function hudTipOffset(pose: string, flipped: boolean): HudPoint {
  const tip = robotContact(pose)
  if (!tip) return { x: 24, y: 22 }
  return { x: flipped ? -tip.x : tip.x, y: tip.y }
}

export function hudTrackingPose(kind: string, explicitPose: string): string {
  if (explicitPose) return explicitPose
  const pose = ROBOT_ACTION_POSE[kind]
  return pose === 'pointer' || pose === 'pen' ? pose : ''
}

const SYSTEM_CURSOR_KINDS: ReadonlySet<string> = new Set([
  'left_click', 'click', 'double_click', 'triple_click', 'right_click', 'middle_click', 'repeat_click', 'click_sequence',
  'left_click_drag', 'drag', 'left_mouse_down', 'left_mouse_up', 'scroll'
])

export const GLIDE_MIN_MS = 70

export function virtualGlideMs(fromX: number, fromY: number, toX: number, toY: number): number {
  const dist = Math.hypot(toX - fromX, toY - fromY)
  if (!(dist > 0)) return GLIDE_MIN_MS
  return Math.round(Math.min(200, Math.max(GLIDE_MIN_MS, 60 + dist * 0.12)))
}

export function actionUsesSystemCursor(kind: string, hasTarget: boolean): boolean {
  if (SYSTEM_CURSOR_KINDS.has(kind)) return true
  return kind === 'type' && hasTarget
}

export function resolveContact(tip: HudPoint, from: HudPoint, pose: string, work?: Rect): { center: HudPoint; flipped: boolean; offset: HudPoint } {
  const normal = hudTipOffset(pose, false)
  const flippedOffset = hudTipOffset(pose, true)
  const normalCenter = { x: tip.x - normal.x, y: tip.y - normal.y }
  const flippedCenter = { x: tip.x - flippedOffset.x, y: tip.y - flippedOffset.y }
  let flipped = (tip.x - from.x) * normal.x < 0
  if (work && work.width > 0) {
    const half = Math.min(work.width, PET_WIDTH) / 2
    const lo = work.x + half
    const hi = work.x + work.width - half
    const outside = (c: HudPoint) => Math.max(lo - c.x, c.x - hi, 0)
    const chosen = flipped ? flippedCenter : normalCenter
    const other = flipped ? normalCenter : flippedCenter
    if (outside(chosen) > outside(other)) flipped = !flipped
  }
  const offset = flipped ? flippedOffset : normal
  const center = flipped ? flippedCenter : normalCenter
  return { center, flipped, offset }
}

export function entryPoint(work: Rect, home: HudPoint, progress: number): HudPoint {
  const t = Number.isFinite(progress) ? clamp(progress, 0, 1) : 1
  const center = { x: work.x + work.width / 2, y: work.y + work.height * 0.44 }
  const landing = t > 0.6
  const u = landing ? (t - 0.6) / 0.4 : t / 0.6
  const ease = u * u * (3 - 2 * u)
  const start = landing ? center : { x: work.x + work.width + PET_WIDTH, y: work.y + work.height * 0.7 }
  const end = landing ? home : center
  return {
    x: start.x + (end.x - start.x) * ease,
    y: start.y + (end.y - start.y) * ease - Math.sin(u * Math.PI) * Math.min(work.height * 0.13, 110)
  }
}
