import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { finishedOn, paperLabel, type PaperEntry, type ReadStatus } from '../shared/types'
import { sortPapers, type SortKey } from '../shared/librarySort'
import type { MobileLibrary } from './library'
import type { MobileSettings } from './settings'
import { Menu, type AccountActions } from './Menu'
import { Confirm, Icon, Sheet, useResume } from './ui'
import { waitsForReportPdf } from '../shared/addPaper'
import { deletePaper, fetchPdf, phoneStorageRoot } from './adding'
import { DetailsSheet, detailsValues, manualDetails } from './PaperDetails'

const FILTERS: { key: ReadStatus | 'all'; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'reading', label: 'Reading' },
  { key: 'unread', label: 'To read' },
  { key: 'skimmed', label: 'Skimmed' },
  { key: 'read', label: 'Read' }
]

const SORTS: { key: SortKey; label: string }[] = [
  { key: 'status', label: 'Status' },
  { key: 'added', label: 'Newest' },
  { key: 'name', label: 'Name' },
  { key: 'year', label: 'Year' }
]

const STATUS_LABEL: Record<ReadStatus, string> = { unread: 'To read', reading: 'Reading', skimmed: 'Skimmed', read: 'Read' }

function authorsShort(a: string[]): string {
  if (a.length === 0) return ''
  const last = (s: string) => s.trim().split(/\s+/).pop() ?? s
  if (a.length === 1) return last(a[0])
  if (a.length === 2) return `${last(a[0])} & ${last(a[1])}`
  return `${last(a[0])} et al.`
}

const VIEW_KEY = 'obelus.mobile.libraryView'

function loadView(): { filter: ReadStatus | 'all'; sort: SortKey } {
  try {
    const v = JSON.parse(localStorage.getItem(VIEW_KEY) ?? '{}')
    return { filter: v.filter ?? 'all', sort: v.sort ?? 'status' }
  } catch {
    return { filter: 'all', sort: 'status' }
  }
}

export function LibraryScreen({ library, settings, account, changed, notify, onOpen, onOpenReport, onSettings, onMaps, onAdd }: {
  library: MobileLibrary
  settings: MobileSettings
  account: AccountActions
  /** Goes up when papers were added elsewhere (AddPapers), to list them. */
  changed: number
  notify: (text: string) => void
  onOpen: (entry: PaperEntry) => void
  /** A report added on the phone, whose PDF the computer has not made yet. */
  onOpenReport: (entry: PaperEntry) => void
  onSettings: () => void
  onMaps: () => void
  onAdd: () => void
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const [papers, setPapers] = useState<PaperEntry[] | null>(null)
  const [name, setName] = useState('')
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<Set<string> | null>(null)
  const [view, setView] = useState(loadView)
  const [statusFor, setStatusFor] = useState<PaperEntry | null>(null)
  const [editing, setEditing] = useState<PaperEntry | null>(null)
  const [deleting, setDeleting] = useState<PaperEntry | null>(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const searchSeq = useRef(0)

  const reload = useCallback(async () => {
    try {
      setPapers(await library.listPapers())
      setError('')
    } catch (e) {
      setError(`Could not read the library: ${String(e)}`)
      setPapers([])
    }
  }, [library])

  useEffect(() => {
    void reload()
    void library.workspaceName().then(setName)
  }, [library, reload, changed])

  const allTags = useMemo(() => [...new Set((papers ?? []).flatMap((p) => p.meta.tags))].sort(), [papers])
  const replace = (updated: PaperEntry) => setPapers((list) => list?.map((x) => (x.meta.id === updated.meta.id ? updated : x)) ?? null)

  /** A paper listed by title only: its open PDF is looked for and downloaded, then it opens. */
  const download = async (p: PaperEntry) => {
    setStatusFor(null)
    setBusy(`Looking for the PDF of ${paperLabel(p.meta)}`)
    try {
      const r = await fetchPdf(library, p.meta.id)
      if (r.ok) { replace(r.entry); onOpen(r.entry) } else notify(`${r.reason}. This paper is listed by title only.`)
    } catch (e) {
      notify(`Could not download it: ${String(e)}`)
    } finally {
      setBusy('')
    }
  }

  const open = (p: PaperEntry) => {
    if (p.meta.has_pdf) onOpen(p)
    else if (waitsForReportPdf(p.meta)) onOpenReport(p)
    else void download(p)
  }

  const remove = async (p: PaperEntry) => {
    setDeleting(null)
    try {
      const root = await phoneStorageRoot(library)
      const where = await deletePaper(library, p, root)
      setPapers((list) => list?.filter((x) => x.meta.id !== p.meta.id) ?? null)
      notify(`Deleted. It is kept in ${where} on this phone for 30 days.`)
    } catch (e) {
      notify(`Could not delete it: ${String(e)}`)
    }
  }
  useResume(() => void reload())

  useEffect(() => {
    try {
      localStorage.setItem(VIEW_KEY, JSON.stringify(view))
    } catch {
      /* not kept */
    }
  }, [view])

  // Search goes through notes too, so it runs in the store; titles filter at once meanwhile.
  useEffect(() => {
    const q = query.trim()
    if (!q) {
      setHits(null)
      return
    }
    const seq = ++searchSeq.current
    const t = setTimeout(() => {
      void library.search(q).then((ids) => {
        if (seq === searchSeq.current) setHits(new Set(ids))
      })
    }, 250)
    return () => clearTimeout(t)
  }, [query, library])

  const shown = useMemo(() => {
    if (!papers) return []
    let list = papers
    if (view.filter !== 'all') list = list.filter((p) => p.meta.status === view.filter)
    const q = query.trim().toLowerCase()
    if (q) {
      list = list.filter((p) => hits?.has(p.meta.id) || `${paperLabel(p.meta)} ${p.meta.title} ${p.meta.authors.join(' ')}`.toLowerCase().includes(q))
    }
    return sortPapers(list, view.sort, view.sort === 'year')
  }, [papers, view, query, hits])

  const setStatus = async (p: PaperEntry, status: ReadStatus) => {
    setStatusFor(null)
    const read_on = finishedOn(p.meta, status)
    try {
      replace(await library.updatePaper(p.meta.id, { status, read_on }))
    } catch (e) {
      notify(`Could not save: ${String(e)}`)
    }
  }

  return (
    <div className="screen library">
      <header className="topbar">
        <div className="topbar-title">
          <div className="app-name">Obelus</div>
          <div className="hint small">{name}{papers ? ` · ${papers.length} papers` : ''}</div>
        </div>
        <button className="icon-btn" aria-label="Add a paper" onClick={onAdd}>{Icon.plus}</button>
        <button className="icon-btn" aria-label="Reading maps" onClick={onMaps}>{Icon.map}</button>
        <button className="icon-btn" aria-label="Menu" onClick={() => setMenuOpen(true)}>{Icon.menu}</button>
      </header>
      <Menu open={menuOpen} onClose={() => setMenuOpen(false)} library={library} settings={settings} account={account}
        onMaps={onMaps} onSettings={onSettings} onReload={() => void reload()} />
      {/* One row when the phone is held sideways (styles.css). */}
      <div className="library-tools">
      <div className="search">
        {Icon.search}
        <input
          type="search"
          placeholder="Search titles, authors, notes"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          enterKeyHint="search"
        />
        {query && <button className="icon-btn small" aria-label="Clear search" onClick={() => setQuery('')}>✕</button>}
      </div>
      <div className="chips">
        {FILTERS.map((f) => (
          <button key={f.key} className={`chip${view.filter === f.key ? ' on' : ''}`} onClick={() => setView({ ...view, filter: f.key })}>
            {f.label}
          </button>
        ))}
      </div>
      <div className="sortline">
        <span className="hint small">{shown.length} shown · sorted by</span>
        <select className="sort-select" value={view.sort} aria-label="Sort by" onChange={(e) => setView({ ...view, sort: e.target.value as SortKey })}>
          {SORTS.map((s) => <option key={s.key} value={s.key}>{s.label.toLowerCase()}</option>)}
        </select>
      </div>
      </div>
      <div className="list">
        {papers === null && <div className="hint pad">Reading the library…</div>}
        {error && <div className="error pad">{error}</div>}
        {papers && shown.length === 0 && !error && (
          <div className="hint pad">{query ? 'Nothing matches.' : 'No papers here yet. Add one with +, or on the computer.'}</div>
        )}
        {shown.map((p) => (
          <div key={p.meta.id} className="paper-row">
            <button className="paper-main" onClick={() => open(p)}>
              <div className="paper-title">{paperLabel(p.meta)}</div>
              {p.meta.short_name && <div className="paper-sub">{p.meta.title}</div>}
              <div className="paper-sub">
                {[authorsShort(p.meta.authors), p.meta.year ?? '', p.meta.venue].filter(Boolean).join(' · ')}
                {!p.meta.has_pdf && <span className="badge warn">{waitsForReportPdf(p.meta) ? 'waiting for the computer' : 'no PDF'}</span>}
              </div>
              {p.meta.tags.length > 0 && (
                <div className="tags">{p.meta.tags.map((t) => <span key={t} className="tag">{t}</span>)}</div>
              )}
            </button>
            <button className={`status status-${p.meta.status}`} onClick={() => setStatusFor(p)} aria-label={`Status: ${STATUS_LABEL[p.meta.status]}`}>
              {STATUS_LABEL[p.meta.status]}
            </button>
            <button className="icon-btn more" aria-label={`More for ${paperLabel(p.meta)}`} onClick={() => setStatusFor(p)}>{Icon.more}</button>
          </div>
        ))}
      </div>
      <Sheet open={!!statusFor} onClose={() => setStatusFor(null)} title={statusFor ? paperLabel(statusFor.meta) : ''}>
        {statusFor && (
          <div className="choices">
            <div className="setting-label">Status</div>
            {(['reading', 'unread', 'skimmed', 'read'] as ReadStatus[]).map((s) => (
              <button key={s} className={`choice${statusFor.meta.status === s ? ' on' : ''}`} onClick={() => void setStatus(statusFor, s)}>
                {STATUS_LABEL[s]}
                {statusFor.meta.read_on && statusFor.meta.status === s && <span className="hint"> · on {statusFor.meta.read_on}</span>}
              </button>
            ))}
            <div className="setting-label">This paper</div>
            <button className="menu-item" onClick={() => { setEditing(statusFor); setStatusFor(null) }}>{Icon.notes}<span>Details and tags</span></button>
            {!statusFor.meta.has_pdf && !waitsForReportPdf(statusFor.meta) && (
              <button className="menu-item" onClick={() => void download(statusFor)}>{Icon.download}<span>Find and download its PDF</span></button>
            )}
            <button className="menu-item danger" onClick={() => { setDeleting(statusFor); setStatusFor(null) }}>{Icon.trash}<span>Delete paper</span></button>
          </div>
        )}
      </Sheet>
      {editing && (
        <DetailsSheet key={editing.meta.id} open heading="Paper details" initial={detailsValues(editing.meta)} allTags={allTags} withTags
          saveLabel="Save" onClose={() => setEditing(null)}
          onSave={(v) => {
            const p = editing
            setEditing(null)
            const d = manualDetails(v)
            void library.updatePaper(p.meta.id, { title: v.title, short_name: v.short_name, authors: d.authors, year: d.year, url: d.url, tags: v.tags })
              .then((u) => { replace(u); notify('Details saved') })
              .catch((e) => notify(`Could not save: ${String(e)}`))
          }} />
      )}
      {deleting && (
        <Confirm text={`Delete “${paperLabel(deleting.meta)}” with everyone's notes on it? After a sync it is gone from the computers too (into their recycle bin). This phone keeps a copy in “Obelus trash” for 30 days.`}
          yes="Delete" onNo={() => setDeleting(null)} onYes={() => void remove(deleting)} />
      )}
      {busy && <div className="sheet-wrap center"><div className="dialog"><p>{busy}…</p></div></div>}
    </div>
  )
}
