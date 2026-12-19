import assert from 'node:assert/strict'
import { readdir, readFile, stat } from 'node:fs/promises'
import test from 'node:test'
import { TOUR_GUIDES, WELCOME_TOUR } from '../../src/renderer/lib/welcomeTour.ts'

const renderer = new URL('../../src/renderer/', import.meta.url)

test('each tour step has unique bilingual copy and both local recordings', async () => {
  const ids = new Set()
  for (const guide of Object.values(TOUR_GUIDES)) {
    assert.ok(guide.steps.length > 0)
    for (const step of guide.steps) {
      assert.ok(!ids.has(step.id), `Duplicate step: ${step.id}`)
      ids.add(step.id)
      for (const [locale, lang] of ['ar', 'en'].entries()) {
        assert.ok(step.title[locale].trim(), `Missing ${lang} title: ${step.id}`)
        assert.ok(step.narration[locale].trim(), `Missing ${lang} narration: ${step.id}`)
        const clip = new URL(`assets/tour/${lang}/${step.id}.mp3`, renderer)
        assert.ok((await stat(clip)).size > 1000, `Empty recording: ${clip.pathname}`)
      }
    }
  }
})

test('page tours reference renderer targets and leave automatic clicks to the introductory tour', async () => {
  const directory = new URL('components/', renderer)
  const files = await readdir(directory, { recursive: true })
  const app = await readFile(new URL('App.tsx', renderer), 'utf8')
  const components = await Promise.all(files.filter(file => file.endsWith('.tsx')).map(file => readFile(new URL(file.replaceAll('\\', '/'), directory), 'utf8')))
  const rendererSource = [app, ...components].join('\n')

  for (const guide of Object.values(TOUR_GUIDES)) {
    if (guide.steps === WELCOME_TOUR) continue
    for (const step of guide.steps) {
      assert.equal(step.press, undefined)
      const staticTarget = rendererSource.includes(`data-tour="${step.target}"`) || rendererSource.includes(`"${step.target}" : undefined`)
      const settingsPanel = guide.route?.settings && step.target === `settings-${guide.route.settings}`
      assert.ok(staticTarget || settingsPanel, `Missing renderer target: ${step.target}`)
    }
  }
})
