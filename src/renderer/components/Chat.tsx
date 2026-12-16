import { ArrowDown, Layers3, MessageSquarePlus, PanelLeftClose, PanelLeftOpen } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { groupHistory, type History } from '@/lib/groups'
import { useStore } from '@/lib/store'
import ModelPicker from '@/components/ModelPicker'
import PermissionPicker from '@/components/PermissionPicker'
import Composer from '@/components/chat/Composer'
import StartComposer from '@/components/chat/StartComposer'
import { MessageItem, PendingAgent, TurnBlock } from '@/components/chat/items'
import { L, useLang } from '@/lib/i18n'
import type { WorkspaceLayout } from '@/components/WorkspaceRail'
import logoHeroUrl from '@/assets/logo-hero.png'

const WINDOW_BLOCKS = 40

export default function Chat({ railOpen, onRail, layout, onLayout }: { railOpen: boolean; onRail: () => void; layout: WorkspaceLayout; onLayout?: (l: WorkspaceLayout) => void }) {
  const { lang } = useLang()
  const items = useStore((s) => s.items)
  const running = useStore((s) => s.running)
  const mode = useStore((s) => s.mode)
  const newSession = useStore((s) => s.newSession)
  const sessionId = useStore((s) => s.sessionId)
  const activeSkill = useStore((s) => s.activeSkill)
  const [away, setAway] = useState(false)
  const [composerH, setComposerH] = useState(140)
  const [extraBlocks, setExtraBlocks] = useState(0)
  const composerWrap = useRef<HTMLDivElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const thread = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const raf = useRef(0)
  const gestureAt = useRef(0)
  const dragging = useRef(false)
  const historyCache = useRef<History | null>(null)

  const history = useMemo(() => {
    const next = groupHistory(items, running, historyCache.current)
    historyCache.current = next
    return next
  }, [items, running])
  const blocks = history.blocks
  const visibleCount = WINDOW_BLOCKS + extraBlocks
  const hiddenCount = Math.max(0, blocks.length - visibleCount)
  const visibleBlocks = hiddenCount > 0 ? blocks.slice(blocks.length - visibleCount) : blocks

  const regenerableId = useMemo(() => {
    if (mode === 'agent') return null
    let lastUser = -1
    for (let k = blocks.length - 1; k >= 0; k--) {
      const b = blocks[k]
      if (b.type === 'item' && b.item.kind === 'user') { lastUser = k; break }
    }
    if (lastUser < 0) return null
    for (let k = lastUser + 1; k < blocks.length; k++) {
      const b = blocks[k]
      if (b.type === 'item') {
        if (b.item.kind === 'assistant') return b.item.id
        continue
      }
      if (b.tail && b.tail.kind === 'assistant') return b.tail.id
    }
    return null
  }, [blocks, mode])

  const pending = useMemo(() => {
    if (!running) return false
    return !items.some((i) =>
      ((i.kind === 'assistant' || i.kind === 'thinking') && i.streaming) ||
      (i.kind === 'tool' && i.status === 'running') ||
      (i.kind === 'ask' && i.answered == null))
  }, [items, running])

  const toBottom = useCallback(() => {
    const el = box.current
    if (!el || !stick.current) return
    el.scrollTop = el.scrollHeight
  }, [])

  const showEarlier = () => {
    const el = box.current
    const prevHeight = el?.scrollHeight ?? 0
    setExtraBlocks((v) => v + WINDOW_BLOCKS)
    if (el) requestAnimationFrame(() => { el.scrollTop += el.scrollHeight - prevHeight })
  }

  useLayoutEffect(() => {
    stick.current = true
    setAway(false)
    setExtraBlocks(0)
    if (box.current) box.current.scrollTop = box.current.scrollHeight
  }, [sessionId])

  useEffect(() => {
    const el = box.current
    if (!el) return
    const ro = new ResizeObserver(() => {
      if (!stick.current || raf.current) return
      raf.current = requestAnimationFrame(() => {
        raf.current = 0
        toBottom()
      })
    })
    ro.observe(el)
    if (thread.current) ro.observe(thread.current)
    return () => {
      ro.disconnect()
      if (raf.current) cancelAnimationFrame(raf.current)
      raf.current = 0
    }
  }, [toBottom, items.length === 0])

  useEffect(() => {
    if (!stick.current) return
    toBottom()
  }, [items.length, running, toBottom])

  useEffect(() => {
    const el = composerWrap.current
    if (!el) return
    const ro = new ResizeObserver(() => setComposerH(el.offsetHeight))
    ro.observe(el)
    setComposerH(el.offsetHeight)
    return () => ro.disconnect()
  }, [])

  const heroEmpty = items.length === 0 && layout === 'chat'

  return (
    <section className={heroEmpty ? 'chat-workspace chat-workspace--empty' : 'chat-workspace'} data-skill={activeSkill?.id ?? ''}>
      <header className="chat-header">
        <button
          type="button"
          className="icon-btn me-2"
          data-active={railOpen}
          aria-pressed={railOpen}
          aria-label={railOpen ? L(lang, 'إخفاء الشريط الجانبي', 'Hide sidebar') : L(lang, 'إظهار الشريط الجانبي', 'Show sidebar')}
          title={railOpen ? L(lang, 'إخفاء الشريط الجانبي واستعادة المساحة', 'Hide the sidebar and reclaim space') : L(lang, 'إظهار الشريط الجانبي', 'Show the sidebar')}
          onClick={onRail}
        >
          {railOpen ? <PanelLeftClose size={18} /> : <PanelLeftOpen size={18} />}
        </button>
        <button
          type="button"
          className="new-chat me-2"
          disabled={running && mode === 'agent'}
          aria-label={mode === 'agent' ? L(lang, 'شات وكيل جديد', 'New agent chat') : L(lang, 'محادثة جديدة', 'New chat')}
          title={mode === 'agent' ? L(lang, 'شات وكيل جديد', 'New agent chat') : L(lang, 'محادثة جديدة', 'New chat')}
          onClick={() => void newSession().catch(() => useStore.getState().notify(L(lang, 'تعذّر فتح المحادثة', 'Could not open the conversation'), 'error'))}
        >
          <MessageSquarePlus size={14} />
        </button>
        <span className="flex-1" />
        {!heroEmpty && (
          <div className="flex items-center gap-2">
            <PermissionPicker />
            <ModelPicker />
          </div>
        )}
      </header>
      <div
        ref={box}
        onWheel={() => { gestureAt.current = Date.now() }}
        onTouchMove={() => { gestureAt.current = Date.now() }}
        onKeyDown={() => { gestureAt.current = Date.now() }}
        onPointerDown={() => { dragging.current = true }}
        onPointerUp={() => { dragging.current = false }}
        onPointerCancel={() => { dragging.current = false }}
        onScroll={(e) => {
          const el = e.currentTarget
          const isNearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 64
          if (isNearBottom) {
            stick.current = true
            setAway(false)
            return
          }
          const byUser = dragging.current || Date.now() - gestureAt.current < 600
          if (byUser) {
            stick.current = false
            setAway(true)
          } else if (stick.current) {
            toBottom()
          }
        }}
        className="chat-scroll grid-bg"
      >
        {items.length > 0 && (
          <div ref={thread} className="thread mt-2" role="log" aria-label={L(lang, 'رسائل المحادثة', 'Conversation messages')} aria-live="off">
            {hiddenCount > 0 && (
              <div className="flex justify-center py-2">
                <button type="button" className="btn btn-ghost" onClick={showEarlier}>{L(lang, 'عرض الرسائل الأقدم', 'Show earlier messages')}</button>
              </div>
            )}
            {visibleBlocks.map((b) =>
              b.type === 'turn' ? (
                <TurnBlock key={b.id} block={b} running={running} regenerableId={regenerableId} />
              ) : (
                <MessageItem
                  key={b.item.id}
                  item={b.item}
                  streaming={b.item.kind === 'assistant' ? running : false}
                  regenerable={b.item.kind === 'assistant' && b.item.id === regenerableId}
                />
              )
            )}
            {pending && <PendingAgent />}
          </div>
        )}
        {items.length === 0 && heroEmpty && (
          <div className="chat-empty">
            <div className="chat-empty-hero">
              <img src={logoHeroUrl} width={160} height={160} className="chat-empty-logo" alt="" draggable={false} />
            </div>
          </div>
        )}
        {items.length === 0 && !heroEmpty && (
          <div className="chat-empty" role="status" aria-label={L(lang, 'محادثة فارغة', 'Empty conversation')}>
            <div className="chat-empty-hero chat-intro">
              <div className="chat-empty-mark ai-ring" aria-hidden><Layers3 size={26} strokeWidth={1.2} /></div>
              <h2 className="font-display t-xl font-bold">
                {mode === 'agent' ? L(lang, 'ماذا تريد أن تنجز على جهازك؟', 'What would you like to do on your PC?') : L(lang, 'ماذا تريد أن تبني اليوم؟', 'What would you like to build today?')}
              </h2>
              <p className="t-sm text-mute">
                {mode === 'agent'
                  ? L(lang, 'صِف المهمة والتطبيق الذي تريد العمل فيه. يمكنك متابعة الخطوات وإيقافها في أي وقت.', 'Describe the task and the app to use. You can follow each step and stop at any time.')
                  : L(lang, 'صِف فكرتك أو اختر مشروعًا من أسفل المحادثة. ستظهر هنا خطوات العمل وتغييرات الملفات.', 'Describe your idea or pick a project below. Follow the steps and review file changes here.')}
              </p>
            </div>
          </div>
        )}
      </div>
      {away && (
        <button
          type="button"
          className="back-to-latest"
          style={{ bottom: composerH + 10 }}
          aria-label={L(lang, 'العودة إلى آخر رسالة', 'Back to latest message')}
          title={L(lang, 'العودة إلى آخر رسالة', 'Back to latest message')}
          onClick={() => {
            stick.current = true
            setAway(false)
            toBottom()
          }}
        >
          <ArrowDown size={16} />
        </button>
      )}
      <div ref={composerWrap}>
        {heroEmpty ? <StartComposer sessionId={sessionId} onLayout={onLayout} /> : <Composer sessionId={sessionId} wide={layout === 'chat'} onLayout={onLayout} />}
      </div>
    </section>
  )
}
