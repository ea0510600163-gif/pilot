const KEY_PREFIX = /\b(?:sb_(?:publishable|secret)|sk|gh[pousr]|xox[abprs]|AIza|glpat)[-_][A-Za-z0-9_-]{10,}/g

const KEY_VALUE =
  /(\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|token|secret|client[_-]?secret|private[_-]?key|access[_-]?key|refresh[_-]?token|password|passwd|pwd)\s*[:=]\s*['"]?)([^\s'"`,;)]{8,})/gi

const BEARER = /(\b(?:Bearer|Basic)\s+)([A-Za-z0-9._~+/=-]{8,})/g

const JWT = /\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g

const AWS_KEY = /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g

const PRIVATE_KEY = /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g

const URL_CRED = /(\b[a-z][a-z0-9+.-]*:\/\/[^:\s/@]+:)([^@\s/]+)(@)/gi

export const maskSecret = (value: string): string =>
  value.length <= 12 ? '••••••••' : `${value.slice(0, 2)}…${value.slice(-4)}`

export const maskSecrets = (text: string): string =>
  text
    .replace(PRIVATE_KEY, '••••••••')
    .replace(KEY_PREFIX, maskSecret)
    .replace(KEY_VALUE, (_match, head: string, value: string) => head + maskSecret(value))
    .replace(BEARER, (_match, head: string, value: string) => head + maskSecret(value))
    .replace(JWT, maskSecret)
    .replace(AWS_KEY, maskSecret)
    .replace(URL_CRED, (_match, head: string, value: string, at: string) => `${head}${maskSecret(value)}${at}`)
