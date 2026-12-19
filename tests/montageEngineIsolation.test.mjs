import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {parseTimelineText} from '../src/shared/montage.ts'

test('editor rejects executable scenes, generated figures and synthetic music',()=>{
  for (const scene of [{kind:'draw'},{kind:'character'},{kind:'model3d'},{kind:'text',code:'return 1'}]) {
    assert.equal(parseTimelineText(JSON.stringify({scenes:[scene]})).ok,false)
  }
  assert.equal(parseTimelineText(JSON.stringify({scenes:[],audio:{generated:{}}})).ok,false)
  for (const file of ['shared/montage.ts','renderer/lib/montageEngine.ts']) {
    const source = readFileSync(new URL('../src/'+file,import.meta.url),'utf8')
    assert.doesNotMatch(source,/new Function|eval\(|new Worker/)
  }
})
