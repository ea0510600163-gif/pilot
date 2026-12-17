import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

const stub = (code) => ({ url: 'data:text/javascript,' + encodeURIComponent(code), format: 'module', shortCircuit: true })

const DB_STUB = `
const store = new Map()
export function db() {
  return {
    get(coll, id) { return store.get(coll + ':' + id) },
    put(coll, id, val) { store.set(coll + ':' + id, val) },
    del(coll, id) { store.delete(coll + ':' + id) },
    all(coll) { return [...store.entries()].filter(([k]) => k.startsWith(coll + ':')).map(([, v]) => v) }
  }
}
`
const PROVIDERS_STUB = `
export function getSettings() { return { cronEnabled: true } }
`
const LOGGER_STUB = `
export const log = { info() {}, warn() {}, error() {} }
export function redact(s) { return s }
`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '../store/db') return stub(DB_STUB)
    if (specifier === '../store/providers') return stub(PROVIDERS_STUB)
    if (specifier === '../logger') return stub(LOGGER_STUB)
    return nextResolve(specifier, context)
  }
})

const { nextCronRun, createCronJob, listCronJobs, deleteCronJob, cronTools } = await import('../../src/main/tools/cron.ts')

test('الجدول كل دقائق يحسب الموعد التالي من الآن', () => {
  const from = new Date('2026-12-18T10:00:00').getTime()
  assert.equal(nextCronRun({ kind: 'every', minutes: 15 }, from), from + 15 * 60_000)
  assert.equal(nextCronRun({ kind: 'every', minutes: 0 }, from), null)
})

test('الجدول اليومي يختار اليوم إن لم يمضِ الوقت وغداً إن مضى', () => {
  const morning = new Date('2026-12-18T08:00:00').getTime()
  const evening = new Date('2026-12-18T20:00:00').getTime()
  assert.equal(new Date(nextCronRun({ kind: 'daily', time: '09:30' }, morning)).getDate(), 18)
  assert.equal(new Date(nextCronRun({ kind: 'daily', time: '09:30' }, evening)).getDate(), 19)
  assert.equal(nextCronRun({ kind: 'daily', time: '25:00' }, morning), null)
})

test('الجدول لمرة واحدة يرفض الماضي', () => {
  const from = new Date('2026-12-18T10:00:00').getTime()
  assert.equal(nextCronRun({ kind: 'once', at: '2026-12-18T09:00:00' }, from), null)
  assert.equal(nextCronRun({ kind: 'once', at: '2026-12-19T09:00:00' }, from), Date.parse('2026-12-19T09:00:00'))
})

test('إنشاء وحذف مهمة عبر الأدوات فعلياً', async () => {
  assert.equal(listCronJobs().length, 0)
  const create = cronTools.find((t) => t.name === 'cron_create')
  const list = cronTools.find((t) => t.name === 'cron_list')
  const del = cronTools.find((t) => t.name === 'cron_delete')
  const bad = await create.run({ name: 'x', prompt: 'y', schedule_kind: 'every' })
  assert.equal(bad.isError, true)
  const good = await create.run({ name: 'تقرير صباحي', prompt: 'لخّص البريد', schedule_kind: 'daily', time: '09:00' })
  assert.equal(good.isError, undefined)
  assert.equal(listCronJobs().length, 1)
  const listed = await list.run({})
  assert.match(listed.content, /تقرير صباحي/)
  const id = listCronJobs()[0].id
  const gone = await del.run({ id })
  assert.equal(gone.isError, undefined)
  assert.equal(listCronJobs().length, 0)
})
