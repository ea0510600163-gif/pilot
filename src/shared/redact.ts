const PRIVATE_KEY = /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g

const PREFIXED_KEY = /\b(?:sk|sb_publishable|sb_secret|gh[pousr]|github_pat|xox[abprs]|glpat|AIza)[-_][A-Za-z0-9_-]{16,}/g

const AWS_KEY = /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g

const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g

const AUTH_SCHEME = /(\b(?:Bearer|Basic)\s+)([A-Za-z0-9._~+/=-]{20,})/g

const URL_CREDENTIAL = /(\b[a-z][a-z0-9+.-]*:\/\/[^:\s/@'"]+:)([^@\s/'"]{4,})(@)/gi

const ASSIGNED_SECRET =
  /(\b[A-Za-z0-9_]*(?:api[_-]?key|access[_-]?key|secret|token|password|passwd|pwd)[A-Za-z0-9_]*["']?\s*[:=]\s*["']?)([A-Za-z0-9_\-./+=]{16,})/gi

const looksRandom = (value: string): boolean => /[0-9]/.test(value) && /[A-Za-z]/.test(value) && !/^[a-z]+(?:[._-][a-z]+)*$/i.test(value)

export function redactSecrets(text: string, mask: (value: string) => string): string {
  return text
    .replace(PRIVATE_KEY, () => mask('private-key'))
    .replace(PREFIXED_KEY, mask)
    .replace(AWS_KEY, mask)
    .replace(JWT, mask)
    .replace(AUTH_SCHEME, (_m, head: string, value: string) => head + mask(value))
    .replace(URL_CREDENTIAL, (_m, head: string, value: string, at: string) => head + mask(value) + at)
    .replace(ASSIGNED_SECRET, (match, head: string, value: string) => (looksRandom(value) ? head + mask(value) : match))
}
