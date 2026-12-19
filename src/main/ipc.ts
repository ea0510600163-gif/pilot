import { tr } from './i18n'
import { accountState, accountActivity, accountWallet, activateAccountLicense, deleteAccount, openAccountCheckout, signOutAccount, startAccountSignIn } from './account'
import { deleteAccountChats } from './accountSync'
import { app, clipboard, dialog, ipcMain, shell } from 'electron'
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'fs'
import { open as openFile, readFile as readFileAsync, readdir, stat as statAsync } from 'fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'path'
import type { AppInfo, Bounds, ComputerControlAction, DeviceKind, FileNode, ImageAttachment, IntegrationId, LoadedSession, ModelRef, PermissionMode, PickedFile, PickedFolder, ProviderInput, SessionMode, SkillInfo } from '@shared/types'
import { isIntegrationId } from '@shared/integrations'
import { parseCollectionText } from '@shared/imageGen'
import { validateImages } from '@shared/images'
import { answerAsk, runAgent } from './agent/loop'
import { DEFAULT_SETTINGS } from './config'
import { toChatItems } from './agent/chatItems'
import { lastUserRequest } from './agent/context'
import { AGENT_CORE } from './agent/agentPrompt'
import { CORE } from './agent/prompt'
import { Session, allLive, archiveSessionsForProject, beginRewind, createSession, deleteAllSessions, deleteSessionPermanent, deleteSessionsForProject, endRewind, forkSession, getSession, latestSessionForProject, latestSessionIdForProject, listSessions, renameSession, rewindSession, searchSessions, setSessionArchived, setSessionPinned, sweepSessions } from './agent/session'
import { deleteSkill, importSkillFile, listSkills, saveSkill } from './agent/skills'
import { addCustomMcp, cancelIntegration, connectIntegration, disconnectIntegration, importMcpServers, listCustomMcps, listIntegrations, refreshIntegration, removeCustomMcp, scanMcpImports, submitIntegrationClient, submitIntegrationToken } from './integrations/hub'
import { callLlm, fetchModelList } from './providers/llm'
import { normalizeBase, resolveHeaderTemplates } from '@shared/endpoint'
import { preview } from './preview/index'
import { desktopController } from './desktop/controller'
import { floatingHud } from './desktop/floatingHud'
import { db } from './store/db'
import { canManageProviders } from './store/providerAccess'
import { requireProviderAccess, getKey, getProvider, getSettings, listProviders, removeProvider, resolveModel, saveProvider, setSettings } from './store/providers'
import { processes } from './tools/processes'
import { transcribeAudio, transcriptionProvider } from './transcribe'
import { writeAppConfigFile } from './tools/app'
import { readSceneFile, writeSceneFile } from './tools/game'
import { generateImage, quoteImage, readCollectionFile } from './tools/image'
import { writeSiteTokensFile } from './tools/site'
import { quoteVoice, generateVoice, voiceLibrary } from './tools/voice'
import { validateVoice, type VoiceInput } from '../../supabase/functions/_shared/voices'
import { importMedia, mediaExtensions, assetUrlFor, failExportJob, finishExportJob, montageOutAbs, montagePreviewUrl, readExportClips, requestTimelineRender, resolveTimelineFrame, writeExportFrames, writeTimelineFile } from './tools/montage'
import { answerApproval } from './tools/permission'
import { skillsDir } from './tools/skills'
import { errMsg, underDir } from './util/index'
import { installedBrowserIds } from './util/openExternal'
import { log } from './logger'
import { createProject, SKIP_DIRS, deleteProject, getProject, importProject, listProjects, listRemovedProjects, purgeProject, restoreProject, restoreToCheckpoint, setProjectPinned, undoLast } from './workspace/projects'
import { getWindow, send } from './bus'

const IPC_TEXT_CAP = 2_000_000
const PERMISSION_MODES: readonly PermissionMode[] = ['plan', 'ask', 'edit', 'guarded', 'full']

const IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif'
}

function loaded(s: Session): LoadedSession {
  return { session: s.info(), project: s.project, items: toChatItems(s.messages), plan: s.plan, needsResume: s.resumable && !s.running }
}

function sessionFor(id: string): Session {
  const s = getSession(id)
  if (s) return s
  throw new Error('الجلسة غير موجودة')
}

async function deleteCloudChats(ids: string[]): Promise<void> {
  try {
    await deleteAccountChats(ids)
  } catch (e) {
    log.warn('تعذّر حذف المحادثات السحابية', errMsg(e))
  }
}

async function tree(dir: string, root: string, depth: number, counter: { n: number }): Promise<FileNode[]> {
  let ents: import('fs').Dirent[]
  try { ents = await readdir(dir, { withFileTypes: true }) } catch { return [] }
  ents.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
  const slots: Array<FileNode | Promise<FileNode>> = []
  for (const e of ents) {
    if (++counter.n > 1500) break
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name) && e.name !== '.agent') continue
      const childDir = join(dir, e.name)
      const node: FileNode = { name: e.name, path: relative(root, childDir).replace(/\\/g, '/'), dir: true, children: [] }
      slots.push(depth > 0 ? tree(childDir, root, depth - 1, counter).then((children) => ({ ...node, children })) : Promise.resolve(node))
    } else slots.push({ name: e.name, path: relative(root, join(dir, e.name)).replace(/\\/g, '/'), dir: false })
  }
  return Promise.all(slots)
}

export function registerIpc(updates: Pick<import('@shared/ipc').NtApi['app'], 'updateState' | 'applyUpdate'>) {
  const own = () => getWindow()
  const fromStudio = (e: Electron.IpcMainInvokeEvent): boolean => {
    const w = own()
    return !!w && !w.isDestroyed() && e.sender === w.webContents
  }
  const fromHud = (e: Electron.IpcMainInvokeEvent): boolean => {
    try {
      return floatingHud.owns(e.sender)
    } catch {
      return false
    }
  }
  const h = (channel: string, fn: (...a: any[]) => unknown) => {
    if (ipcMain.listenerCount(channel)) throw new Error(`القناة مسجَّلة مسبقاً: ${channel}`)
    ipcMain.handle(channel, (e, ...args) => {
      if (!fromStudio(e)) throw new Error('مصدر غير موثوق')
      return fn(e, ...args)
    })
  }
  const hHud = (channel: string, fn: (...a: any[]) => unknown) => {
    if (ipcMain.listenerCount(channel)) throw new Error(`القناة مسجَّلة مسبقاً: ${channel}`)
    ipcMain.handle(channel, (e, ...args) => {
      if (!fromHud(e)) throw new Error('مصدر غير موثوق')
      return fn(e, ...args)
    })
  }

  h('account:state', () => accountState())
  h('account:wallet', () => accountWallet())
  h('account:activity', () => accountActivity())
  h('account:activateLicense', (_e, licenseKey: string) => activateAccountLicense(licenseKey))
  h('account:signIn', () => startAccountSignIn(getSettings().language))
  h('account:openCheckout', (_e, plan: string | null) => openAccountCheckout(plan === 'starter' || plan === 'plus' || plan === 'pro' ? plan : null, getSettings().language))
  h('account:signOut', () => signOutAccount())
  h('account:delete', () => deleteAccount())

  h('providers:list', () => ({ providers: listProviders(), canManageProviders: canManageProviders() }))
  h('providers:save', (_e, input: ProviderInput) => {
    const p = saveProvider(input)
    send('providers:changed', null)
    return p
  })
  h('providers:remove', (_e, id: string) => {
    removeProvider(id)
    send('providers:changed', null)
  })
  h('providers:fetchModels', async (_e, input: Pick<ProviderInput, 'baseUrl' | 'apiKey' | 'apiStyle' | 'id'>) => {
    requireProviderAccess()
    const stored = input.id ? getProvider(input.id) : undefined
    const reuseStored = !!stored && normalizeBase(String(input.baseUrl ?? '')) === normalizeBase(stored.baseUrl)
    const key = input.apiKey?.trim() || (reuseStored && input.id ? getKey(input.id) : '')
    return fetchModelList(input.baseUrl, key, input.apiStyle, resolveHeaderTemplates(reuseStored ? stored.headers : undefined, key), reuseStored ? stored.barePath : undefined)
  })
  h('providers:test', async (_e, id: string, modelId?: string) => {
    const p = getProvider(id)
    if (!p) return { ok: false, message: 'المزود غير موجود' }
    const target = resolveModel({ providerId: id, modelId: modelId ?? p.models[0]?.id ?? '' })
    if (!target || !target.model.id) return { ok: false, message: 'لا يوجد نموذج لاختباره' }
    const ctl = new AbortController()
    const t = setTimeout(() => ctl.abort(), 25000)
    try {
      const r = await callLlm({ system: 'Reply with the single word: ok', messages: [{ role: 'user', content: [{ type: 'text', text: 'ping' }] }], tools: [], target, signal: ctl.signal, maxTokens: 16 }, { onText: () => {}, onThinking: () => {} })
      return { ok: true, message: `الاتصال سليم (${r.content.length ? 'رد النموذج' : 'بلا نص'})` }
    } catch (e) {
      return { ok: false, message: errMsg(e).slice(0, 300) }
    } finally {
      clearTimeout(t)
    }
  })

  h('settings:get', () => getSettings())
  h('settings:set', (_e, patch) => {
    const next = setSettings(patch)
    const isPatchObject = patch !== null && typeof patch === 'object'
    if (isPatchObject && 'language' in patch) floatingHud.setLanguage(next.language)
    if (isPatchObject && 'robotVoice' in patch) floatingHud.setVoice(next.robotVoice !== false)
    if (isPatchObject && 'permissionMode' in patch) {
      for (const s of allLive()) {
        if (s.permissionModeOverride) {
          s.setPermissionOverride(null, null)
          send('agent:event', { t: 'permission_mode', sessionId: s.id, mode: null })
        }
      }
    }
    return next
  })
  h('settings:defaults', () => ({ studioPrompt: CORE, agentPrompt: AGENT_CORE, workspaceRoot: DEFAULT_SETTINGS().workspaceRoot }))

  h('skills:list', () => listSkills(skillsDir()))
  h('skills:save', (_e, input: { id: string; label: string; labelAr?: string; description: string; descriptionAr?: string; content: string }) => {
    const saved = saveSkill(skillsDir(), input)
    send('skills:changed', null)
    return saved
  })
  h('skills:remove', (_e, id: string) => {
    deleteSkill(skillsDir(), id)
    send('skills:changed', null)
  })
  h('skills:import', async (): Promise<{ imported: SkillInfo[]; failed: string[] }> => {
    const w = own()
    if (!w) return { imported: [], failed: [] }
    const res = await dialog.showOpenDialog(w, {
      title: 'اختر ملفات مهارات (Markdown)',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Skill markdown', extensions: ['md', 'markdown', 'txt'] }]
    })
    if (res.canceled || !res.filePaths.length) return { imported: [], failed: [] }
    const dir = skillsDir()
    const imported: SkillInfo[] = []
    const failed: string[] = []
    for (const p of res.filePaths.slice(0, 20)) {
      try {
        imported.push(importSkillFile(dir, p))
      } catch (e) {
        failed.push(basename(p))
        log.warn(`تعذّر استيراد ملف المهارة ${p}`, errMsg(e))
      }
    }
    if (imported.length) send('skills:changed', null)
    return { imported, failed }
  })

  h('projects:list', () => listProjects().map((p) => ({ ...p, sessionId: latestSessionIdForProject(p.id) })))
  const attachProject = (s: Session, projectId: string): Session => {
    const p = getProject(projectId)
    if (p) {
      s.project = p
      s.projectId = p.id
      s.title = p.name
      s.save()
    }
    return s
  }
  const openProjectSession = (projectId: string, currentId?: string | null): LoadedSession => {
    const cur = currentId ? getSession(currentId) : undefined
    if (cur && !cur.running && cur.messages.length === 0) return loaded(attachProject(cur, projectId))
    const s = latestSessionForProject(projectId)
    if (s) return loaded(s)
    return loaded(attachProject(createSession(), projectId))
  }
  h('projects:open', (_e, projectId: string, currentId?: string | null): LoadedSession => {
    const value = openProjectSession(projectId, currentId)
    floatingHud.selectSession(value.session.id)
    return value
  })
  h('projects:import', async (): Promise<LoadedSession | null> => {
    const w = own()
    if (!w) return null
    const res = await dialog.showOpenDialog(w, { title: 'اختر مجلد المشروع', properties: ['openDirectory'] })
    if (res.canceled || !res.filePaths[0]) return null
    return openProjectSession(importProject(res.filePaths[0]).id)
  })
  h('projects:undo', async (_e, projectId: string) => {
    const p = getProject(projectId)
    if (!p) return 'مشروع غير موجود'
    if ([...allLive()].some((s) => s.projectId === projectId && s.running)) throw new Error('أوقف التنفيذ الجاري في المشروع قبل التراجع عنه.')
    return (await undoLast(p.dir)).text
  })
  h('projects:reveal', (_e, projectId: string) => {
    const p = getProject(projectId)
    if (p && existsSync(p.dir)) void shell.openPath(p.dir).catch(() => {})
  })
  const purgeRemovedProject = async (projectId: string): Promise<{ purged: boolean; sessions: number }> => {
    const p = getProject(projectId)
    if (!p) return { purged: false, sessions: 0 }
    if ([...allLive()].some((s) => s.projectId === projectId && s.running)) throw new Error('أوقف التنفيذ الجاري في المشروع قبل حذفه نهائياً.')
    const droppedIds = listSessions().filter((s) => s.projectId === projectId).map((s) => s.id)
    processes.killUnder(p.dir)
    const { purged } = purgeProject(projectId)
    if (!purged) return { purged: false, sessions: 0 }
    await deleteCloudChats(droppedIds)
    const sessions = deleteSessionsForProject(projectId)
    for (const id of droppedIds) floatingHud.dropSession(id)
    return { purged: true, sessions }
  }
  h('projects:delete', async (_e, projectId: string): Promise<{ removed: boolean; sessions: number }> => {
    const p = getProject(projectId)
    if (!p || p.deleted === true) return { removed: false, sessions: 0 }
    if ([...allLive()].some((s) => s.projectId === projectId && s.running)) throw new Error('أوقف التنفيذ الجاري في المشروع قبل إزالته.')
    const sessions = archiveSessionsForProject(projectId)
    deleteProject(projectId)
    return { removed: true, sessions }
  })
  h('projects:deleteAll', async (): Promise<{ removed: number; sessions: number; failed: string[] }> => {
    let removed = 0
    let sessions = 0
    const failed: string[] = []
    for (const s of allLive()) {
      if (!s.running) continue
      s.pending.length = 0
      processes.killByOwner(s.id)
      s.abortAll()
    }
    for (const p of listProjects()) {
      try {
        sessions += archiveSessionsForProject(p.id)
        deleteProject(p.id)
        removed++
      } catch (e) {
        failed.push(`${p.name}: ${e instanceof Error ? e.message : String(e)}`)
      }
    }
    return { removed, sessions, failed }
  })
  h('projects:removed', () => listRemovedProjects())
  h('projects:restore', (_e, projectId: string) => restoreProject(projectId))
  h('projects:purge', (_e, projectId: string) => purgeRemovedProject(projectId))
  h('projects:setPinned', (_e, projectId: string, pinned: boolean) => setProjectPinned(projectId, pinned === true))

  h('sessions:create', (_e, mode?: SessionMode) => {
    const value = loaded(createSession(mode ?? 'studio'))
    floatingHud.selectSession(value.session.id)
    return value
  })
  h('sessions:createForProject', (_e, projectId: string): LoadedSession => {
    const value = loaded(attachProject(createSession(), projectId))
    floatingHud.selectSession(value.session.id)
    return value
  })
  h('sessions:load', (_e, id: string) => {
    const value = loaded(sessionFor(id))
    floatingHud.selectSession(value.session.id)
    return value
  })
  h('sessions:list', () => {
    sweepSessions(getSettings().autoArchiveDays ?? 0)
    return listSessions()
  })
  h('sessions:rename', (_e, id: string, title: string) => renameSession(id, String(title ?? '')))
  h('sessions:setPinned', (_e, id: string, pinned: boolean) => setSessionPinned(id, pinned === true))
  h('sessions:setArchived', (_e, id: string, archived: boolean) => setSessionArchived(id, archived === true))
  h('sessions:setPermissionMode', (_e, id: string, mode: unknown) => {
    const s = sessionFor(id)
    const valid = mode === null || (typeof mode === 'string' && (PERMISSION_MODES as readonly string[]).includes(mode))
    if (!valid) throw new Error('وضع صلاحية غير صالح')
    s.permissionModeOverride = mode as PermissionMode | null
    s.save(true)
    send('agent:event', { t: 'permission_mode', sessionId: s.id, mode: s.permissionModeOverride })
    return s.info()
  })
  h('sessions:deletePermanent', async (_e, id: string) => {
    renderedOutBySession.delete(id)
    chosenOutBySession.delete(id)
    const sid = typeof id === 'string' ? id : ''
    const cur = sid ? getSession(sid) : undefined
    if (cur) {
      if (cur.running) throw new Error('أوقف المهمة قبل حذفها')
      if (!cur.archived) throw new Error('الحذف الدائم للمحادثات المؤرشفة فقط — أرشفها أولاً')
      await deleteCloudChats([sid])
    }
    return deleteSessionPermanent(id)
  })
  h('sessions:fork', (_e, id: string) => {
    const value = loaded(forkSession(id))
    floatingHud.selectSession(value.session.id)
    return value
  })
  h('sessions:rewind', async (_e, id: string, msgIndex: unknown, restoreFiles: unknown) => {
    const idx = Number(msgIndex)
    const target = getSession(id)
    if (!target) throw new Error('المحادثة غير موجودة')
    const lock = beginRewind(id)
    if (!lock) throw new Error('تعذّر التراجع الآن — المهمة تعمل أو تراجع آخر جارٍ على هذه المحادثة')
    try {
      const at = Number.isInteger(idx) && idx >= 0 && idx < target.messages.length ? target.messages[idx].at : undefined
      let filesNote = ''
      if (restoreFiles === true && target.project && at) {
        const outcome = await restoreToCheckpoint(target.project.dir, new Date(at).toISOString())
        if (outcome.code !== 0) throw new Error(outcome.text)
        filesNote = outcome.text
      }
      const { session, removed } = rewindSession(id, idx, lock)
      const value = loaded(session)
      floatingHud.selectSession(value.session.id)
      const note = getSettings().language === 'en' ? `Removed ${removed} message${removed === 1 ? '' : 's'} after this point.` : `حُذفت ${removed} رسالة بعد هذه النقطة.`
      return { ...value, rewindNote: `${note}${filesNote ? ` ${filesNote}` : ''}` }
    } finally {
      endRewind(id, lock)
    }
  })
  h('sessions:search', (_e, query: string) => searchSessions(String(query ?? '')))
  h('sessions:deleteAll', async () => {
    renderedOutBySession.clear()
    chosenOutBySession.clear()
    const ids = listSessions().map((s) => s.id)
    for (const s of allLive()) {
      if (!s.running) continue
      s.pending.length = 0
      processes.killByOwner(s.id)
      s.abortAll()
    }
    const removed = deleteAllSessions(true)
    floatingHud.clearConversation()
    if (ids.length) void deleteCloudChats(ids)
    return removed
  })
  h('sessions:integrations', (_e, id: string, ids: unknown) => {
    const s = sessionFor(id)
    const list = Array.isArray(ids) ? [...new Set(ids.filter(isIntegrationId))] : []
    s.integrations = list
    s.save()
    return s.info()
  })

  h('agent:send', (_e, id: string, text: string, model?: ModelRef, images?: ImageAttachment[]) => {
    const s = sessionFor(id)
    if (typeof text !== 'string' || text.length > IPC_TEXT_CAP) throw new Error('نص الرسالة غير صالح أو كبير جداً')
    const safe = validateImages(images ?? [])
    if (safe.error) throw new Error(safe.error)
    if (s.running) {
      if (s.pending.length >= 20) throw new Error('قائمة الرسائل المنتظرة ممتلئة — انتظر انتهاء العمل الحالي')
      if (s.pending.some((p) => p.text === text)) log.warn('أُرسل النص نفسه مجدداً أثناء العمل وأُضيف إلى قائمة الانتظار', s.id)
      s.pending.push({ text, images: safe.ok })
    }
    else
      void runAgent(s, { userText: text, model, images: safe.ok }).catch((e) => {
        log.error('فشل تشغيل الوكيل', errMsg(e))
        s.running = false
        s.abort = null
        s.save()
        send('agent:event', { t: 'notice', sessionId: s.id, level: 'error', text: tr(`توقف الوكيل: ${errMsg(e)}. يمكنك الإرسال مجدداً.`, `The agent stopped: ${errMsg(e)}. You can send again.`) })
        send('agent:event', { t: 'run_end', sessionId: s.id, reason: 'error' })
      })
  })
  h('agent:regenerate', (_e, id: string, model?: ModelRef) => {
    const s = sessionFor(id)
    const warn = (text: string) => send('agent:event', { t: 'notice', sessionId: s.id, level: 'warn', text })
    if (s.running) {
      warn('الوكيل يعمل الآن — أوقفه قبل إعادة التوليد.')
      return
    }
    if (s.mode === 'agent') {
      warn('إعادة التوليد متاحة في وضع Studio فقط.')
      return
    }
    const req = lastUserRequest(s.messages)
    if (!req) {
      warn('لا يوجد طلب سابق لإعادة توليده.')
      return
    }
    s.messages = s.messages.slice(0, req.index)
    db().msgReplace(s.id, s.messages)
    s.save()
    log.info('agent:regenerate', id)
    void runAgent(s, { userText: req.text, model, images: req.images }).catch((e) => {
      log.error('فشل إعادة توليد الوكيل', errMsg(e))
      s.running = false
      s.abort = null
      s.save()
      send('agent:event', { t: 'notice', sessionId: s.id, level: 'error', text: tr(`توقف الوكيل: ${errMsg(e)}`, `The agent stopped: ${errMsg(e)}`) })
      send('agent:event', { t: 'run_end', sessionId: s.id, reason: 'error' })
    })
  })
  h('agent:resume', (_e, id: string, model?: ModelRef) => {
    const s = sessionFor(id)
    void runAgent(s, { model }).catch((e) => {
      log.error('فشل استئناف الوكيل', errMsg(e))
      s.running = false
      s.abort = null
      s.save()
      send('agent:event', { t: 'notice', sessionId: s.id, level: 'error', text: tr(`فشل استئناف العمل: ${errMsg(e)}. يمكنك الإرسال مجدداً.`, `Could not resume: ${errMsg(e)}. You can send again.`) })
      send('agent:event', { t: 'run_end', sessionId: s.id, reason: 'error' })
    })
  })
  h('agent:stop', (_e, id: string) => {
    const s = sessionFor(id)
    log.info('agent:stop', id)
    s.pending.length = 0
    processes.killByOwner(s.id)
    s.abortAll()
    send('agent:event', { t: 'notice', sessionId: s.id, level: 'info', text: tr('أوقفتَ العمل.', 'You stopped the agent.') })
  })
  const answerQuestion = (askId: string, value: string) => {
    const session = allLive().find((s) => s.asks.has(askId))
    if (!session || typeof value !== 'string' || !value.trim()) throw new Error('السؤال غير متاح أو الإجابة فارغة.')
    answerAsk(session, askId, value)
  }
  h('agent:answer', (_e, askId: string, value: string) => answerQuestion(askId, value))
  h('permission:answer', (_e, requestId: string, answer: unknown) => answerApproval(requestId, answer))
  const integrationId = (v: unknown): IntegrationId => {
    if (!isIntegrationId(v)) throw new Error('منصة تكامل غير معروفة')
    return v
  }
  h('integrations:list', () => listIntegrations())
  h('integrations:connect', (_e, id: unknown) => connectIntegration(integrationId(id)))
  h('integrations:token', (_e, id: unknown, token: unknown) => submitIntegrationToken(integrationId(id), String(token ?? '')))
  h('integrations:client', (_e, id: unknown, clientId: unknown, clientSecret: unknown) => submitIntegrationClient(integrationId(id), String(clientId ?? ''), String(clientSecret ?? '')))
  h('integrations:cancel', (_e, id: unknown) => cancelIntegration(integrationId(id)))
  h('integrations:disconnect', (_e, id: unknown) => disconnectIntegration(integrationId(id)))
  h('integrations:refresh', (_e, id: unknown) => refreshIntegration(integrationId(id)))
  h('integrations:customList', () => listCustomMcps())
  h('integrations:customAdd', (_e, input: unknown) => addCustomMcp(input as never))
  h('integrations:customRemove', (_e, slug: unknown) => removeCustomMcp(String(slug ?? '')))
  h('integrations:importScan', () => scanMcpImports())
  h('integrations:importRun', (_e, selections: unknown, target: unknown) =>
    importMcpServers(Array.isArray(selections) ? (selections as Array<{ sourceId: string; name: string }>) : [], target === 'project' ? 'project' : 'global')
  )
  h('agent:emergencyStop', () => {
    const live = allLive()
    for (const s of live) { s.pending.length = 0; s.abortAll() }
    processes.killAll()
    for (const s of live)
      send('agent:event', { t: 'notice', sessionId: s.id, level: 'warn', text: tr('أُوقف كل شيء: الوكيل وكل العمليات.', 'Everything stopped: the agent and all processes.') })
  })

  h('preview:setBounds', (_e, b: Bounds) => preview.setBounds(b))
  h('preview:setSuppressed', (_e, v: boolean) => preview.setSuppressed(v))
  h('preview:setDevice', (_e, d: DeviceKind) => preview.setDevice(d))
  h('preview:reload', () => preview.reload())
  h('preview:external', () => preview.external())
  h('preview:close', () => preview.close())
  h('preview:state', () => preview.state)

  desktopController.setStopHandler((sessionId?: string) => {
    const ownerId = desktopController.snapshot().ownerSessionId
    if (!ownerId || (sessionId && sessionId !== ownerId)) {
      log.warn('رُفض إيقاف سطح المكتب بلا جلسة مالكة نشطة', sessionId ?? ownerId ?? '')
      return
    }
    const target = getSession(ownerId)
    if (!target?.running) return
    target.pending.length = 0
    processes.killByOwner(target.id)
    target.abortAll()
    send('agent:event', { t: 'notice', sessionId: target.id, level: 'warn', text: tr('أوقفتَ التحكم بالكمبيوتر.', 'You stopped computer control.') })
  })

  h('computer:voiceStarted', (_e, playbackId: number, playing: boolean) => {
    if (Number.isSafeInteger(playbackId) && typeof playing === 'boolean') floatingHud.voiceStarted(playbackId, playing)
  })
  h('computer:state', () => desktopController.snapshot())
  h('computer:control', (_e, action: ComputerControlAction, sessionId?: string) => desktopController.control(action, sessionId))

  hHud('hud:payload', () => floatingHud.payload())
  hHud('hud:setExpanded', (_e, expanded: boolean) => floatingHud.setExpanded(expanded))
  hHud('hud:setPanelHeight', (_e, height: number) => floatingHud.setPanelHeight(height))
  hHud('hud:quit', () => app.quit())
  hHud('hud:setInteractive', (_e, interactive: boolean) => floatingHud.setInteractive(interactive))
  hHud('hud:hide', () => floatingHud.hideTemporarily())
  hHud('hud:dragStart', (_e, x: number, y: number) => floatingHud.dragStart(x, y))
  hHud('hud:dragMove', (_e, x: number, y: number) => floatingHud.dragMove(x, y))
  hHud('hud:dragEnd', () => floatingHud.dragEnd())
  hHud('hud:control', (_e, action: ComputerControlAction) => {
    floatingHud.command(action)
  })

  h('window:minimize', () => own()?.minimize())
  h('window:toggleMaximize', () => {
    const w = own()
    if (!w) return
    if (w.isMaximized()) w.unmaximize()
    else w.maximize()
  })
  h('window:close', () => own()?.minimize())
  h('window:isMaximized', () => !!own()?.isMaximized())
  h('window:setTourActive', (_e, active: unknown) => floatingHud.setTourActive(active === true))

  h('app:updateState', () => updates.updateState())
  h('app:applyUpdate', () => updates.applyUpdate())
  h('app:info', (): AppInfo => ({
    version: app.getVersion(),
    electron: process.versions.electron ?? '',
    chrome: process.versions.chrome ?? '',
    node: process.versions.node ?? '',
    platform: process.platform,
    arch: process.arch,
    userData: app.getPath('userData'),
    logsDir: join(app.getPath('userData'), 'logs')
  }))
  h('app:browsers', () => installedBrowserIds())
  h('app:openDataFolder', async (_e, which: 'data' | 'logs') => {
    const dir = which === 'logs' ? join(app.getPath('userData'), 'logs') : app.getPath('userData')
    mkdirSync(dir, { recursive: true })
    const err = await shell.openPath(dir)
    return err || null
  })

  h('fs:tree', async (_e, id: string): Promise<FileNode[]> => {
    const s = sessionFor(id)
    const dir = s.project?.dir ?? getSettings().workspaceRoot
    return dir && existsSync(dir) ? tree(dir, dir, 4, { n: 0 }) : []
  })
  h('fs:read', async (_e, id: string, path: string) => {
    const s = sessionFor(id)
    const base = s.project?.dir ?? getSettings().workspaceRoot
    const full = isAbsolute(path) ? resolve(path) : join(base, path)
    if (!underDir(base, full)) throw new Error('المسار خارج مساحة المشروع')
    let fh: Awaited<ReturnType<typeof openFile>>
    try { fh = await openFile(full, 'r') } catch { throw new Error('الملف غير موجود') }
    try {
      const st = await fh.stat()
      if (!st.isFile()) throw new Error('المسار ليس ملفاً')
      if (st.size > 1_500_000) return `(ملف كبير: ${(st.size / 1024).toFixed(0)}KB)`
      const buf = Buffer.alloc(Math.min(st.size, 1_500_000))
      const { bytesRead } = await fh.read(buf, 0, buf.length, 0)
      const data = buf.subarray(0, bytesRead)
      return data.subarray(0, 4000).includes(0) ? '(ملف ثنائي)' : data.toString('utf8')
    } finally {
      await fh.close().catch(() => {})
    }
  })
  h('fs:pickFiles', async (): Promise<PickedFile[]> => {
    const w = own()
    if (!w) return []
    const res = await dialog.showOpenDialog(w, {
      title: 'اختر ملفات لإرفاقها',
      properties: ['openFile', 'multiSelections']
    })
    if (res.canceled || !res.filePaths.length) return []
    const out: PickedFile[] = []
    let previewBudget = 24_000
    let skipped = 0
    let failed = 0
    for (const p of res.filePaths.slice(0, 10)) {
      try {
        const st = await statAsync(p)
        if (!st.isFile()) { skipped++; continue }
        const ext = extname(p).toLowerCase()
        const mime = IMAGE_MIME[ext]
        if (mime && st.size <= 4 * 1024 * 1024) {
          const data = (await readFileAsync(p)).toString('base64')
          out.push({ path: p, name: basename(p), size: st.size, image: { mediaType: mime, data } })
          continue
        }
        let previewText: string | undefined
        if (st.size <= 250_000 && previewBudget > 0) {
          const buf = await readFileAsync(p)
          if (!buf.subarray(0, 2000).includes(0)) {
            const full = buf.toString('utf8').slice(0, 12000)
            const take = Math.min(full.length, previewBudget)
            previewText = take < full.length ? `${full.slice(0, take)}\n…[باقي الملف مقتطع — استخدم read_file]` : full
            previewBudget -= take
          }
        }
        out.push({ path: p, name: basename(p), size: st.size, preview: previewText })
      } catch (e) {
        failed++
        log.warn('تعذّر إرفاق ملف مختار', `${basename(p)}: ${errMsg(e)}`)
      }
    }
    const truncated = res.filePaths.length > 10 ? res.filePaths.length - 10 : 0
    if (truncated || skipped || failed) log.warn('تُركت ملفات مختارة بلا إرفاق', `${truncated} تجاوزت حد 10 ملفات، ${skipped} ليست ملفات، ${failed} تعذّرت قراءتها`)
    return out
  })
  h('fs:pickFolder', async (): Promise<PickedFolder | null> => {
    const w = own()
    if (!w) return null
    const res = await dialog.showOpenDialog(w, {
      title: 'اختر مجلداً للعمل عليه',
      properties: ['openDirectory']
    })
    if (res.canceled || !res.filePaths[0]) return null
    const dir = res.filePaths[0]
    let entries: string[] = []
    try {
      entries = (await readdir(dir, { withFileTypes: true }))
        .slice(0, 40)
        .map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
    } catch {}
    return { path: dir, name: basename(dir) || dir, entries }
  })

  h('term:procs', () => processes.list())
  h('term:replay', (_e, id: string, since?: unknown) => {
    const p = typeof id === 'string' ? processes.get(id) : undefined
    if (!p) return { text: '', total: 0, dropped: 0 }
    const from = typeof since === 'number' && Number.isFinite(since) ? Math.max(0, Math.floor(since)) : 0
    const unread = p.total - from
    const avail = p.buf.length
    const dropped = Math.max(0, unread - avail)
    const text = dropped > 0 ? p.buf : unread <= 0 ? '' : p.buf.slice(avail - unread)
    return { text, total: p.total, dropped }
  })
  h('term:input', (_e, id: string, data: string) => processes.get(id)?.write(data))
  h('term:stop', (_e, id: string) => processes.stop(id))
  h('clipboard:writeText', (_e, text: unknown) => {
    if (typeof text !== 'string' || !text || text.length > 1_000_000) return false
    clipboard.writeText(text)
    return true
  })
  h('dictation:available', () => !!transcriptionProvider())
  h('dictation:transcribe', (_e, audio: unknown, mime: unknown, lang: unknown) => {
    const data = typeof audio === 'string' ? audio : ''
    if (data.length > 32_000_000) throw new Error('التسجيل الصوتي كبير جداً')
    return transcribeAudio(data, typeof mime === 'string' ? mime : 'audio/webm', lang === 'en' ? 'en' : 'ar')
  })
  const renderedOutBySession = new Map<string, string>()
  const chosenOutBySession = new Map<string, string>()
  h('voice:quote',(_e,input:VoiceInput)=>quoteVoice(validateVoice(input)))
  h('voice:library',(_e,id:string)=>{
    const project=sessionFor(id).project
    return project?voiceLibrary(project.dir):[]
  })
  h('voice:generate',async (_e,id:string,input:VoiceInput,quote:string)=>{
    const session=sessionFor(id)
    const request=validateVoice(input)
    if (!session.project) {
      const {project}=await createProject({name:'Pilot Voice',slug:'voice',description:tr('تعليق صوتي','Voiceover'),stack:'FFmpeg'})
      attachProject(session,project.id)
      send('agent:event',{t:'project_bound',sessionId:id,project})
    }
    return generateVoice(session.project!.dir,request,quote)
  })
  h('montage:import', async (_e,id:string) => {
    const s = sessionFor(id)
    const picked = await dialog.showOpenDialog(getWindow()!,{
      properties:['openFile','multiSelections'],
      filters:[{name:tr('وسائط المشروع','Project media'),extensions:mediaExtensions}]
    })
    if (picked.canceled) return null
    if (!s.project) {
      const {project} = await createProject({name:basename(picked.filePaths[0]),slug:'montage',description:tr('مشروع مونتاج','Video edit'),stack:'FFmpeg'})
      attachProject(s,project.id)
      send('agent:event',{t:'project_bound',sessionId:id,project})
    }
    const result = await importMedia(s.project!.dir,picked.filePaths)
    send('fs:changed',Date.now())
    return result
  })
  h('montage:chooseOut', async (_e, id: string) => {
    const s = sessionFor(id)
    const dir = s.project?.dir ?? getSettings().workspaceRoot
    if (!dir) return null
    const result = await dialog.showSaveDialog(getWindow()!, {
      title: 'حفظ الفيديو المصدر',
      defaultPath: montageOutAbs(dir) ?? join(dir, 'out', 'montage.mp4'),
      filters: [
        { name: 'MP4 Video', extensions: ['mp4'] },
        { name: 'WebM Video', extensions: ['webm'] },
        { name: 'MOV Video', extensions: ['mov'] },
        { name: 'MKV Video', extensions: ['mkv'] }
      ]
    })
    if (result.canceled || !result.filePath) {
      chosenOutBySession.delete(id)
      return null
    }
    chosenOutBySession.set(id, result.filePath)
    return result.filePath
  })
  h('montage:render', async (_e, id: string, out: unknown, codec: unknown) => {
    const s = sessionFor(id)
    const dir = s.project?.dir ?? getSettings().workspaceRoot
    if (!dir) return { ok: false, message: 'لا يوجد مجلد مشروع لهذه الجلسة' }
    const outStr = typeof out === 'string' ? out : ''
    const userChosen = outStr !== '' && chosenOutBySession.get(id) === outStr
    if (userChosen) chosenOutBySession.delete(id)
    const result = await requestTimelineRender(dir, {
      out: outStr,
      codec: typeof codec === 'string' ? codec : '',
      userChosen
    })
    if (result.ok && result.out) renderedOutBySession.set(id, result.out)
    return result
  })
  h('montage:openOut', async (_e, id: string) => {
    const s = sessionFor(id)
    const dir = s.project?.dir ?? getSettings().workspaceRoot
    if (!dir) return 'لا يوجد مجلد مشروع لهذه الجلسة'
    const target = renderedOutBySession.get(id) ?? montageOutAbs(dir)
    if (!target) return 'لا يوجد مسار إخراج صالح في الخط الزمني'
    if (!existsSync(target)) return `لم يُصدَّر أي فيديو بعد — المسار المتوقع: ${target}`
    const err = await shell.openPath(dirname(target))
    return err || null
  })
  h('montage:writeTimeline', (_e, id: string, content: unknown) => {
    const s = sessionFor(id)
    const dir = s.project?.dir ?? getSettings().workspaceRoot
    if (!dir || typeof content !== 'string' || content.length > IPC_TEXT_CAP) {
      const reason = !dir ? 'لا يوجد مجلد مشروع لهذه الجلسة' : typeof content !== 'string' ? 'محتوى الخط الزمني ليس نصاً' : 'محتوى الخط الزمني كبير جداً'
      log.warn('تعذّر حفظ الخط الزمني', reason)
      return { ok: false, message: reason }
    }
    const r = writeTimelineFile(dir, content)
    if (!r.ok) log.warn('تعذّر حفظ الخط الزمني', r.message)
    return r
  })
  h('montage:readClips', (_e, jobId: unknown, frame: unknown) => {
    if (typeof jobId !== 'string' || !Number.isSafeInteger(frame) || Number(frame) < 0) throw new Error('Invalid export frame request')
    return readExportClips(jobId, Number(frame))
  })
  h('montage:writeFrames', async (_e, jobId: unknown, frames: unknown, encoding: unknown) => {
    if (typeof jobId !== 'string' || !Array.isArray(frames) || frames.length > 64 || (encoding !== undefined && encoding !== 'jpeg' && encoding !== 'h264')) {
      log.warn('تعذّر حفظ إطارات التصدير', typeof jobId !== 'string' ? 'jobId غير صالح' : !Array.isArray(frames) ? 'الإطارات ليست قائمة' : `دفعة إطارات كبيرة جداً (${frames.length})`)
      return { ok: false, written: 0, skipped: Array.isArray(frames) ? frames.length : 0 }
    }
    const list = (frames as Array<{ i?: unknown; data?: unknown }>)
      .filter((f) => Number.isInteger(f?.i) && f?.data instanceof ArrayBuffer && (f.data as ArrayBuffer).byteLength > 0 && (f.data as ArrayBuffer).byteLength <= 16 * 1024 * 1024)
      .map((f) => ({ i: f.i as number, data: new Uint8Array(f.data as ArrayBuffer) }))
    const dropped = frames.length - list.length
    if (dropped > 0 || list.reduce((bytes, frame) => bytes + frame.data.byteLength, 0) > 64 * 1024 * 1024) {
      log.warn('تعذّر حفظ إطارات التصدير', `تُركت ${dropped} من ${frames.length} إطاراً غير صالحة (معرّف أو بيانات أو حجم)`)
      return { ok: false, written: 0, skipped: frames.length }
    }
    const r = await writeExportFrames(jobId, list, encoding)
    if (!r.ok) log.warn('تعذّر إرسال إطارات التصدير إلى FFmpeg', { written: r.written, skipped: r.skipped })
    return { ok: r.ok && r.skipped === 0, written: r.written, skipped: dropped + r.skipped }
  })
  h('montage:finishExport', (_e, jobId: unknown) => {
    if (typeof jobId !== 'string') return { ok: false, message: 'jobId غير صالح' }
    return finishExportJob(jobId)
  })
  h('montage:failExport', async (_e, jobId: unknown, message: unknown) => {
    if (typeof jobId !== 'string') return false
    await failExportJob(jobId, typeof message === 'string' && message ? message : 'فشل التصدير في الواجهة')
    return true
  })
  h('montage:frameResult', (_e, requestId: unknown, result: unknown) => {
    if (typeof requestId !== 'string' || !result || typeof result !== 'object') return false
    const { scene, data, error } = result as Record<string, unknown>
    if (typeof scene !== 'string') return false
    if (typeof data === 'string' && data.length <= 12_000_000) return resolveTimelineFrame(requestId, { scene: scene.slice(0, 200), data })
    return resolveTimelineFrame(requestId, { scene: scene.slice(0, 200), error: typeof error === 'string' && error ? error.slice(0, 2000) : 'لم يُرجع العارض صورة' })
  })
  h('game:readScene', (_e, id: string) => {
    const s = sessionFor(id)
    const dir = s.project?.dir ?? getSettings().workspaceRoot
    if (!dir) return { state: 'missing' as const }
    const r = readSceneFile(dir)
    if (r.state === 'ok') return { state: 'ok' as const, raw: r.raw }
    if (r.state === 'missing') return { state: 'missing' as const }
    return { state: 'error' as const, message: r.message }
  })
  h('game:writeScene', (_e, id: string, content: unknown) => {
    const s = sessionFor(id)
    const dir = s.project?.dir ?? getSettings().workspaceRoot
    if (!dir || typeof content !== 'string' || content.length > IPC_TEXT_CAP) {
      const reason = !dir ? 'لا يوجد مجلد مشروع لهذه الجلسة' : typeof content !== 'string' ? 'محتوى المشهد ليس نصاً' : 'محتوى المشهد كبير جداً'
      log.warn('تعذّر حفظ مشهد اللعبة', reason)
      return { ok: false, message: reason }
    }
    const r = writeSceneFile(dir, content)
    if (!r.ok) log.warn('تعذّر حفظ مشهد اللعبة', r.message)
    return r
  })
  h('site:writeTokens', (_e, id: string, content: unknown) => {
    const s = sessionFor(id)
    const dir = s.project?.dir ?? getSettings().workspaceRoot
    if (!dir || typeof content !== 'string') return { ok: false, message: 'لا يوجد مجلد مشروع لهذه الجلسة' }
    if (content.length > IPC_TEXT_CAP) return { ok: false, message: 'المحتوى كبير جداً' }
    return writeSiteTokensFile(dir, content)
  })
  h('app:writeConfig', (_e, id: string, content: unknown) => {
    const s = sessionFor(id)
    const dir = s.project?.dir ?? getSettings().workspaceRoot
    if (!dir || typeof content !== 'string') return { ok: false, message: 'لا يوجد مجلد مشروع لهذه الجلسة' }
    if (content.length > IPC_TEXT_CAP) return { ok: false, message: 'المحتوى كبير جداً' }
    return writeAppConfigFile(dir, content)
  })
  h('image:readCollection', (_e, id: string) => {
    const s = sessionFor(id)
    const dir = s.project?.dir ?? getSettings().workspaceRoot
    if (!dir) return { state: 'missing' as const }
    const r = readCollectionFile(dir)
    if (r.state === 'ok') return { state: 'ok' as const, raw: JSON.stringify(r.value, null, 2) }
    if (r.state === 'missing') return { state: 'missing' as const }
    return { state: 'error' as const, message: r.message }
  })
  h('image:writeCollection', (_e, id: string, content: unknown) => {
    const s = sessionFor(id)
    const dir = s.project?.dir ?? getSettings().workspaceRoot
    if (!dir || typeof content !== 'string') return { ok: false, message: 'لا يوجد مجلد مشروع لهذه الجلسة' }
    if (content.length > IPC_TEXT_CAP) return { ok: false, message: 'المحتوى كبير جداً' }
    const parsed = parseCollectionText(content)
    if (!parsed.ok) return { ok: false, message: `مجموعة غير صالحة: ${parsed.error}` }
    const target = join(dir, '.agent', 'images.json')
    const tmp = `${target}.tmp-${process.pid}`
    try {
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(tmp, JSON.stringify(parsed.value, null, 2), 'utf8')
      renameSync(tmp, target)
    } catch (e) {
      try { rmSync(tmp, { force: true }) } catch {}
      return { ok: false, message: `تعذّر حفظ مجموعة الصور: ${(e as Error).message}` }
    }
    send('fs:changed', Date.now())
    return { ok: true, message: `حُفظت مجموعة الصور في ${target}` }
  })
  h('image:quote', async () => {
    const q = await quoteImage()
    return { creditsPerImage: q.creditsPerImage, available: q.available }
  })
  h('image:generate', async (_e, id: string, input: unknown) => {
    const s = sessionFor(id)
    const dir = s.project?.dir ?? getSettings().workspaceRoot
    if (!dir) return { ok: false, message: 'لا يوجد مجلد مشروع لهذه الجلسة' }
    const rec = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
    const prompt = typeof rec.prompt === 'string' ? rec.prompt : ''
    const aspectRatio = typeof rec.aspectRatio === 'string' ? rec.aspectRatio : undefined
    const count = typeof rec.count === 'number' ? rec.count : 1
    const references = Array.isArray(rec.references) ? (rec.references as string[]) : undefined
    const r = await generateImage({ prompt, aspectRatio, count, references, cwd: dir })
    return { ok: r.ok, message: r.message }
  })
  h('montage:assetUrl', async (_e, id: string, rel: unknown, proxy: unknown) => {
    const s = sessionFor(id)
    const dir = s.project?.dir ?? getSettings().workspaceRoot
    if (!dir || typeof rel !== 'string' || !rel.trim()) return null
    const abs = isAbsolute(rel) ? resolve(rel) : join(dir, rel)
    if (!underDir(dir, abs)) return null
    const ext = extname(abs).toLowerCase()
    if (!mediaExtensions.includes(ext.slice(1)) && !['.glb','.gltf'].includes(ext)) return null
    try {
      if (!(await statAsync(abs)).isFile()) return null
    } catch {
      return null
    }
    return proxy === true && ['.mp4', '.mov', '.mkv', '.webm'].includes(ext) ? montagePreviewUrl(dir, abs) : assetUrlFor(abs)
  })

  db()
}
