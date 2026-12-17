import { redactSecrets } from '@shared/redact'

export const maskSecret = (value: string): string =>
  value.length <= 12 ? '••••••••' : `${value.slice(0, 2)}…${value.slice(-4)}`

export const maskSecrets = (text: string): string => redactSecrets(text, maskSecret)
