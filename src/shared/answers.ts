/**
 * Answers and comments an agent writes onto the page: one Markdown file each, in
 * `people/<author-id>/answers/`, attached to a margin note or a mark by its id. They live apart from
 * `annotations.json`, so writing one can never damage the reader's own notes.
 */
import type { Annotations, MarginNote, Target } from './types'

export type AnswerKind = 'answer' | 'comment'

/** What an answer is attached to: a margin note (`note:<id>`) or a mark (`mark:<id>`). */
export interface AnswerAbout {
  kind: 'note' | 'mark'
  id: string
}

export interface Answer {
  id: string
  /** Null when the file does not say, or says it in a way that cannot be read. */
  about: AnswerAbout | null
  /** "answer" to a question, or a "comment" nobody asked for. Only changes the label. */
  kind: AnswerKind
  /** Who wrote it, such as "claude". */
  generated_by: string
  /** ISO time it was written; the file's own time when the file does not say. */
  created: string
  /** Markdown, with $…$ and $$…$$ maths. */
  body: string
  /** Absolute path of the Markdown file. */
  path: string
}

function str(v: unknown): string {
  if (v === null || v === undefined) return ''
  if (v instanceof Date) return v.toISOString()
  return String(v).trim()
}

/** Reads `note:<id>` or `mark:<id>`; `target:` is accepted for a mark, as the file calls marks targets. */
export function parseAbout(value: unknown): AnswerAbout | null {
  const m = /^(note|mark|target)\s*:\s*(\S+)$/i.exec(str(value))
  if (!m) return null
  return { kind: m[1].toLowerCase() === 'note' ? 'note' : 'mark', id: m[2] }
}

/**
 * An answer from its file's frontmatter and text. Nothing is required: a file with no `about` is
 * kept and shown as not attached, so nothing an agent wrote is silently lost.
 */
export function answerFromData(data: Record<string, unknown>, body: string, path: string, fileTime = ''): Answer {
  const name = path.replace(/\\/g, '/').split('/').pop()?.replace(/\.md$/i, '') ?? ''
  const created = str(data.created)
  return {
    id: str(data.id) || name,
    about: parseAbout(data.about),
    kind: str(data.kind).toLowerCase() === 'comment' ? 'comment' : 'answer',
    generated_by: str(data.generated_by) || str(data.author),
    created: created && !Number.isNaN(Date.parse(created)) ? created : fileTime,
    body: body.replace(/^(\r?\n)+/, '').trimEnd(),
    path
  }
}

export interface MatchedAnswers {
  /** By margin note id, oldest first. */
  byNote: Map<string, Answer[]>
  /** By mark (target) id, oldest first. */
  byMark: Map<string, Answer[]>
  /** Attached to nothing in the paper now: the note or mark was deleted, or the file names none. */
  loose: Answer[]
}

const byTime = (a: Answer, b: Answer): number => a.created.localeCompare(b.created) || a.id.localeCompare(b.id)

/** Puts each answer with the note or mark it is about. Ones whose note or mark is gone are `loose`. */
export function matchAnswers(answers: Answer[], annotations: Pick<Annotations, 'marginNotes' | 'targets'> | null): MatchedAnswers {
  const notes = new Set((annotations?.marginNotes ?? []).map((n) => n.id))
  const marks = new Set((annotations?.targets ?? []).map((t) => t.id))
  const out: MatchedAnswers = { byNote: new Map(), byMark: new Map(), loose: [] }
  for (const a of [...answers].sort(byTime)) {
    const map = a.about?.kind === 'note' ? out.byNote : out.byMark
    const known = a.about && (a.about.kind === 'note' ? notes : marks).has(a.about.id)
    if (!a.about || !known) out.loose.push(a)
    else map.set(a.about.id, [...(map.get(a.about.id) ?? []), a])
  }
  return out
}

/** The label over an answer: "Answer · claude · 29 Nov 2026". */
export function answerLabel(a: Pick<Answer, 'kind' | 'generated_by' | 'created'>): string {
  const parts = [a.kind === 'comment' ? 'Comment' : 'Answer']
  if (a.generated_by) parts.push(a.generated_by)
  const t = Date.parse(a.created)
  if (!Number.isNaN(t)) parts.push(new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }))
  return parts.join(' · ')
}

/** Where the badge of an answered mark goes: just right of the end of its last line, in page units. */
export function markBadgePoint(t: Pick<Target, 'rects'>): [number, number] | null {
  const r = t.rects?.[t.rects.length - 1]
  return r ? [r[0] + r[2], r[1]] : null
}

/** Where the badge of an answered note goes: its top right corner, in page units. */
export function noteBadgePoint(n: Pick<MarginNote, 'box'>): [number, number] {
  return [n.box[0] + n.box[2], n.box[1]]
}
