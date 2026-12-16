import { Archive, CreditCard, FolderKanban, GitFork, History, MessageSquare, MessageSquarePlus, Moon, Pencil, Pin, Plug, RotateCcw, Search, Settings2, Sparkles, Sun, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { SessionInfo, SessionSearchHit } from '@shared/types'
import AccountChip from './AccountChip'
import { confirmAction, trapDialogFocus } from './ConfirmDialog'
import { useLang } from '@/lib/i18n'
import { useOverlayHold } from '@/lib/overlay'
import { useStore } from '@/lib/store'
import { useTheme } from '@/lib/theme'

export type WorkspaceLayout = 'split' | 'chat' | 'stage'

export default function WorkspaceRail({ onLayout }: {
  onLayout: (layout: WorkspaceLayout) => void
}) {
  const sessions = useStore((s) => s.sessions)
  const sessionId = useStore((s) => s.sessionId)
  const mode = useStore((s) => s.mode)
  const shown = sessions
  const running = useStore((s) => s.running)
  const agentBusy = (running && mode === 'agent') || sessions.some((s) => s.running && s.mode === 'agent')
  const [busy, setBusy] = useState(false)
  const unreadSessions = useStore((s) => s.unreadSessions)
  const [sq, setSq] = useState('')
  const [hits, setHits] = useState<SessionSearchHit[] | null>(null)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const renamingRef = useRef<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const searchSeq = useRef(0)

  const setRenaming = (id: string | null) => {
    renamingRef.current = id
    setRenamingId(id)
  }

  useEffect(() => {
    const q = sq.trim()
    if (!q) {
      searchSeq.current += 1
      setHits(null)
      return
    }
    const seq = ++searchSeq.current
    const t = setTimeout(() => {
      void useStore.getState().searchSessions(q).then((r) => { if (searchSeq.current === seq) setHits(r) }).catch(() => { if (searchSeq.current === seq) setHits([]) })
    }, 350)
    return () => clearTimeout(t)
  }, [sq])
  const history = useStore((s) => s.overlay === 'sessions')
  useOverlayHold(history)
  const setOverlay = useStore((s) => s.setOverlay)
  const openSettingsTab = useStore((s) => s.openSettingsTab)
  const setHistory = (open: boolean) => setOverlay(open ? 'sessions' : null)
  const historyPanel = useRef<HTMLElement>(null)
  const { effective, toggle } = useTheme()
  const { lang } = useLang()

  useEffect(() => {
    if (!history) return
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    historyPanel.current?.focus()
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); setOverlay(null) }
      if (e.key === 'Tab') trapDialogFocus(historyPanel.current, e)
    }
    window.addEventListener('keydown', key)
    return () => { window.removeEventListener('keydown', key); previous?.focus() }
  }, [history, setOverlay])

  const act = async (action: () => Promise<void>, targetId?: string) => {
    if (busy || (running && mode === 'agent')) return
    const target = targetId ? sessions.find((x) => x.id === targetId) : undefined
    if (target && (target.mode ?? 'studio') === 'agent' && agentBusy && !target.running) {
      useStore.getState().notify(lang === 'ar' ? 'أوقف مهمة التحكم الجارية أولاً ثم بدّل الجلسة' : 'Stop the running computer-control task first, then switch session', 'warn')
      return
    }
    setBusy(true)
    try { await action(); setHistory(false); onLayout('split') }
    catch (e) { useStore.getState().notify(lang === 'ar' ? `تعذّر فتح المحادثة: ${e instanceof Error ? e.message : String(e)}` : `Could not open the chat: ${e instanceof Error ? e.message : String(e)}`, 'error') }
    finally { setBusy(false) }
  }

  const wipe = async () => {
    const ok = await confirmAction({
      title: lang === 'ar' ? 'حذف كل الشاتات' : 'Delete all chats',
      message: lang === 'ar' ? 'سيُحذف سجل كل المحادثات دفعة واحدة — ما عدا الشات الجاري تنفيذه، ويُفتح شات جديد عِوضاً عن المحذوف المفتوح. لا يمكن التراجع عن الحذف.' : 'All chat history will be deleted at once — except the chat currently running, and a new chat will open in place of the deleted open one. Deletion cannot be undone.',
      confirmLabel: lang === 'ar' ? 'حذف الكل' : 'Delete all',
      tone: 'coral'
    })
    if (!ok) return
    await act(async () => {
      const n = await useStore.getState().deleteAllChats()
      useStore.getState().notify(
        lang === 'ar'
          ? n === 0 ? 'لا محادثات محفوظة للحذف' : n === 1 ? 'حُذفت محادثة واحدة' : n === 2 ? 'حُذفت محادثتان' : n <= 10 ? `حُذفت ${n} محادثات` : `حُذفت ${n} محادثة`
          : n === 0 ? 'No saved chats to delete' : n === 1 ? 'Deleted 1 chat' : `Deleted ${n} chats`,
        'info'
      )
    })
  }

  const guarded = async (fn: () => Promise<void>) => {
    try { await fn() } catch (e) { useStore.getState().notify(e instanceof Error ? e.message : String(e), 'error') }
  }

  const commitRename = (id: string) => {
    if (renamingRef.current !== id) return
    const t = renameDraft.trim()
    setRenaming(null)
    if (t) void guarded(() => useStore.getState().renameSession(id, t))
  }

  const erasePermanent = (s: SessionInfo) => {
    void (async () => {
      const ok = await confirmAction({
        title: lang === 'ar' ? 'حذف نهائي' : 'Delete permanently',
        message: lang === 'ar' ? `سيُحذف «${s.title}» نهائياً مع كل رسائلها. لا يمكن التراجع.` : `"${s.title}" will be permanently deleted with all its messages. This cannot be undone.`,
        confirmLabel: lang === 'ar' ? 'حذف نهائي' : 'Delete permanently',
        tone: 'coral'
      })
      if (!ok) return
      await guarded(async () => {
        const wasCurrent = useStore.getState().sessionId === s.id
        await useStore.getState().deleteSessionPermanent(s.id)
        if (wasCurrent) await useStore.getState().newSession()
      })
    })()
  }

  const activeList = shown.filter((s) => !s.archived)
  const archivedList = shown.filter((s) => s.archived)

  const renderRow = (s: SessionInfo) => {
    const archived = s.archived === true
    const unread = unreadSessions.includes(s.id)
    const disabledMain = busy || (mode === 'agent' && (s.mode ?? 'studio') === 'agent' && agentBusy && !s.running)
    return (
      <div key={s.id} className="history-row" data-active={s.id === sessionId || undefined}>
        {renamingId === s.id ? (
          <input
            className="field history-rename"
            autoFocus
            value={renameDraft}
            onChange={(e) => setRenameDraft(e.target.value)}
            onBlur={() => commitRename(s.id)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') { e.preventDefault(); commitRename(s.id) }
              if (e.key === 'Escape') { e.preventDefault(); setRenaming(null) }
            }}
            aria-label={lang === 'ar' ? 'عنوان المحادثة' : 'Chat title'}
          />
        ) : (
          <button type="button" className="history-main" disabled={disabledMain} onClick={() => void act(() => useStore.getState().loadSession(s.id), s.id)}>
            <MessageSquare size={16} className="shrink-0" />
            <span className="history-title"><bdi>{s.title || (lang === 'ar' ? 'محادثة بلا عنوان' : 'Untitled chat')}</bdi>{s.pinned && <Pin size={11} className="history-pin" />}<small dir="auto">{Number.isFinite(s.updatedAt) && s.updatedAt > 0 ? new Intl.DateTimeFormat(lang === 'ar' ? 'ar' : 'en', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(s.updatedAt)) : ''}</small></span>
            {s.mode === 'agent' && <span className="badge" data-tone="sky">{lang === 'ar' ? 'تحكم' : 'Control'}</span>}
            {s.running ? <span className="status-dot" /> : unread && <span className="unread-dot" />}
          </button>
        )}
        <div className="history-actions">
          <button type="button" className="icon-btn" data-active={s.pinned || undefined} title={s.pinned ? (lang === 'ar' ? 'إلغاء التثبيت' : 'Unpin') : (lang === 'ar' ? 'تثبيت' : 'Pin')} aria-label={s.pinned ? (lang === 'ar' ? 'إلغاء تثبيت المحادثة' : 'Unpin chat') : (lang === 'ar' ? 'تثبيت المحادثة' : 'Pin chat')} onClick={() => void guarded(() => useStore.getState().setSessionPinned(s.id, !s.pinned))}><Pin size={14} /></button>
          <button type="button" className="icon-btn" title={lang === 'ar' ? 'إعادة تسمية' : 'Rename'} aria-label={lang === 'ar' ? 'إعادة تسمية' : 'Rename'} onClick={() => { setRenameDraft(s.title); setRenaming(s.id) }}><Pencil size={14} /></button>
          <button type="button" className="icon-btn" title={lang === 'ar' ? 'تفرع من هذه المحادثة' : 'Fork this chat'} aria-label={lang === 'ar' ? 'تفرع' : 'Fork'} onClick={() => void act(() => useStore.getState().forkSession(s.id))}><GitFork size={14} /></button>
          {archived ? (
            <>
              <button type="button" className="icon-btn" title={lang === 'ar' ? 'استعادة من الأرشيف' : 'Restore from archive'} aria-label={lang === 'ar' ? 'استعادة' : 'Restore'} onClick={() => void guarded(() => useStore.getState().setSessionArchived(s.id, false))}><RotateCcw size={14} /></button>
              <button type="button" className="icon-btn hover:!text-coral" title={lang === 'ar' ? 'حذف نهائي' : 'Delete permanently'} aria-label={lang === 'ar' ? 'حذف نهائي' : 'Delete permanently'} onClick={() => erasePermanent(s)}><Trash2 size={14} /></button>
            </>
          ) : (
            <button type="button" className="icon-btn" title={lang === 'ar' ? 'أرشفة' : 'Archive'} aria-label={lang === 'ar' ? 'أرشفة' : 'Archive'} onClick={() => void guarded(() => useStore.getState().setSessionArchived(s.id, true))}><Archive size={14} /></button>
          )}
        </div>
      </div>
    )
  }

  return (
    <aside className="workspace-rail" aria-label={lang === 'ar' ? 'التنقل الرئيسي' : 'Main navigation'}>
      <div className="rail-spacer" />
      <button className="rail-action" aria-label={lang === 'ar' ? 'المشاريع' : 'Projects'} title={lang === 'ar' ? 'المشاريع' : 'Projects'} onClick={() => setOverlay('projects')}><FolderKanban size={18} /><span>{lang === 'ar' ? 'المشاريع' : 'Projects'}</span></button>
      <button className="rail-action" aria-label={lang === 'ar' ? 'المهارات' : 'Skills'} title={lang === 'ar' ? 'المهارات والبرومنت' : 'Skills & prompts'} onClick={() => openSettingsTab('skills')}><Sparkles size={18} /><span>{lang === 'ar' ? 'المهارات' : 'Skills'}</span></button>
      <button className="rail-action" aria-label={lang === 'ar' ? 'التطبيقات والتكاملات' : 'Apps & integrations'} title={lang === 'ar' ? 'التطبيقات والتكاملات' : 'Apps & integrations'} onClick={() => setOverlay('integrations')}><Plug size={18} /><span>{lang === 'ar' ? 'التكاملات' : 'Integrations'}</span></button>
      <div className="rail-history-wrap">
        <button className="rail-action" data-active={history} aria-label={lang === 'ar' ? 'المحادثات المحفوظة' : 'Saved chats'} aria-expanded={history} onClick={() => { setHistory(!history); if (!history) void useStore.getState().refreshSessions().catch(() => useStore.getState().notify(lang === 'ar' ? 'تعذّر تحديث المحادثات' : 'Could not refresh chats', 'error')) }}><History size={18} /><span>{lang === 'ar' ? 'السجل' : 'History'}</span></button>
      </div>
      <button className="rail-action" aria-label={lang === 'ar' ? 'الاشتراك' : 'Subscription'} title={lang === 'ar' ? 'الاشتراك والرصيد' : 'Subscription & credits'} onClick={() => { void window.nt.account.openCheckout(null).catch((e) => useStore.getState().notify(lang === 'ar' ? `تعذّر فتح صفحة الدفع: ${e instanceof Error ? e.message : String(e)}` : `Could not open checkout: ${e instanceof Error ? e.message : String(e)}`, 'error')) }}><CreditCard size={18} /><span>{lang === 'ar' ? 'الاشتراك' : 'Subscription'}</span></button>
      <button className="rail-action" aria-label={effective === 'dark' ? (lang === 'ar' ? 'الوضع النهاري' : 'Light mode') : (lang === 'ar' ? 'الوضع الليلي' : 'Dark mode')} title={effective === 'dark' ? (lang === 'ar' ? 'الوضع النهاري' : 'Light mode') : (lang === 'ar' ? 'الوضع الليلي' : 'Dark mode')} onClick={toggle}>{effective === 'dark' ? <Sun size={18} /> : <Moon size={18} />}</button>
      <button className="rail-action" aria-label={lang === 'ar' ? 'الإعدادات' : 'Settings'} title={lang === 'ar' ? 'الإعدادات' : 'Settings'} onClick={() => openSettingsTab('providers')}><Settings2 size={18} /></button>
      <AccountChip rail />
      {history && (
        <div className="history-backdrop" onClick={() => setHistory(false)} onKeyDown={(e) => { if (e.key === 'Escape') setHistory(false) }}>
          <section ref={historyPanel} tabIndex={-1} role="dialog" aria-modal="true" className="history-panel pop rise" aria-label={lang === 'ar' ? 'المحادثات المحفوظة' : 'Saved chats'} onClick={(e) => e.stopPropagation()}>
            <header><strong>{lang === 'ar' ? 'كل المحادثات' : 'All chats'}</strong><button className="btn btn-ghost" onClick={() => setHistory(false)}>{lang === 'ar' ? 'إغلاق' : 'Close'}</button></header>
            <button className="btn btn-brass mt-2 w-full justify-center" disabled={busy || (mode === 'agent' && agentBusy)} onClick={() => void act(() => useStore.getState().newSession())}><MessageSquarePlus size={14} /> {mode === 'agent' ? (lang === 'ar' ? 'شات وكيل جديد' : 'New agent chat') : (lang === 'ar' ? 'محادثة جديدة' : 'New chat')}</button>
            <div className="history-search mt-3">
              <Search size={14} aria-hidden />
              <input value={sq} onChange={(e) => setSq(e.target.value)} placeholder={lang === 'ar' ? 'ابحث بالعنوان أو المحتوى…' : 'Search by title or content…'} aria-label={lang === 'ar' ? 'بحث في المحادثات' : 'Search chats'} />
            </div>
            <div className="history-list flex-1 min-h-0">
              {sq.trim() ? (
                hits === null ? (
                  <p className="text-mute t-sm">{lang === 'ar' ? 'جارٍ البحث…' : 'Searching…'}</p>
                ) : hits.length === 0 ? (
                  <p className="text-mute t-sm">{lang === 'ar' ? `لا نتائج تطابق «${sq.trim()}».` : `No results matching "${sq.trim()}".`}</p>
                ) : (
                  hits.map((h) => (
                    <button key={h.sessionId} type="button" className="history-main w-full" data-active={h.sessionId === sessionId || undefined} onClick={() => void act(() => useStore.getState().loadSession(h.sessionId), h.sessionId)}>
                      <MessageSquare size={16} className="shrink-0" />
                      <span className="history-title"><bdi>{h.title}</bdi><small><bdi>{h.snippet}</bdi></small></span>
                      {h.archived && <span className="badge" data-tone="mute">{lang === 'ar' ? 'مؤرشفة' : 'Archived'}</span>}
                    </button>
                  ))
                )
              ) : (
                <>
                  {!shown.length && <p className="text-mute">{lang === 'ar' ? 'لا محادثات محفوظة بعد.' : 'No saved chats yet.'}</p>}
                  {activeList.map(renderRow)}
                  {archivedList.length > 0 && (
                    <details className="mt-3">
                      <summary className="t-sm text-mute" style={{ cursor: 'pointer' }}>{lang === 'ar' ? `مؤرشفة (${archivedList.length})` : `Archived (${archivedList.length})`}</summary>
                      <div className="mt-2">{archivedList.map(renderRow)}</div>
                    </details>
                  )}
                </>
              )}
            </div>
            <button className="btn btn-danger mt-2 w-full justify-center" disabled={busy || (running && mode === 'agent')} onClick={() => void wipe()}>
              <Trash2 size={14} /> {lang === 'ar' ? 'حذف كل الشاتات' : 'Delete all chats'}
            </button>
          </section>
        </div>
      )}
    </aside>
  )
}
