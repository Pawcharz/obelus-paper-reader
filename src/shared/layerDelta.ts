import type { Annotations, InkFile, Stroke } from './types'

/**
 * Saving a paper's notes used to send the whole layer, ink included, from the window to the main
 * process each time. Sending copies it on the window's thread: on a paper with 2 MB of ink that held
 * the screen for 130-600 ms after every erase or drag (performance log, 4 Dec 2026). Now the ink goes
 * whole only once; after that only the strokes added and removed since the last save, and nothing
 * when the ink did not change. The main process keeps the full ink and writes the file.
 */

export interface InkDelta {
  /** The save this one follows (the main process must hold exactly that ink), and this one's number. */
  base: number
  seq: number
  /** New strokes with their place in the new list, in increasing order of place. */
  added: { index: number; stroke: Stroke }[]
  removed: string[]
  /** The new list's length, to check the result. */
  count: number
}

export interface LayerSave {
  annotations: Annotations
  /** The whole ink, with the number that later deltas build on. */
  ink?: InkFile
  inkSeq?: number
  inkDelta?: InkDelta
}

/** What changed from prev to next. Strokes are never changed in place, so identity tells. */
export function inkChanges(prev: readonly Stroke[], next: readonly Stroke[]): Pick<InkDelta, 'added' | 'removed' | 'count'> {
  const before = new Set(prev)
  const after = new Set(next)
  const added: InkDelta['added'] = []
  next.forEach((s, index) => { if (!before.has(s)) added.push({ index, stroke: s }) })
  return { added, removed: prev.filter((s) => !after.has(s)).map((s) => s.id), count: next.length }
}

/** Applies a delta to the strokes it was made from; null when the result does not check out. */
export function applyInkChanges(prev: readonly Stroke[], d: Pick<InkDelta, 'added' | 'removed' | 'count'>): Stroke[] | null {
  const gone = new Set(d.removed)
  const out = prev.filter((s) => !gone.has(s.id))
  if (out.length !== prev.length - gone.size) return null
  for (const { index, stroke } of d.added) {
    if (index > out.length) return null
    out.splice(index, 0, stroke)
  }
  return out.length === d.count ? out : null
}
