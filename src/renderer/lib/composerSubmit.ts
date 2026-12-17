import type { IntegrationId, Lang, PickedFile, PickedFolder, SkillInfo } from '@shared/types'
import { formatComposerRefs } from '@shared/composerRefs'

export interface ComposerImage {
  mediaType: string
  data: string
  url: string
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
  skills: SkillInfo[]
  connectors: IntegrationId[]
  folder: PickedFolder | null
  files: PickedFile[]
  lang: Lang
}): string {
  const { text, skills, connectors, folder, files, lang } = input
  const parts: string[] = []
  const refs = formatComposerRefs(skills.map((s) => s.id), connectors)
  if (refs) parts.push(refs)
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
  } else if (skills.length) {
    parts.push(
      skills.some((s) => s.id === 'skill-creator')
        ? 'Help me design and create a new professional skill (English only) and save it with skill_save.'
        : lang === 'ar'
          ? `نفّذ المطلوب وفق ${skills.length > 1 ? 'المهارات المحددة' : 'المهارة المحددة'}.`
          : `Carry out the task following the selected skill${skills.length > 1 ? 's' : ''}.`
    )
  } else if (folder || files.length) {
    parts.push(lang === 'ar' ? 'افحص المرفقات وابدأ العمل عليها.' : 'Inspect the attachments and start working on them.')
  }
  return parts.join('\n\n')
}
