type Writer = (text: string) => Promise<{ ok: boolean; message: string }>
type Status = 'idle' | 'changed' | 'saving' | 'saved' | 'failed' | 'invalid'

export function workshopDraft<T>(initial: T, encode: (value: T) => string | null, write: Writer, report: (message: string) => void) {
  let value = initial
  let saved = encode(initial)
  let text = saved
  let revision = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let writing: Promise<boolean> | undefined
  let group: unknown
  let lastEdit = 0
  const past: T[] = []
  const future: T[] = []
  const listeners = new Set<() => void>()
  const snapshot = (status: Status) => ({ value, status, canUndo: !!past.length, canRedo: !!future.length })
  let state = snapshot('idle')

  function publish(status: Status) {
    state = snapshot(status)
    listeners.forEach(fn => fn())
  }

  async function flush(force = false): Promise<boolean> {
    clearTimeout(timer)
    if (writing) return writing
    if (text === null) return false
    if (!force && text === saved) return true
    const drain = async () => {
      do {
        const target: string | null = text
        if (target === null) return false
        publish('saving')
        try {
          const result = await write(target)
          if (!result.ok) throw new Error(result.message)
          saved = target
        } catch (error) {
          report(error instanceof Error ? error.message : String(error))
          if (text === target) {
            publish('failed')
            return false
          }
        }
      } while (text !== saved)
      publish('saved')
      return true
    }
    writing = Promise.resolve().then(drain).finally(() => { writing = undefined })
    return writing
  }

  function change(next: T, key?: unknown) {
    revision++
    value = next
    text = encode(value)
    group = key
    lastEdit = Date.now()
    clearTimeout(timer)
    if (text === null) publish('invalid')
    else if (writing) publish('saving')
    else if (text === saved) publish('idle')
    else {
      publish('changed')
      timer = setTimeout(() => void flush(), 500)
    }
  }

  function remember() {
    past.push(value)
    if (past.length > 60) past.shift()
  }

  function travel(from: T[], to: T[]) {
    if (!from.length) return
    to.push(value)
    change(from.pop()!)
  }

  return {
    subscribe(fn: () => void) {
      listeners.add(fn)
      return () => { listeners.delete(fn) }
    },
    snapshot: () => state,
    revision: () => revision,
    load(next: T, start: number, keepHistory = false) {
      if (revision !== start || writing || text !== saved) return false
      const encoded = encode(next)
      if (encoded === saved && JSON.stringify(next) === JSON.stringify(value)) return true
      if (encoded === saved && encoded !== null && state.status !== 'idle') return true
      if (keepHistory && value !== null && next !== null && encoded !== saved) remember()
      else past.length = 0
      future.length = 0
      group = undefined
      value = next
      text = saved = encoded
      publish(encoded === null ? 'invalid' : 'idle')
      return true
    },
    edit(update: T | ((prev: T) => T), key?: unknown) {
      const next = typeof update === 'function' ? (update as (prev: T) => T)(value) : update
      if (next === value) return
      if (value !== null && (!key || group !== key || Date.now() - lastEdit > 700 || future.length)) {
        remember()
      }
      future.length = 0
      change(next, key)
    },
    undo: () => travel(past, future),
    redo: () => travel(future, past),
    flush
  }
}
