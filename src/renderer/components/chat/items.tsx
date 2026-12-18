import { AlertTriangle, Bot, Check, ChevronDown, CircleAlert, Copy, History, Info, RefreshCw, Sparkles, Wallet, X } from 'lucide-react'
import { confirmAction } from '@/components/ConfirmDialog'
import { Fragment, memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ChatItem } from '@shared/types'
import { Md } from '@/lib/md'
import { flowOf, formatDuration, type Block, type ToolItem } from '@/lib/groups'
import { useStore } from '@/lib/store'
import ExecutionFlow from '@/components/ExecutionFlow'
import { MissionLive, MissionReport } from '@/components/chat/MissionBar'
import ThinkPill from '@/components/ThinkPill'
import AskForm from '@/components/chat/AskForm'
import { CATS, toolMeta } from '@/lib/toolMeta'
import { L, useLang } from '@/lib/i18n'
import { parseComposerRefs } from '@shared/composerRefs'
import { nextStepsOf } from '@shared/ask'
import { MessageRefChips } from '@/components/chat/ComposerKit'
import { copyText } from '@/lib/clipboard'

export function PendingAgent() {
  const { lang } = useLang()
  return (
    <div className="pending-agent rise" role="status" aria-label={L(lang, 'الوكيل يحضّر الرد', 'Agent is preparing a reply')}>
      <span className="pending-orb"><Bot size={13} strokeWidth={1.9} /></span>
      <span className="pending-dots" aria-hidden><i /><i /><i /></span>
    </div>
  )
}

function UserText({ text }: { text: string }) {
  const { lang } = useLang()
  const [open, setOpen] = useState(false)
  const [clamped, setClamped] = useState(false)
  const ref = useRef<HTMLParagraphElement>(null)
  useLayoutEffect(() => {
    if (open) return
    const el = ref.current
    if (!el) return
    const measure = () => setClamped(el.scrollHeight > el.clientHeight + 1)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [open, text])
  return (
    <>
      <p ref={ref} dir="auto" className="message-user-text" data-clamped={!open}>
        {text}
      </p>
      {clamped && (
        <button type="button" className="message-more" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? L(lang, 'عرض أقل', 'Show less') : L(lang, 'عرض المزيد', 'Show more')}
          <ChevronDown size={11} />
        </button>
      )}
    </>
  )
}

function CreditExhausted({ item }: { item: Extract<ChatItem, { kind: 'credit_exhausted' }> }) {
  const { lang } = useLang()
  const resume = useStore((s) => s.resume)
  const [available, setAvailable] = useState(item.available)
  const [busy, setBusy] = useState(false)
  const refresh = async () => {
    setBusy(true)
    try {
      const wallet = await window.nt.account.wallet()
      setAvailable(wallet.available)
    } finally { setBusy(false) }
  }
  useEffect(() => {
    const off = window.nt.on<{ wallet: { available: number } | null }>('account:wallet-changed', (event) => {
      if (event.wallet) setAvailable(event.wallet.available)
    })
    void refresh()
    return off
  }, [])
  const checkout = async (plan: 'starter' | 'plus' | 'pro') => {
    setBusy(true)
    try { await window.nt.account.openCheckout(plan) } finally { setBusy(false) }
  }
  const canResume = item.resumable && available > 0 && !busy
  return (
    <section className="rise rounded-xl border border-brass/40 bg-brass/8 p-3" aria-label={L(lang, 'إعادة شحن الرصيد', 'Recharge credits')}>
      <div className="flex items-start gap-2">
        <Wallet size={17} className="mt-0.5 shrink-0 text-brass-hi" />
        <div className="min-w-0 flex-1">
          <strong className="t-base text-ink">{L(lang, 'انتهى الرصيد المتاح', 'Available credits are exhausted')}</strong>
          <p className="mt-1 t-xs text-mute">{L(lang, 'تم حفظ ما أُنجز. اشحن رصيدك، ثم استأنف من نفس النقطة دون إعادة تنفيذ الأدوات المكتملة.', 'Your progress was saved. Add credits, then resume from the same point without repeating completed tools.')}</p>
          <p className="mt-2 t-xs text-mute">{L(lang, 'المتاح الآن:', 'Available now:')} <strong dir="ltr" className="text-ink">{Math.max(0, available).toLocaleString()}</strong></p>
          {(item.charged !== undefined || item.unpaid !== undefined) && <p className="t-2xs text-faint">{item.charged !== undefined ? `${L(lang, 'المسوّى:', 'Charged:')} ${item.charged}` : ''}{item.unpaid ? ` · ${L(lang, 'غير مسوّى:', 'Unpaid:')} ${item.unpaid}` : ''}</p>}
          <div className="mt-3 flex flex-wrap gap-2">
            {(['starter', 'plus', 'pro'] as const).map((plan) => <button key={plan} type="button" className="btn btn-brass" disabled={busy} onClick={() => void checkout(plan)}>{plan === 'starter' ? 'Starter · 1,000' : plan === 'plus' ? 'Plus · 3,000' : 'Pro · 6,000'}</button>)}
            <button type="button" className="btn" disabled={busy} onClick={() => void refresh()}><RefreshCw size={13} className={busy ? 'spin' : undefined} /> {L(lang, 'تحديث الرصيد', 'Refresh balance')}</button>
            <button type="button" className="btn btn-brass" disabled={!canResume} onClick={() => void resume()}>{L(lang, 'استئناف العمل', 'Resume work')}</button>
          </div>
        </div>
      </div>
    </section>
  )
}

export const MessageItem = memo(function MessageItem({ item, streaming, plain, regenerable }: { item: ChatItem; streaming: boolean; plain?: boolean; regenerable?: boolean }) {
  const { lang } = useLang()
  const [copied, setCopied] = useState(false)
  const regenerate = useStore((s) => s.regenerate)
  const rewindTo = useStore((s) => s.rewindTo)
  const project = useStore((s) => s.project)
  const running = useStore((s) => s.running)
  const mode = useStore((s) => s.mode)
  const rewind = async (msgIndex: number) => {
    const ok = await confirmAction({
      title: L(lang, 'التراجع إلى هذه الرسالة', 'Rewind to this message'),
      message: project
        ? L(lang, 'ستُحذف كل الرسائل بعد هذه الرسالة. وإن وُجدت نقطة استرجاع قبلها تُستعاد ملفات المشروع إليها (مع نسخة أمان كاملة أولًا)، وإلا بقيت الملفات كما هي. ستظهر النتيجة بعد التنفيذ. لا يمكن التراجع عن الحذف.', 'All messages after this one are deleted. If a checkpoint exists before it, project files are restored to it (a full safety branch is created first); otherwise files stay as they are. The outcome is shown after running. This cannot be undone.')
        : L(lang, 'ستُحذف كل الرسائل بعد هذه الرسالة. لا يمكن التراجع عن الحذف.', 'All messages after this one are deleted. This cannot be undone.'),
      confirmLabel: L(lang, 'تراجع', 'Rewind'),
      tone: 'coral'
    })
    if (!ok) return
    await rewindTo(msgIndex, !!project).catch((e) => useStore.getState().notify(e instanceof Error ? e.message : String(e), 'error'))
  }
  const copy = async (text: string) => {
    if (await copyText(text)) setCopied(true)
    else useStore.getState().notify(L(lang, 'تعذّر النسخ إلى الحافظة', 'Could not copy to clipboard'), 'error')
  }
  useEffect(() => { if (!copied) return; const timer = setTimeout(() => setCopied(false), 1600); return () => clearTimeout(timer) }, [copied])
  switch (item.kind) {
    case 'user': {
      const refs = parseComposerRefs(item.text ?? '')
      const shown = refs.rest
      if (item.steer) return (
        <div className="message-steer rise">
          <span className="message-steer-label">{L(lang, 'توجيهك أثناء العمل', 'Your note mid-task')}</span>
          {item.images?.length ? <span className="flex flex-wrap gap-1.5">{item.images.map((src, i) => <img key={i} src={src} alt={L(lang, 'مرفق', 'Attachment')} className="max-h-16 r-2 border border-hair object-cover" />)}</span> : null}
          {shown && <UserText text={shown} />}
        </div>
      )
      return (
        <div className="message-user-wrap rise">
          <MessageRefChips skills={refs.skills} connectors={refs.connectors} />
          {(item.images?.length || shown) ? (
            <div className="message-user">
              {item.images?.length ? (
                <div className="mb-2 flex flex-wrap gap-1.5">
                  {item.images.map((src, i) => <img key={i} src={src} alt={L(lang, 'مرفق', 'Attachment')} className="max-h-32 r-2 border border-hair object-cover" />)}
                </div>
              ) : null}
              {shown && <UserText text={shown} />}
            </div>
          ) : null}
          <div className="message-meta">
            {item.at ? <span className="num t-2xs text-faint">{new Date(item.at).toLocaleTimeString(lang === 'ar' ? 'ar' : 'en', { hour: 'numeric', minute: '2-digit' })}</span> : null}
            <button
              type="button"
              className="message-action"
              title={copied ? L(lang, 'تم النسخ', 'Copied') : L(lang, 'نسخ الطلب', 'Copy request')}
              aria-label={copied ? L(lang, 'تم النسخ', 'Copied') : L(lang, 'نسخ الطلب', 'Copy request')}
              disabled={!shown}
              onClick={() => void copy(shown)}
            >
              {copied ? <Check size={12} /> : <Copy size={12} />}
            </button>
            {item.msg != null && (
              <button
                type="button"
                className="message-action"
                title={L(lang, 'التراجع إلى هذه الرسالة', 'Rewind to this message')}
                aria-label={L(lang, 'التراجع إلى هذه الرسالة', 'Rewind to this message')}
                disabled={running}
                onClick={() => void rewind(item.msg ?? 0)}
              >
                <History size={12} />
              </button>
            )}
          </div>
        </div>
      )
    }
    case 'assistant':
      if (plain) return <div className="message-plain rise"><Md text={item.text} /></div>
      return (
        <div className="message-assistant rise">
          <div className="message-label">
            <span>{streaming && item.streaming ? L(lang, 'يكتب الآن', 'Typing now') : L(lang, 'الوكيل', 'Agent')}</span>
            <span className="message-actions">
              <button className="message-action" title={copied ? L(lang, 'تم النسخ', 'Copied') : L(lang, 'نسخ الرد', 'Copy reply')} aria-label={copied ? L(lang, 'تم النسخ', 'Copied') : L(lang, 'نسخ الرد', 'Copy reply')} disabled={!item.text} onClick={() => void copy(item.text)}>
                {copied ? <Check size={12} /> : <Copy size={12} />}
              </button>
              {regenerable && mode !== 'agent' && (
                <button
                  className="message-action"
                  title={L(lang, 'إعادة توليد الرد', 'Regenerate reply')}
                  aria-label={L(lang, 'إعادة توليد الرد', 'Regenerate reply')}
                  disabled={running}
                  onClick={() => void regenerate()}
                >
                  <RefreshCw size={12} />
                </button>
              )}
            </span>
          </div>
          <div className={streaming && item.streaming ? 'cursor' : ''}><Md text={item.text} /></div>
        </div>
      )
    case 'task':
    case 'tool':
      return null
    case 'ask':
      return <AskForm item={item} />
    case 'thinking':
      return <ThinkPill item={item} />
    case 'notice': {
      const c = item.level === 'error' ? 'text-coral border-coral/35 bg-coral/8' : item.level === 'warn' ? 'text-brass-hi border-brass/35 bg-brass/8' : 'text-mute border-hair/60 bg-bg/50'
      const I = item.level === 'error' ? CircleAlert : item.level === 'warn' ? AlertTriangle : Info
      return (
        <div className={`relative rise flex items-start gap-2 rounded-lg border px-2.5 py-1.5 t-xs ${c}`}>
          <I size={13} className="mt-0.5 shrink-0" />
          <span className="whitespace-pre-wrap">{item.text}</span>
        </div>
      )
    }
    case 'credit_exhausted':
      return <CreditExhausted item={item} />
  }
})

const dismissedNextSteps = new Set<string>()

function NextSteps({ item }: { item: ToolItem }) {
  const { lang } = useLang()
  const send = useStore((s) => s.send)
  const [hidden, setHidden] = useState(() => dismissedNextSteps.has(item.id))
  const steps = useMemo(() => nextStepsOf(item.input), [item.input])
  if (hidden || item.status !== 'ok' || !steps.length) return null
  const close = () => {
    dismissedNextSteps.add(item.id)
    setHidden(true)
  }
  return (
    <div className="next-steps rise" role="group" aria-label={L(lang, 'الخطوات التالية المقترحة', 'Suggested next steps')}>
      <Sparkles size={14} strokeWidth={2} className="next-steps-icon" aria-hidden />
      <div className="next-steps-list">
        {steps.map((step, k) => (
          <button
            key={step.label}
            type="button"
            dir="auto"
            title={step.prompt}
            className={`btn next-step${k === 0 ? ' btn-brass' : ''}`}
            onClick={() => {
              close()
              void send(step.prompt)
            }}
          >
            {step.label}
          </button>
        ))}
      </div>
      <button type="button" className="next-steps-close" aria-label={L(lang, 'إخفاء الاقتراحات', 'Dismiss suggestions')} title={L(lang, 'ليس الآن', 'Not now')} onClick={close}>
        <X size={14} />
      </button>
    </div>
  )
}

export const TurnBlock = memo(function TurnBlock({ block, running, latest, regenerableId }: { block: Extract<Block, { type: 'turn' }>; running: boolean; latest: boolean; regenerableId: string | null }) {
  const { lang } = useLang()
  const [open, setOpen] = useState(false)
  const flow = useMemo(() => flowOf(block.work), [block.work])
  const tools = flow.reduce((n, e) => n + (e.type === 'row' && e.row.type === 'tool' ? 1 : 0), 0)
  const errCount = flow.reduce((n, e) => n + (e.type === 'row' && e.row.type === 'tool' && e.row.item.status === 'error' ? 1 : 0), 0)
  const hasExec = flow.some((e) => e.type !== 'item')
  const usedTools = useMemo(() => {
    const names = new Set<string>()
    for (const e of flow) if (e.type === 'row' && e.row.type === 'tool') names.add(e.row.item.name)
    return [...names].slice(0, 5).map((name) => toolMeta(name, {}))
  }, [flow])
  useEffect(() => { if (!block.live) setOpen(false) }, [block.live])
  const itemNode = (item: ChatItem, plain: boolean) => (
    <MessageItem item={item} plain={plain} streaming={running} regenerable={item.kind === 'assistant' && item.id === regenerableId} />
  )
  const tail = (
    <>
      {block.tail ? itemNode(block.tail, false) : null}
      {latest && !running && block.next ? <NextSteps item={block.next} /> : null}
    </>
  )

  if (!hasExec) {
    return (
      <div className="turn">
        {flow.map((e) => (e.type === 'item' ? <Fragment key={e.item.id}>{itemNode(e.item, false)}</Fragment> : null))}
        {tail}
      </div>
    )
  }
  if (tools === 0) {
    return (
      <div className="turn">
        <ExecutionFlow entries={flow} live={block.live} renderItem={(item) => itemNode(item, true)} />
        {tail}
      </div>
    )
  }
  const bodyId = `turn-${block.id}`
  if (block.live) {
    return (
      <div className="turn">
        <div id={bodyId} role="region" aria-label={L(lang, 'سجل العمل', 'Work log')} className="turn-body">
          <ExecutionFlow entries={flow} live renderItem={(item) => itemNode(item, true)} />
        </div>
        <MissionLive flow={flow} />
        {tail}
      </div>
    )
  }
  return (
    <div className="turn">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={bodyId}
        className="turn-head flex w-fit max-w-full items-center gap-3 text-start"
      >
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="turn-tag t-sm font-semibold text-ink">{errCount > 0 ? L(lang, 'تفاصيل العمل', 'Work details') : L(lang, 'أُنجز العمل', 'Work done')}</span>
          <span className="turn-tag t-xs"><span className="num">{tools}</span> {tools === 1 ? L(lang, 'أداة', 'tool') : L(lang, 'أدوات', 'tools')}</span>
          <span className="turn-tag turn-icons t-xs flex items-center gap-1">
            {usedTools.map((m, i) => {
              const Icon = m.icon
              return <Icon key={i} size={12} strokeWidth={2} style={{ color: CATS[m.cat].color }} aria-hidden />
            })}
          </span>
          {block.ms > 0 && <span className="turn-tag turn-time num t-2xs">{formatDuration(block.ms)}</span>}
          {errCount > 0 ? (
            <span className="turn-tag t-xs" style={{ color: 'var(--danger)' }}>
              <span className="num">{errCount}</span> {errCount === 1 ? L(lang, 'خطأ', 'error') : L(lang, 'أخطاء', 'errors')}
            </span>
          ) : null}
        </span>
        <ChevronDown size={16} className={`shrink-0 text-sky transition ${open ? 'rotate-180' : ''}`} />
      </button>
      <MissionReport flow={flow} />
      {open && (
        <div id={bodyId} role="region" aria-label={L(lang, 'سجل العمل', 'Work log')} className="turn-body">
          <ExecutionFlow entries={flow} live={false} renderItem={(item) => itemNode(item, true)} />
        </div>
      )}
      {tail}
    </div>
  )
})
