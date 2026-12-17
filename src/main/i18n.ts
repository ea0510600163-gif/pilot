import { getSettings } from './store/providers'

export const tr = (ar: string, en: string): string => (getSettings().language === 'en' ? en : ar)
