import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BROWSERS, isBrowserId } from '../../src/shared/browsers.ts'
import { DEFAULT_SETTINGS, normalizeSettings } from '../../src/main/config.ts'

test('كتالوج المتصفحات: معرّفات فريدة ووسيط نافذة خاصة لكل متصفح', () => {
  assert.equal(new Set(BROWSERS.map((b) => b.id)).size, BROWSERS.length)
  for (const b of BROWSERS) {
    assert.match(b.exe, /\.exe$/)
    assert.ok(b.privateArg.startsWith('-'))
    assert.ok(isBrowserId(b.id))
  }
  assert.equal(isBrowserId('unknown'), false)
  assert.equal(isBrowserId(''), false)
})

test('إعداد المتصفح: الافتراضي فارغ، والمعرّف المجهول يُسقَط، والقيمة الصالحة تبقى', () => {
  const d = normalizeSettings(DEFAULT_SETTINGS())
  assert.equal(d.externalBrowser, '')
  assert.equal(d.externalBrowserPrivate, false)
  const bad = normalizeSettings({ ...DEFAULT_SETTINGS(), externalBrowser: 'netscape', externalBrowserPrivate: 'yes' })
  assert.equal(bad.externalBrowser, '')
  assert.equal(bad.externalBrowserPrivate, false)
  const ok = normalizeSettings({ ...DEFAULT_SETTINGS(), externalBrowser: 'firefox', externalBrowserPrivate: true })
  assert.equal(ok.externalBrowser, 'firefox')
  assert.equal(ok.externalBrowserPrivate, true)
})
