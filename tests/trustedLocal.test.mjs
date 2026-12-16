import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isLocalBaseUrl, isLocalHost, isLocalUrl } from '../src/shared/trusted.ts'

test('نقطة زائدة في نهاية المضيف لا تُخفي المحلية', () => {
  for (const h of ['localhost.', 'foo.localhost.', '192.168.1.1.', 'printer.local.', '127.0.0.1..'])
    assert.equal(isLocalHost(h), true, h)
  assert.equal(isLocalUrl('http://localhost./x'), true)
  assert.equal(isLocalUrl('http://app.localhost.:5173/'), true)
  assert.equal(isLocalUrl('http://192.168.1.20./'), true)
  for (const h of ['example.com.', '.', '..', 'evil-localhost.', 'localhost.evil.com.'])
    assert.equal(isLocalHost(h), false, h)
})

test('نطاق CGNAT ‏100.64/10 محلي وحدّاه الخارجيان عامّان', () => {
  for (const h of ['100.64.0.1', '100.64.1.2', '100.127.255.255'])
    assert.equal(isLocalHost(h), true, h)
  for (const h of ['100.63.0.1', '100.128.0.0', '100.63.255.255'])
    assert.equal(isLocalHost(h), false, h)
  assert.equal(isLocalBaseUrl('http://100.64.1.2:11434'), true)
  assert.equal(isLocalUrl('http://100.100.0.9/v1'), true)
})

test('نطاق القياس 198.18/15 ومتعدد البث 224/4 محليّان ضمن المضيف الحرفي', () => {
  for (const h of ['198.18.0.1', '198.19.255.254', '224.0.0.1', '239.1.2.3', '255.255.255.255'])
    assert.equal(isLocalHost(h), true, h)
  for (const h of ['198.17.0.1', '198.20.0.1', '223.255.255.255'])
    assert.equal(isLocalHost(h), false, h)
})

test('عناوين IPv4 المُربعة المُهمَلة غير صالحة لا محلية', () => {
  for (const h of ['999.1.1.1', '256.0.0.1', '1.2.3', '1.2.3.4.5', '100.64.0.999'])
    assert.equal(isLocalHost(h), false, h)
})

test('خرائط IPv6 تتبع نفس النطاقات عبر الصيغتين العشرية والست عشرية', () => {
  assert.equal(isLocalHost('::ffff:100.64.0.1'), true)
  assert.equal(isLocalHost('::ffff:6440:1'), true)
  assert.equal(isLocalHost('::ffff:7f00:1'), true)
  assert.equal(isLocalHost('::ffff:808:808'), false)
  assert.equal(isLocalHost('::ffff:100.63.0.1'), false)
})

test('المنطقة والأقواس لا تغيّر نتيجة ::1 والروابط المحلية', () => {
  assert.equal(isLocalHost('[::1]'), true)
  assert.equal(isLocalHost('fe80::1%eth0'), true)
  assert.equal(isLocalHost('fd00::1'), true)
  assert.equal(isLocalBaseUrl('http://[::1]:8080'), true)
  assert.equal(isLocalBaseUrl('ftp://localhost:21'), false)
  assert.equal(isLocalBaseUrl('https://example.com'), false)
})
