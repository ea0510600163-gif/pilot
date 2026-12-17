import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

const tables = new Map()
globalThis.__madarDb = {
  get: (table, key) => tables.get(table)?.get(key),
  put: (table, key, value) => {
    if (!tables.has(table)) tables.set(table, new Map())
    tables.get(table).set(key, value)
  },
  all: (table) => [...(tables.get(table)?.values() ?? [])],
  del: (table, key) => tables.get(table)?.delete(key)
}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/src/main/store/providers.ts')) {
      const stubs = {
        electron: `export const safeStorage = { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(String(s)), decryptString: (b) => Buffer.from(b).toString() }`,
        './db': `export function db() { return globalThis.__madarDb }`,
        '../providers/llm': `export async function fetchModelList() { return [] }`,
        '../logger': `export const log = { warn() {}, info() {}, error() {} }; export function registerSecret() {}`,
        '../util/index': `export const uid = (prefix = '') => prefix + 'test'`
      }
      if (specifier in stubs) return { url: 'data:text/javascript,' + encodeURIComponent(stubs[specifier]), shortCircuit: true }
    }
    return nextResolve(specifier, context)
  }
})

const { setProviderAccess } = await import('../src/main/store/providerAccess.ts')
setProviderAccess({ lifetime_access: true })
const providers = await import('../src/main/store/providers.ts')
const { PRESETS } = await import('../src/shared/models.ts')

test('المستخدم الجديد يحصل على نموذج Pilot مضافا ومضبوطا افتراضيا عند أول تشغيل', () => {
  assert.equal(providers.ensureMadarProvider(), true)
  const list = providers.listProviders()
  assert.equal(list.length, 1)
  assert.equal(list[0].id, 'madar')
  assert.equal(list[0].name, 'Pilot')
  assert.match(list[0].baseUrl, /functions\/v1\/nt-chat$/)
  assert.equal(list[0].models[0].id, 'pilot-lite')
  assert.equal(list[0].models[0].vision, true)
  assert.deepEqual(providers.getSettings().defaultModel, { providerId: 'madar', modelId: 'pilot-lite' })
  const resolved = providers.resolveModel(providers.getSettings().defaultModel)
  assert.equal(resolved.provider.baseUrl, list[0].baseUrl)
  assert.equal(resolved.model.id, 'pilot-lite')
})

test('الزرع مرة واحدة فقط: لا تكرار عند إعادة التشغيل ولا عودة بعد حذف المستخدم', () => {
  assert.equal(providers.ensureMadarProvider(), false)
  assert.equal(providers.listProviders().length, 1)
  providers.removeProvider('madar')
  assert.equal(providers.listProviders().length, 0)
  assert.equal(providers.ensureMadarProvider(), false)
  assert.equal(providers.listProviders().length, 0)
})

test('نموذج Pilot في الإعدادات الجاهزة مطابق للزرع الافتراضي', () => {
  const preset = PRESETS.find((p) => p.name === 'Pilot')
  assert.equal(preset.models[0].id, 'pilot-lite')
  assert.equal(preset.models[0].vision, true)
  assert.deepEqual(preset.models.map((x) => [x.id, x.effort]), [['pilot-lite', 'medium'], ['pilot', 'high'], ['pilot-pro', 'xhigh']])
  assert.equal(preset.models[0].maxOutput, 32_000)
})

test("ترقية مثبّت قديم: تُستبدل نماذج Pilot بالمستويات الثلاثة والافتراضي يعود لنموذج صالح", () => {
  tables.clear()
  providers.saveProvider({ id: "madar", name: "Pilot", baseUrl: providers.getProvider("madar")?.baseUrl ?? PRESETS.find((p) => p.name === "Pilot").baseUrl, apiStyle: "openai", models: [{ id: "nt-studio-madar", tools: true, vision: true, contextWindow: 128000 }] })
  assert.equal(providers.getSettings().defaultModel.modelId, "nt-studio-madar")
  assert.equal(providers.ensureMadarProvider(), true)
  const madar = providers.getProvider("madar")
  assert.deepEqual(madar.models.map((x) => x.id), ["pilot-lite", "pilot", "pilot-pro"])
  assert.deepEqual(madar.models.map((x) => x.effort), ["medium", "high", "xhigh"])
  assert.equal(providers.getSettings().defaultModel.modelId, "pilot-lite")
})

test('Pilot remains available after expiry and custom providers return on renewal', () => {
  const paid = { plan_id: 'starter', subscription_status: 'active', current_period_end: null }
  setProviderAccess(paid)
  const input = { ...PRESETS.find(p => p.name === 'OpenAI'), id: 'external' }
  providers.saveProvider(input)
  const ref = { providerId: input.id, modelId: input.models[0].id }
  const target = providers.resolveModel(ref)
  assert.ok(target)
  for (const wallet of [null, { ...paid, plan_id: 'free' }, { ...paid, current_period_end: new Date(0).toISOString() }]) {
    setProviderAccess(wallet)
    assert.deepEqual(providers.listProviders().map(p => p.name), ['Pilot'])
    assert.equal(providers.listProviders()[0].models[0].maxOutput, 16_000)
    assert.equal(providers.resolveModel(ref), null)
    assert.throws(() => providers.saveProvider(input))
    assert.throws(() => target.checkAccess())
  }
  for (const plan_id of ['starter', 'plus', 'pro']) {
    setProviderAccess({ ...paid, plan_id })
    assert.ok(providers.resolveModel(ref))
  }
  setProviderAccess({ ...paid, subscription_status: 'cancelled', current_period_end: new Date(Date.now() + 60000).toISOString() })
  assert.ok(providers.resolveModel(ref))
})
