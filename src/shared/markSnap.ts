import type { Rect, Target } from './types'
import { rectsForWords, Word } from './pageText'

/**
 * Text marks keep the boxes of their words from when they were made. When the way word boxes are
 * worked out improves (as on 4 Dec 2026, when letters started being measured in the PDF's own font),
 * old marks would stay where the old boxes were, a little off their words. This finds, for each text
 * mark on a page, the same words near where the mark is, and gives their boxes now. Marks whose quote
 * is not found close by, or that would change shape (another number of lines), are left as they are.
 */

const letters = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')

function union(rs: Rect[]): [number, number, number, number] {
  return [Math.min(...rs.map((r) => r[0])), Math.min(...rs.map((r) => r[1])),
    Math.max(...rs.map((r) => r[0] + r[2])), Math.max(...rs.map((r) => r[1] + r[3]))]
}

function overlapShare(a: Rect[], b: Rect[]): number {
  const [ax0, ay0, ax1, ay1] = union(a)
  const [bx0, by0, bx1, by1] = union(b)
  const w = Math.min(ax1, bx1) - Math.max(ax0, bx0)
  const h = Math.min(ay1, by1) - Math.max(ay0, by0)
  if (w <= 0 || h <= 0) return 0
  return (w * h) / Math.min((ax1 - ax0) * (ay1 - ay0), (bx1 - bx0) * (by1 - by0))
}

/** Every run of consecutive words whose letters spell `quote`. */
function occurrences(words: Word[], quote: string): Word[][] {
  const q = letters(quote)
  if (!q) return []
  const sorted = [...words].sort((a, b) => a.index - b.index)
  let all = ''
  const owner: number[] = []
  const startOf: number[] = []
  sorted.forEach((w, i) => {
    startOf.push(all.length)
    const t = letters(w.text)
    all += t
    for (let k = 0; k < t.length; k++) owner.push(i)
  })
  const out: Word[][] = []
  for (let at = all.indexOf(q); at >= 0; at = all.indexOf(q, at + 1)) {
    // Only runs that start at a word's start, so "on" never matches inside "control".
    if (startOf[owner[at]] !== at) continue
    out.push(sorted.slice(owner[at], owner[at + q.length - 1] + 1))
  }
  return out
}

/** New boxes for the page's text marks whose words now measure differently; by mark id. */
export function resnapMarks(targets: readonly Target[], page: number, words: Word[]): Map<string, Rect[]> {
  const out = new Map<string, Rect[]>()
  for (const t of targets) {
    if (t.kind !== 'text' || t.page !== page || !t.quote?.exact || !t.rects?.length) continue
    let best: Rect[] | null = null
    let bestShare = 0.5
    for (const run of occurrences(words, t.quote.exact)) {
      const rects = rectsForWords(run)
      if (rects.length !== t.rects.length) continue
      const share = overlapShare(rects, t.rects)
      if (share > bestShare) { best = rects; bestShare = share }
    }
    if (!best) continue
    const moved = best.some((r, i) => r.some((v, k) => Math.abs(v - t.rects![i][k]) > 0.3))
    if (moved) out.set(t.id, best)
  }
  return out
}
