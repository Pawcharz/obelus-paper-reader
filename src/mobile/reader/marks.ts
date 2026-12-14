import type { Annotations, Layer, MarginNote, Rect, Target } from '../../shared/types'
import { joinLines } from '../../shared/markShape'

/** One identity's notes as the reader shows them: the phone's own are editable, the rest read only. */
export interface ShownLayer {
  person: string
  mine: boolean
  annotations: Annotations
  strokes: Layer['ink']['strokes']
}

export interface MarkRef {
  id: string
  person: string
}

/** Boxes a mark is drawn with: one per line for text, as it was made for regions. */
export function markRects(t: Target): Rect[] {
  const rects = t.rects ?? []
  return t.style === 'region' || t.style === 'equation' ? rects : joinLines(rects)
}

/** The mark under a point of a page, the phone's own first, the smallest when several overlap. */
export function markAt(layers: ShownLayer[], page: number, x: number, y: number, pad: number): MarkRef | null {
  let best: { ref: MarkRef; area: number } | null = null
  for (const l of layers) {
    for (const t of l.annotations.targets) {
      if (t.page !== page) continue
      for (const r of markRects(t)) {
        if (x < r[0] - pad || x > r[0] + r[2] + pad || y < r[1] - pad || y > r[1] + r[3] + pad) continue
        const area = r[2] * r[3] + (l.mine ? 0 : 1e6)
        if (!best || area < best.area) best = { ref: { id: t.id, person: l.person }, area }
      }
    }
  }
  return best?.ref ?? null
}

/** The notes about a mark. */
export function notesAbout(layer: ShownLayer, markId: string): MarginNote[] {
  return layer.annotations.marginNotes.filter((n) => n.targetIds.includes(markId))
}

/** All notes on a page, with whose they are, top to bottom. */
export function notesOnPage(layers: ShownLayer[], page: number): { note: MarginNote; layer: ShownLayer }[] {
  return layers
    .flatMap((l) => l.annotations.marginNotes.filter((n) => n.page === page).map((note) => ({ note, layer: l })))
    .sort((a, b) => a.note.box[1] - b.note.box[1])
}

/** A short name for an identity, for the note cards. */
export function personLabel(person: string, mine: boolean): string {
  if (mine) return 'You (this phone)'
  if (person.startsWith('google-')) return 'Your account'
  if (person.startsWith('phone-')) return 'Another phone'
  return `Computer ${person.slice(0, 6)}`
}

/** Notes whose markers sit close together on the page edge, gathered so each can still be tapped. */
export function badgeGroups(items: { note: MarginNote; layer: ShownLayer }[], scale: number, minGap = 30): {
  y: number
  side: 'left' | 'right'
  items: { note: MarginNote; layer: ShownLayer }[]
}[] {
  const groups: { y: number; side: 'left' | 'right'; items: { note: MarginNote; layer: ShownLayer }[] }[] = []
  for (const side of ['left', 'right'] as const) {
    const mine = items.filter((i) => (i.note.box[0] < 0 ? 'left' : 'right') === side)
    for (const it of mine) {
      const y = it.note.box[1] * scale
      const last = groups[groups.length - 1]
      if (last && last.side === side && y - last.y < minGap) last.items.push(it)
      else groups.push({ y, side, items: [it] })
    }
  }
  return groups
}

/**
 * The first words of a note, for its label on the page edge: what was typed, or what the
 * handwriting was read as. Maths is kept as its source, shortened like the words.
 */
export function noteSnippet(note: MarginNote, maxChars = 28): string {
  const text = note.text.replace(/\s+/g, ' ').trim()
  if (!text) return note.input === 'typed' ? '(empty)' : 'Handwriting'
  if (text.length <= maxChars) return text
  const cut = text.slice(0, maxChars)
  const space = cut.lastIndexOf(' ')
  return `${space > maxChars / 2 ? cut.slice(0, space) : cut}…`
}
