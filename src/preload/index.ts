import { contextBridge, ipcRenderer } from 'electron'
import { EVENT_CHANNELS, type EventChannel, type NtApi } from '../shared/ipc'
import { isLocalUrl } from '../shared/trusted'

const inv = (ch: string, ...a: unknown[]) => ipcRenderer.invoke(ch, ...a)

const api: NtApi = {
  account: {
    state: () => inv('account:state'),
    wallet: () => inv('account:wallet'),
    activity: () => inv('account:activity'),
    activateLicense: (licenseKey) => inv('account:activateLicense', licenseKey),
    signIn: () => inv('account:signIn'),
    openCheckout: (plan: string | null) => inv('account:openCheckout', plan),
    signOut: () => inv('account:signOut'),
    deleteAccount: () => inv('account:delete')
  },
  providers: {
    list: () => inv('providers:list'),
    save: (i) => inv('providers:save', i),
    remove: (id) => inv('providers:remove', id),
    test: (id, m) => inv('providers:test', id, m),
    fetchModels: (i) => inv('providers:fetchModels', i)
  },
  settings: {
    get: () => inv('settings:get'),
    set: (p) => inv('settings:set', p),
    defaults: () => inv('settings:defaults')
  },
  skills: {
    list: () => inv('skills:list'),
    save: (i) => inv('skills:save', i),
    remove: (id) => inv('skills:remove', id),
    import: () => inv('skills:import')
  },
  projects: {
    list: () => inv('projects:list'),
    open: (id, currentSessionId) => inv('projects:open', id, currentSessionId),
    import: () => inv('projects:import'),
    undo: (id) => inv('projects:undo', id),
    reveal: (id) => inv('projects:reveal', id),
    delete: (id) => inv('projects:delete', id),
    deleteAll: () => inv('projects:deleteAll'),
    removed: () => inv('projects:removed'),
    restore: (id) => inv('projects:restore', id),
    purge: (id) => inv('projects:purge', id),
    setPinned: (id, pinned) => inv('projects:setPinned', id, pinned)
  },
  sessions: {
    create: (mode) => inv('sessions:create', mode),
    createForProject: (id) => inv('sessions:createForProject', id),
    load: (id) => inv('sessions:load', id),
    list: () => inv('sessions:list'),
    deleteAll: () => inv('sessions:deleteAll'),
    setIntegrations: (id, ids) => inv('sessions:integrations', id, ids),
    rename: (id, title) => inv('sessions:rename', id, title),
    setPinned: (id, pinned) => inv('sessions:setPinned', id, pinned),
    setArchived: (id, archived) => inv('sessions:setArchived', id, archived),
    setPermissionMode: (id, mode) => inv('sessions:setPermissionMode', id, mode),
    deletePermanent: (id) => inv('sessions:deletePermanent', id),
    fork: (id) => inv('sessions:fork', id),
    rewind: (id, msgIndex, restoreFiles) => inv('sessions:rewind', id, msgIndex, restoreFiles),
    search: (query) => inv('sessions:search', query)
  },
  agent: {
    send: (id, t, m, imgs) => inv('agent:send', id, t, m, imgs),
    regenerate: (id, m) => inv('agent:regenerate', id, m),
    stop: (id) => inv('agent:stop', id),
    resume: (id, m) => inv('agent:resume', id, m),
    answer: (a, v) => inv('agent:answer', a, v),
    emergencyStop: () => inv('agent:emergencyStop')
  },
  permission: {
    answer: (requestId, answer) => inv('permission:answer', requestId, answer)
  },
  integrations: {
    list: () => inv('integrations:list'),
    connect: (id) => inv('integrations:connect', id),
    submitToken: (id, token) => inv('integrations:token', id, token),
    submitClient: (id, clientId, clientSecret) => inv('integrations:client', id, clientId, clientSecret),
    cancel: (id) => inv('integrations:cancel', id),
    disconnect: (id) => inv('integrations:disconnect', id),
    refresh: (id) => inv('integrations:refresh', id),
    listCustom: () => inv('integrations:customList'),
    addCustom: (input) => inv('integrations:customAdd', input),
    removeCustom: (slug) => inv('integrations:customRemove', slug),
    scanMcpImports: () => inv('integrations:importScan'),
    importMcpServers: (selections, target) => inv('integrations:importRun', selections, target)
  },
  preview: {
    setBounds: (b) => inv('preview:setBounds', b),
    setSuppressed: (v) => inv('preview:setSuppressed', v),
    setDevice: (d) => inv('preview:setDevice', d),
    reload: () => inv('preview:reload'),
    external: () => inv('preview:external'),
    close: () => inv('preview:close'),
    state: () => inv('preview:state')
  },
  computer: {
    voiceStarted: (playbackId, playing) => inv('computer:voiceStarted', playbackId, playing),
    state: () => inv('computer:state'),
    control: (action, sessionId) => inv('computer:control', action, sessionId)
  },
  hud: {
    payload: () => inv('hud:payload'),
    control: (action) => inv('hud:control', action),
    setExpanded: (expanded) => inv('hud:setExpanded', expanded),
    setPanelHeight: (height) => inv('hud:setPanelHeight', height),
    quit: () => inv('hud:quit'),
    setInteractive: (interactive) => inv('hud:setInteractive', interactive),
    hide: () => inv('hud:hide'),
    dragStart: (x, y) => inv('hud:dragStart', x, y),
    dragMove: (x, y) => inv('hud:dragMove', x, y),
    dragEnd: () => inv('hud:dragEnd')
  },
  window: {
    minimize: () => inv('window:minimize'),
    toggleMaximize: () => inv('window:toggleMaximize'),
    close: () => inv('window:close'),
    isMaximized: () => inv('window:isMaximized'),
    setTourActive: (active) => inv('window:setTourActive', active)
  },
  app: {
    updateState: () => inv('app:updateState'),
    applyUpdate: () => inv('app:applyUpdate'),
    info: () => inv('app:info'),
    browsers: () => inv('app:browsers'),
    openDataFolder: (which) => inv('app:openDataFolder', which)
  },
  fs: {
    tree: (id) => inv('fs:tree', id),
    read: (id, p) => inv('fs:read', id, p),
    pickFiles: () => inv('fs:pickFiles'),
    pickFolder: () => inv('fs:pickFolder')
  },
  term: {
    procs: () => inv('term:procs'),
    replay: (id, since) => inv('term:replay', id, since),
    input: (id, d) => inv('term:input', id, d),
    stop: (id) => inv('term:stop', id)
  },
  clipboard: {
    writeText: (text) => inv('clipboard:writeText', text)
  },
  dictation: {
    available: () => inv('dictation:available'),
    transcribe: (audioBase64, mimeType, lang) => inv('dictation:transcribe', audioBase64, mimeType, lang)
  },
  voice: {
    quote: input=>inv('voice:quote',input),
    generate:(id,input,quote)=>inv('voice:generate',id,input,quote),
    library:id=>inv('voice:library',id)
  },
  montage: {
    importMedia: id => inv('montage:import',id),
    render: (id, out, codec) => inv('montage:render', id, out, codec),
    chooseOut: (id) => inv('montage:chooseOut', id),
    openOut: (id) => inv('montage:openOut', id),
    writeTimeline: (id, content) => inv('montage:writeTimeline', id, content),
    readClips: (jobId, frame) => inv('montage:readClips', jobId, frame),
    writeFrames: (jobId, frames, encoding) => inv('montage:writeFrames', jobId, frames, encoding),
    finishExport: (jobId) => inv('montage:finishExport', jobId),
    failExport: (jobId, message) => inv('montage:failExport', jobId, message),
    frameResult: (requestId, result) => inv('montage:frameResult', requestId, result),
    assetUrl: (id, rel, proxy) => inv('montage:assetUrl', id, rel, proxy)
  },
  game: {
    readScene: (sid) => inv('game:readScene', sid),
    writeScene: (sid, content) => inv('game:writeScene', sid, content)
  },
  site: {
    writeTokens: (sid, content) => inv('site:writeTokens', sid, content)
  },
  image: {
    readCollection: (sid) => inv('image:readCollection', sid),
    writeCollection: (sid, content) => inv('image:writeCollection', sid, content),
    quote: () => inv('image:quote'),
    generate: (sid, input) => inv('image:generate', sid, input)
  },
  appConfig: {
    writeConfig: (sid, content) => inv('app:writeConfig', sid, content)
  },
  on(channel: EventChannel, cb) {
    if (!(EVENT_CHANNELS as readonly string[]).includes(channel)) throw new Error('قناة غير مسموحة')
    const fn = (_e: unknown, payload: unknown) => cb(payload as never)
    ipcRenderer.on(channel, fn)
    return () => ipcRenderer.removeListener(channel, fn)
  }
}

const pageUrl = (globalThis as { location?: { href?: string } }).location?.href ?? ''
const isAppPage = (href: string): boolean => {
  try {
    const u = new URL(href)
    if (u.protocol !== 'file:') return isLocalUrl(href)
    const p = u.pathname.replace(/\\/g, '/').toLowerCase()
    return p.endsWith('/renderer/index.html') || p.endsWith('/renderer/hud.html')
  } catch {
    return false
  }
}
if (isAppPage(pageUrl)) contextBridge.exposeInMainWorld('nt', api)
