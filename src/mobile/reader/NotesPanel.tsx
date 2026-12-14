import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import 'katex/dist/katex.min.css'
import { isTyped, type MarginNote, type PaperEntry, type SideNote } from '../../shared/types'
import { targetLabel } from '../../shared/inkLogic'
import type { Answer } from '../../shared/answers'
import { MathText, shortenMath } from '../../renderer/MathText'
import { rehypeMathLayout } from '../../renderer/reader/mathLayout'
import type { MobileLibrary } from '../library'
import { Confirm, Icon, Sheet, useBack } from '../ui'
import { personLabel, ShownLayer } from './marks'

export interface PanelFocus {
  tab: 'notes' | 'side'
  /** Only these margin notes, when opened from a marker or a mark. */
  noteIds?: string[]
}

const md = (text: string) => (
  <Markdown remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[[rehypeMathLayout, 'wrap'], rehypeKatex]}>{text}</Markdown>
)

/** Margin notes, side notes and answers of the paper, in a sheet over the pages. */
export function NotesPanel(p: {
  open: boolean
  focus: PanelFocus | null
  library: MobileLibrary
  entry: PaperEntry
  layers: ShownLayer[]
  onClose: () => void
  onFocus: (f: PanelFocus) => void
  onGo: (person: string, note: MarginNote) => void
  onEdit: (note: MarginNote) => void
  onDelete: (noteId: string) => void
  onNewNote: () => void
  notify: (text: string) => void
}) {
  const tab = p.focus?.tab ?? 'notes'
  const only = p.focus?.noteIds
  const [side, setSide] = useState<SideNote[] | null>(null)
  const [answers, setAnswers] = useState<Answer[]>([])
  const [openSide, setOpenSide] = useState<SideNote | null>(null)
  const id = p.entry.meta.id

  const loadSide = () => {
    void p.library.listSideNotes(id).then(setSide).catch(() => setSide([]))
    void p.library.listAnswers(id).then(setAnswers).catch(() => setAnswers([]))
  }
  useEffect(() => {
    if (p.open) loadSide()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.open, id])

  const cards = useMemo(() => {
    const all = p.layers.flatMap((layer) => layer.annotations.marginNotes.map((note) => ({ note, layer })))
    const shown = only ? all.filter((c) => only.includes(c.note.id)) : all
    return shown.sort((a, b) => a.note.page - b.note.page || a.note.box[1] - b.note.box[1])
  }, [p.layers, only])

  const answersFor = (n: MarginNote) => answers.filter((a) => a.about?.kind === 'note' && a.about.id === n.id)

  const title = (
    <div className="tabs">
      <button className={`tab${tab === 'notes' ? ' on' : ''}`} onClick={() => p.onFocus({ tab: 'notes' })}>Margin notes</button>
      <button className={`tab${tab === 'side' ? ' on' : ''}`} onClick={() => p.onFocus({ tab: 'side' })}>
        Side notes{side && side.length ? ` (${side.length})` : ''}
      </button>
    </div>
  )

  return (
    <>
      <Sheet open={p.open && !openSide} onClose={p.onClose} title={title} tall>
        {tab === 'notes' && (
          <div className="cards">
            {only && (
              <button className="btn link" onClick={() => p.onFocus({ tab: 'notes' })}>Show all notes</button>
            )}
            {cards.length === 0 && <p className="hint pad">No margin notes yet. Hold a word on the page to select text, then tap Note.</p>}
            {cards.map(({ note, layer }) => {
              const about = layer.annotations.targets.filter((t) => note.targetIds.includes(t.id))
              const typed = isTyped(note)
              return (
                <div key={`${layer.person}-${note.id}`} className={`card${layer.mine ? ' mine' : ''}`}>
                  <button className="card-main" onClick={() => p.onGo(layer.person, note)}>
                    <div className="card-meta">
                      p. {note.page + 1} · {personLabel(layer.person, layer.mine)}
                      {!typed && <span className="badge">handwritten</span>}
                      {note.kind === 'question' && <span className="badge">question</span>}
                    </div>
                    {about.map((t) => (
                      <div key={t.id} className="card-about"><MathText text={shortenMath(targetLabel(t), 220)} /></div>
                    ))}
                    <div className="card-text">
                      {note.text.trim() ? <MathText text={note.text} pandoc={typed} /> : <span className="hint">(drawing, no text)</span>}
                    </div>
                  </button>
                  {answersFor(note).map((a) => (
                    <div key={a.id} className="answer">
                      <div className="card-meta">{a.kind === 'answer' ? 'Answer' : 'Comment'}{a.generated_by ? ` · ${a.generated_by}` : ''}</div>
                      <div className="md">{md(a.body)}</div>
                    </div>
                  ))}
                  {layer.mine && typed && (
                    <div className="card-actions">
                      <button className="btn small" onClick={() => p.onEdit(note)}>Edit</button>
                      <button className="btn small danger" onClick={() => p.onDelete(note.id)}>Delete</button>
                    </div>
                  )}
                  {layer.mine && !typed && <div className="hint small card-foot">Handwritten: change it on the computer.</div>}
                </div>
              )
            })}
            {!only && (
              <button className="btn wide" onClick={p.onNewNote}>{Icon.plus} Note about nothing in particular (this page)</button>
            )}
          </div>
        )}
        {tab === 'side' && (
          <div className="cards">
            {side === null && <p className="hint pad">Reading…</p>}
            {side?.length === 0 && <p className="hint pad">No side notes yet.</p>}
            {side?.map((n) => (
              <button key={n.path} className="card side" onClick={() => setOpenSide(n)}>
                <div className="card-meta">{n.kind}{n.generated_by ? ` · ${n.generated_by}` : ''}{n.pinned ? ' · pinned' : ''}</div>
                <div className="card-title">{n.title}</div>
                <div className="card-text hint">{n.body.replace(/[#*_>`]/g, '').slice(0, 140)}</div>
              </button>
            ))}
            <button className="btn wide" onClick={async () => {
              try {
                const n = await p.library.createSideNote(id, 'New note')
                loadSide()
                setOpenSide(n)
              } catch (e) {
                p.notify(`Could not make the note: ${String(e)}`)
              }
            }}>{Icon.plus} New side note</button>
          </div>
        )}
      </Sheet>
      {openSide && (
        <SideNoteView
          note={openSide}
          mine={isMine(openSide, p.library)}
          onClose={() => { setOpenSide(null); loadSide() }}
          onSave={async (n) => {
            try {
              await p.library.saveSideNote(n)
              setOpenSide(n)
              return true
            } catch (e) {
              p.notify(`Could not save: ${String(e)}`)
              return false
            }
          }}
          onDelete={async () => {
            try {
              await p.library.deleteSideNote(openSide.path)
              setOpenSide(null)
              loadSide()
            } catch (e) {
              p.notify(`Could not delete: ${String(e)}`)
            }
          }}
        />
      )}
    </>
  )
}

/** Side notes in this phone's own people/ folder are its to change. */
function isMine(n: SideNote, library: MobileLibrary): boolean {
  return n.path.replace(/\\/g, '/').includes(`/people/${library.authorId}/`)
}

/** The side note's text size, in % of normal, kept on this phone (the A− / A+ buttons). */
const ZOOM_KEY = 'obelus.sideNoteZoom'
const ZOOM_MIN = 60
const ZOOM_MAX = 200
const ZOOM_STEP = 10
function sideNoteZoom(): number {
  const n = Number(localStorage.getItem(ZOOM_KEY))
  return n >= ZOOM_MIN && n <= ZOOM_MAX ? n : 100
}
function saveSideNoteZoom(n: number): number {
  const z = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(n)))
  localStorage.setItem(ZOOM_KEY, String(z))
  return z
}

function SideNoteView({ note, mine, onClose, onSave, onDelete }: {
  note: SideNote
  mine: boolean
  onClose: () => void
  onSave: (n: SideNote) => Promise<boolean>
  onDelete: () => void
}) {
  const fresh = mine && !note.body && note.title === 'New note'
  const [editing, setEditing] = useState(fresh)
  const [title, setTitle] = useState(note.title)
  const [body, setBody] = useState(note.body)
  const [asking, setAsking] = useState(false)
  const [zoom, setZoom] = useState(sideNoteZoom)
  const changeZoom = (by: number) => setZoom((z) => saveSideNoteZoom(z + by))
  const reading = useRef<HTMLDivElement>(null)
  // Maths wider than the screen gets a line of its own that scrolls sideways; the note itself does not.
  useLayoutEffect(() => {
    const box = reading.current
    if (!box) return
    const mark = () => {
      const right = box.getBoundingClientRect().right
      for (const k of box.querySelectorAll<HTMLElement>('.katex')) {
        if (k.closest('.katex-display')) continue
        k.classList.remove('wide')
        if (k.getBoundingClientRect().right > right + 1) k.classList.add('wide')
      }
    }
    mark()
    window.addEventListener('resize', mark)
    return () => window.removeEventListener('resize', mark)
  }, [zoom, editing, note.body])
  useBack(editing ? () => setEditing(false) : onClose)

  return (
    <div className="editor" role="dialog" aria-label="Side note">
      <header className="topbar">
        <button className="icon-btn" aria-label="Back" onClick={editing ? () => setEditing(false) : onClose}>{Icon.back}</button>
        <div className="topbar-title"><div className="paper-name">{editing ? 'Edit side note' : note.title}</div></div>
        {!editing && (
          <>
            <button className="icon-btn text-size" aria-label="Smaller text" disabled={zoom <= ZOOM_MIN} onClick={() => changeZoom(-ZOOM_STEP)}>A−</button>
            <button className="icon-btn text-size big" aria-label="Larger text" disabled={zoom >= ZOOM_MAX} onClick={() => changeZoom(ZOOM_STEP)}>A+</button>
          </>
        )}
        {mine && !editing && <button className="btn" onClick={() => setEditing(true)}>Edit</button>}
        {editing && (
          <button className="btn primary" onClick={async () => {
            if (await onSave({ ...note, title: title.trim() || 'Untitled', body })) setEditing(false)
          }}>Save</button>
        )}
      </header>
      {editing ? (
        <div className="side-edit">
          <input className="side-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Title" />
          <textarea className="editor-text" value={body} onChange={(e) => setBody(e.target.value)}
            placeholder="Markdown, with $maths$ and $$display maths$$." />
          <button className="btn danger" onClick={() => setAsking(true)}>Delete this side note</button>
        </div>
      ) : (
        <div ref={reading} className="side-read md" style={{ fontSize: `${zoom}%` }}>
          {note.body.trim() ? md(note.body) : <p className="hint">Empty.</p>}
          {!mine && <p className="hint small">Written by {note.generated_by || note.author || 'someone else'}; read only here.</p>}
        </div>
      )}
      {asking && (
        <Confirm text="Delete this side note for good? There is no Recycle Bin on the phone." yes="Delete"
          onNo={() => setAsking(false)} onYes={() => { setAsking(false); onDelete() }} />
      )}
    </div>
  )
}
