import { ChevronDown, LoaderCircle, X } from 'lucide-react'
import { memo, useMemo } from 'react'
import { PLATFORMS, describeOperation, parseIntegrationTool } from '@shared/integrations'
import type { ToolItem } from '@/lib/groups'
import { L, useLang } from '@/lib/i18n'
import { PlatformIcon, platformAccent } from '@/lib/platforms'
import { maskSecrets } from '@/lib/redact'

const MAX_ROWS = 20
const MAX_COLUMNS = 6
const MAX_CELL = 90
const MAX_TEXT = 4000
const MAX_JSON_PARSE = 200000

const cell = (v: unknown): string => {
  if (v === null || v === undefined) return '—'
  if (typeof v === 'string') {
    const masked = maskSecrets(v)
    return masked.length > MAX_CELL ? `${masked.slice(0, MAX_CELL)}…` : masked
  }
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  if (Array.isArray(v)) return v.length ? maskSecrets(v.map((x) => (typeof x === 'object' ? '…' : String(x))).join('، ')).slice(0, MAX_CELL) : '—'
  return maskSecrets(JSON.stringify(v) ?? '').slice(0, MAX_CELL)
}

function parseJson(text: string): unknown {
  const trimmed = text.trim()
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return undefined
  try {
    return JSON.parse(trimmed)
  } catch {
    return undefined
  }
}

function ValueView({ value, depth }: { value: unknown; depth: number }) {
  if (value === null || value === undefined || typeof value !== 'object') return <span dir="auto">{cell(value)}</span>
  if (Array.isArray(value)) {
    const rows = value.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x))
    if (!rows.length) return <span dir="auto">{cell(value)}</span>
    const columns = [...new Set(rows.slice(0, MAX_ROWS).flatMap((r) => Object.keys(r)))].slice(0, MAX_COLUMNS)
    return (
      <div className="int-table-wrap">
        <table className="int-table">
          <thead>
            <tr>{columns.map((c) => <th key={c}>{c}</th>)}</tr>
          </thead>
          <tbody>
            {rows.slice(0, MAX_ROWS).map((row, i) => (
              <tr key={i}>{columns.map((c) => <td key={c} dir="auto">{cell(row[c])}</td>)}</tr>
            ))}
          </tbody>
        </table>
        {rows.length > MAX_ROWS && <p className="int-more">{rows.length - MAX_ROWS}+</p>}
      </div>
    )
  }
  const entries = Object.entries(value as Record<string, unknown>)
  if (depth >= 2) return <span dir="auto">{cell(value)}</span>
  return (
    <dl className="int-kv">
      {entries.slice(0, 24).map(([key, v]) => (
        <div key={key} className="int-kv-row">
          <dt>{key}</dt>
          <dd><ValueView value={v} depth={depth + 1} /></dd>
        </div>
      ))}
      {entries.length > 24 && <p className="int-more">+{entries.length - 24}</p>}
    </dl>
  )
}

function ResultView({ output }: { output: string }) {
  const { lang } = useLang()
  const data = useMemo(() => (output.length <= MAX_JSON_PARSE ? parseJson(output) : undefined), [output])
  if (data === undefined) {
    const masked = maskSecrets(output)
    const truncated = masked.length > MAX_TEXT
    return <p className="int-text" dir="auto">{truncated ? `${masked.slice(0, MAX_TEXT)}… ${L(lang, '(مقتطع)', '(truncated)')}` : masked}</p>
  }
  return <div className="int-result"><ValueView value={data} depth={0} /></div>
}

export const IntegrationRow = memo(function IntegrationRow({ item, rowKey, open, onToggle }: { item: ToolItem; rowKey: string; open: boolean; onToggle: (key: string) => void }) {
  const { lang } = useLang()
  const parsed = parseIntegrationTool(item.name)
  const platformId = parsed?.platform
  const toolName = parsed?.tool
  const operation = useMemo(() => (platformId && toolName ? describeOperation(platformId, { name: toolName }, item.input) : null), [platformId, toolName, item.input])
  if (!parsed || !operation) return null
  const platform = PLATFORMS[parsed.platform]
  const running = item.status === 'running'
  const failed = item.status === 'error'
  const expandable = !!(item.output || operation.details.length)
  const bodyId = `${rowKey}-body`
  const headline = operation.details[0]

  return (
    <>
      <button
        type="button"
        onClick={() => expandable && onToggle(rowKey)}
        aria-expanded={expandable ? open : undefined}
        aria-controls={expandable ? bodyId : undefined}
        aria-disabled={!expandable}
        data-status={item.status}
        data-open={open}
        className={`ev-row ev-tool int-row group flex items-center gap-2 r-2 px-2 py-1 text-start transition ${expandable ? 'cursor-pointer' : 'cursor-default'}`}
      >
        <span className="int-row-icon" style={{ color: platformAccent(parsed.platform) }}>
          <PlatformIcon id={parsed.platform} size={15} />
        </span>
        <span className="int-row-platform shrink-0 t-2xs">{platform.name[lang]}</span>
        <span className={`shrink-0 t-xs font-medium ${running ? 'stage-wave' : 'ev-label'}`}>{operation.title[lang]}</span>
        {headline && (
          <span className="ev-arg mono min-w-0 truncate t-2xs" dir="ltr">{maskSecrets(headline.value)}</span>
        )}
        {item.ms != null && !running && <span className="ev-time num shrink-0 t-2xs">{item.ms < 1000 ? `${item.ms}ms` : `${(item.ms / 1000).toFixed(1)}s`}</span>}
        {expandable && <ChevronDown size={12} className={`ev-chevron shrink-0 transition ${open ? 'rotate-180 opacity-90' : ''}`} />}
        {running ? <LoaderCircle size={12} className="spin shrink-0 text-brass-hi" /> : failed ? <X size={12} strokeWidth={2.8} className="shrink-0 text-coral" /> : null}
      </button>
      {open && (
        <div id={bodyId} role="region" aria-label={L(lang, 'تفاصيل العملية', 'Operation details')} className="ev-details int-details">
          <p className="int-summary">{operation.summary[lang]}</p>
          {operation.details.length > 0 && (
            <dl className="int-kv">
              {operation.details.map((d, i) => (
                <div key={`${d.label.en}-${i}`} className="int-kv-row">
                  <dt>{d.label[lang]}</dt>
                  <dd dir="auto">{maskSecrets(d.value)}</dd>
                </div>
              ))}
            </dl>
          )}
          {item.output && (
            <div className="int-output">
              <p className="int-output-label">{failed ? L(lang, 'سبب الفشل', 'Failure reason') : L(lang, 'النتيجة', 'Result')}</p>
              <ResultView output={item.output} />
            </div>
          )}
        </div>
      )}
    </>
  )
})
