import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Check, Copy } from 'lucide-react'
import { highlightCode, loadHljs, type Hljs } from '@/lib/highlight'
import { copyText } from '@/lib/clipboard'
import { useStore } from '@/lib/store'
import { L, useLang } from '@/lib/i18n'

function inline(text: string, keyBase: string): ReactNode[] {
  const out: ReactNode[] = []
  const re = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\n]+\*)|(\[[^\]\n]+\]\((https?:(?:[^\s()]+|\([^()\s]*\))+)(?:\s+["'][^"']*["'])?\))|(<(https?:[^\s>]+)>)|(\bhttps?:[^\s)\]]+)/g
  let last = 0
  let m: RegExpExecArray | null
  let k = 0
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index))
    const t = m[0]
    if (m[1]) out.push(<code key={`${keyBase}c${k++}`}>{t.slice(1, -1)}</code>)
    else if (m[2]) out.push(<strong key={`${keyBase}b${k++}`}>{inline(t.slice(2, -2), `${keyBase}b${k}_`)}</strong>)
    else if (m[3]) out.push(<em key={`${keyBase}i${k++}`}>{inline(t.slice(1, -1), `${keyBase}i${k}_`)}</em>)
    else if (m[4]) out.push(<a key={`${keyBase}a${k++}`} href={m[5]} target="_blank" rel="noreferrer">{inline(t.slice(1, t.indexOf(']')), `${keyBase}a${k}_`)}</a>)
    else if (m[6]) out.push(<a key={`${keyBase}a${k++}`} href={m[7]} target="_blank" rel="noreferrer">{m[7]}</a>)
    else {
      const url = t.replace(/[.,;:!?]+$/, '')
      out.push(<a key={`${keyBase}a${k++}`} href={url} target="_blank" rel="noreferrer">{url}</a>)
      if (url.length < t.length) out.push(t.slice(url.length))
    }
    last = m.index + t.length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

function repairJoined(text: string): string {
  return text.replace(/\] \(/g, '](').replace(/\((https?:[^\s)]*) ([^\s)]+)\)/g, (whole, u1: string, u2: string) => (u2.startsWith('"') || u2.startsWith("'") ? whole : `(${u1}${u2})`))
}

function CodeBlock({ src, lang, hl }: { src: string; lang: string; hl: Hljs | null }) {
  const { lang: ui } = useLang()
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const t = setTimeout(() => setCopied(false), 1600)
    return () => clearTimeout(t)
  }, [copied])
  const html = useMemo(() => (hl && src ? highlightCode(hl, src, lang).html : null), [hl, src, lang])
  const copy = async () => {
    if (await copyText(src)) setCopied(true)
    else useStore.getState().notify(L(ui, 'تعذّر النسخ إلى الحافظة', 'Could not copy to clipboard'), 'error')
  }
  return (
    <div className="code-block" dir="ltr">
      {src && (
        <button
          type="button"
          className="code-copy"
          data-copied={copied}
          onClick={() => void copy()}
          title={copied ? L(ui, 'تم النسخ', 'Copied') : L(ui, 'نسخ الكود', 'Copy code')}
          aria-label={copied ? L(ui, 'تم النسخ', 'Copied') : L(ui, 'نسخ الكود', 'Copy code')}
        >
          {copied ? <Check size={13} /> : <Copy size={13} />}
        </button>
      )}
      {html ? (
        <pre>
          <code className="hljs" dangerouslySetInnerHTML={{ __html: html }} />
        </pre>
      ) : (
        <pre>
          <code>{src}</code>
        </pre>
      )}
    </div>
  )
}

export function Md({ text }: { text: string }) {
  const [hl, setHl] = useState<Hljs | null>(null)
  useEffect(() => {
    let alive = true
    void loadHljs()
      .then((m) => alive && setHl(() => m))
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])
  const blocks = useMemo<ReactNode[]>(() => parseMdBlocks(text, hl), [text, hl])
  return <div className="prose-nt">{blocks}</div>
}

function parseMdBlocks(text: string, hl: Hljs | null): ReactNode[] {
  const blocks: ReactNode[] = []
  const lines = text.replace(/\r/g, '').split('\n')
  let i = 0
  let key = 0
  while (i < lines.length) {
    const line = lines[i]
    if (/^```/.test(line)) {
      const lang = line.slice(3).trim().split(/\s+/)[0]?.toLowerCase() ?? ''
      const buf: string[] = []
      i++
      while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++])
      i++
      blocks.push(<CodeBlock key={key++} src={buf.join('\n')} lang={lang} hl={hl} />)
    } else if (/^#{1,3}\s/.test(line)) {
      const lvl = line.match(/^#+/)![0].length
      const Tag = (`h${lvl}`) as 'h1' | 'h2' | 'h3'
      blocks.push(<Tag key={key++} dir="auto">{inline(repairJoined(line.replace(/^#+\s/, '')), `h${key}`)}</Tag>)
      i++
    } else if (/^\s*(-{3,}|_{3,}|\*{3,})\s*$/.test(line)) {
      blocks.push(<hr key={key++} />)
      i++
    } else if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = []
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''))
        i++
      }
      blocks.push(
        <blockquote key={key++} dir="auto">
          {inline(repairJoined(quoteLines.join(' ')), `q${key}`)}
        </blockquote>
      )
    } else if (/^\s*([-*•]|\d+[.)])\s+/.test(line)) {
      const ordered = /^\s*\d+[.)]\s/.test(line)
      const itemTexts: string[] = []
      while (i < lines.length) {
        const raw = lines[i]
        if (/^\s*([-*•]|\d+[.)])\s+/.test(raw)) {
          itemTexts.push(raw.replace(/^\s*([-*•]|\d+[.)])\s+/, ''))
          i++
        } else if (itemTexts.length && /^\s{2,}\S/.test(raw) && raw.trim()) {
          itemTexts[itemTexts.length - 1] += ` ${raw.trim()}`
          i++
        } else break
      }
      const items = itemTexts.map((t, idx) => <li key={idx} dir="auto">{inline(repairJoined(t), `l${key}${idx}`)}</li>)
      blocks.push(ordered ? <ol key={key++}>{items}</ol> : <ul key={key++}>{items}</ul>)
    } else if (!line.trim()) i++
    else {
      const buf: string[] = []
      while (i < lines.length && lines[i].trim() && !/^```|^#{1,3}\s|^\s*([-*•]|\d+[.)])\s+|^\s*>|^\s*(-{3,}|_{3,}|\*{3,})\s*$/.test(lines[i])) buf.push(lines[i++])
      const parts: ReactNode[] = []
      buf.forEach((raw, idx) => {
        if (idx > 0) parts.push(<br key={`br${key}_${idx}`} />)
        parts.push(...inline(repairJoined(raw.trim()), `p${key}_${idx}_`))
      })
      blocks.push(
        <p key={key++} dir="auto">
          {parts}
        </p>
      )
    }
  }
  return blocks
}
