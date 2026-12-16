export interface BrowserSpec {
  id: string
  name: string
  exe: string
  privateArg: string
}

export const BROWSERS: readonly BrowserSpec[] = [
  { id: 'chrome', name: 'Google Chrome', exe: 'chrome.exe', privateArg: '--incognito' },
  { id: 'edge', name: 'Microsoft Edge', exe: 'msedge.exe', privateArg: '--inprivate' },
  { id: 'firefox', name: 'Mozilla Firefox', exe: 'firefox.exe', privateArg: '-private-window' },
  { id: 'brave', name: 'Brave', exe: 'brave.exe', privateArg: '--incognito' },
  { id: 'opera', name: 'Opera', exe: 'opera.exe', privateArg: '--private' },
  { id: 'vivaldi', name: 'Vivaldi', exe: 'vivaldi.exe', privateArg: '--incognito' }
]

export const isBrowserId = (v: unknown): v is string => typeof v === 'string' && BROWSERS.some((b) => b.id === v)
