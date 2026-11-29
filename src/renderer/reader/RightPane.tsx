import { ReactNode, RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { rememberedScroll, rememberedTab, rememberScroll, rememberTab } from './paneMemory'
import { TRASH } from '../keys'
import Markdown from 'react-markdown'
import { askConfirm } from '../confirm'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import 'katex/dist/katex.min.css'
import { Annotations, MarginNote, MathLayout, PaperEntry, SideNote, Target } from '../../shared/types'
import { rehypeMathLayout } from './mathLayout'
import { targetLabel } from '../../shared/inkLogic'
import { MathText } from '../MathText'
import { matchSpans } from '../../shared/textFind'
import { MatchedAnswers } from '../../shared/answers'
import { AnswerList } from './Answers'
import { LinkProps, NoteLink, noteUrl, sideNoteMatches } from './noteLinks'

interface Props {
  entry: PaperEntry
  annotations: Annotations | null
  onJumpNote: (n: MarginNote) => void
  onJumpTarget: (targetId: string) => void
  /** A link in a side note: shows the note or mark in place and flashes it, selecting nothing. */
  onShowNote: (n: MarginNote) => void
  onShowMark: (targetId: string) => void
  /** Page counted from 0. */
  onJumpPage: (page: number) => void
  /** A link to words on a page (counted from 0): shows them and flashes them. */
  onJumpText: (page: number, quote: string) => void
  /** A web link in a side note was tapped; offers preview, add to map, or open. */
  onWebLink: (text: string, url: string, clientX: number, clientY: number) => void
  /** What Find looks for in side notes; its matches in the shown note are highlighted. */
  findQuery?: string
  /** The side note match Find went to: that note is shown, scrolled to the match, which stands out. */
  findFocus?: { path: string; occurrence: number; tick: number } | null
  /** Goes up by one for each Ctrl+N; each new value makes a side note. */
  newNoteTick?: number
  /** How display equations too wide for the pane are shown (Settings). */
  mathLayout?: MathLayout
  /** Notes waiting for or in recognition (a local model can take ~10 s): shown as "reading…". */
  readingIds?: ReadonlySet<string>
  /** What an agent answered or commented, put with the note or mark each is about. */
  answers?: MatchedAnswers
  /** Called after an answer was deleted here, so the page shows it gone at once. */
  onAnswerDeleted?: () => void
  /** A side: link was tapped: shows that side note, scrolled to the part about the note or mark `anchor`. */
  openSide?: { id: string; anchor: string; tick: number } | null
}

const MARKS_TAB = '__marks__'

export function RightPane({ entry, annotations, onJumpNote, onJumpTarget, onShowNote, onShowMark, onJumpPage, onJumpText, onWebLink, findQuery = '', findFocus = null, newNoteTick = 0, mathLayout = 'wrap', readingIds, answers, onAnswerDeleted, openSide = null }: Props) {
  const paperId = entry.meta.id
  const [notes, setNotes] = useState<SideNote[]>([])
  // Opens on the tab showing when the pane was last closed for this paper.
  const [tab, setTab] = useState<string>(() => rememberedTab(paperId) || MARKS_TAB)
  const [loaded, setLoaded] = useState(false)
  useEffect(() => {
    if (findFocus) setTab(findFocus.path)
  }, [findFocus])
  useEffect(() => {
    if (loaded) rememberTab(paperId, tab)
  }, [paperId, tab, loaded])
  const initialised = useRef(false)

  const reload = useCallback(async () => {
    const list = await window.api.listSideNotes(paperId)
    setNotes(list)
    return list
  }, [paperId])

  useEffect(() => {
    initialised.current = false
    setLoaded(false)
    void reload().then((list) => {
      if (initialised.current) return
      initialised.current = true
      const last = rememberedTab(paperId)
      const pinned = list.find((n) => n.pinned)
      if (last === MARKS_TAB || list.some((n) => n.path === last)) setTab(last)
      else setTab(pinned ? pinned.path : MARKS_TAB)
      setLoaded(true)
    })
  }, [reload, paperId])

  useEffect(() => {
    const folder = entry.folder.replace(/\\/g, '/')
    return window.api.onChange((e) => {
      if (e.kind === 'notes' && e.folder === folder) void reload()
    })
  }, [entry.folder, reload])

  async function addNote(): Promise<void> {
    const n = await window.api.createSideNote(paperId, { title: 'New note' })
    await reload()
    setTab(n.path)
  }

  // Ctrl+N in the reader. The first value is the starting count, not a press.
  const seenTick = useRef(newNoteTick)
  useEffect(() => {
    if (newNoteTick === seenTick.current) return
    seenTick.current = newNoteTick
    void addNote()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newNoteTick])

  // A side: link: its own tick, so tapping the same link again scrolls there again.
  const [sideAnchor, setSideAnchor] = useState<{ path: string; anchor: string; tick: number } | null>(null)
  const openNoteAt = useCallback((id: string, anchor: string) => {
    const n = notes.find((x) => sideNoteMatches(x, id))
    if (!n) return false
    // The place the note was last scrolled to is not put back over the place the link goes to.
    if (anchor) rememberScroll(paperId, n.path, 0)
    setTab(n.path)
    setSideAnchor((a) => ({ path: n.path, anchor, tick: (a?.tick ?? 0) + 1 }))
    return true
  }, [notes, paperId])
  const seenSide = useRef(0)
  useEffect(() => {
    if (!openSide || !loaded || openSide.tick === seenSide.current) return
    seenSide.current = openSide.tick
    openNoteAt(openSide.id, openSide.anchor)
  }, [openSide, loaded, openNoteAt])

  const active = notes.find((n) => n.path === tab)

  return (
    <aside className="right-pane" data-testid="right-pane">
      <div className="tabs">
        <button className={tab === MARKS_TAB ? 'tab on' : 'tab'} onClick={() => setTab(MARKS_TAB)} data-testid="tab-marks">
          Margin notes
        </button>
        {notes.map((n) => (
          <button key={n.path} className={tab === n.path ? 'tab on' : 'tab'} onClick={() => setTab(n.path)} data-testid="tab-note" title={n.title}>
            {n.pinned ? '★ ' : ''}
            {n.generated_by ? '✦ ' : ''}
            {n.title}
          </button>
        ))}
        <button className="tab add" onClick={() => void addNote()} data-testid="add-note" title="New side note (Ctrl+N)">+</button>
      </div>
      {!loaded ? (
        <div className="marks" />
      ) : tab === MARKS_TAB || !active ? (
        <MarksList paperId={paperId} annotations={annotations} onJumpNote={onJumpNote} onJumpTarget={onJumpTarget} readingIds={readingIds}
          answers={answers} mathLayout={mathLayout} onAnswerDeleted={onAnswerDeleted}
          links={{ annotations, onJumpNote: onShowNote, onJumpTarget: onShowMark, onJumpPage, onJumpText, onWebLink, onSideNote: (id, a) => void openNoteAt(id, a) }} />
      ) : (
        <NoteEditor
          key={active.path}
          paperId={paperId}
          note={active}
          annotations={annotations}
          onJumpNote={onShowNote}
          onJumpTarget={onShowMark}
          onJumpPage={onJumpPage}
          onJumpText={onJumpText}
          onWebLink={onWebLink}
          onSideNote={(id, a) => void openNoteAt(id, a)}
          anchor={sideAnchor?.path === active.path ? sideAnchor : null}
          findQuery={findQuery}
          findCurrent={findFocus?.path === active.path ? findFocus.occurrence : -1}
          findTick={findFocus?.tick ?? 0}
          mathLayout={mathLayout}
          onChanged={() => void reload()}
          onDeleted={() => {
            setTab(MARKS_TAB)
            void reload()
          }}
        />
      )}
    </aside>
  )
}

/**
 * Keeps how far a scrolling area of the pane is scrolled, and puts it back when the area appears
 * again: after the pane was closed and opened, another tab was shown, or the paper reopened.
 */
function useRememberedScroll(ref: RefObject<HTMLElement | null>, paperId: string, key: string, active = true): void {
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || !active) return
    const target = rememberedScroll(paperId, key)
    let userMoved = false
    let restoring = target > 0
    let frame = 0
    const started = performance.now()
    // Content such as pictures can still be growing: while the place is out of reach, keep trying briefly.
    const apply = (): void => {
      if (userMoved) { restoring = false; return }
      const reachable = el.scrollHeight - el.clientHeight >= target - 1
      el.scrollTop = target
      if (reachable || performance.now() - started > 1500) restoring = false
      else frame = requestAnimationFrame(apply)
    }
    if (restoring) apply()
    const onScroll = (): void => {
      // A scroll made while putting the place back is not the reader's, so it is not kept.
      if (restoring && !userMoved) return
      rememberScroll(paperId, key, el.scrollTop)
    }
    const stop = (): void => { userMoved = true; restoring = false }
    el.addEventListener('scroll', onScroll, { passive: true })
    el.addEventListener('wheel', stop, { passive: true })
    el.addEventListener('pointerdown', stop, { passive: true })
    el.addEventListener('touchstart', stop, { passive: true })
    el.addEventListener('keydown', stop)
    return () => {
      cancelAnimationFrame(frame)
      el.removeEventListener('scroll', onScroll)
      el.removeEventListener('wheel', stop)
      el.removeEventListener('pointerdown', stop)
      el.removeEventListener('touchstart', stop)
      el.removeEventListener('keydown', stop)
    }
  }, [ref, paperId, key, active])
}

function MarksList({
  paperId,
  annotations,
  onJumpNote,
  onJumpTarget,
  readingIds,
  answers,
  links,
  mathLayout,
  onAnswerDeleted
}: {
  paperId: string
  annotations: Annotations | null
  onJumpNote: (n: MarginNote) => void
  onJumpTarget: (id: string) => void
  readingIds?: ReadonlySet<string>
  answers?: MatchedAnswers
  links: LinkProps
  mathLayout: MathLayout
  onAnswerDeleted?: () => void
}) {
  const [onlyNoTarget, setOnlyNoTarget] = useState(false)
  const notes = useMemo(
    () => [...(annotations?.marginNotes ?? [])].sort((a, b) => a.page - b.page || a.box[1] - b.box[1]),
    [annotations]
  )
  const lacksTarget = (n: MarginNote) => n.kind !== 'drawing' && n.targetIds.length === 0
  const noTargetCount = notes.filter(lacksTarget).length
  const shown = onlyNoTarget ? notes.filter(lacksTarget) : notes
  // A mark an agent commented on is listed too, in its place on the page, so the comment has a home.
  const commented: Target[] = onlyNoTarget ? [] : (annotations?.targets ?? []).filter((t) => answers?.byMark.has(t.id))
  type Item = { page: number; y: number; note?: MarginNote; mark?: Target }
  const items: Item[] = [
    ...shown.map((n) => ({ page: n.page, y: n.box[1], note: n })),
    ...commented.map((t) => ({ page: t.page ?? 0, y: t.rects?.[0]?.[1] ?? 0, mark: t }))
  ].sort((a, b) => a.page - b.page || a.y - b.y)
  const byPage: [number, Item[]][] = []
  for (const it of items) {
    const last = byPage[byPage.length - 1]
    if (last && last[0] === it.page) last[1].push(it)
    else byPage.push([it.page, [it]])
  }
  const answerProps = { links, mathLayout, onDeleted: () => onAnswerDeleted?.() }
  const loose = onlyNoTarget ? [] : answers?.loose ?? []
  const scrollRef = useRef<HTMLDivElement>(null)
  useRememberedScroll(scrollRef, paperId, onlyNoTarget ? `${MARKS_TAB}:no-target` : MARKS_TAB)
  const targets = annotations?.targets ?? []
  const quote = (id: string): string => {
    const t = targets.find((x) => x.id === id)
    if (!t) return ''
    return targetLabel(t, true)
  }
  const renderNote = (n: MarginNote) => (
    <li key={n.id} className="mark-item" data-testid="mark-item">
      <button className="link-row" onClick={() => onJumpNote(n)}>
        {lacksTarget(n) && <span className="note-badge attention" data-testid="no-target-badge">no target</span>}
        <span className="mark-text">{n.kind === 'drawing' ? '(drawing)' : n.text || (readingIds?.has(n.id) ? '(reading…)' : '(not recognized)')}</span>
      </button>
      {n.targetIds.map((id) => (
        <button key={id} className="quote-row" onClick={() => onJumpTarget(id)}><MathText text={quote(id)} /></button>
      ))}
      {answers?.byNote.has(n.id) && <div className="pane-answers" data-testid="pane-answers"><AnswerList answers={answers.byNote.get(n.id) ?? []} {...answerProps} /></div>}
    </li>
  )
  const renderMark = (t: Target) => (
    <li key={t.id} className="mark-item" data-testid="mark-comment-item">
      <button className="quote-row own" onClick={() => onJumpTarget(t.id)}><MathText text={quote(t.id)} /></button>
      <div className="pane-answers" data-testid="pane-answers"><AnswerList answers={answers?.byMark.get(t.id) ?? []} {...answerProps} /></div>
    </li>
  )
  return (
    <div className="marks" ref={scrollRef} data-testid="marks-scroll">
      <div className="mark-filter">
        <button className={onlyNoTarget ? '' : 'on'} data-testid="filter-all" onClick={() => setOnlyNoTarget(false)}>
          All ({notes.length})
        </button>
        <button className={onlyNoTarget ? 'on' : ''} data-testid="filter-no-target" onClick={() => setOnlyNoTarget(true)}>
          No target ({noTargetCount})
        </button>
      </div>
      {notes.length === 0 && items.length === 0 ? (
        <p className="hint">Write in the margin with the pen. Notes appear here.</p>
      ) : items.length === 0 ? (
        <p className="hint">Every note has a target.</p>
      ) : (
        byPage.map(([page, list]) => (
          <section key={page} data-testid="notes-page">
            <h4>Page {page + 1}</h4>
            <ul>{list.map((it) => (it.note ? renderNote(it.note) : renderMark(it.mark!)))}</ul>
          </section>
        ))
      )}
      {loose.length > 0 && (
        <section data-testid="loose-answers">
          <h4 title="The note or mark each was about was deleted, or its file names none. Delete them, or leave them.">Answers with no note ({loose.length})</h4>
          <div className="pane-answers"><AnswerList answers={loose} {...answerProps} /></div>
        </section>
      )}
    </div>
  )
}

/**
 * Highlights the matches of `query` in a shown note, the current one more strongly, and scrolls
 * the pane to the current one. Uses the CSS highlight API, so React's rendering is left alone.
 */
function useFindHighlight(root: RefObject<HTMLElement | null>, query: string, current: number, tick: number, deps: unknown[]): void {
  useEffect(() => {
    const el = root.current
    const reg = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights
    const clear = () => { reg?.delete('side-find'); reg?.delete('side-find-current') }
    if (!el || !query) { clear(); if (el) { delete el.dataset.findCount; delete el.dataset.findCurrent } return clear }
    // The note's title and text, without KaTeX's hidden copy of each formula.
    const nodes: Text[] = []
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => {
        const p = n.parentElement
        if (!p || p.closest('.katex-mathml, .note-actions, button, textarea, input')) return NodeFilter.FILTER_REJECT
        return NodeFilter.FILTER_ACCEPT
      }
    })
    for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text)
    const ranges = matchSpans(nodes.map((n) => n.data), query).map((s) => {
      const r = document.createRange()
      r.setStart(nodes[s.from[0]], s.from[1])
      r.setEnd(nodes[s.to[0]], s.to[1])
      return r
    })
    el.dataset.findCount = String(ranges.length)
    // Counted from the note's Markdown, the match may be one the page shows differently: then the last.
    const at = current < 0 || ranges.length === 0 ? -1 : Math.min(current, ranges.length - 1)
    el.dataset.findCurrent = String(at)
    const H = (window as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight
    if (reg && H) {
      reg.set('side-find', new H(...ranges.filter((_, i) => i !== at)))
      if (at >= 0) reg.set('side-find-current', new H(ranges[at]))
      else reg.delete('side-find-current')
    }
    if (at >= 0) {
      // Into the middle of the nearest scrolling area round the match, which may lie inside the note.
      let box: HTMLElement | null = ranges[at].startContainer.parentElement
      while (box && !(box.scrollHeight > box.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(box).overflowY))) box = box.parentElement
      const r = ranges[at].getBoundingClientRect()
      if (box) {
        const b = box.getBoundingClientRect()
        box.scrollTop += r.top + r.height / 2 - (b.top + b.height / 2)
      }
    }
    return clear
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, current, tick, ...deps])
}

/**
 * Scrolls a side note to the part about one of the reader's notes or marks: the heading, item or
 * paragraph holding the first link to it (note:<id> or mark:<id>), and flashes that part.
 */
function useAnchorScroll(ref: RefObject<HTMLElement | null>, anchor: { anchor: string; tick: number } | null, editing: boolean): void {
  useEffect(() => {
    const el = ref.current
    if (!el || editing || !anchor?.anchor) return
    const id = anchor.anchor
    const link = [...el.querySelectorAll('a[href]')].find((a) => {
      const h = a.getAttribute('href') ?? ''
      return h === `note:${id}` || h === `mark:${id}`
    })
    const part = link?.closest('h1, h2, h3, h4, h5, h6, li, p') as HTMLElement | null
    if (!part) return
    const frame = requestAnimationFrame(() => {
      el.scrollTop += part.getBoundingClientRect().top - el.getBoundingClientRect().top - 8
      part.classList.remove('side-flash')
      void part.offsetWidth
      part.classList.add('side-flash')
    })
    const done = window.setTimeout(() => part.classList.remove('side-flash'), 1700)
    return () => { cancelAnimationFrame(frame); window.clearTimeout(done) }
  }, [ref, anchor?.anchor, anchor?.tick, editing])
}

function NoteEditor({ paperId, note, onChanged, onDeleted, findQuery, findCurrent, findTick, mathLayout, anchor, ...links }: {
  paperId: string; note: SideNote; onChanged: () => void; onDeleted: () => void; findQuery: string; findCurrent: number; findTick: number; mathLayout: MathLayout
  anchor: { anchor: string; tick: number } | null
} & LinkProps) {
  const components = useMemo(() => ({
    a: ({ href, children }: { href?: string; children?: ReactNode }) => <NoteLink href={href} {...links}>{children}</NoteLink>
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [links.annotations, links.onJumpNote, links.onJumpTarget, links.onJumpPage, links.onWebLink, links.onSideNote])
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(note.body)
  const [title, setTitle] = useState(note.title)
  const dirty = useRef(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  useRememberedScroll(scrollRef, paperId, note.path, !editing)
  useAnchorScroll(scrollRef, anchor, editing)
  useFindHighlight(rootRef, editing ? '' : findQuery, findCurrent, findTick, [draft, title, editing, note.title, mathLayout])
  const rehypePlugins = useMemo(() => [[rehypeMathLayout, { mode: mathLayout }], rehypeKatex] as never, [mathLayout])

  // A file changed from outside (by Claude Code, say) shows up unless it is being edited here.
  useEffect(() => {
    if (!dirty.current) {
      setDraft(note.body)
      setTitle(note.title)
    }
  }, [note.body, note.title])

  async function save(patch: Partial<SideNote> = {}): Promise<void> {
    dirty.current = false
    await window.api.saveSideNote({ ...note, body: draft, title, ...patch })
    onChanged()
  }

  function finish(): void {
    setEditing(false)
    void save()
  }

  return (
    <div className="note-editor" ref={rootRef} data-testid="note-editor">
      <div className="note-head">
        {editing ? (
          <input className="title-input" value={title} data-testid="note-title" title="Enter saves"
            onChange={(e) => { dirty.current = true; setTitle(e.target.value) }}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); finish() } }} />
        ) : (
          <h3>{note.title}</h3>
        )}
        <div className="note-actions">
          <button onClick={() => void save({ pinned: !note.pinned })}>{note.pinned ? 'Unpin' : 'Pin'}</button>
          {editing ? (
            <button data-testid="note-done" title="Enter in the title, or Ctrl+Enter in the text" onClick={finish}>Done</button>
          ) : (
            <button data-testid="note-edit" onClick={() => setEditing(true)}>Edit</button>
          )}
          <button className="danger" data-testid="note-file-delete" onClick={() => void (async () => {
            const ok = await askConfirm({
              title: `Delete "${note.title}"?`,
              body: `The note file goes to the ${TRASH}, where it can be restored.`,
              action: 'Delete side note'
            })
            if (ok) await window.api.deleteSideNote(note.path).then(onDeleted)
          })()}>Delete…</button>
        </div>
      </div>
      {note.generated_by && <div className="generated">Generated by {note.generated_by}</div>}
      {editing ? (
        <textarea className="note-text-input" value={draft} data-testid="note-body"
          onChange={(e) => { dirty.current = true; setDraft(e.target.value) }}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); finish() } }} />
      ) : (
        <div className="markdown" ref={scrollRef} data-testid="note-rendered">
          <Markdown remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={rehypePlugins} urlTransform={noteUrl} components={components}>{draft}</Markdown>
        </div>
      )}
    </div>
  )
}
