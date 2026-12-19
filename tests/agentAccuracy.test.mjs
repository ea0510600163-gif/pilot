import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { imageDimensions } from '../src/main/tools/imageMeta.ts'
import { AGENT_CORE } from '../src/main/agent/agentPrompt.ts'
import { DEFAULT_SKILL_FILES, ensureSkillsDir, listSkills, saveSkill, deleteSkill } from '../src/main/agent/skills.ts'

test('أبعاد PNG تُقرأ من الترويسة', () => {
  const png = Buffer.alloc(32)
  png[0] = 0x89
  png[1] = 0x50
  png[2] = 0x4e
  png[3] = 0x47
  png.writeUInt32BE(1024, 16)
  png.writeUInt32BE(768, 20)
  const d = imageDimensions(png)
  assert.equal(d.w, 1024)
  assert.equal(d.h, 768)
  assert.equal(d.type, 'PNG')
})

test('ترويسة صورة ناقصة لا تُسقط التطبيق', () => {
  assert.equal(imageDimensions(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), null)
})

test('أبعاد JPEG تُقرأ من marker SOF', () => {
  const jpg = Buffer.alloc(64)
  jpg[0] = 0xff
  jpg[1] = 0xd8
  jpg[2] = 0xff
  jpg[3] = 0xc0
  jpg.writeUInt16BE(16, 4)
  jpg.writeUInt16BE(600, 7)
  jpg.writeUInt16BE(800, 9)
  const d = imageDimensions(jpg)
  assert.equal(d.w, 800)
  assert.equal(d.h, 600)
  assert.equal(d.type, 'JPEG')
})

test('الموجّه يعرّف الأدوات الميدانية بدل أن يأمر', () => {
  assert.match(AGENT_CORE, /verify_file/)
  assert.match(AGENT_CORE, /target:/)
  assert.match(AGENT_CORE, /inspect_ui/)
  assert.match(AGENT_CORE, /uniform downscale/)
  assert.match(AGENT_CORE, /crosshair/)
})

test('نظام المهارات: مهارة Skill Creator واحدة بالإنجليزية ويدعم الإنشاء والحذف', () => {
  assert.ok(DEFAULT_SKILL_FILES['skill-creator'])
  assert.ok(DEFAULT_SKILL_FILES['dynamic-workflows'])
  assert.ok(DEFAULT_SKILL_FILES['best-execution'])
  assert.ok(DEFAULT_SKILL_FILES['game-3d-pro'])
  assert.ok(DEFAULT_SKILL_FILES['interactive-website'])
  assert.ok(DEFAULT_SKILL_FILES['app-builder'])
  assert.ok(DEFAULT_SKILL_FILES['video-montage-pro'])
  assert.ok(DEFAULT_SKILL_FILES['innovation-engine'])
  assert.ok(DEFAULT_SKILL_FILES['computer-control'])
  assert.ok(DEFAULT_SKILL_FILES['image-studio-pro'])
  assert.ok(DEFAULT_SKILL_FILES['paint-drawing'])
  assert.ok(DEFAULT_SKILL_FILES['pilot-voice'])
  assert.equal(Object.keys(DEFAULT_SKILL_FILES).length, 12)
  const dir = mkdtempSync(join(tmpdir(), 'nt-skills-'))
  try {
    ensureSkillsDir(dir)
    const list = listSkills(dir)
    assert.ok(list.length >= 1)
    assert.equal(list[0].id, 'skill-creator')
    assert.match(list[0].label, /Skill Creator/)
    const innovation = list.find((s) => s.id === 'innovation-engine')
    assert.ok(innovation, 'مهارة الابتكار تُزرع افتراضياً')
    assert.equal(innovation.labelAr, 'التفكير والابتكار')
    assert.match(innovation.description, /improve, develop, upgrade/)
    assert.match(innovation.description, /حسّن، طوّر، شوف شي أفضل\)\.$/, 'كلمات التفعيل تبقى كاملة داخل حد الفهرس')

    writeFileSync(join(dir, 'video-montage-pro.md'), 'تعديل المستخدم الخاص', 'utf8')
    ensureSkillsDir(dir)
    assert.ok(readFileSync(join(dir, 'video-montage-pro.md'), 'utf8').includes('تعديل المستخدم الخاص'), 'تعديل المستخدم على مهارة افتراضية يجب ألا يُمحى عند إعادة البذر')
    rmSync(join(dir, '.skills-seed.json'))
    const preExisting = 'ملف المستخدم الموجود قبل أي مانيفيست'
    writeFileSync(join(dir, 'video-montage-pro.md'), preExisting, 'utf8')
    ensureSkillsDir(dir)
    assert.equal(readFileSync(join(dir, 'video-montage-pro.md'), 'utf8'), preExisting, 'ملف موجود بلا مانيفيست موثوق ملك للمستخدم ولا يُستبدل أبداً عند إعادة البذر')
    assert.equal(JSON.parse(readFileSync(join(dir, '.skills-seed.json'), 'utf8')).v, 2, 'الترحيل يكتب مانيفيست v2 موثوقاً بلا علامات للملفات المحفوظة')

    const upgradedDefault = 'محتوى افتراضي جديد — ترقية التطبيق'
    ensureSkillsDir(dir, { ...DEFAULT_SKILL_FILES, 'best-execution': upgradedDefault })
    assert.equal(readFileSync(join(dir, 'best-execution.md'), 'utf8'), upgradedDefault, 'الافتراضي غير الممسوس يترقّى مرة واحدة حين يتطابق مع علامة المانيفيست الموثوق')
    assert.equal(readFileSync(join(dir, 'video-montage-pro.md'), 'utf8'), preExisting, 'الملف المحفوظ بلا علامة يبقى سليماً حتى بعد ترقية غيره')

    const created = saveSkill(dir, {
      id: 'custom-pro',
      label: 'مهارة مخصصة',
      description: 'وصف المهارة المخصصة',
      content: 'محتوى المهارة التفصيلي'
    })
    assert.equal(created.id, 'custom-pro')
    assert.equal(listSkills(dir).some((s) => s.id === 'custom-pro'), true)
    assert.equal(deleteSkill(dir, 'custom-pro'), true)
    assert.equal(listSkills(dir).some((s) => s.id === 'custom-pro'), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
