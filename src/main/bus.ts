import type { BrowserWindow } from 'electron'
import type { EventChannel } from '@shared/ipc'
import type { AgentEvent } from '@shared/types'
import { log } from './logger'

let activitySink: ((event: AgentEvent) => void) | null = null
export function setActivitySink(fn: (event: AgentEvent) => void) {
  activitySink = fn
}

function notifySink(event: AgentEvent): void {
  if (!activitySink) return
  try {
    activitySink(event)
  } catch (e) {
    log.warn('تعذّر إيصال حدث الوكيل إلى الواجهة العائمة', String(e))
  }
}

let win: BrowserWindow | null = null
export const setWindow = (w: BrowserWindow | null) => {
  if (win !== w) clearPending()
  win = w
}
export const getWindow = () => win

const FLUSH_MS = 40

let seq = 0

const alive = (): boolean => !!win && !win.isDestroyed() && !win.webContents.isDestroyed()

function raw(channel: EventChannel, payload: unknown): void {
  if (alive()) win!.webContents.send(channel, payload)
}

function timer(): {
  schedule(fn: () => void): void
  cancel(): void
} {
  let t: ReturnType<typeof setTimeout> | null = null
  return {
    schedule(fn) {
      if (t) return
      t = setTimeout(fn, FLUSH_MS)
      t.unref?.()
    },
    cancel() {
      if (!t) return
      clearTimeout(t)
      t = null
    }
  }
}

type Delta = { t: 'text_delta' | 'thinking_delta'; sessionId: string; text: string; id?: string; __seq?: number }
const deltaQ: Delta[] = []
const deltaT = timer()

function flushDeltas(): void {
  deltaT.cancel()
  if (!deltaQ.length) return
  const items = deltaQ.splice(0, deltaQ.length)
  const merged: Delta[] = []
  for (const d of items) {
    const prev = merged[merged.length - 1]
    if (prev && prev.t === d.t && prev.sessionId === d.sessionId && prev.id === d.id) {
      prev.text += d.text
    } else {
      merged.push({ ...d })
    }
  }
  for (const d of merged) {
    if (d.t === 'text_delta') notifySink({ t: 'text_delta', sessionId: d.sessionId, text: d.text })
    raw('agent:event', { ...d, __seq: ++seq })
  }
}

function dropPending(sessionId: string, t: Delta['t']): void {
  for (let i = deltaQ.length - 1; i >= 0; i--) if (deltaQ[i].sessionId === sessionId && deltaQ[i].t === t) deltaQ.splice(i, 1)
}

let previewState: unknown
const previewT = timer()

function flushPreview(): void {
  previewT.cancel()
  if (previewState === undefined) return
  raw('preview:state', previewState)
  previewState = undefined
}

const termBuf = new Map<string, string[]>()
const termT = timer()

function flushTerm(): void {
  termT.cancel()
  if (!termBuf.size) return
  for (const [id, chunks] of termBuf) raw('term:data', { id, data: chunks.join('') })
  termBuf.clear()
}

let fsChangedAt: unknown
const fsChangedT = timer()

function flushFsChanged(): void {
  fsChangedT.cancel()
  if (fsChangedAt === undefined) return
  raw('fs:changed', fsChangedAt)
  fsChangedAt = undefined
}

export function send(channel: EventChannel, payload: unknown): void {
  if (!alive()) return
  switch (channel) {
    case 'agent:event': {
      const e = payload as AgentEvent
      if (e.t === 'text_delta' || e.t === 'thinking_delta') {
        deltaQ.push(e as Delta)
        deltaT.schedule(flushDeltas)
        return
      }
      if (e.t === 'text_reset') dropPending(e.sessionId, 'text_delta')
      if (e.t === 'thinking_reset') dropPending(e.sessionId, 'thinking_delta')
      flushDeltas()
      notifySink(e)
      raw(channel, { ...e, __seq: ++seq })
      return
    }
    case 'preview:state':
      previewState = payload
      previewT.schedule(flushPreview)
      return
    case 'term:data': {
      const m = payload as { id: string; data: string }
      const list = termBuf.get(m.id)
      if (list) list.push(m.data)
      else termBuf.set(m.id, [m.data])
      termT.schedule(flushTerm)
      return
    }
    case 'fs:changed':
      fsChangedAt = payload
      fsChangedT.schedule(flushFsChanged)
      return
    default:
      raw(channel, payload)
  }
}

function clearPending(): void {
  deltaT.cancel()
  deltaQ.length = 0
  previewT.cancel()
  previewState = undefined
  termT.cancel()
  termBuf.clear()
  fsChangedT.cancel()
  fsChangedAt = undefined
}

export function flushAll(): void {
  flushDeltas()
  flushPreview()
  flushTerm()
  flushFsChanged()
}
