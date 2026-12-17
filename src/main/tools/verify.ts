import { closeSync, createReadStream, existsSync, openSync, readSync, statSync, readdirSync } from 'fs'
import { nativeImage } from 'electron'
import { createHash } from 'crypto'
import { basename, dirname, extname } from 'path'
import { resolvePath } from '../util/index'
import { IMAGE_EXT, imageDimensions, profileBitmap } from './imageMeta'
import { Tool, fail, ok, schema } from './types'

export const verifyTools: Tool[] = [
  {
    name: 'verify_file',
    parallel: true,
    description:
      'Prove the real state of a file on disk: returns the absolute path, exact size in bytes, last-modified time, and image dimensions (W×H) for images. ' +
      'Returns an explicit failure with the parent folder contents when the path does not exist.',
    schema: schema(
      {
        path: { type: 'string', description: 'Absolute path, or a path relative to the current project/workspace' },
        expect_width: { type: 'number', description: 'Optional required image width in pixels (e.g. 1024)' },
        expect_height: { type: 'number', description: 'Optional required image height in pixels (e.g. 1024)' },
        expect_size: { type: 'number', description: 'Optional required exact file size in bytes' },
        expect_sha256: { type: 'string', description: 'Optional expected SHA-256 hex digest of the file bytes; mismatch is an explicit failure with the actual digest' }
      },
      ['path']
    ),
    async run(i, ctx) {
      const raw = String(i.path ?? '').trim()
      if (!raw) return fail('حدّد path: مسار الملف المراد التحقق منه.')
      const abs = resolvePath(ctx.cwd(), raw)
      if (!existsSync(abs)) {
        let siblings = ''
        try {
          const parent = dirname(abs)
          siblings = readdirSync(parent)
            .slice(0, 12)
            .join(', ')
        } catch {}
        return fail(
          `الملف غير موجود: ${abs}\n` +
            (siblings ? `ملفات المجلد الأب: ${siblings}\n` : '') +
            'تحقق من المسار الصحيح أو أنشئ الملف ثم أعد verify_file.'
        )
      }
      const st = statSync(abs)
      if (!st.isFile()) return fail(`ليس ملفاً (إنه ${st.isDirectory() ? 'مجلد' : 'عنصر آخر'}): ${abs}`)
      const ext = extname(abs).toLowerCase()
      const lines = [
        `الملف موجود: ${abs}`,
        `الاسم: ${basename(abs)}`,
        `الحجم: ${st.size} بايت (${(st.size / 1024).toFixed(1)} ك.ب)`,
        `آخر تعديل: ${new Date(st.mtimeMs).toLocaleString('ar')}`
      ]
      const ew = i.expect_width != null ? Number(i.expect_width) : null
      const eh = i.expect_height != null ? Number(i.expect_height) : null
      if (i.expect_size != null) {
        const wantSize = Number(i.expect_size)
        if (st.size !== wantSize) return fail(lines.join('\n') + `\n❌ الحجم لا يطابق المطلوب (${wantSize} بايت، الموجود ${st.size}).`)
        lines.push('✅ الحجم مطابق للمطلوب.')
      }
      if (i.expect_sha256) {
        const hash = createHash('sha256')
        await new Promise<void>((resolve, reject) => {
          const rs = createReadStream(abs)
          rs.on('data', (c) => hash.update(c as Buffer))
          rs.on('end', resolve)
          rs.on('error', reject)
        })
        const actual = hash.digest('hex')
        lines.push(`SHA-256: ${actual}`)
        try {
          const st2 = statSync(abs)
          if (st2.size !== st.size || st2.mtimeMs !== st.mtimeMs) lines.push('⚠ تغيّر الملف أثناء حساب البصمة — قد تكون البصمة لنسخة مختلطة؛ أعد verify_file للحصول على بصمة موثوقة.')
        } catch {}
        const want = String(i.expect_sha256).trim().toLowerCase()
        if (actual !== want) return fail(lines.join('\n') + `\n❌ البصمة لا تطابق المطلوب (${want}).`)
        lines.push('✅ البصمة مطابقة للمطلوب.')
      }
      if (!IMAGE_EXT.has(ext)) {
        if (ew != null || eh != null) return fail(lines.join('\n') + `\n❌ طُلبت أبعاد صورة (${ew ?? '—'}×${eh ?? '—'}) لكن الملف ليس صورة مدعومة (${ext || 'بلا امتداد'}): ${abs}`)
      } else {
        try {
          const fd = openSync(abs, 'r')
          let head: Buffer
          try {
            head = Buffer.alloc(1048576)
            head = head.subarray(0, readSync(fd, head, 0, head.length, 0))
          } finally {
            closeSync(fd)
          }
          const dim = imageDimensions(head)
          if (dim) {
            lines.push(`الأبعاد: ${dim.w}×${dim.h} (${dim.type})`)
            if ((ew != null && dim.w !== ew) || (eh != null && dim.h !== eh)) {
              return fail(
                lines.join('\n') +
                  `\n❌ الأبعاد لا تطابق المطلوب (المطلوب ${ew ?? '—'}×${eh ?? '—'}، الموجود ${dim.w}×${dim.h}).`
              )
            }
            if (ew != null || eh != null) lines.push('✅ الأبعاد مطابقة للمطلوب.')
            const img = nativeImage.createFromPath(abs)
            if (!img.isEmpty()) {
              const size = img.getSize()
              const prof = profileBitmap(img.toBitmap(), size.width, size.height)
              if (prof) {
                lines.push(
                  `المحتوى: ${prof.mainColors} لوناً رئيسياً (مكمّماً)، أكثر لون ${prof.dominantHex} يغطي ${(prof.dominantShare * 100).toFixed(0)}% و${(prof.nonDominantShare * 100).toFixed(0)}% من المساحة بلون مختلف عنه.`
                )
                if (prof.mainColors <= 1) lines.push('⚠ الصورة تبدو فارغة: لون واحد يغطي كل المساحة تقريباً.')
              }
            }
          } else if (ew != null || eh != null) {
            return fail(lines.join('\n') + `\n❌ تعذّر التحقق من الأبعاد المطلوبة (${ew ?? '—'}×${eh ?? '—'}): لم تُقرأ أبعاد الصورة من الترويسة (ملف تالف أو صيغة غير مدعومة).`)
          } else {
            lines.push('تعذّرت قراءة أبعاد الصورة من الترويسة (قد تكون مقطوعة أو بصيغة فرعية غير مدعومة).')
          }
        } catch (e) {
          if (ew != null || eh != null) return fail(lines.join('\n') + `\n❌ تعذّر التحقق من الأبعاد المطلوبة (${ew ?? '—'}×${eh ?? '—'}): ${(e as Error).message}`)
          lines.push(`تعذّرت قراءة ترويسة الصورة: ${(e as Error).message}`)
        }
      }
      return ok(lines.join('\n'))
    }
  }
]
