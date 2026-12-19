import { ArrowDown, MessageSquarePlus, PanelLeftOpen, PanelRightOpen } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { groupHistory, type History } from '@/lib/groups'
import { useStore } from '@/lib/store'
import Composer from '@/components/chat/Composer'
import StartComposer from '@/components/chat/StartComposer'
import ModelPicker from '@/components/ModelPicker'
import PermissionPicker from '@/components/PermissionPicker'
import { MessageItem, PendingAgent, TurnBlock } from '@/components/chat/items'
import { L, useLang } from '@/lib/i18n'
import type { WorkspaceLayout } from '@/components/WorkspaceRail'
import computerHeroUrl from '@/assets/computer-control-hero.png'
import logoHeroUrl from '@/assets/logo-hero.png'
import logoUrl from '@/assets/logo.png'

const WINDOW_BLOCKS = 40

export default function Chat({ railOpen, onRail, layout, onLayout, onOpenStage }: { railOpen: boolean; onRail: () => void; layout: WorkspaceLayout; onLayout?: (l: WorkspaceLayout) => void; onOpenStage?: () => void }) {
  const { lang } = useLang()
  const items = useStore((s) => s.items)
  const running = useStore((s) => s.running)
  const mode = useStore((s) => s.mode)
  const newSession = useStore((s) => s.newSession)
  const sessionId = useStore((s) => s.sessionId)
  const skillMark = useStore((s) => s.activeSkills.map((x) => x.id).join(' '))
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
  const computerMode = mode === 'agent'

  return (
    <section className={heroEmpty ? 'chat-workspace chat-workspace--empty' : 'chat-workspace'} data-mode={mode} data-skill={skillMark}>
      {(!railOpen || onOpenStage || layout === 'split') && <header className="chat-header">
        {!railOpen && <>
          <button
            type="button"
            className="icon-btn me-2"
            aria-label={L(lang, 'إظهار الشريط الجانبي', 'Show sidebar')}
            title={L(lang, 'إظهار الشريط الجانبي', 'Show sidebar')}
            onClick={onRail}
          >
            {lang === 'ar' ? <PanelRightOpen size={18} /> : <PanelLeftOpen size={18} />}
          </button>
          <button
            type="button"
            className="new-chat me-2"
            disabled={running && mode === 'agent'}
            aria-label={mode === 'agent' ? L(lang, 'شات وكيل جديد', 'New agent chat') : L(lang, 'محادثة جديدة', 'New chat')}
            title={mode === 'agent' ? L(lang, 'شات وكيل جديد', 'New agent chat') : L(lang, 'محادثة جديدة', 'New chat')}
            onClick={() => void newSession().then(() => onLayout?.('chat')).catch(() => useStore.getState().notify(L(lang, 'تعذّر فتح المحادثة', 'Could not open the conversation'), 'error'))}
          >
            <MessageSquarePlus size={14} />
          </button>
        </>}
        {layout === 'split' && <div className="ms-auto flex min-w-0 items-center gap-2">
          <PermissionPicker compact dropUp={false} />
          <ModelPicker />
        </div>}
        {onOpenStage && <button
          type="button"
          className="icon-btn ms-auto"
          aria-label={L(lang, 'فتح مساحة العمل', 'Open workspace')}
          title={L(lang, 'فتح مساحة العمل والمعاينة', 'Open the workspace and preview')}
          onClick={onOpenStage}
        >
          {lang === 'ar' ? <PanelLeftOpen size={18} /> : <PanelRightOpen size={18} />}
        </button>}
      </header>}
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
        data-tour={!heroEmpty ? "conversation-actions" : undefined}
        className={computerMode && heroEmpty ? 'chat-scroll' : 'chat-scroll grid-bg'}
      >
        {items.length > 0 && (
          <div ref={thread} className="thread mt-2" role="log" aria-label={L(lang, 'رسائل المحادثة', 'Conversation messages')} aria-live="off">
            {hiddenCount > 0 && (
              <div className="flex justify-center py-2">
                <button type="button" className="btn btn-ghost" onClick={showEarlier}>{L(lang, 'عرض الرسائل الأقدم', 'Show earlier messages')}</button>
              </div>
            )}
            {visibleBlocks.map((b, k) =>
              b.type === 'turn' ? (
                <TurnBlock key={b.id} block={b} running={running} latest={k === visibleBlocks.length - 1} regenerableId={regenerableId} />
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
            <div key={mode} className="chat-empty-hero chat-intro">
              {computerMode ? <div className="computer-intro-mark" aria-hidden="true">
                <img src={computerHeroUrl} className="computer-intro-art" width={450} height={150} alt="" draggable={false} />
              </div> : <img src={logoHeroUrl} width={64} height={64} className="chat-empty-logo" data-tour="welcome-hero" alt="" draggable={false} />}
              {computerMode && <span className="computer-intro-label">{L(lang, 'التحكم بالكمبيوتر', 'Computer control')}</span>}
              <h1 className="chat-empty-title">{computerMode ? L(lang, 'ماذا تريد أن تنجز على جهازك؟', 'What should Pilot do on your PC?') : L(lang, 'اكتب فكرتك، ودع Pilot يبنيها.', 'Describe it. Pilot builds it.')}</h1>
            </div>
          </div>
        )}
        {items.length === 0 && !heroEmpty && (
          <div className="chat-empty" role="status" aria-label={L(lang, 'محادثة فارغة', 'Empty conversation')}>
            <div key={mode} className="chat-empty-hero chat-intro">
              <div className="chat-empty-mark ai-ring" aria-hidden><img src={logoUrl} width={36} height={36} alt="" draggable={false} /></div>
              <h2 className="font-display t-xl font-bold">
                {mode === 'agent' ? L(lang, 'ماذا تريد أن تنجز على جهازك؟', 'What would you like to do on your PC?') : L(lang, 'ماذا تريد أن تبني اليوم؟', 'What would you like to build today?')}
              </h2>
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
