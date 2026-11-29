import { Layer, MarginNote, Rect, Stroke, Target } from './types'
import { Word, buildQuote, rectsForWords } from './pageText'
import { boxOf, clusterBox, clusterStrokes, makeEquationTarget, readableQuote } from './inkLogic'
import { latexRunAt } from './mathText'
import { parseTextLink } from './textFind'

/**
 * Rebuilding a report: its HTML is turned into a PDF again, and everything written on the old PDF
 * is carried over to the new one, placed against the text it was placed against.
 *
 * The two PDFs hold the same words in the same order; what differs is where pages break, sometimes
 * the spacing, and the maths (loose symbols or nothing in an old PDF, `$LaTeX$` in a new one). So the
 * words of the two are lined up once (`planRebuild`), and every mark, note and stroke is then moved
 * by where its words, or the words beside it, went (`rebuildLayer`).
 */

/** The words of one PDF page with their places, and the page's size, in page units. */
export interface DocPage {
  width: number
  height: number
  words: Word[]
}

interface FlatWord {
  page: number
  /** Position among the page's words. */
  local: number
  word: Word
  token: string
}

export interface RebuildPlan {
  oldPages: DocPage[]
  newPages: DocPage[]
  oldFlat: FlatWord[]
  newFlat: FlatWord[]
  /** Where each page's words start in the flat list. */
  oldStart: number[]
  newStart: number[]
  /** For each old word, the new word it is, or -1. */
  map: Int32Array
  /** For each old word, the nearest lined-up old word before it (-1: none) and after it (length: none). */
  prev: Int32Array
  next: Int32Array
  /** For each old page, the new page most of its words are on. */
  pageMap: number[]
}

/** What a word is compared by: its letters and digits, so case and punctuation do not matter. */
export function tokenOf(text: string): string {
  const t = text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
  return t || text
}

const LCS_CELLS = 1_000_000

/** The longest common run of tokens, for a stretch small enough to compare every pair. */
function lcsInto(map: Int32Array, a: string[], a0: number, a1: number, b: string[], b0: number, b1: number): void {
  const n = a1 - a0
  const m = b1 - b0
  const w = m + 1
  const table = new Uint16Array((n + 1) * w)
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i * w + j] = a[a0 + i] === b[b0 + j] ? table[(i + 1) * w + j + 1] + 1 : Math.max(table[(i + 1) * w + j], table[i * w + j + 1])
    }
  }
  for (let i = 0, j = 0; i < n && j < m;) {
    if (a[a0 + i] === b[b0 + j]) map[a0 + i++] = b0 + j++
    else if (table[(i + 1) * w + j] >= table[i * w + j + 1]) i++
    else j++
  }
}

/** Tokens that occur once on each side, as pairs in an order both sides agree on. */
function uniquePairs(a: string[], a0: number, a1: number, b: string[], b0: number, b1: number): [number, number][] {
  const seen = new Map<string, { ia: number; ca: number; ib: number; cb: number }>()
  for (let i = a0; i < a1; i++) {
    const e = seen.get(a[i])
    if (e) e.ca++
    else seen.set(a[i], { ia: i, ca: 1, ib: -1, cb: 0 })
  }
  for (let j = b0; j < b1; j++) {
    const e = seen.get(b[j])
    if (e) {
      e.cb++
      e.ib = j
    }
  }
  const pairs = [...seen.values()].filter((e) => e.ca === 1 && e.cb === 1).map((e): [number, number] => [e.ia, e.ib]).sort((x, y) => x[0] - y[0])
  // The longest run of pairs that also rises on the other side.
  const tails: number[] = []
  const back: number[] = new Array(pairs.length).fill(-1)
  for (let k = 0; k < pairs.length; k++) {
    let lo = 0
    let hi = tails.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (pairs[tails[mid]][1] < pairs[k][1]) lo = mid + 1
      else hi = mid
    }
    back[k] = lo > 0 ? tails[lo - 1] : -1
    tails[lo] = k
  }
  const out: [number, number][] = []
  for (let k = tails.length ? tails[tails.length - 1] : -1; k >= 0; k = back[k]) out.push(pairs[k])
  return out.reverse()
}

/**
 * Lines up two lists of tokens that are mostly the same in the same order. Returns, for each token
 * of `a`, the position of the same token in `b`, or -1. Positions only ever rise.
 */
export function alignTokens(a: string[], b: string[]): Int32Array {
  const map = new Int32Array(a.length).fill(-1)
  const todo: [number, number, number, number][] = [[0, a.length, 0, b.length]]
  while (todo.length) {
    let [a0, a1, b0, b1] = todo.pop()!
    while (a0 < a1 && b0 < b1 && a[a0] === b[b0]) map[a0++] = b0++
    while (a0 < a1 && b0 < b1 && a[a1 - 1] === b[b1 - 1]) map[--a1] = --b1
    if (a0 >= a1 || b0 >= b1) continue
    if ((a1 - a0) * (b1 - b0) <= LCS_CELLS) {
      lcsInto(map, a, a0, a1, b, b0, b1)
      continue
    }
    const pairs = uniquePairs(a, a0, a1, b, b0, b1)
    if (pairs.length === 0) continue
    let pa = a0
    let pb = b0
    for (const [i, j] of pairs) {
      map[i] = j
      todo.push([pa, i, pb, j])
      pa = i + 1
      pb = j + 1
    }
    todo.push([pa, a1, pb, b1])
  }
  return map
}

function flatten(pages: DocPage[]): { flat: FlatWord[]; start: number[] } {
  const flat: FlatWord[] = []
  const start: number[] = []
  pages.forEach((p, page) => {
    start.push(flat.length)
    p.words.forEach((word, local) => flat.push({ page, local, word, token: tokenOf(word.text) }))
  })
  return { flat, start }
}

/** Lines up the words of the old PDF with those of the new one. */
export function planRebuild(oldPages: DocPage[], newPages: DocPage[]): RebuildPlan {
  const o = flatten(oldPages)
  const n = flatten(newPages)
  const map = alignTokens(o.flat.map((w) => w.token), n.flat.map((w) => w.token))
  const prev = new Int32Array(map.length)
  const next = new Int32Array(map.length)
  for (let i = 0, last = -1; i < map.length; i++) {
    prev[i] = last
    if (map[i] >= 0) last = i
  }
  for (let i = map.length - 1, last = map.length; i >= 0; i--) {
    next[i] = last
    if (map[i] >= 0) last = i
  }
  const pageMap = oldPages.map((_, page) => {
    const votes = new Map<number, number>()
    const end = page + 1 < o.start.length ? o.start[page + 1] : o.flat.length
    for (let g = o.start[page]; g < end; g++) {
      if (map[g] >= 0) votes.set(n.flat[map[g]].page, (votes.get(n.flat[map[g]].page) ?? 0) + 1)
    }
    let best = -1
    for (const [p, c] of votes) if (best < 0 || c > votes.get(best)! || (c === votes.get(best) && p < best)) best = p
    return best
  })
  // A page with no words of its own (a full-page picture) goes where its neighbours went.
  for (let p = 0; p < pageMap.length; p++) {
    if (pageMap[p] >= 0) continue
    const before = p > 0 ? pageMap[p - 1] : -1
    pageMap[p] = Math.min(Math.max(newPages.length - 1, 0), before >= 0 ? before + 1 : p)
  }
  return { oldPages, newPages, oldFlat: o.flat, newFlat: n.flat, oldStart: o.start, newStart: n.start, map, prev, next, pageMap }
}

/** The new page for an old page number (from 0), for whole-page marks and page links. */
export function newPageFor(plan: RebuildPlan, oldPage: number): number {
  const last = Math.max(plan.newPages.length - 1, 0)
  if (oldPage < 0) return 0
  return Math.min(last, oldPage < plan.pageMap.length ? plan.pageMap[oldPage] : oldPage)
}

interface Span {
  /** First and last new word, in the flat list. */
  lo: number
  hi: number
  /** Every word was found, or the words not found fill a whole gap that has a counterpart. */
  exact: boolean
  /** How many of the old words were found as they are. */
  matched: number
}

/**
 * Where a run of old words (flat positions s..e) is in the new PDF. Words that were lined up say so
 * directly. Words that were not (maths, text that changed) lie in a gap between two that were, and
 * are given the matching share of what the new PDF has in that gap.
 */
function mapRun(plan: RebuildPlan, s: number, e: number): Span | null {
  const { map, prev, next } = plan
  const newLen = plan.newFlat.length
  const edge = (g: number, upper: boolean): { at: number; whole: boolean } => {
    if (map[g] >= 0) return { at: map[g], whole: true }
    const p = prev[g]
    const n = next[g]
    const a = p >= 0 ? map[p] + 1 : 0
    const b = n < map.length ? map[n] - 1 : newLen - 1
    const oldLen = n - p - 1
    const gap = b - a + 1
    const rank = g - p - 1
    if (gap <= 0) return { at: upper ? a - 1 : a, whole: true }
    return upper
      ? { at: a + Math.ceil(((rank + 1) * gap) / oldLen) - 1, whole: g === n - 1 }
      : { at: a + Math.floor((rank * gap) / oldLen), whole: g === p + 1 }
  }
  const lo = edge(s, false)
  const hi = edge(e, true)
  if (lo.at > hi.at || lo.at < 0 || hi.at >= newLen) return null
  let matched = 0
  for (let g = s; g <= e; g++) if (map[g] >= 0) matched++
  return { lo: lo.at, hi: hi.at, exact: lo.whole && hi.whole, matched }
}

/** Runs of neighbouring numbers in a sorted list, as [first, last]. */
function runsOf(sorted: number[]): [number, number][] {
  const runs: [number, number][] = []
  for (const g of sorted) {
    const last = runs[runs.length - 1]
    if (last && g === last[1] + 1) last[1] = g
    else runs.push([g, g])
  }
  return runs
}

const centreY = (r: Rect): number => r[1] + r[3] / 2
const centreX = (r: Rect): number => r[0] + r[2] / 2

function boundsOf(rects: Rect[]): Rect {
  const x0 = Math.min(...rects.map((r) => r[0]))
  const y0 = Math.min(...rects.map((r) => r[1]))
  const x1 = Math.max(...rects.map((r) => r[0] + r[2]))
  const y1 = Math.max(...rects.map((r) => r[1] + r[3]))
  return [x0, y0, x1 - x0, y1 - y0]
}

function inRects(w: Word, rects: Rect[], pad = 1): boolean {
  const x = centreX(w.rect)
  const y = centreY(w.rect)
  return rects.some((r) => x >= r[0] - pad && x <= r[0] + r[2] + pad && y >= r[1] - pad && y <= r[1] + r[3] + pad)
}

/**
 * The words of the old page a text mark is on, as positions on that page: where its quote is
 * written (the place nearest the mark's boxes, when it is written more than once), else the words
 * under its boxes.
 */
function oldWordsOf(page: DocPage, t: Target): { words: number[]; sure: boolean } {
  const rects = t.rects ?? []
  const quote = (t.quote?.exact ?? '').split(/\s+/).filter(Boolean).map(tokenOf)
  const letters = (tokens: string[]): string => tokens.join('').replace(/[^\p{L}\p{N}]/gu, '')
  if (quote.length) {
    const tokens = page.words.map((w) => tokenOf(w.text))
    let best = -1
    let bestD = Infinity
    for (let i = 0; i + quote.length <= tokens.length; i++) {
      let same = true
      for (let k = 0; k < quote.length && same; k++) same = tokens[i + k] === quote[k]
      if (!same) continue
      const r = page.words[i].rect
      const d = rects.length ? Math.abs(r[1] - rects[0][1]) * 3 + Math.abs(r[0] - rects[0][0]) : 0
      if (d < bestD) {
        bestD = d
        best = i
      }
    }
    if (best >= 0) return { words: quote.map((_, k) => best + k), sure: true }
  }
  // Two marks joined into one quote are not one run of words; the words under the boxes are then the quote.
  const words = page.words.map((w, i) => (inRects(w, rects) ? i : -1)).filter((i) => i >= 0)
  return { words, sure: quote.length === 0 || letters(words.map((i) => tokenOf(page.words[i].text))) === letters(quote) }
}

export type Placement = 'placed' | 'rough' | 'unplaced'

/** What happened to one mark, note or piece of ink. */
export interface RebuildEntry {
  type: 'mark' | 'equation' | 'region' | 'note' | 'ink'
  id: string
  /** A few words to know it by: the start of the quote or of the note. */
  label: string
  status: Placement
  /** Why it is rough or not placed, as a sentence for the user. */
  reason?: string
  /** Page (from 0) and top-left corner before and after. */
  from: { page: number; x: number; y: number }
  to: { page: number; x: number; y: number }
}

/** How far something moved, and to which page. */
interface Shift {
  page: number
  dx: number
  dy: number
}

function short(text: string, max = 48): string {
  const t = text.replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

interface Found {
  /** Words of the new PDF, as flat positions, sorted. */
  words: number[]
  exact: boolean
  reason?: string
}

/** The new words for a set of old words (flat positions, sorted). */
function findWords(plan: RebuildPlan, oldWords: number[]): Found | null {
  const out: number[] = []
  let exact = true
  let matched = 0
  for (const [s, e] of runsOf(oldWords)) {
    const span = mapRun(plan, s, e)
    if (!span) continue
    exact = exact && span.exact
    matched += span.matched
    for (let g = span.lo; g <= span.hi; g++) if (out.length === 0 || g > out[out.length - 1]) out.push(g)
  }
  if (out.length === 0) return null
  // Words of prose that are not in the new PDF as they were: the report's text was changed here.
  const reworded = oldWords.filter((g) => plan.map[g] < 0 && /^\p{L}{3,}[.,;:!?]?$/u.test(plan.oldFlat[g].word.text)).length
  if (exact && reworded >= 2) {
    return { words: out, exact: false, reason: 'The report says this in other words now; it was placed on the words that are there instead.' }
  }
  if (!exact) {
    return { words: out, exact: false, reason: matched === 0 ? 'It is maths, or text that is written differently in the new PDF, so it was placed by the words around it.' : 'Part of it is maths, or text that is written differently in the new PDF.' }
  }
  return { words: out, exact: true }
}

/** A quote that could not be found on its old page, looked for in the whole new PDF. */
function searchQuote(plan: RebuildPlan, t: Target): Found | null {
  const q = t.quote
  const want = (q?.exact ?? '').split(/\s+/).filter(Boolean).map(tokenOf)
  if (want.length === 0) return null
  const tokens = plan.newFlat
  const context = (text: string): string[] => text.split(/\s+/).filter(Boolean).map(tokenOf)
  const before = context(q?.prefix ?? '').slice(1)
  const after = context(q?.suffix ?? '').slice(0, -1)
  const expected = newPageFor(plan, t.page ?? 0)
  let best: { at: number; score: number } | null = null
  let ties = 0
  for (let i = 0; i + want.length <= tokens.length; i++) {
    let same = true
    for (let k = 0; k < want.length && same; k++) same = tokens[i + k].token === want[k]
    if (!same) continue
    let score = 0
    for (let k = 1; k <= before.length && i - k >= 0 && tokens[i - k].token === before[before.length - k]; k++) score += 2
    for (let k = 0; k < after.length && i + want.length + k < tokens.length && tokens[i + want.length + k].token === after[k]; k++) score += 2
    score -= Math.abs(tokens[i].page - expected) * 0.5
    if (!best || score > best.score) {
      best = { at: i, score }
      ties = 1
    } else if (score === best.score) ties++
  }
  if (!best) return null
  const words = want.map((_, k) => best!.at + k)
  return ties > 1
    ? { words, exact: false, reason: 'These words are written in more than one place; the first was taken.' }
    : { words, exact: true }
}

/** The page most of the words are on, with those words as positions on it. */
function mainPage(plan: RebuildPlan, words: number[]): { page: number; locals: number[]; split: boolean } {
  const byPage = new Map<number, number[]>()
  for (const g of words) {
    const w = plan.newFlat[g]
    byPage.set(w.page, [...(byPage.get(w.page) ?? []), w.local])
  }
  let page = -1
  for (const [p, l] of byPage) if (page < 0 || l.length > byPage.get(page)!.length) page = p
  return { page, locals: byPage.get(page)!, split: byPage.size > 1 }
}

function clampY(y: number, h: number, pageHeight: number): number {
  return Math.max(0, Math.min(y, pageHeight - h))
}

/** Where an old page position lands when nothing says where it should go: the same place, kept on a page that exists. */
function keptInPlace(plan: RebuildPlan, page: number, box: Rect): Shift {
  const to = Math.min(Math.max(page, 0), Math.max(plan.newPages.length - 1, 0))
  const h = plan.newPages[to]?.height ?? box[1] + box[3]
  return { page: to, dx: 0, dy: clampY(box[1], box[3], h) - box[1] }
}

/** Sideways move for something on the old page that follows no words of its own: none, unless the page changed width. */
function sidewaysShift(plan: RebuildPlan, oldPage: number, newPage: number, box: Rect): number {
  const ow = plan.oldPages[oldPage]?.width ?? 0
  const nw = plan.newPages[newPage]?.width ?? ow
  if (Math.abs(nw - ow) < 1 || ow <= 0) return 0
  const cx = centreX(box)
  // The left margin stays at the left edge, the right margin at the right edge, the page in proportion.
  if (cx < 0) return 0
  if (cx > ow) return nw - ow
  return box[0] * (nw / ow) - box[0]
}

/** A lined-up word of the old page with where it is now. */
interface Neighbour {
  /** Top, middle and bottom of the word on the old page and in the new PDF. */
  old: { top: number; mid: number; bottom: number }
  now: { page: number; top: number; mid: number; bottom: number }
}

function neighbour(plan: RebuildPlan, g: number): Neighbour {
  const from = plan.oldFlat[g].word.rect
  const to = plan.newFlat[plan.map[g]]
  const span = (r: Rect) => ({ top: r[1], mid: centreY(r), bottom: r[1] + r[3] })
  return { old: span(from), now: { page: to.page, ...span(to.word.rect) } }
}

/**
 * The lined-up words of the old page nearest above and below a height: the line of text at or
 * just above it, and the one at or just below it. Either can be missing.
 */
function linesAround(plan: RebuildPlan, page: number, above: number, below = above): { above: Neighbour | null; below: Neighbour | null } {
  const start = plan.oldStart[page]
  if (start === undefined) return { above: null, below: null }
  const end = page + 1 < plan.oldStart.length ? plan.oldStart[page + 1] : plan.oldFlat.length
  let a = -1
  let b = -1
  for (let g = start; g < end; g++) {
    if (plan.map[g] < 0) continue
    const cy = centreY(plan.oldFlat[g].word.rect)
    if (cy <= above && (a < 0 || cy > centreY(plan.oldFlat[a].word.rect))) a = g
    if (cy >= below && (b < 0 || cy < centreY(plan.oldFlat[b].word.rect))) b = g
  }
  return { above: a >= 0 ? neighbour(plan, a) : null, below: b >= 0 ? neighbour(plan, b) : null }
}

interface LineAnchor {
  shift: Shift
  /** How far, up or down, the nearest line is from the place asked about. */
  distance: number
  /** The lines above and below are on different pages now, so only the nearer one was followed. */
  split: boolean
}

/**
 * How the text beside a height on the old page moved. On a line of text, it is how that line moved.
 * Between two lines (beside a figure or an equation), it is in proportion between them, so the
 * place keeps its share of the way from the line above to the line below.
 */
function lineAnchor(plan: RebuildPlan, page: number, y: number): LineAnchor | null {
  const { above, below } = linesAround(plan, page, y)
  if (!above && !below) return null
  const rigid = (n: Neighbour): Shift => ({ page: n.now.page, dx: 0, dy: n.now.mid - n.old.mid })
  if (above && below) {
    const gap = below.old.mid - above.old.mid
    const distance = Math.min(y - above.old.mid, below.old.mid - y)
    if (above.now.page === below.now.page && below.now.mid >= above.now.mid) {
      const share = gap > 0.01 ? (y - above.old.mid) / gap : 0
      return { shift: { page: above.now.page, dx: 0, dy: above.now.mid + share * (below.now.mid - above.now.mid) - y }, distance, split: false }
    }
    return { shift: rigid(y - above.old.mid <= below.old.mid - y ? above : below), distance, split: true }
  }
  const only = (above ?? below)!
  return { shift: rigid(only), distance: Math.abs(only.old.mid - y), split: false }
}

/** A line of text this near is "beside" a note or drawing. */
const BESIDE = 60
/** Words that moved this far sideways were set on another part of their line, or on another line. */
const FAR_ALONG = 40

const EQUATION_NUMBER = /^\(\d+(?:\.\d+)*[a-z]?\)[.,]?$/

interface Moved<T> {
  value: T
  status: Placement
  reason?: string
  /** How the mark's first line moved, for the notes and ink that go with it. */
  shift?: Shift
}

function rebuildTextTarget(plan: RebuildPlan, t: Target): Moved<Target> {
  const oldPage = t.page ?? 0
  const page = plan.oldPages[oldPage]
  const start = plan.oldStart[oldPage]
  const where = page ? oldWordsOf(page, t) : { words: [], sure: false }
  const old = where.words.map((i) => start + i)
  let found: Found | null = null
  if (where.sure && old.length) found = findWords(plan, old)
  if (!found) {
    // Its page does not hold its words (the report was changed after the mark was made, or its boxes
    // are from another PDF): the words are looked for in the whole new PDF first.
    found = searchQuote(plan, t)
    if (found) found = { ...found, exact: false, reason: found.reason ?? 'It was not where its boxes say on the old page; it was found again by its words.' }
  }
  if (!found && old.length) {
    found = findWords(plan, old)
    if (found) found = { ...found, exact: false, reason: 'The words it quotes are not in the PDF any more; it was kept on the words where it was drawn.' }
  }
  if (!found) return { value: t, status: 'unplaced', reason: 'Its words are not in the new PDF.' }
  const main = mainPage(plan, found.words)
  const words = plan.newPages[main.page].words
  const picked = main.locals.map((i) => words[i])
  const runs = runsOf(main.locals)
  const quotes = runs.map(([a, b]) => buildQuote(words, a, b))
  const shown = runs.map(([a, b]) => readableQuote(words, a, b))
  const display = shown.some(Boolean) ? runs.map((_, k) => shown[k] ?? quotes[k].exact).join(' ') : undefined
  const { display: _old, ...rest } = t
  const value: Target = {
    ...rest,
    page: main.page,
    quote: { exact: quotes.map((q) => q.exact).join(' '), prefix: quotes[0].prefix, suffix: quotes[quotes.length - 1].suffix },
    ...(display ? { display } : {}),
    rects: rectsForWords(picked)
  }
  const reason = main.split ? `It runs over a page break now; the part on p. ${main.page + 1} is marked.` : found.reason
  const from = t.rects?.[0]
  const to = value.rects![0]
  return {
    value,
    status: found.exact && !main.split ? 'placed' : 'rough',
    ...(reason && !(found.exact && !main.split) ? { reason } : {}),
    shift: { page: main.page, dx: from ? to[0] - from[0] : 0, dy: from ? to[1] - from[1] : 0 }
  }
}

/**
 * A box drawn round a figure, a table or an equation. An equation with words goes on those words
 * again. Anything else spans what lies between the line of text above it and the line below it,
 * as before; with no such lines to go by, it goes where the words inside it went.
 */
function rebuildRegionTarget(plan: RebuildPlan, t: Target): Moved<Target> {
  const oldPage = t.page ?? 0
  const page = plan.oldPages[oldPage]
  const box = t.rects?.length ? boundsOf(t.rects) : null
  if (!page || !box) return { value: t, status: 'unplaced', reason: 'It has no place on the old page.' }
  const start = plan.oldStart[oldPage]
  const inside = page.words.map((w, i) => (inRects(w, [box]) ? start + i : -1)).filter((g) => g >= 0)

  // Words inside the box (labels of a figure, cells of a table) say how it moved sideways, and,
  // when the lines round it are no help, where it went.
  const shifts = inside.filter((g) => plan.map[g] >= 0).map((g): Shift => {
    const from = plan.oldFlat[g].word.rect
    const to = plan.newFlat[plan.map[g]]
    return { page: to.page, dx: to.word.rect[0] - from[0], dy: to.word.rect[1] - from[1] }
  })
  let within: Shift | null = null
  if (shifts.length >= 3) {
    const sorted = [...shifts].sort((a, b) => a.page - b.page || a.dy - b.dy)
    const mid = sorted[sorted.length >> 1]
    const same = shifts.filter((s) => s.page === mid.page && Math.abs(s.dy - mid.dy) <= 4 && Math.abs(s.dx - mid.dx) <= 4)
    if (same.length >= shifts.length * 0.6) within = mid
  }
  const dxOn = (newPage: number): number => within?.dx ?? sidewaysShift(plan, oldPage, newPage, box)

  /** The box with its top at `top` on a page, `height` tall: stretched or squeezed from the top, and kept on the page. */
  const place = (newPage: number, top: number, height: number, status: Placement, reason?: string): Moved<Target> => {
    const pageHeight = plan.newPages[newPage].height
    const h = Math.min(height, pageHeight)
    const y = clampY(top, h, pageHeight)
    const forced = Math.abs(y - top) > 0.5 || h < height - 0.5
    const scale = box[3] > 0 ? h / box[3] : 1
    const dx = dxOn(newPage)
    const value: Target = { ...t, page: newPage, rects: (t.rects ?? []).map((r): Rect => [r[0] + dx, y + (r[1] - box[1]) * scale, r[2], r[3] * scale]) }
    return {
      value: snapEquation(plan, value),
      status: forced && status === 'placed' ? 'rough' : status,
      ...(forced && status === 'placed' ? { reason: 'It did not fit on the page where its text is, and was moved to fit.' } : reason ? { reason } : {}),
      shift: { page: newPage, dx, dy: y - box[1] }
    }
  }

  // An equation that has words: the same words again, and its LaTeX read from the new text.
  if (t.style === 'equation' && inside.length) {
    // Its printed number, "(6)", was left out of the circle; the new PDF writes it inside the LaTeX, as \tag{6}.
    const circled = [...inside]
    const isNumber = (g: number): boolean => g >= start && g < start + page.words.length && plan.map[g] < 0 && EQUATION_NUMBER.test(plan.oldFlat[g].word.text)
    while (isNumber(circled[circled.length - 1] + 1)) circled.push(circled[circled.length - 1] + 1)
    while (isNumber(circled[0] - 1)) circled.unshift(circled[0] - 1)
    const found = findWords(plan, circled)
    if (found) {
      const main = mainPage(plan, found.words)
      const words = plan.newPages[main.page].words
      const picked = main.locals.map((i) => words[i])
      const made = makeEquationTarget(t.id, main.page, words, { words: picked, rects: rectsForWords(picked) }, t.strokeIds ?? [], t.createdAt)
      const value: Target = { ...t, ...made, ...(made.equation || !t.equation ? {} : { equation: t.equation }) }
      const to = value.rects![0]
      return {
        value,
        status: found.exact && !main.split ? 'placed' : 'rough',
        ...(found.exact && !main.split ? {} : { reason: main.split ? `It runs over a page break now; the part on p. ${main.page + 1} is marked.` : found.reason }),
        shift: { page: main.page, dx: to[0] - box[0], dy: to[1] - box[1] }
      }
    }
  }

  // The box spans what lies between the line of text above it and the line below it, and keeps
  // its distance to each. A figure or an equation that is taller or shorter in the new PDF is
  // still covered, no more and no less.
  const bottom = box[1] + box[3]
  const { above, below } = linesAround(plan, oldPage, box[1], bottom)
  const gapTop = above ? box[1] - above.old.bottom : 0
  const gapBottom = below ? below.old.top - bottom : 0
  if (above && below && above.now.page === below.now.page && below.now.top >= above.now.bottom) {
    const top = above.now.bottom + gapTop
    const height = below.now.top - gapBottom - top
    if (height >= Math.max(6, box[3] * 0.3)) return place(above.now.page, top, height, 'placed')
    return place(above.now.page, top, box[3], 'rough', 'There is much less room between the text above it and the text below it now.')
  }
  // At the bottom of its old page, with what followed it on the next page: when that text now
  // comes on the same page, the box ends above it.
  if (above && !below) {
    const next = oldPage + 1 < plan.oldStart.length ? plan.next[plan.oldStart[oldPage + 1] - 1] : plan.oldFlat.length
    const after = next < plan.oldFlat.length ? neighbour(plan, next) : null
    const top = above.now.bottom + gapTop
    if (after && after.now.page === above.now.page && after.now.top - 2 - top >= box[3] * 0.3) {
      return place(above.now.page, top, Math.min(box[3], after.now.top - 2 - top), 'placed')
    }
  }
  if (within) return place(within.page, box[1] + within.dy, box[3], 'placed')
  if (!above && !below) return { value: t, status: 'unplaced', reason: 'There is no text on its page to place it by.' }

  // A page break falls beside it now, or it has text on one side only. It goes with the line it
  // sat closest to, if it fits on that line's page; else with the other.
  const fromAbove = above ? { page: above.now.page, top: above.now.bottom + gapTop, gap: gapTop } : null
  const fromBelow = below ? { page: below.now.page, top: below.now.top - gapBottom - box[3], gap: gapBottom } : null
  const fits = (c: { page: number; top: number }): boolean => c.top >= 0 && c.top + box[3] <= plan.newPages[c.page].height
  const sides = [fromAbove, fromBelow].filter((c): c is NonNullable<typeof c> => !!c).sort((a, b) => a.gap - b.gap)
  const side = sides.find(fits)
  if (side) return place(side.page, side.top, box[3], 'placed')
  return place(sides[0].page, sides[0].top, box[3], 'rough', 'A page break falls here now, and it does not fit on either side as it was.')
}

/** An equation box that landed on LaTeX in the new PDF takes its exact place and its LaTeX from it. */
function snapEquation(plan: RebuildPlan, t: Target): Target {
  if (t.style !== 'equation' || !t.rects?.length || t.page === undefined) return t
  const words = plan.newPages[t.page]?.words ?? []
  const picked = words.filter((w) => inRects(w, t.rects!, 0) && latexRunAt(words, w.index)?.display)
  if (picked.length === 0) return t
  const made = makeEquationTarget(t.id, t.page, words, { words: picked, rects: rectsForWords(picked) }, t.strokeIds ?? [], t.createdAt)
  return { ...t, ...made, ...(made.equation || !t.equation ? {} : { equation: t.equation }) }
}

function moveStroke(s: Stroke, shift: Shift): Stroke {
  return { ...s, page: shift.page, points: s.points.map((p) => [p[0] + shift.dx, p[1] + shift.dy, p[2], p[3]]) }
}

export interface LayerRebuild {
  layer: Layer
  entries: RebuildEntry[]
  /** Region marks whose picture should be taken again from the new PDF. */
  pictures: { targetId: string; page: number; rect: Rect; image: string }[]
}

/**
 * Carries one person's marks, notes and ink over to the new PDF. Nothing is dropped: what cannot
 * be placed stays at its old place on a page that exists, and says so in `entries`.
 */
export function rebuildLayer(plan: RebuildPlan, layer: Layer): LayerRebuild {
  const entries: RebuildEntry[] = []
  const pictures: LayerRebuild['pictures'] = []
  const shifts = new Map<string, Shift>()
  const oldTargets = new Map(layer.annotations.targets.map((t) => [t.id, t]))

  const targets = layer.annotations.targets.map((t): Target => {
    if (t.kind === 'paper') return t
    if (t.kind === 'page') return { ...t, page: newPageFor(plan, t.page ?? 0) }
    const moved = t.kind === 'text' ? rebuildTextTarget(plan, t) : rebuildRegionTarget(plan, t)
    let value = moved.value
    const box = t.rects?.length ? boundsOf(t.rects) : ([0, 0, 0, 0] as Rect)
    if (moved.status === 'unplaced') {
      const kept = keptInPlace(plan, t.page ?? 0, box)
      value = { ...t, page: kept.page, rects: (t.rects ?? []).map((r): Rect => [r[0], r[1] + kept.dy, r[2], r[3]]) }
      shifts.set(t.id, kept)
    } else if (moved.shift) shifts.set(t.id, moved.shift)
    const after = value.rects?.length ? boundsOf(value.rects) : box
    entries.push({
      type: t.kind === 'text' ? 'mark' : t.style === 'equation' ? 'equation' : 'region',
      id: t.id,
      label: short(t.display ?? t.quote?.exact ?? (t.style === 'equation' ? (t.latex ?? 'Equation') : 'Region')),
      status: moved.status,
      ...(moved.reason ? { reason: moved.reason } : {}),
      from: { page: t.page ?? 0, x: box[0], y: box[1] },
      to: { page: value.page ?? 0, x: after[0], y: after[1] }
    })
    if (t.kind === 'region' && t.image && moved.status !== 'unplaced' && value.rects?.length) {
      pictures.push({ targetId: t.id, page: value.page ?? 0, rect: boundsOf(value.rects), image: t.image })
    }
    return value
  })

  const strokesById = new Map(layer.ink.strokes.map((s) => [s.id, s]))
  const movedStrokes = new Map<string, Stroke>()

  /** How a block of ink or a note moves: with the mark it is linked to when that is near, else with the text beside it. */
  const blockShift = (page: number, box: Rect, linked: string[]): { shift: Shift; status: Placement; reason?: string } => {
    const pageHeight = plan.oldPages[page]?.height ?? 0
    let mark: { shift: Shift; d: number } | null = null
    for (const id of linked) {
      const t = oldTargets.get(id)
      const s = shifts.get(id)
      const entry = entries.find((e) => e.id === id)
      if (!t?.rects?.length || !s || t.page !== page || !entry || entry.status === 'unplaced') continue
      const b = boundsOf(t.rects)
      const d = Math.max(b[1] - (box[1] + box[3]), box[1] - (b[1] + b[3]), 0)
      if (d <= pageHeight * 0.35 && (!mark || d < mark.d)) mark = { shift: s, d }
    }
    let shift: Shift
    let status: Placement = 'placed'
    let reason: string | undefined
    if (mark) {
      // Writing in a margin keeps its distance from the page's edge; writing on the page goes sideways with the mark.
      const onPage = centreX(box) >= 0 && centreX(box) <= (plan.oldPages[page]?.width ?? 0)
      // Unless the mark's words went to another place on their line: then it stays where it was sideways.
      const along = Math.abs(mark.shift.dx) > FAR_ALONG
      shift = { ...mark.shift, dx: onPage && !along ? mark.shift.dx : sidewaysShift(plan, page, mark.shift.page, box) }
      if (onPage && along) {
        status = 'rough'
        reason = 'The words it is linked to are at another place on their line now; it kept its height beside them.'
      }
    } else {
      const line = lineAnchor(plan, page, centreY(box))
      if (!line) {
        return { shift: keptInPlace(plan, page, box), status: 'unplaced', reason: 'There is no text on its page to place it by.' }
      }
      shift = { ...line.shift, dx: sidewaysShift(plan, page, line.shift.page, box) }
      if (line.split && line.distance > BESIDE) {
        status = 'rough'
        reason = 'There is no text right beside it, and the text above it and the text below it are on different pages now.'
      }
    }
    const h = plan.newPages[shift.page].height
    const dy = clampY(box[1] + shift.dy, box[3], h) - box[1]
    if (Math.abs(dy - shift.dy) > 0.5 && status === 'placed') {
      status = 'rough'
      reason = 'It did not fit on the page where its text is, and was moved to fit.'
    }
    return { shift: { ...shift, dy }, status, ...(reason ? { reason } : {}) }
  }

  const marginNotes = layer.annotations.marginNotes.map((n): MarginNote => {
    const own = n.strokeIds.map((id) => strokesById.get(id)).filter((s): s is Stroke => !!s)
    const boxes: Rect[] = [n.box]
    for (const s of [...own, ...(n.hiddenInk ?? [])]) {
      const b = boxOf(s.points)
      if (Number.isFinite(b.x0)) boxes.push([b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0])
    }
    const whole = boundsOf(boxes)
    const { shift, status, reason } = blockShift(n.page, whole, n.targetIds)
    for (const s of own) movedStrokes.set(s.id, moveStroke(s, shift))
    entries.push({
      type: 'note', id: n.id, label: short(n.text || (n.kind === 'drawing' ? 'Drawing' : 'Handwritten note')), status,
      ...(reason ? { reason } : {}),
      from: { page: n.page, x: n.box[0], y: n.box[1] },
      to: { page: shift.page, x: n.box[0] + shift.dx, y: n.box[1] + shift.dy }
    })
    return {
      ...n,
      page: shift.page,
      box: [n.box[0] + shift.dx, n.box[1] + shift.dy, n.box[2], n.box[3]],
      ...(n.hiddenInk ? { hiddenInk: n.hiddenInk.map((s) => moveStroke(s, shift)) } : {})
    }
  })

  // The strokes a mark was drawn with go with the mark.
  for (const t of layer.annotations.targets) {
    const shift = shifts.get(t.id)
    if (!shift) continue
    for (const id of t.strokeIds ?? []) {
      const s = strokesById.get(id)
      if (s && !movedStrokes.has(id)) movedStrokes.set(id, moveStroke(s, shift))
    }
  }

  // Ink that belongs to no note and no mark (an arrow, a sketch): each drawing moves as one piece.
  const loose = layer.ink.strokes.filter((s) => !movedStrokes.has(s.id))
  const pages = new Map<number, Stroke[]>()
  for (const s of loose) pages.set(s.page, [...(pages.get(s.page) ?? []), s])
  for (const [page, strokes] of pages) {
    for (const group of clusterStrokes(strokes, false, true)) {
      const b = clusterBox(group)
      const box: Rect = [b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0]
      const { shift, status, reason } = Number.isFinite(b.x0)
        ? blockShift(page, box, [])
        : { shift: keptInPlace(plan, page, [0, 0, 0, 0]), status: 'placed' as Placement, reason: undefined }
      for (const s of group) movedStrokes.set(s.id, moveStroke(s, shift))
      entries.push({
        type: 'ink', id: group[0].id, label: group.length === 1 ? 'Ink, 1 stroke' : `Ink, ${group.length} strokes`, status,
        ...(reason ? { reason } : {}),
        from: { page, x: box[0], y: box[1] },
        to: { page: shift.page, x: box[0] + shift.dx, y: box[1] + shift.dy }
      })
    }
  }

  return {
    layer: {
      annotations: { ...layer.annotations, targets, marginNotes },
      ink: { ...layer.ink, strokes: layer.ink.strokes.map((s) => movedStrokes.get(s.id) ?? s) }
    },
    entries,
    pictures
  }
}

/**
 * A side note's links to pages of the paper, pointed at the new pages: `text:<page>:<quote>` goes
 * to the page its quote is on now, `page:<n>` to the page most of the old page's text is on.
 * Returns the note's text, changed only in those page numbers.
 */
export function remapNoteLinks(plan: RebuildPlan, body: string): { body: string; changed: number; lost: string[] } {
  let changed = 0
  const lost: string[] = []
  const quotePage = (oldPage: number, quote: string): number | null => {
    const want = tokenOf(quote)
    const at = (flat: FlatWord[], from: number, to: number): number => {
      let all = ''
      const owner: number[] = []
      for (let g = from; g < to; g++) {
        const t = flat[g].token.replace(/[^\p{L}\p{N}]/gu, '')
        all += t
        for (let k = 0; k < t.length; k++) owner.push(g)
      }
      const i = all.indexOf(want)
      return i < 0 ? -1 : owner[i]
    }
    // Where the quote is on the old page, and where that word went.
    if (oldPage >= 0 && oldPage < plan.oldPages.length) {
      const end = oldPage + 1 < plan.oldStart.length ? plan.oldStart[oldPage + 1] : plan.oldFlat.length
      const g = at(plan.oldFlat, plan.oldStart[oldPage], end)
      if (g >= 0) {
        const span = mapRun(plan, g, g)
        if (span) return plan.newFlat[span.lo].page
      }
    }
    // Else wherever it is written in the new PDF, the page nearest the expected one first.
    const expected = newPageFor(plan, oldPage)
    const order = plan.newPages.map((_, p) => p).sort((a, b) => Math.abs(a - expected) - Math.abs(b - expected) || a - b)
    for (const p of order) {
      const end = p + 1 < plan.newStart.length ? plan.newStart[p + 1] : plan.newFlat.length
      if (at(plan.newFlat, plan.newStart[p], end) >= 0) return p
    }
    return null
  }
  const out = body.replace(/\]\((<\s*text:[^>\n]*>|\s*text:[^)\n]*|\s*page:\s*\d+\s*)\)/gi, (whole, inner: string) => {
    const angled = /^</.test(inner)
    const href = (angled ? inner.slice(1, -1) : inner).trim()
    const pageLink = /^page:\s*(\d+)$/i.exec(href)
    if (pageLink) {
      const old = Number.parseInt(pageLink[1], 10)
      if (old < 1 || old > plan.oldPages.length) return whole
      const now = newPageFor(plan, old - 1) + 1
      if (now === old) return whole
      changed++
      return `](page:${now})`
    }
    const link = parseTextLink(href)
    const m = /^text:\s*(\d+)\s*:/i.exec(href)
    if (!link || !m) return whole
    const page = quotePage(link.page - 1, link.quote)
    if (page === null) {
      lost.push(link.quote)
      return whole
    }
    if (page + 1 === link.page) return whole
    changed++
    const next = `text:${page + 1}:${href.slice(m[0].length)}`
    return angled ? `](<${next}>)` : `](${next})`
  })
  return { body: out, changed, lost }
}

/** How many of each kind were placed, placed roughly, and not placed. */
export interface RebuildCounts {
  placed: number
  rough: number
  unplaced: number
}

export function countEntries(entries: RebuildEntry[], types?: RebuildEntry['type'][]): RebuildCounts {
  const counts: RebuildCounts = { placed: 0, rough: 0, unplaced: 0 }
  for (const e of entries) if (!types || types.includes(e.type)) counts[e.status]++
  return counts
}

/** One line for the result: "45 marks, 29 notes and 3 drawings were moved to the new PDF." and what needs a look. */
export function summaryLine(entries: RebuildEntry[]): string {
  const n = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`
  const marks = entries.filter((e) => e.type === 'mark' || e.type === 'equation' || e.type === 'region').length
  const notes = entries.filter((e) => e.type === 'note').length
  const ink = entries.filter((e) => e.type === 'ink').length
  const parts = [marks ? n(marks, 'mark', 'marks') : '', notes ? n(notes, 'note', 'notes') : '', ink ? n(ink, 'drawing', 'drawings') : ''].filter(Boolean)
  if (parts.length === 0) return 'There was nothing written on it to move.'
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0]
  const all = countEntries(entries)
  const tail = [
    all.rough ? `${all.rough} placed roughly` : '',
    all.unplaced ? `${all.unplaced} could not be placed` : ''
  ].filter(Boolean).join(', ')
  return `${list} carried over to the new PDF${tail ? `: ${tail}` : ', each on the same words as before'}.`
}
