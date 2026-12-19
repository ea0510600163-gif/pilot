import { Check, ChevronLeft, ChevronRight, Copy, File as FileIcon, Folder, Info, TriangleAlert } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FileNode } from '@shared/types'
import { useStore } from '@/lib/store'
import { useLang } from '@/lib/i18n'
import { errText } from '@/components/settingsShared'
import { highlightCode, loadHljs, type Hljs } from '@/lib/highlight'
import { copyText } from '@/lib/clipboard'
import Empty from './Empty'

function findDefaultFile(nodes: FileNode[]): string {
  const flat: string[] = []
  const walk = (list: FileNode[]) => {
    for (const n of list) {
      if (n.dir) {
        if (n.name !== '.agent' && n.children) walk(n.children)
      } else {
        flat.push(n.path)
      }
    }
  }
  walk(nodes)
  const preferred = ['src/App.tsx', 'src/App.jsx', 'src/main.tsx', 'src/main.ts', 'index.html', 'main.py', 'package.json']
  for (const p of preferred) {
    if (flat.includes(p)) return p
  }
  return flat[0] ?? ''
}

function TreeView({
  nodes,
  depth,
  sel,
  onSel,
  collapsed,
  openDirs,
  onToggleDir
}: {
  nodes: FileNode[]
  depth: number
  sel: string
  onSel: (p: string) => void
  collapsed: boolean
  openDirs: Record<string, boolean>
  onToggleDir: (p: string) => void
}) {
  const sorted = [...nodes].sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }))
  return (
    <>
      {sorted.map((n) => (
        <div key={n.path}>
          <button
            onClick={() => (n.dir ? onToggleDir(n.path) : onSel(n.path))}
            style={collapsed ? undefined : { paddingInlineStart: 8 + depth * 14 }}
            title={n.path}
            className={`flex w-full items-center gap-2 rounded-md py-1 pe-2 text-start t-sm transition hover:bg-raised hover:text-ink ${sel === n.path ? 'bg-raised text-ink' : n.dir ? 'text-ink' : 'text-mute'} ${collapsed ? 'justify-center' : ''}`}
          >
            {!collapsed && (n.dir ? <ChevronRight size={12} className={`shrink-0 text-faint transition ${openDirs[n.path] ? 'rotate-90' : ''}`} /> : <span className="w-3 shrink-0" />)}
            {n.dir ? <Folder size={13} className="shrink-0 text-brass" /> : <FileIcon size={13} className="shrink-0 text-faint" />}
            {!collapsed && <span className="mono min-w-0 truncate" style={{ unicodeBidi: 'plaintext' }}>{n.name}</span>}
          </button>
          {n.dir && openDirs[n.path] && n.children && (
            <TreeView nodes={n.children} depth={depth + 1} sel={sel} onSel={onSel} collapsed={collapsed} openDirs={openDirs} onToggleDir={onToggleDir} />
          )}
        </div>
      ))}
    </>
  )
}

export default function CodePane() {
  const { lang } = useLang()
  const sessionId = useStore((s) => s.sessionId)
  const project = useStore((s) => s.project)
  const treeRev = useStore((s) => s.treeRev)
  const tab = useStore((s) => s.tab)
  const selectedFile = useStore((s) => s.selectedFile)
  const [tree, setTree] = useState<FileNode[]>([])
  const [treeErr, setTreeErr] = useState('')
  const [sel, setSel] = useState('')
  const [src, setSrc] = useState('')
  const [readErr, setReadErr] = useState('')
  const [loading, setLoading] = useState(false)
  const [copied, setCopied] = useState(false)
  const [hl, setHl] = useState<Hljs | null>(null)
  const [sideOpen, setSideOpen] = useState(true)
  const [openDirs, setOpenDirs] = useState<Record<string, boolean>>({ src: true })
  const [req, setReq] = useState(0)
  const loadedSelRef = useRef('')

  const expandParents = useCallback((filePath: string) => {
    const parts = filePath.replace(/\\/g, '/').split('/')
    if (parts.length <= 1) return
    setOpenDirs((prev) => {
      const next = { ...prev }
      let cur = ''
      for (let i = 0; i < parts.length - 1; i++) {
        cur = cur ? `${cur}/${parts[i]}` : parts[i]
        next[cur] = true
      }
      return next
    })
  }, [])

  const pick = useCallback((p: string) => {
    const norm = p.replace(/\\/g, '/')
    if (norm !== loadedSelRef.current) {
      setSrc('')
      setLoading(true)
    }
    setSel(norm)
    setReadErr('')
    expandParents(norm)
    setReq((r) => r + 1)
  }, [expandParents])

  useEffect(() => {
    if (selectedFile) pick(selectedFile)
  }, [selectedFile, pick])

  useEffect(() => {
    setSel('')
    setSrc('')
    loadedSelRef.current = ''
  }, [sessionId, project?.id])

  const load = useCallback(async () => {
    if (!sessionId) {
      setTree([])
      return
    }
    try {
      const nextTree = await window.nt.fs.tree(sessionId)
      if (useStore.getState().sessionId !== sessionId) return
      setTree(nextTree)
      setTreeErr('')
      setSel((curSel) => {
        if (curSel) return curSel
        const def = findDefaultFile(nextTree)
        if (def) expandParents(def)
        return def
      })
    } catch (e) {
      if (useStore.getState().sessionId !== sessionId) return
      setTree([])
      setTreeErr(lang === 'ar' ? `تعذّر جلب شجرة ملفات المشروع: ${errText(e)}` : `Could not load the project file tree: ${errText(e)}`)
    }
  }, [sessionId, expandParents, lang])

  useEffect(() => {
    if (tab !== 'code') return
    const timer = setTimeout(() => void load(), 150)
    return () => clearTimeout(timer)
  }, [load, treeRev, tab])

  useEffect(() => {
    if (tab !== 'code' || !sel || !sessionId) {
      setLoading(false)
      return
    }
    let alive = true
    const isNewFile = loadedSelRef.current !== sel
    if (isNewFile) setLoading(true)
    const timer = setTimeout(() => {
      window.nt.fs.read(sessionId, sel)
        .then((s) => {
          if (alive) {
            loadedSelRef.current = sel
            setSrc(s)
            setReadErr('')
            setLoading(false)
          }
        })
        .catch((e) => {
          if (alive) {
            setReadErr(lang === 'ar' ? `تعذّر قراءة الملف: ${errText(e)}` : `Could not read the file: ${errText(e)}`)
            setLoading(false)
          }
        })
    }, 100)
    return () => { alive = false; clearTimeout(timer) }
  }, [sel, sessionId, treeRev, req, lang, tab])

  useEffect(() => {
    if (tab !== 'code') return
    let alive = true
    void loadHljs().then((m) => alive && setHl(() => m)).catch(() => undefined)
    return () => { alive = false }
  }, [tab])

  const view = useMemo(() => {
    const ext = sel.split('.').pop()?.toLowerCase() ?? ''
    return highlightCode(hl, src, ext)
  }, [src, sel, hl])
  const lines = src ? src.split('\n').length : 0
  const truncatedFile = src.startsWith('(ملف كبير:')
  const binaryFile = src === '(ملف ثنائي)'
  const noticeFile = truncatedFile || binaryFile

  const copyCode = async () => {
    if (!src) return
    if (await copyText(src)) {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } else {
      useStore.getState().notify(lang === 'ar' ? 'تعذّر النسخ إلى الحافظة' : 'Could not copy to clipboard', 'error')
    }
  }

  return (
    <div className="flex h-full flex-row-reverse @container">
      <aside className={`shrink-0 overflow-auto border-s border-hair py-2 [scrollbar-gutter:stable] ${sideOpen ? 'w-52' : 'w-11'} @max-[520px]:w-11`}>
        <div className={`flex items-center gap-1.5 px-2 pb-2 ${sideOpen ? '' : 'justify-center'}`}>
          <button className="icon-btn" onClick={() => setSideOpen((v) => !v)} data-tour="code-files" aria-expanded={sideOpen} aria-controls="stage-tree" title={sideOpen ? (lang === 'ar' ? 'طيّ الشجرة' : 'Collapse tree') : (lang === 'ar' ? 'توسيع الشجرة' : 'Expand tree')} aria-label={sideOpen ? (lang === 'ar' ? 'طيّ الشجرة' : 'Collapse tree') : (lang === 'ar' ? 'توسيع الشجرة' : 'Expand tree')}>
            {sideOpen ? <ChevronLeft size={15} /> : <ChevronRight size={15} />}
          </button>
          {sideOpen && <span className="t-xs font-medium text-faint">{project ? (lang === 'ar' ? 'ملفات المشروع' : 'Project files') : (lang === 'ar' ? 'مساحة العمل' : 'Workspace')}</span>}
        </div>
        {treeErr && (
          <p className="toast m-2 t-xs" data-level="error">
            <TriangleAlert size={14} className="shrink-0" />
            <span>{treeErr}</span>
          </p>
        )}
        {!tree.length && !treeErr && <p className="px-3 py-2 t-xs text-faint">{lang === 'ar' ? 'لا ملفات بعد.' : 'No files yet.'}</p>}
        <div id="stage-tree" className={sideOpen ? 'px-1' : ''}>
          <TreeView
            nodes={tree}
            depth={0}
            sel={sel}
            onSel={pick}
            collapsed={!sideOpen}
            openDirs={openDirs}
            onToggleDir={(p) => setOpenDirs((prev) => ({ ...prev, [p]: !prev[p] }))}
          />
        </div>
      </aside>
      <div className="min-w-0 flex-1 overflow-auto [scrollbar-gutter:stable]" aria-busy={loading}>
        {sel ? (
          <>
            <div className="sticky top-0 z-10 flex items-center gap-2 border-b border-hair bg-bg/95 px-4 py-2 backdrop-blur @max-[520px]:px-2">
              <FileIcon size={13} className="shrink-0 text-faint" />
              <span className="mono min-w-0 flex-1 truncate t-xs text-mute" dir="ltr">{sel}</span>
              {!loading && !readErr && !noticeFile && (
                <>
                  <span className="num shrink-0 t-2xs text-faint">{lang === 'ar' ? `${lines} سطراً` : `${lines} lines`}</span>
                  <button
                    type="button"
                    onClick={() => void copyCode()}
                    className="inline-flex items-center gap-1 rounded-md border border-hair bg-surface px-2 py-0.5 t-2xs text-mute transition hover:text-ink"
                    title={lang === 'ar' ? 'نسخ محتوى الملف' : 'Copy file contents'}
                  >
                    {copied ? <Check size={11} className="text-jade" /> : <Copy size={11} />}
                    <span>{copied ? (lang === 'ar' ? 'نُسخ' : 'Copied') : (lang === 'ar' ? 'نسخ' : 'Copy')}</span>
                  </button>
                </>
              )}
            </div>
            {loading ? (
              <div className="flex flex-col gap-2 p-4" aria-hidden="true">
                <span className="skeleton h-3 w-2/3" />
                <span className="skeleton h-3 w-5/6" />
                <span className="skeleton h-3 w-1/2" />
              </div>
            ) : readErr ? (
              <p className="toast m-4 t-xs" data-level="error">
                <TriangleAlert size={14} className="shrink-0" />
                <span>{readErr}</span>
              </p>
            ) : (
              <>
                {view.degraded && (
                  <p className="mx-4 mt-3 flex items-center gap-1.5 t-xs text-mute">
                    <Info size={12} className="shrink-0" />
                    {lang === 'ar' ? 'ملف كبير جداً — عُرض نصّاً مجرّداً بلا تلوين.' : 'Very large file — shown as plain text with no highlighting.'}
                  </p>
                )}
                {noticeFile && (
                  <p className="toast mx-4 mt-3 t-xs" data-level="warn">
                    <Info size={14} className="shrink-0" />
                    <span>{binaryFile
                      ? (lang === 'ar' ? 'هذا ملف ثنائي — لا يُعرض كنصّ ولا يُنسخ محتواه من هنا.' : 'This is a binary file — it is not shown as text and its contents are not copied from here.')
                      : (lang === 'ar' ? 'هذا الملف أكبر من حدّ القراءة في العارض — افتحه بأداة الملفات أو قسّمه، ولا يُنسخ هنا محتوى نائب.' : 'This file exceeds the viewer read limit — open it with the file tools or split it; no placeholder content is copied here.')}</span>
                  </p>
                )}
                <div className="code-view flex py-3">
                  <pre className="ln m-0 select-none">{Array.from({ length: lines }, (_, i) => i + 1).join('\n')}</pre>
                  <pre className="m-0 flex-1 pe-6"><code dangerouslySetInnerHTML={{ __html: view.html }} /></pre>
                </div>
              </>
            )}
          </>
        ) : <Empty icon={FileIcon} text={lang === 'ar' ? 'اختر ملفاً من الشجرة لعرضه.' : 'Select a file from the tree to view it.'} />}
      </div>
    </div>
  )
}
