import { FolderOpen, MessageSquarePlus, Pin, Plus, RotateCcw, Search, Trash2, Undo2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { ProjectInfo } from '@shared/types'
import { useStore } from '@/lib/store'
import { useLang } from '@/lib/i18n'
import { confirmAction } from '@/components/ConfirmDialog'
import { errText } from '@/components/settingsShared'
import Modal from './Modal'

export default function ProjectsDrawer() {
  const projects = useStore((s) => s.projects)
  const project = useStore((s) => s.project)
  const sessions = useStore((s) => s.sessions)
  const setOverlay = useStore((s) => s.setOverlay)
  const openProject = useStore((s) => s.openProject)
  const openNewChatFor = useStore((s) => s.openNewChatFor)
  const newSession = useStore((s) => s.newSession)
  const refreshProjects = useStore((s) => s.refreshProjects)
  const notify = useStore((s) => s.notify)
  const { lang } = useLang()
  const [msg, setMsg] = useState('')
  const [q, setQ] = useState('')
  const [removedList, setRemovedList] = useState<ProjectInfo[]>([])
  const [removedFailed, setRemovedFailed] = useState(false)

  const refreshRemoved = () => void window.nt.projects.removed().then((list) => { setRemovedList(list); setRemovedFailed(false) }).catch(() => setRemovedFailed(true))
  const [loading, setLoading] = useState(() => projects.length === 0)
  const [busyIds, setBusyIds] = useState<string[]>([])
  const setBusy = (id: string, on: boolean) => setBusyIds((cur) => (on ? (cur.includes(id) ? cur : [...cur, id]) : cur.filter((x) => x !== id)))
  const isBusy = (id: string) => busyIds.includes(id) || busyIds.includes('all')
  const runningFor = (projectId: string) => sessions.some((s) => s.running && s.projectId === projectId)
  const anyRunning = projects.some((p) => runningFor(p.id))
  type Row = (typeof projects)[number]

  useEffect(() => {
    let alive = true
    refreshRemoved()
    void refreshProjects().finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [refreshProjects])

  const undo = (p: Row) => {
    void (async () => {
      const ok = await confirmAction({
        title: lang === 'ar' ? 'التراجع إلى آخر نقطة استرجاع' : 'Revert to the last restore point',
        message: lang === 'ar' ? `سيُلغى ما تغيّر في «${p.name}» بعد آخر نقطة استرجاع. لا يمكن الرجوع عن هذا الإجراء.` : `Changes in "${p.name}" after the last restore point will be discarded. This action cannot be undone.`,
        confirmLabel: lang === 'ar' ? 'تراجع' : 'Revert',
        tone: 'coral'
      })
      if (!ok) return
      setMsg('')
      setBusy(p.id, true)
      try {
        setMsg(await window.nt.projects.undo(p.id))
      } catch (e) {
        notify(lang === 'ar' ? `تعذّر التراجع: ${errText(e)}` : `Could not revert: ${errText(e)}`, 'error')
      } finally {
        setBusy(p.id, false)
      }
    })()
  }

  const reveal = (p: Row) => {
    setBusy(p.id, true)
    void window.nt.projects.reveal(p.id).catch((e) => notify(lang === 'ar' ? `تعذّر فتح المجلد: ${errText(e)}` : `Could not open folder: ${errText(e)}`, 'error')).finally(() => setBusy(p.id, false))
  }

  const remove = (p: Row) => {
    void (async () => {
      const ok = await confirmAction({
        title: lang === 'ar' ? 'إزالة المشروع من البرنامج' : 'Remove project from the app',
        message: lang === 'ar' ? `سيُزال «${p.name}» من قائمة المشاريع وتُؤرشف محادثاته. مجلده (${p.dir}) يبقى على الجهاز، ويمكن استعادته بإعادة استيراد المجلد نفسه.` : `"${p.name}" will leave the project list and its chats will be archived. Its folder (${p.dir}) stays on the device, and re-importing the same folder restores it.`,
        confirmLabel: lang === 'ar' ? 'إزالة من البرنامج' : 'Remove from app',
        tone: 'coral'
      })
      if (!ok) return
      setMsg('')
      setBusy(p.id, true)
      try {
        const res = await window.nt.projects.delete(p.id)
        notify(res.sessions ? (lang === 'ar' ? `أُزيل المشروع، وأُرشفت ${res.sessions} محادثات تابعة له` : `Project removed and ${res.sessions} of its chats archived`) : (lang === 'ar' ? 'أُزيل المشروع من البرنامج' : 'Project removed from the app'), 'info')
        await refreshProjects()
        refreshRemoved()
      } catch (e) {
        notify(lang === 'ar' ? `تعذّر الحذف: ${errText(e)}` : `Could not delete: ${errText(e)}`, 'error')
      } finally {
        setBusy(p.id, false)
      }
    })()
  }

  const removeAll = () => {
    void (async () => {
      const ok = await confirmAction({
        title: lang === 'ar' ? 'إزالة كل المشاريع' : 'Remove all projects',
        message: lang === 'ar' ? `ستُزال كل المشاريع (${projects.length}) من القائمة وتُؤرشف محادثاتها. مجلداتها تبقى على الجهاز، ويمكن استعادة أي مشروع بإعادة استيراد مجلده.` : `All projects (${projects.length}) will leave the list and their chats will be archived. Their folders stay on the device, and re-importing a folder restores its project.`,
        confirmLabel: lang === 'ar' ? 'إزالة الكل' : 'Remove all',
        tone: 'coral'
      })
      if (!ok) return
      setMsg('')
      setBusy('all', true)
      try {
        const res = await window.nt.projects.deleteAll()
        notify(res.removed ? res.removed === 1 ? (lang === 'ar' ? 'أُزيل مشروع واحد' : 'One project removed') : (lang === 'ar' ? `أُزيلت ${res.removed} مشاريع` : `${res.removed} projects removed`) : (lang === 'ar' ? 'لا مشاريع محفوظة للإزالة' : 'No saved projects to remove'), res.failed.length ? 'error' : 'info')
        if (res.failed.length) setMsg(lang === 'ar' ? `تعذّر إزالة ${res.failed.length}: ${res.failed.join(' | ')}` : `Could not remove ${res.failed.length}: ${res.failed.join(' | ')}`)
        await refreshProjects()
        refreshRemoved()
      } catch (e) {
        notify(lang === 'ar' ? `تعذّر الحذف: ${errText(e)}` : `Could not delete: ${errText(e)}`, 'error')
      } finally {
        setBusy('all', false)
      }
    })()
  }

  const needle = q.trim().toLowerCase()
  const rows = needle ? projects.filter((p) => `${p.name} ${p.description} ${p.slug} ${p.stack}`.toLowerCase().includes(needle)) : projects
  const showSkeleton = loading && projects.length === 0

  return (
    <Modal title={lang === 'ar' ? 'المشاريع' : 'Projects'} onClose={() => setOverlay(null)}>
      <div className="space-y-3">
        <button className="btn btn-brass w-full justify-center" onClick={() => void newSession()}><Plus size={15} /> {lang === 'ar' ? 'محادثة جديدة' : 'New chat'}</button>
        <p className="t-sm text-mute">{lang === 'ar' ? 'محادثة بلا مشروع. يُنشئ الوكيل مجلد المشروع تلقائياً عند أول طلب بناء.' : 'A chat with no project. The agent creates the project folder automatically on the first build request.'}</p>
        <div className="relative">
          <Search size={14} className="pointer-events-none absolute inset-y-0 start-3 my-auto text-faint" aria-hidden />
          <input className="field" style={{ paddingInlineStart: 'var(--sp-8)' }} value={q} onChange={(e) => setQ(e.target.value)} placeholder={lang === 'ar' ? 'ابحث بالاسم أو الوصف أو التقنية…' : 'Search by name, description, or stack…'} aria-label={lang === 'ar' ? 'بحث في المشاريع' : 'Search projects'} />
        </div>
        {needle && !showSkeleton && <p className="num t-2xs text-faint">{rows.length} {lang === 'ar' ? 'من' : 'of'} {projects.length}</p>}
        {!showSkeleton && projects.length > 0 && (
          <div className="flex items-center justify-between">
            <p className="num t-2xs text-faint">{projects.length} {lang === 'ar' ? (projects.length === 1 ? 'مشروع' : 'مشاريع') : (projects.length === 1 ? 'project' : 'projects')}</p>
            <button
              className="btn btn-danger !h-7 px-2.5 t-2xs"
              disabled={busyIds.length > 0 || anyRunning}
              title={anyRunning ? (lang === 'ar' ? 'أوقف الجلسات الجارية أولاً' : 'Stop running sessions first') : undefined}
              onClick={removeAll}
            >
              <Trash2 size={12} /> {lang === 'ar' ? 'إزالة كل المشاريع' : 'Remove all projects'}
            </button>
          </div>
        )}

        {showSkeleton ? (
          <ul className="space-y-2">
            {[0, 1, 2].map((i) => (
              <li key={i} className="row-hover p-3.5">
                <div className="skeleton h-3.5 w-1/3" />
                <div className="skeleton mt-2 h-2.5 w-2/3" />
                <div className="skeleton mt-2 h-2 w-1/2" />
              </li>
            ))}
          </ul>
        ) : rows.length === 0 ? (
          <p className="py-8 text-center t-md text-mute">
            {needle ? (lang === 'ar' ? `لا نتائج تطابق «${q.trim()}».` : `No results matching "${q.trim()}".`) : (lang === 'ar' ? 'لا مشاريع بعد. اكتب أول طلب وسيُنشأ مجلده تلقائياً.' : 'No projects yet. Write your first request and its folder will be created automatically.')}
          </p>
        ) : (
          <ul className="space-y-2" aria-busy={loading}>
            {rows.map((p) => (
              <li key={p.id} className="row-hover flex items-start gap-3 p-3.5" data-active={project?.id === p.id}>
                <button className="min-w-0 flex-1 text-start" onClick={() => void openProject(p.id)}>
                  <span className="flex items-center gap-2">
                    <span className="truncate font-display t-base font-bold">{p.name}</span>
                    <span className="badge" data-tone={p.sessionId ? 'jade' : 'mute'}>{p.sessionId ? (lang === 'ar' ? 'محادثة' : 'Chat') : (lang === 'ar' ? 'بلا محادثة' : 'No chat')}</span>
                  </span>
                  <span className="mt-0.5 line-clamp-2 block t-sm text-mute">{p.description}</span>
                  <span className="mono mt-1.5 block truncate t-2xs text-faint">{p.dir}</span>
                </button>
                <div className="flex shrink-0 items-center gap-1">
                  <button className="icon-btn" data-active={p.pinned || undefined} disabled={isBusy(p.id)} title={p.pinned ? (lang === 'ar' ? 'إلغاء التثبيت' : 'Unpin') : (lang === 'ar' ? 'تثبيت في الأعلى' : 'Pin to top')} onClick={() => { void (async () => { setBusy(p.id, true); try { await window.nt.projects.setPinned(p.id, !p.pinned); await refreshProjects() } catch (e) { notify(lang === 'ar' ? `تعذّر التثبيت: ${errText(e)}` : `Could not pin: ${errText(e)}`, 'error') } finally { setBusy(p.id, false) } })() }}><Pin size={15} /></button>
                  <button className="icon-btn" disabled={isBusy(p.id)} title={lang === 'ar' ? 'شات جديد على هذا المشروع' : 'New chat on this project'} onClick={() => void openNewChatFor(p.id)}><MessageSquarePlus size={15} /></button>
                  <button className="icon-btn" disabled={isBusy(p.id)} title={lang === 'ar' ? 'فتح المجلد' : 'Open folder'} onClick={() => reveal(p)}><FolderOpen size={15} /></button>
                  <button className="icon-btn" disabled={isBusy(p.id) || runningFor(p.id)} title={runningFor(p.id) ? (lang === 'ar' ? 'جلسة تعمل على هذا المشروع — أوقفها أولاً' : 'A session is running on this project — stop it first') : (lang === 'ar' ? 'تراجع إلى آخر نقطة استرجاع' : 'Revert to the last restore point')} onClick={() => undo(p)}><RotateCcw size={15} /></button>
                  <button className="icon-btn hover:!text-coral" disabled={isBusy(p.id) || runningFor(p.id)} title={runningFor(p.id) ? (lang === 'ar' ? 'جلسة تعمل على هذا المشروع — أوقفها أولاً' : 'A session is running on this project — stop it first') : (lang === 'ar' ? 'إزالة المشروع من البرنامج' : 'Remove project from the app')} onClick={() => remove(p)}><Trash2 size={15} /></button>
                </div>
              </li>
            ))}
          </ul>
        )}
        {removedFailed && <p className="t-2xs text-coral">{lang === 'ar' ? 'تعذّر تحميل قائمة المشاريع المُزالة.' : 'Could not load the removed-projects list.'}</p>}
        {removedList.length > 0 && (
          <details className="mt-2">
            <summary className="t-sm text-mute" style={{ cursor: 'pointer' }}>{lang === 'ar' ? `مشاريع مُزالة (${removedList.length})` : `Removed projects (${removedList.length})`}</summary>
            <ul className="mt-2 space-y-2">
              {removedList.map((p) => (
                <li key={p.id} className="row-hover flex items-start gap-3 p-3.5">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-display t-base font-bold">{p.name}</span>
                    <span className="mono mt-1 block truncate t-2xs text-faint">{p.dir}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1">
                    <button className="icon-btn" disabled={isBusy(p.id)} title={lang === 'ar' ? 'استعادة المشروع' : 'Restore project'} onClick={() => { void (async () => { setBusy(p.id, true); try { await window.nt.projects.restore(p.id); await refreshProjects(); refreshRemoved() } catch (e) { notify(lang === 'ar' ? `تعذّرت الاستعادة: ${errText(e)}` : `Could not restore: ${errText(e)}`, 'error') } finally { setBusy(p.id, false) } })() }}><Undo2 size={15} /></button>
                    <button className="icon-btn hover:!text-coral" disabled={isBusy(p.id) || runningFor(p.id)} title={lang === 'ar' ? 'حذف نهائي مع كل محادثاته' : 'Delete permanently with all its chats'} onClick={() => {
                      void (async () => {
                        const ok = await confirmAction({
                          title: lang === 'ar' ? 'حذف نهائي للمشروع' : 'Delete project permanently',
                          message: lang === 'ar' ? `سيُحذف «${p.name}» نهائياً مع كل محادثاته المؤرشفة. مجلده على الجهاز يبقى دون مساس، لكن السجل لا يُستعاد. لا يمكن التراجع.` : `"${p.name}" will be permanently deleted along with all its archived chats. Its folder stays on the device, but the record cannot be recovered.`,
                          confirmLabel: lang === 'ar' ? 'حذف نهائي' : 'Delete permanently',
                          tone: 'coral'
                        })
                        if (!ok) return
                        setBusy(p.id, true)
                        try {
                          const res = await window.nt.projects.purge(p.id)
                          notify(res.purged ? (lang === 'ar' ? 'حُذف المشروع نهائياً' : 'Project permanently deleted') : (lang === 'ar' ? 'تعذّر الحذف النهائي' : 'Permanent deletion failed'), res.purged ? 'info' : 'error')
                          refreshRemoved()
                          await refreshProjects()
                        } catch (e) {
                          notify(lang === 'ar' ? `تعذّر الحذف النهائي: ${errText(e)}` : `Could not delete permanently: ${errText(e)}`, 'error')
                        } finally {
                          setBusy(p.id, false)
                        }
                      })()
                    }}><Trash2 size={15} /></button>
                  </span>
                </li>
              ))}
            </ul>
          </details>
        )}
        {msg && <p className="t-md text-jade">{msg}</p>}
      </div>
    </Modal>
  )
}
