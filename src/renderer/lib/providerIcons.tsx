import { Plug } from 'lucide-react'
import pilot from '@/assets/logo.png'

const images = import.meta.glob<string>('../assets/provider-imgs/*.{svg,png}', { eager: true, query: '?url', import: 'default' })
const aliases: Record<string, string> = {
  'DeepSeek (Anthropic)': 'deepseek',
  'Google Gemini': 'gemini',
  'OpenCode Go': 'opencode',
  'CodeCraft API': 'codecraft',
  'محلي (Ollama)': 'ollama',
  'Ollama Cloud': 'ollama'
}

export function ProviderIcon({ name }: { name?: string }) {
  const brand = name?.split(' ·')[0] ?? ''
  const slug = aliases[brand] ?? brand.toLowerCase()
  const image = slug === 'pilot' ? pilot : images[`../assets/provider-imgs/${slug}.${slug === 'codecraft' ? 'png' : 'svg'}`]
  return image
    ? <img aria-hidden draggable={false} src={image} className="provider-logo" data-pilot={slug === 'pilot'} alt="" />
    : <span aria-hidden className="int-icon"><Plug size={17} /></span>
}
