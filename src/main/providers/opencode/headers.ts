import { OPENCODE_USER_AGENT } from '../../../shared/catalogs'
import { opencodeSessionKey } from './sessionKey'

export function opencodeHeaders(opencode: boolean | undefined, sessionKey?: string): Record<string, string> {
  if (!opencode) return {}
  const key = (sessionKey ?? '').trim().replace(/[^A-Za-z0-9_-]/g, '')
  return {
    'user-agent': OPENCODE_USER_AGENT,
    'x-opencode-session': key || opencodeSessionKey('')
  }
}
