import type { Lang, PickedFile, PickedFolder } from '@shared/types'
import { formatSkillBlock } from '@/lib/skillBlock'

export interface ComposerImage {
  mediaType: string
  data: string
  url: string
}

export interface ComposerSkillRef {
  label: string
  id: string
  content: string
}

export async function readImageFile(file: File): Promise<ComposerImage | null> {
  const data = await new Promise<string>((resolve) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
    reader.onerror = () => resolve('')
    reader.readAsDataURL(file)
  })
  if (!data) return null
  return { mediaType: file.type, data, url: `data:${file.type};base64,${data}` }
}

export function buildComposerMessage(input: {
  text: string
  skill: ComposerSkillRef | null
  folder: PickedFolder | null
  files: PickedFile[]
  lang: Lang
}): string {
  const { text, skill, folder, files, lang } = input
  const parts: string[] = []
  if (skill) {
    parts.push(formatSkillBlock(skill.label, skill.id, skill.content, lang))
  }
  if (folder) {
    parts.push(
      lang === 'ar'
        ? `[المجلد المرفق: ${folder.path}]\nمحتويات المجلد: ${folder.entries.join(', ') || '(فارغ)'}`
        : `[Attached folder: ${folder.path}]\nFolder contents: ${folder.entries.join(', ') || '(empty)'}`
    )
  }
  for (const file of files) {
    parts.push(
      file.preview
        ? lang === 'ar'
          ? `[الملف المرفق: ${file.path} (${file.size}B)]\n\`\`\`\n${file.preview}\n\`\`\``
          : `[Attached file: ${file.path} (${file.size}B)]\n\`\`\`\n${file.preview}\n\`\`\``
        : lang === 'ar'
          ? `[الملف المرفق: ${file.path} (${file.size}B)]`
          : `[Attached file: ${file.path} (${file.size}B)]`
    )
  }
  if (text.trim()) {
    parts.push(text.trim())
  } else if (skill) {
    parts.push(
      skill.id === 'skill-creator'
        ? 'Help me design and create a new professional skill (English only) and save it with skill_save.'
        : lang === 'ar'
          ? `نفّذ المطلوب وفق مهارة «${skill.label}».`
          : `Carry out the task following the skill “${skill.label}”.`
    )
  } else if (folder || files.length) {
    parts.push(lang === 'ar' ? 'افحص المرفقات وابدأ العمل عليها.' : 'Inspect the attachments and start working on them.')
  }
  return parts.join('\n\n')
}
