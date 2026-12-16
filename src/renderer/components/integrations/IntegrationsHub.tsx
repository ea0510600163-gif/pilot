import { ChevronDown, LoaderCircle, Plug, RefreshCw, Search, Unplug } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { CustomMcpInfo, IntegrationState, IntegrationStatus, McpImportSource } from '@shared/types'
import { CATEGORIES, PLATFORMS, PLATFORM_IDS } from '@shared/integrations'
import { useStore } from '@/lib/store'
import { L, useLang } from '@/lib/i18n'
import { PlatformIcon, platformAccent } from '@/lib/platforms'
import { confirmAction } from '@/components/ConfirmDialog'
import { maskSecrets } from '@/lib/redact'
import Modal from '@/components/overlays/Modal'

const STATUS: Record<IntegrationStatus, { ar: string; en: string }> = {
  connected: { ar: 'متصل', en: 'Connected' },
  connecting: { ar: 'جارٍ الربط', en: 'Connecting' },
  disconnected: { ar: 'غير متصل', en: 'Not connected' },
  error: { ar: 'خطأ', en: 'Error' }
}

const time = (ts: number, lang: 'ar' | 'en') =>
  new Date(ts).toLocaleTimeString(lang === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })

function ConnectorRow({ state }: { state: IntegrationState }) {
  const { lang } = useLang()
  const connect = useStore((s) => s.connectIntegration)
  const submitToken = useStore((s) => s.submitIntegrationToken)
  const submitClient = useStore((s) => s.submitIntegrationClient)
  const cancel = useStore((s) => s.cancelIntegration)
  const disconnect = useStore((s) => s.disconnectIntegration)
  const refresh = useStore((s) => s.refreshIntegration)
  const notify = useStore((s) => s.notify)
  const [token, setToken] = useState('')
  const [clientId, setClientId] = useState('')
  const [clientSecret, setClientSecret] = useState('')
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState(false)
  const [toolsOpen, setToolsOpen] = useState(false)
  const platform = PLATFORMS[state.id]
  const accent = platformAccent(state.id)
  const status = STATUS[state.status]

  useEffect(() => {
    if (state.status === 'connecting' || state.status === 'error' || state.needsToken || state.needsClient) setOpen(true)
  }, [state.status, state.needsToken, state.needsClient])

  useEffect(() => {
    if (state.status !== 'connecting') setToken('')
  }, [state.status])

  const run = async (action: () => Promise<void>, failure: string, afterSuccess?: () => void) => {
    if (busy) return
    setBusy(true)
    try {
      await action()
      afterSuccess?.()
    } catch (e) {
      notify(`${failure}: ${e instanceof Error ? e.message : String(e)}`, 'error')
    } finally {
      setBusy(false)
    }
  }

  const askDisconnect = async () => {
    const ok = await confirmAction({
      title: L(lang, `فصل حساب ${platform.name.ar}`, `Disconnect ${platform.name.en}`),
      message: L(
        lang,
        'سيُحذف التفويض المحفوظ على هذا الجهاز وتُزال أدوات الموصل من الوكيل. يمكنك الربط مجددًا في أي وقت.',
        'The authorization saved on this machine is deleted and the connector tools are removed from the agent. You can connect again anytime.'
      ),
      confirmLabel: L(lang, 'فصل الحساب', 'Disconnect'),
      tone: 'coral'
    })
    if (ok) await run(() => disconnect(state.id), L(lang, 'تعذّر فصل الحساب', 'Could not disconnect'))
  }

  const canSubmitClient = clientId.trim().length > 0 && clientSecret.trim().length > 0

  return (
    <article className="int-item" data-status={state.status} data-open={open}>
      <button type="button" className="int-summary" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className="int-icon" style={{ color: accent }}>
          <PlatformIcon id={state.id} size={17} />
        </span>
        <span className="int-name">{platform.name[lang]}</span>
        {state.status !== 'disconnected' && (
          <span className="int-dot" data-status={state.status} title={status[lang]} aria-label={status[lang]}>
            {state.status === 'connecting' && <LoaderCircle size={9} className="spin" />}
          </span>
        )}
        <ChevronDown size={15} className="int-chevron" />
      </button>

      {open && (
        <div className="int-body">
          <div className="int-body-head">
            <p className="int-desc">{platform.description[lang]}</p>
            <span className="int-status" data-status={state.status}>
              {state.status === 'connecting' && <LoaderCircle size={11} className="spin" />}
              {status[lang]}
            </span>
          </div>

          <div className="int-chips">
            {platform.capabilities.map((c) => (
              <span key={c.en} className="int-chip">{c[lang]}</span>
            ))}
          </div>

          <p className="int-auth">
            <strong>{platform.auth[lang]}</strong>
            <span aria-hidden>·</span>
            {platform.authDetail[lang]}
          </p>

          {state.account && (
            <p className="int-account">
              <span>{L(lang, 'الحساب', 'Account')}</span>
              <strong dir="auto">{state.account}</strong>
            </p>
          )}

          {state.status === 'connecting' && state.pending && (
            <div className="int-pending">
              <p>{L(lang, 'أدخل هذا الرمز في الصفحة التي فُتحت في المتصفح:', 'Enter this code on the page opened in your browser:')}</p>
              <p className="int-code" dir="ltr">{state.pending.userCode}</p>
            </div>
          )}

          {state.status === 'connecting' && !state.pending && !state.needsToken && !state.needsClient && (
            <div className="int-pending">
              <p>{L(lang, 'أكمل التفويض في المتصفح ثم عد إلى هنا — سيتم التفعيل تلقائيًا.', 'Finish the authorization in your browser and come back — it activates automatically.')}</p>
            </div>
          )}

          {state.needsToken && (
            <div className="int-pending">
              <p>{L(lang, 'الصق مفتاح الوصول أو التوكن الخاص بالحساب هنا:', 'Paste the account access key or token here:')}</p>
              <input
                className="field mono"
                dir="ltr"
                type="password"
                disabled={busy}
                value={token}
                placeholder={L(lang, 'الصق التوكن هنا', 'Paste the token here')}
                onChange={(e) => setToken(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && token.trim() && void run(() => submitToken(state.id, token), L(lang, 'تعذّر التحقق من التوكن', 'Could not verify the token'), () => setToken(''))}
              />
            </div>
          )}

          {state.status === 'connected' && platform.authKind === 'api-key' && platform.optionalToken && (
            <div className="int-pending">
              <p>{L(lang, 'مفتاح API اختياري لرفع الحدود — الصقه هنا إن أردت.', 'Optional API key for higher limits — paste it here if you want.')}</p>
              <input
                className="field mono"
                dir="ltr"
                type="password"
                disabled={busy}
                value={token}
                placeholder={L(lang, 'الصق التوكن هنا', 'Paste the token here')}
                onChange={(e) => setToken(e.target.value)}
              />
              <button className="btn" disabled={busy || !token.trim()} onClick={() => void run(() => submitToken(state.id, token), L(lang, 'تعذّر التحقق من التوكن', 'Could not verify the token'), () => setToken(''))}>
                {L(lang, 'حفظ المفتاح', 'Save key')}
              </button>
            </div>
          )}

          {state.needsClient && (
            <div className="int-pending">
              <p>{L(lang, 'هذا الموصل يحتاج تطبيق OAuth خاصًا بك: أدخل Client ID وClient Secret.', 'This connector needs your own OAuth app: enter the Client ID and Client Secret.')}</p>
              {state.redirectUri && (
                <>
                  <p>{L(lang, 'إن كان تطبيق OAuth يتطلب عنوان عودة، سجّل هذا العنوان:', 'If your OAuth app requires a redirect URI, register this one:')}</p>
                  <code className="int-redirect" dir="ltr">{state.redirectUri}</code>
                </>
              )}
              <input
                className="field mono"
                dir="ltr"
                disabled={busy}
                value={clientId}
                placeholder="Client ID"
                onChange={(e) => setClientId(e.target.value)}
              />
              <input
                className="field mono"
                dir="ltr"
                type="password"
                disabled={busy}
                value={clientSecret}
                placeholder="Client Secret"
                onChange={(e) => setClientSecret(e.target.value)}
              />
            </div>
          )}

          {state.status === 'error' && state.detail && <p className="int-error">{maskSecrets(state.detail ?? '')}</p>}

          <footer className="int-actions">
            {state.status === 'disconnected' && (
              <button className="btn btn-brass" disabled={busy} onClick={() => void run(() => connect(state.id), L(lang, 'تعذّر بدء الربط', 'Could not start connecting'))}>
                <Plug size={14} /> {L(lang, 'ربط', 'Connect')}
              </button>
            )}
            {state.status === 'connecting' && (
              <>
                {state.needsToken && (
                  <button className="btn btn-brass" disabled={busy || !token.trim()} onClick={() => void run(() => submitToken(state.id, token), L(lang, 'تعذّر التحقق من التوكن', 'Could not verify the token'), () => setToken(''))}>
                    {L(lang, 'تحقق وربط', 'Verify and connect')}
                  </button>
                )}
                {state.needsClient && (
                  <button className="btn btn-brass" disabled={busy || !canSubmitClient} onClick={() => void run(() => submitClient(state.id, clientId, clientSecret), L(lang, 'تعذّر متابعة الربط', 'Could not continue connecting'), () => setClientSecret(''))}>
                    {L(lang, 'متابعة الربط', 'Continue')}
                  </button>
                )}
                <button className="btn btn-ghost" disabled={busy} onClick={() => void run(() => cancel(state.id), L(lang, 'تعذّر إلغاء الربط', 'Could not cancel'))}>
                  {L(lang, 'إلغاء', 'Cancel')}
                </button>
              </>
            )}
            {state.status === 'connected' && (
              <>
                <button className="btn" disabled={busy} onClick={() => void run(() => refresh(state.id), L(lang, 'تعذّر تحديث الأدوات', 'Could not refresh tools'))}>
                  <RefreshCw size={14} /> {L(lang, 'تحديث الأدوات', 'Refresh tools')}
                </button>
                <button className="btn btn-ghost" disabled={busy} onClick={() => void run(() => connect(state.id), L(lang, 'تعذّر إعادة التوثيق', 'Could not re-authenticate'))}>
                  {L(lang, 'إعادة التوثيق', 'Re-authenticate')}
                </button>
                <button className="btn btn-danger" disabled={busy} onClick={() => void askDisconnect()}>
                  <Unplug size={14} /> {L(lang, 'فصل', 'Disconnect')}
                </button>
              </>
            )}
            {state.status === 'error' && (
              <>
                <button className="btn btn-brass" disabled={busy} onClick={() => void run(() => connect(state.id), L(lang, 'تعذّرت إعادة المحاولة', 'Could not retry'))}>
                  <Plug size={14} /> {L(lang, 'إعادة المحاولة', 'Retry')}
                </button>
                <button className="btn btn-danger" disabled={busy} onClick={() => void askDisconnect()}>
                  <Unplug size={14} /> {L(lang, 'فصل', 'Disconnect')}
                </button>
              </>
            )}
          </footer>

          {(state.tools.length > 0 || state.operations.length > 0) && (
            <div className="int-extra">
              <button type="button" className="int-extra-toggle" aria-expanded={toolsOpen} onClick={() => setToolsOpen((v) => !v)}>
                <span>
                  {L(lang, 'الأدوات والعمليات', 'Tools and operations')} (<span className="num">{state.tools.length}</span> / <span className="num">{state.operations.length}</span>)
                </span>
                <ChevronDown size={13} className={`transition ${toolsOpen ? 'rotate-180' : ''}`} />
              </button>
              {toolsOpen && (
                <div className="int-extra-body">
                  {state.tools.length > 0 && (
                    <ul className="int-tools">
                      {state.tools.map((tool) => (
                        <li key={tool.name}>
                          <span className="int-tool-title" dir="auto">{tool.title}</span>
                          <span className="int-tool-kind" data-kind={tool.readOnly ? 'read' : 'write'}>
                            {tool.readOnly ? L(lang, 'قراءة', 'Read') : L(lang, 'تعديل', 'Write')}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {state.operations.length > 0 && (
                    <ul className="int-ops">
                      {state.operations.slice(0, 12).map((op) => (
                        <li key={op.id} data-ok={op.ok}>
                          <span className="num mono t-2xs">{time(op.at, lang)}</span>
                          <span className="min-w-0 flex-1 truncate" dir="auto">{op.title}</span>
                          <span className="num t-2xs">{op.ms < 1000 ? `${op.ms}ms` : `${(op.ms / 1000).toFixed(1)}s`}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </article>
  )
}

function CustomMcpsSection() {
  const { lang } = useLang()
  const notify = useStore((s) => s.notify)
  const [list, setList] = useState<CustomMcpInfo[]>([])
  const [name, setName] = useState('')
  const [transport, setTransport] = useState<'http' | 'stdio'>('http')
  const [url, setUrl] = useState('')
  const [command, setCommand] = useState('')
  const [argsText, setArgsText] = useState('')
  const [envText, setEnvText] = useState('')
  const [headersText, setHeadersText] = useState('')
  const [busy, setBusy] = useState(false)
  const [removing, setRemoving] = useState<string | null>(null)
  const [sources, setSources] = useState<McpImportSource[] | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [importTarget, setImportTarget] = useState<'global' | 'project'>('global')
  const [importBusy, setImportBusy] = useState(false)
  const [importNote, setImportNote] = useState('')

  const load = (showError = false) => {
    void window.nt.integrations.listCustom().then(setList).catch(() => {
      if (showError) notify(L(lang, 'تعذّر تحميل قائمة الموصلات المخصصة', 'Could not load custom connectors'), 'error')
    })
  }
  useEffect(() => {
    load(true)
    const off = window.nt.on('integrations:changed', () => load())
    return off
  }, [])

  const parseRecord = (text: string): Record<string, string> | undefined => {
    const out: Record<string, string> = {}
    for (const line of text.split(/\r?\n/)) {
      const t = line.trim()
      if (!t) continue
      const idx = t.indexOf('=')
      if (idx <= 0) continue
      out[t.slice(0, idx).trim()] = t.slice(idx + 1).trim()
    }
    return Object.keys(out).length ? out : undefined
  }

  const parseArgs = (text: string): string[] => {
    const out: string[] = []
    let cur = ''
    let quote = ''
    let escaped = false
    let started = false
    for (const ch of text) {
      if (escaped) { cur += ch; escaped = false; continue }
      if (ch === '\\' && quote === '"') { escaped = true; continue }
      if (quote) {
        if (ch === quote) quote = ''
        else cur += ch
        continue
      }
      if (ch === '"' || ch === "'") { quote = ch; started = true; continue }
      if (/\s/.test(ch)) {
        if (started || cur) { out.push(cur); cur = ''; started = false }
        continue
      }
      cur += ch
      started = true
    }
    if (escaped) cur += '\\'
    if (started || cur) out.push(cur)
    return out
  }

  const canAdd = name.trim().length > 0 && (transport === 'http' ? url.trim().length > 0 : command.trim().length > 0)

  const add = async () => {
    if (busy || !canAdd) return
    setBusy(true)
    try {
      const args = parseArgs(argsText)
      const updated = await window.nt.integrations.addCustom({
        name: name.trim(),
        transport,
        url: transport === 'http' ? url.trim() : undefined,
        headers: transport === 'http' ? parseRecord(headersText) : undefined,
        command: transport === 'stdio' ? command.trim() : undefined,
        args: transport === 'stdio' ? args : undefined,
        env: transport === 'stdio' ? parseRecord(envText) : undefined
      })
      setList(updated)
      setName('')
      setUrl('')
      setCommand('')
      setArgsText('')
      setEnvText('')
      setHeadersText('')
      notify(L(lang, 'أُضيف الموصل المخصص وبدأ الربط.', 'Custom connector added; connecting.'), 'info')
    } catch (e) {
      notify(`${L(lang, 'تعذّرت إضافة الموصل', 'Could not add connector')}: ${e instanceof Error ? e.message : String(e)}`, 'error')
    } finally {
      setBusy(false)
    }
  }

  const remove = async (slug: string, display: string) => {
    if (removing) return
    setRemoving(slug)
    try {
      const ok = await confirmAction({
        title: L(lang, `حذف الموصل «${display}»`, `Delete connector "${display}"`),
        message: L(lang, 'ستُحذف إعدادات الخادم المحفوظة وتُزال أدواته من الوكيل نهائيًا. يمكنك إضافته مجددًا في أي وقت.', 'The saved server settings are deleted and its tools are removed from the agent permanently. You can add it again anytime.'),
        confirmLabel: L(lang, 'حذف', 'Delete'),
        tone: 'coral'
      })
      if (!ok) return
      setList(await window.nt.integrations.removeCustom(slug))
    } catch (e) {
      notify(`${L(lang, 'تعذّر حذف الموصل', 'Could not delete connector')}: ${e instanceof Error ? e.message : String(e)}`, 'error')
    } finally {
      setRemoving(null)
    }
  }

  const scanImports = async () => {
    setImportBusy(true)
    try {
      const found = await window.nt.integrations.scanMcpImports()
      setSources(found)
      setSelected(new Set())
      setImportNote(found.length ? '' : L(lang, 'لم تُعثر على إعدادات MCP في أي تطبيق آخر على هذا الجهاز.', 'No MCP settings found in any other app on this machine.'))
    } catch (e) {
      notify(`${L(lang, 'تعذّر فحص إعدادات MCP', 'Could not scan MCP settings')}: ${e instanceof Error ? e.message : String(e)}`, 'error')
    } finally {
      setImportBusy(false)
    }
  }

  const runImport = async () => {
    if (importBusy || !selected.size) return
    setImportBusy(true)
    try {
      const selections = [...selected].map((key) => {
        const [sourceId, name] = key.split('\n')
        return { sourceId, name }
      })
      const res = await window.nt.integrations.importMcpServers(selections, importTarget)
      load()
      const parts: string[] = []
      if (res.imported.length) parts.push(L(lang, `استُوردت: ${res.imported.join('، ')}`, `Imported: ${res.imported.join(', ')}`))
      if (res.skipped.length) parts.push(L(lang, `تُركت (موجودة مسبقًا): ${res.skipped.map((x) => x.name).join('، ')}`, `Skipped (already exists): ${res.skipped.map((x) => x.name).join(', ')}`))
      if (res.failed.length) parts.push(L(lang, `فشلت: ${res.failed.map((x) => `${x.name} (${x.error})`).join('، ')}`, `Failed: ${res.failed.map((x) => `${x.name} (${x.error})`).join(', ')}`))
      const note = parts.join(' · ') || L(lang, 'لا شيء للاستيراد.', 'Nothing to import.')
      await scanImports()
      setImportNote(note)
    } catch (e) {
      notify(`${L(lang, 'تعذّر الاستيراد', 'Could not import')}: ${e instanceof Error ? e.message : String(e)}`, 'error')
    } finally {
      setImportBusy(false)
    }
  }

  const togglePick = (key: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  return (
    <section className="int-group">
      <h3 className="int-group-title">
        {L(lang, 'خادمات MCP مخصصة', 'Custom MCP servers')}
        <span className="num">{list.length}</span>
      </h3>
      <div className="int-rows">
        {list.map((m) => (
          <article key={m.slug} className="int-item" data-status={m.status}>
            <div className="int-summary" style={{ cursor: 'default' }}>
              <span className="int-icon"><Plug size={17} /></span>
              <span className="int-name">{m.name}</span>
              <span className="int-status" data-status={m.status}>{STATUS[m.status][lang]}</span>
              <span className="num t-2xs text-faint">{m.tools.length} {L(lang, 'أداة', 'tools')}</span>
              <button type="button" className="btn btn-ghost" disabled={removing !== null} onClick={() => void remove(m.slug, m.name)}>
                <Unplug size={13} /> {L(lang, 'حذف', 'Remove')}
              </button>
            </div>
            <p className="int-desc" dir="auto">{m.transport === 'http' ? m.url : `${m.command ?? ''}`}{m.detail ? ` — ${maskSecrets(m.detail)}` : ''}</p>
          </article>
        ))}
      </div>
      <div className="int-body" style={{ marginTop: 8 }}>
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1">
            <span className="t-2xs text-faint">{L(lang, 'الاسم', 'Name')}</span>
            <input className="field" value={name} onChange={(e) => setName(e.target.value)} placeholder="My MCP server" />
          </label>
          <label className="flex flex-col gap-1">
            <span className="t-2xs text-faint">{L(lang, 'النقل', 'Transport')}</span>
            <select className="field" value={transport} onChange={(e) => setTransport(e.target.value === 'stdio' ? 'stdio' : 'http')}>
              <option value="http">HTTP</option>
              <option value="stdio">stdio</option>
            </select>
          </label>
          {transport === 'http' ? (
            <>
              <label className="flex min-w-52 flex-1 flex-col gap-1">
                <span className="t-2xs text-faint">{L(lang, 'رابط الخادم', 'Server URL')}</span>
                <input className="field mono" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/mcp" dir="ltr" />
              </label>
              <label className="flex min-w-44 flex-1 flex-col gap-1">
                <span className="t-2xs text-faint">{L(lang, 'الترويسات KEY=value لكل سطر (اختياري)', 'Headers KEY=value per line (optional)')}</span>
                <textarea className="field mono" rows={2} value={headersText} onChange={(e) => setHeadersText(e.target.value)} placeholder="Authorization=Bearer …" dir="ltr" />
              </label>
            </>
          ) : (
            <>
              <label className="flex min-w-44 flex-1 flex-col gap-1">
                <span className="t-2xs text-faint">{L(lang, 'الأمر', 'Command')}</span>
                <input className="field mono" value={command} onChange={(e) => setCommand(e.target.value)} placeholder="npx" dir="ltr" />
              </label>
              <label className="flex min-w-36 flex-1 flex-col gap-1">
                <span className="t-2xs text-faint">{L(lang, 'الحجج (مسافة بينها، وعلامات التنصيص تحفظ المسافات)', 'Args (space-separated, quotes preserve spaces)')}</span>
                <input className="field mono" value={argsText} onChange={(e) => setArgsText(e.target.value)} placeholder="-y @modelcontextprotocol/server-filesystem /path/to/dir" dir="ltr" />
              </label>
              <label className="flex min-w-36 flex-1 flex-col gap-1">
                <span className="t-2xs text-faint">{L(lang, 'البيئة KEY=value لكل سطر', 'Env KEY=value per line')}</span>
                <textarea className="field mono" rows={2} value={envText} onChange={(e) => setEnvText(e.target.value)} placeholder="API_KEY=…" dir="ltr" />
              </label>
            </>
          )}
          <button type="button" className="btn btn-brass" disabled={busy || !canAdd} onClick={() => void add()}>
            {busy ? <LoaderCircle size={13} className="spin" /> : <Plug size={13} />}
            {L(lang, 'إضافة وربط', 'Add & connect')}
          </button>
        </div>
        <p className="int-desc">{L(lang, 'أدوات الخادم تظهر للوكيل ببادئة مخصصة وتخضع لبوابة الموافقة نفسها.', 'Server tools reach the agent with a custom prefix under the same approval gate.')}</p>
      </div>
      <div className="int-body" style={{ marginTop: 8 }}>
        <div className="flex flex-wrap items-end gap-2">
          <button type="button" className="btn btn-ghost" disabled={importBusy} onClick={() => void scanImports()}>
            {importBusy ? <LoaderCircle size={13} className="spin" /> : <Search size={13} />}
            {L(lang, 'فحص إعدادات MCP في تطبيقات أخرى', 'Scan MCP settings in other apps')}
          </button>
          {sources && (
            <>
              <label className="flex flex-col gap-1">
                <span className="t-2xs text-faint">{L(lang, 'نطاق الاستيراد', 'Import target')}</span>
                <select className="field" value={importTarget} onChange={(e) => setImportTarget(e.target.value === 'project' ? 'project' : 'global')}>
                  <option value="global">{L(lang, 'عام (هذا الجهاز)', 'Global (this machine)')}</option>
                  <option value="project">{L(lang, 'مشروع (مساحة العمل)', 'Project (workspace)')}</option>
                </select>
              </label>
              <button type="button" className="btn btn-brass" disabled={importBusy || !selected.size} onClick={() => void runImport()}>
                {L(lang, `استيراد ${selected.size} خادم`, `Import ${selected.size} server(s)`)}
              </button>
            </>
          )}
        </div>
        {sources && sources.length > 0 && (
          <div className="grid gap-2" style={{ marginTop: 8 }}>
            {sources.map((src) => (
              <div key={src.id}>
                <p className="int-desc"><strong>{src.label}</strong> · {src.scope} · <span dir="ltr">{src.path}</span></p>
                <div className="flex flex-wrap gap-2">
                  {src.servers.map((sv) => {
                    const key = `${src.id}\n${sv.name}`
                    const disabled = !!sv.skipReason
                    const envShown = sv.envKeys.slice(0, 3)
                    const envExtra = sv.envKeys.length - envShown.length
                    const headerShown = sv.headerKeys.slice(0, 3)
                    const headerExtra = sv.headerKeys.length - headerShown.length
                    return (
                      <label key={key} className="int-chip" style={{ opacity: disabled ? 0.5 : 1, cursor: disabled ? 'not-allowed' : 'pointer' }}>
                        <input type="checkbox" checked={selected.has(key)} disabled={disabled} onChange={() => togglePick(key)} />
                        <span dir="ltr">{sv.name}</span>
                        <span className="t-2xs text-faint">{sv.transport}{sv.skipReason ? ` · ${sv.skipReason}` : ''}</span>
                        {sv.envKeys.length > 0 && <span dir="ltr" className="t-2xs text-faint" title={maskSecrets(sv.envKeys.join(', '))}>{`${L(lang, 'البيئة', 'Env')}: ${maskSecrets(envShown.join(', '))}${envExtra > 0 ? ` +${envExtra}` : ''}`}</span>}
                        {sv.headerKeys.length > 0 && <span dir="ltr" className="t-2xs text-faint" title={maskSecrets(sv.headerKeys.join(', '))}>{`${L(lang, 'الترويسات', 'Headers')}: ${maskSecrets(headerShown.join(', '))}${headerExtra > 0 ? ` +${headerExtra}` : ''}`}</span>}
                      </label>
                    )
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
        {importNote && <p className="int-desc" style={{ marginTop: 6 }}>{maskSecrets(importNote)}</p>}
      </div>
    </section>
  )
}

export default function IntegrationsHub() {
  const { lang } = useLang()
  const integrations = useStore((s) => s.integrations)
  const setOverlay = useStore((s) => s.setOverlay)
  const [query, setQuery] = useState('')
  const byId = new Map(integrations.map((s) => [s.id, s]))
  const states = PLATFORM_IDS.map((id) => byId.get(id)).filter((s): s is IntegrationState => !!s)
  const q = query.trim().toLowerCase()
  const filtered = q
    ? states.filter((s) => {
        const p = PLATFORMS[s.id]
        return p.name.ar.toLowerCase().includes(q) || p.name.en.toLowerCase().includes(q) || p.description[lang].toLowerCase().includes(q)
      })
    : states
  const groups = CATEGORIES.map((category) => ({
    category,
    states: filtered.filter((s) => PLATFORMS[s.id].category.en === category.en)
  })).filter((g) => g.states.length > 0)

  return (
    <Modal title={L(lang, 'الموصلات', 'Connectors')} onClose={() => setOverlay(null)} size="lg">
      <div className="int-hub">
        <p className="int-intro">
          {L(
            lang,
            'اربط حساباتك مرة واحدة ليستخدمها الذكاء الاصطناعي مباشرة: المتجر والإعلانات والإيميل والتصميم وإدارة العملاء تصبح أدوات أصلية داخل التطبيق، بصلاحيات تحددها أنت.',
            'Connect your accounts once and the AI uses them directly: commerce, ads, email, design and CRM become native tools inside the app, under permissions you control.'
          )}
        </p>
        <label className="int-search">
          <Search size={15} aria-hidden />
          <input
            className="field"
            type="search"
            value={query}
            placeholder={L(lang, 'ابحث عن موصل…', 'Search connectors…')}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        {groups.length === 0 && <p className="int-empty">{L(lang, 'لا يوجد موصل مطابق للبحث.', 'No connector matches the search.')}</p>}
        <div className="int-groups">
          {groups.map((group) => (
            <section key={group.category.en} className="int-group">
              <h3 className="int-group-title">
                {group.category[lang]}
                <span className="num">{group.states.length}</span>
              </h3>
              <div className="int-rows">
                {group.states.map((state) => <ConnectorRow key={state.id} state={state} />)}
              </div>
            </section>
          ))}
        </div>
        <CustomMcpsSection />
        <p className="int-foot">
          {L(
            lang,
            'العمليات التي تغيّر حسابك تمرّ عبر بطاقة موافقة في الوضع الافتراضي، وتُنفَّذ تلقائيًا في وضع الوصول الكامل ضمن الصلاحيات الممنوحة.',
            'Operations that change your account go through an approval card in default mode, and run automatically in full-access mode within the granted permissions.'
          )}
        </p>
      </div>
    </Modal>
  )
}
