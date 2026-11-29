import { ReactNode } from 'react'
import { defaultUrlTransform } from 'react-markdown'
import { Annotations, MarginNote } from '../../shared/types'
import { targetLabel } from '../../shared/inkLogic'
import { parseTextLink } from '../../shared/textFind'

/** Links an agent can write in a side note or an answer, explained in the library's AGENTS.md. */
export function noteUrl(url: string): string {
  return /^(note|mark|page|text|side):/i.test(url) ? url : defaultUrlTransform(url)
}

/** side:<side note id>, or side:<id>#<note or mark id> for the part of it about that note or mark. */
export function parseSideLink(href: string): { id: string; anchor: string } | null {
  const m = /^side:([^#\s]+)(?:#(\S+))?$/i.exec(href.trim())
  return m ? { id: decodeURIComponent(m[1]), anchor: m[2] ? decodeURIComponent(m[2]).replace(/^(note|mark):/i, '') : '' } : null
}

/** A side note matches a side: link by its id, or by its file name without `.md`. */
export function sideNoteMatches(n: { id: string; path: string }, id: string): boolean {
  const file = n.path.replace(/\\/g, '/').split('/').pop()?.replace(/\.md$/i, '') ?? ''
  return n.id === id || file === id
}

/** The visible text of a link, for looking the paper up. */
function plainText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(plainText).join('')
  if (node && typeof node === 'object' && 'props' in node) return plainText((node.props as { children?: ReactNode }).children)
  return ''
}

export interface LinkProps {
  annotations: Annotations | null
  onJumpNote: (n: MarginNote) => void
  onJumpTarget: (id: string) => void
  onJumpPage: (page: number) => void
  onJumpText: (page: number, quote: string) => void
  onWebLink: (text: string, url: string, clientX: number, clientY: number) => void
  /** A side: link: opens that side note in the notes pane, at the part about `anchor` when given. */
  onSideNote?: (id: string, anchor: string) => void
}

export function NoteLink({ href = '', children, ...p }: LinkProps & { href?: string; children?: ReactNode }) {
  if (/^side:/i.test(href)) {
    const s = parseSideLink(href)
    if (!s || !p.onSideNote) return <span className="note-link broken" data-testid="note-link-broken" title="Nothing to go to: the link needs a side note's id, as side:n-answers-1">{children}</span>
    return (
      <a href={href} className="note-link side" data-testid="note-link-side" title="Open the side note"
        onClick={(e) => { e.preventDefault(); p.onSideNote?.(s.id, s.anchor) }}>{children}</a>
    )
  }
  // Words on a page: text:<page from 1>:<quote>.
  if (/^text:/i.test(href)) {
    const t = parseTextLink(href)
    if (!t) return <span className="note-link broken" data-testid="note-link-broken" title="Nothing to go to: the link needs a page and the words to find, as text:4:Training objective">{children}</span>
    return (
      <a href={href} className="note-link text" data-testid="note-link-text" title={`Go to “${t.quote}” on p. ${t.page}`}
        onClick={(e) => { e.preventDefault(); p.onJumpText(t.page - 1, t.quote) }}>{children}</a>
    )
  }
  const m = /^(note|mark|page):(.+)$/i.exec(href)
  if (m) {
    const kind = m[1].toLowerCase()
    const id = m[2].trim()
    const note = kind === 'note' ? p.annotations?.marginNotes.find((n) => n.id === id) : undefined
    const mark = kind === 'mark' ? p.annotations?.targets.find((t) => t.id === id) : undefined
    const page = kind === 'page' ? Number.parseInt(id, 10) : NaN
    const found = note || mark || (kind === 'page' && page >= 1)
    if (!found) {
      return <span className="note-link broken" data-testid="note-link-broken" title={`Nothing to go to: ${kind} ${id} is not in this paper`}>{children}</span>
    }
    const title = note ? `Go to your note on p. ${note.page + 1}: ${note.text}` : mark ? `Go to the mark: ${targetLabel(mark, true)}` : `Go to page ${page}`
    return (
      <a href={href} className={`note-link ${kind}`} data-testid={`note-link-${kind}`} title={title}
        onClick={(e) => {
          e.preventDefault()
          if (note) p.onJumpNote(note)
          else if (mark) p.onJumpTarget(mark.id)
          else p.onJumpPage(page - 1)
        }}>{children}</a>
    )
  }
  if (/^https?:\/\//i.test(href)) {
    return (
      <a href={href} data-testid="note-link-web" title={href}
        onClick={(e) => { e.preventDefault(); p.onWebLink(plainText(children), href, e.clientX, e.clientY) }}>{children}</a>
    )
  }
  return <a href={href}>{children}</a>
}
