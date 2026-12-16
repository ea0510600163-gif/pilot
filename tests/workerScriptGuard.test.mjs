import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../src/main/desktop/workerScript.ts', import.meta.url), 'utf8')

test('سكربت العامل لا يستخدم نمط LegacyIAccessible المُدار غير الموجود في Framework', () => {
  assert.doesNotMatch(src, /LegacyIAccessiblePattern/)
  assert.doesNotMatch(src, /(?<!acc)DoDefaultAction/)
  assert.match(src, /void accDoDefaultAction\(object varChild\);/)
  assert.doesNotMatch(src, /range\.Collapse\(/)
  assert.doesNotMatch(src, /range\.Move\(/)
  assert.doesNotMatch(src, /found\.Collapse\(|found\.Move\(/)
})

test('طيّ ExpandCollapse المشروع يبقى، وسلّم legacy ينفّذ COM فعلياً بسقوط مغلق pattern_absent', () => {
  assert.match(src, /ExpandCollapsePattern ep = el\.GetCurrentPattern\(ExpandCollapsePattern\.Pattern\)/)
  assert.match(src, /ep\.Collapse\(\);/)
  assert.match(src, /rung == "legacy"/)
  assert.match(src, /\[ComImport\]\s*\[Guid\("618736E0-3C3D-11CF-810C-00AA00389B71"\)\]\s*\[InterfaceType\(ComInterfaceType\.InterfaceIsIDispatch\)\]\s*private interface NtIAccessible/)
  assert.match(src, /\[DllImport\("oleacc\.dll", PreserveSig = true\)\]\s*private static extern int AccessibleObjectFromWindow\(IntPtr hWnd, uint dwObjectID, ref Guid riid, \[MarshalAs\(UnmanagedType\.IUnknown\)\] out object ppvObject\);/)
  assert.match(src, /private static bool TryLegacyDefaultAction\(long hwnd, int cx, int cy, AutomationElement el\)/)
  assert.match(src, /if \(string\.IsNullOrEmpty\(wantName\)\) return false;/)
  assert.match(src, /AccessibleObjectFromWindow\(new IntPtr\(hwnd\), 0xFFFFFFFC, ref iid, out pvObject\) != 0 \|\| pvObject == null\) return false;/)
  assert.match(src, /object child = acc\.accHitTest\(cx, cy\);/)
  assert.match(src, /if \(child == null\) return false;/)
  assert.match(src, /acc\.get_accName\(child\)/)
  assert.match(src, /string\.Equals\(gotName\.Trim\(\), wantName, StringComparison\.OrdinalIgnoreCase\)/)
  assert.match(src, /acc\.accDoDefaultAction\(child\);/)
  assert.match(src, /rung == "legacy"\) \{\s*if \(!TryLegacyDefaultAction\(hwnd, cx, cy, el\)\) return "\{\\\\"result\\\\":\\\\"pattern_absent\\\\",\\\\"element\\\\":" \+ elJson \+ "\}";/)
})

test('تحديد النص بالنهايات يحسب طول الوثيقة ولا يتجاوزها من طرف النهاية', () => {
  assert.match(src, /int docLen = tp\.DocumentRange\.GetText\(-1\)\.Length;/)
  assert.match(src, /range\.MoveEndpointByUnit\(System\.Windows\.Automation\.Text\.TextPatternRangeEndpoint\.Start, System\.Windows\.Automation\.Text\.TextUnit\.Character, start\);/)
  assert.match(src, /range\.MoveEndpointByUnit\(System\.Windows\.Automation\.Text\.TextPatternRangeEndpoint\.End, System\.Windows\.Automation\.Text\.TextUnit\.Character, start \+ Math\.Max\(0, length\) - docLen\);/)
})
