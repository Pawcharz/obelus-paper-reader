import { describe, expect, it } from 'vitest'
import { classifyPenTouch, clusterStrokes, joinMovedNote, joinNoteTexts, moveInk, noteToJoin, notesToJoin, splitTypedText } from '../../src/shared/inkLogic'
import { InkPoint, MarginNote, Stroke } from '../../src/shared/types'

// Cases from the 14–15 Nov reading logs (PlaNet, pp. 1–3), in page units.
const T0 = Date.parse('2026-11-15T16:00:00Z')
const at = (s: number) => new Date(T0 + s * 1000).toISOString()

const glyph = (id: string, x: number, y: number, t: number, h = 12): Stroke => ({
  id, page: 0, color: '#000', width: 1, createdAt: at(t),
  points: ([[x, y], [x + 3, y + h], [x + 6, y], [x + 8, y + h * 0.6]] as [number, number][])
    .map(([a, b], i) => [a, b, 0.5, i * 8] as InkPoint)
})
/** A word of n letters, 10 units apart, written from time t on. */
const word = (p: string, x: number, y: number, n: number, t: number, h = 12) =>
  Array.from({ length: n }, (_, i) => glyph(`${p}${i}`, x + i * 10, y, t + i * 0.3, h))
const noteOf = (id: string, strokes: Stroke[], extra: Partial<MarginNote> = {}): MarginNote => {
  const xs = strokes.flatMap((s) => s.points.map((p) => p[0]))
  const ys = strokes.flatMap((s) => s.points.map((p) => p[1]))
  const [x0, y0] = [Math.min(...xs), Math.min(...ys)]
  return {
    id, page: 0, box: [x0, y0, Math.max(...xs) - x0, Math.max(...ys) - y0], strokeIds: strokes.map((s) => s.id),
    text: 'x', candidates: [], corrected: false, kind: 'note', targetIds: [], createdAt: at(0), updatedAt: at(0), ...extra
  }
}
const lookup = (strokes: Stroke[]) => {
  const m = new Map(strokes.map((s) => [s.id, s]))
  return (id: string) => m.get(id)
}
const startOf = (c: Stroke[]) => Math.min(...c.map((s) => Date.parse(s.createdAt)))

describe('which note new writing carries on', () => {
  it('carries on a note with the next word on the same line, a wide gap away', () => {
    // 14 Nov 23:23: a short word, then 2.5 s later the next word about 30 units to the right.
    const a = word('a', -234, 560, 3, 0)
    const b = word('b', -183, 560, 8, 3)
    expect(noteToJoin(b, [noteOf('A', a)], lookup(a), startOf(b))?.id).toBe('A')
    // Even long after, a gap of two letter heights is still the same line.
    expect(noteToJoin(b, [noteOf('A', a)], lookup(a), startOf(b) + 600_000)?.id).toBe('A')
  })
  it('carries on a note with a new line written under it after a pause', () => {
    // 15 Nov 17:43: a two-line note, and 12 s later a line 8 units under it.
    const l1 = word('p', 616, 282, 12, 0, 16)
    const l2 = word('q', 616, 312, 12, 5, 16)
    const l3 = word('r', 617, 340, 10, 30, 16)
    const n = noteOf('N', [...l1, ...l2])
    expect(noteToJoin(l3, [n], lookup([...l1, ...l2]), startOf(l3))?.id).toBe('N')
  })
  it('puts writing inside the lower of two stacked notes into that one, not the one above', () => {
    // 14 Nov 23:15: the upper note grew to cover both.
    const up = word('u', 0, 100, 6, 0)
    const low = [...word('l', 0, 124, 6, 10), ...word('m', 0, 140, 6, 12)]
    const inside = word('i', 20, 128, 2, 60)
    const notes = [noteOf('UP', up), noteOf('LOW', low)]
    expect(noteToJoin(inside, notes, lookup([...up, ...low]), startOf(inside))?.id).toBe('LOW')
  })
  it('a line between two stacked notes carries on the one above first', () => {
    const up = word('u', 0, 100, 6, 0)
    const low = word('l', 0, 150, 6, 10)
    const mid = word('n', 0, 124, 5, 60)
    const notes = [noteOf('UP', up), noteOf('LOW', low)]
    expect(noteToJoin(mid, notes, lookup([...up, ...low]), startOf(mid))?.id).toBe('UP')
  })
  it('does not let a long arrow join a note it only passes by', () => {
    // 15 Nov 17:36: two strokes reaching from the text into the margin merged three notes.
    const n = word('n', -200, 90, 8, 0)
    const arrow: Stroke = {
      id: 'arrow', page: 0, color: '#000', width: 1, createdAt: at(100),
      points: [[-10, 5, 0.5, 0], [100, 200, 0.5, 400], [300, 360, 0.5, 800]]
    }
    expect(noteToJoin([arrow], [noteOf('N', n)], lookup(n), startOf([arrow]))).toBeUndefined()
  })
  it('keeps writing that ends a little left of a margin note as a note of its own', () => {
    // 15 Nov 17:45: a note written over the text ended 27 units short of a margin note.
    const margin = word('m', 627, 352, 10, 0)
    const text = word('t', 312, 352, 27, 100)
    expect(text[text.length - 1].points[3][0]).toBeLessThan(605)
    expect(noteToJoin(text, [noteOf('M', margin)], lookup(margin), startOf(text))).toBeUndefined()
  })
  it('leaves notes corrected by hand and drawings alone', () => {
    const a = word('a', 0, 100, 3, 0)
    const b = word('b', 40, 100, 3, 2)
    expect(noteToJoin(b, [noteOf('A', a, { corrected: true })], lookup(a), startOf(b))).toBeUndefined()
    expect(noteToJoin(b, [noteOf('A', a, { kind: 'drawing' })], lookup(a), startOf(b))).toBeUndefined()
  })
  it('starts a new note for writing well away from any note', () => {
    const a = word('a', 0, 100, 3, 0)
    const far = word('f', 0, 300, 3, 2)
    expect(noteToJoin(far, [noteOf('A', a)], lookup(a), startOf(far))).toBeUndefined()
  })
})

/**
 * A word of handwriting, 9 units a letter: x-height letters 8 tall, with an ascender (from y - 10)
 * and a descender (to y + 16) among them, so its line is 26 tall like real writing.
 */
const script = (p: string, x: number, y: number, n: number, t: number) =>
  Array.from({ length: n }, (_, i) => {
    const [top, h] = i % 5 === 1 ? [y - 10, 18] : i % 5 === 3 ? [y, 16] : [y, 8]
    return glyph(`${p}${i}`, x + i * 9, top, t + i * 0.3, h)
  })
/** Writing added batch by batch, as the reader does: each carries on the notes it joins, or starts one. */
const write = (batches: Stroke[][]) => {
  let notes: MarginNote[] = []
  const all = lookup(batches.flat())
  batches.forEach((strokes, i) => {
    const join = notesToJoin(strokes, notes, all, startOf(strokes))
    if (join.length === 0) { notes.push(noteOf(`n${i}`, strokes)); return }
    const [kept, ...absorbed] = join
    notes = notes.filter((n) => !absorbed.includes(n))
    Object.assign(kept, noteOf(kept.id, [...join.flatMap((n) => n.strokeIds), ...strokes.map((s) => s.id)].map((id) => all(id)!)))
  })
  return notes
}

describe('a gap between paragraphs (#7)', () => {
  // Four lines 30 apart: 4 units between one line's tails and the next line's ascenders.
  const para = [100, 130, 160, 190].flatMap((y, k) => script(`p${k}`, 0, y, 12, k * 5))
  const last = startOf(para) + 20_000
  it('starts a new note for a paragraph written well below the note, however large it is', () => {
    // 22 units of clear space: five times the writer's own spacing, but less than a line's height.
    const next = script('q', 0, 238, 12, 600)
    expect(noteToJoin(next, [noteOf('P', para)], lookup(para), startOf(next))).toBeUndefined()
    // Even straight after the paragraph above.
    expect(noteToJoin(next, [noteOf('P', para)], lookup(para), last)).toBeUndefined()
  })
  it('still carries on the note with a line at the writer\'s own spacing', () => {
    const next = script('q', 0, 220, 12, 600)
    expect(noteToJoin(next, [noteOf('P', para)], lookup(para), startOf(next))?.id).toBe('P')
  })
})

describe('a first word written in front of a note (#8)', () => {
  // "eights" first, then "Loss" in front of it, 30 units away, then the "W" in the gap.
  const eights = script('e', 100, 100, 6, 0)
  const W = [glyph('w', 88, 100, 6, 8)]
  it('carries on the note right after writing it', () => {
    const loss = script('l', 35, 100, 4, 2)
    expect(noteToJoin(loss, [noteOf('E', eights)], lookup(eights), startOf(loss))?.id).toBe('E')
    expect(write([eights, loss, W.map((s) => ({ ...s, createdAt: at(4) }))])).toHaveLength(1)
  })
  it('ends up one note even long after, once the gap between the words is written in', () => {
    const loss = script('l', 35, 100, 4, 600)
    const notes = write([eights, loss, W.map((s) => ({ ...s, createdAt: at(603) }))])
    expect(notes).toHaveLength(1)
    expect(notes[0].strokeIds).toHaveLength(11)
  })
  it('a line written between two stacked notes makes them one note, when it leaves them a line apart', () => {
    // 27 Nov: "let's see if they connect" written between a paragraph and "Another curiosity" under it.
    const above = script('a', 0, 70, 6, 0)
    const below = script('b', 0, 130, 6, 0)
    const line = script('c', 0, 100, 6, 600)
    const notes = write([above, below, line])
    expect(notes).toHaveLength(1)
    expect(notes[0].strokeIds).toHaveLength(18)
  })
  it('but not when the lower note is still a paragraph gap away', () => {
    const above = script('a', 0, 70, 6, 0)
    const below = script('b', 0, 190, 6, 0)
    const line = script('c', 0, 100, 6, 600)
    const notes = write([above, below, line])
    expect(notes).toHaveLength(2)
    expect(notes.find((n) => n.strokeIds.includes('c0'))?.strokeIds).toContain('a0')
  })
  it('nor when the lower note is off to the side', () => {
    const above = script('a', 0, 70, 6, 0)
    const below = script('b', 300, 130, 6, 0)
    const line = script('c', 0, 100, 6, 600)
    expect(write([above, below, line])).toHaveLength(2)
  })
})

describe('a note moved next to another (27 Nov)', () => {
  const doc = (groups: Record<string, Stroke[]>, extra: Record<string, Partial<MarginNote>> = {}) => ({
    ink: { strokes: Object.values(groups).flat() },
    annotations: { marginNotes: Object.entries(groups).map(([id, s]) => noteOf(id, s, extra[id])) }
  })
  it('becomes part of it when dropped a word gap after it on its line', () => {
    // "loss", and "weight" dragged to 10 units after it.
    const d = doc({ LOSS: script('l', 0, 100, 4, 0), WEIGHT: script('w', 46, 101, 6, 30) })
    expect(joinMovedNote(d, 'WEIGHT', at(60))).toEqual({ into: 'LOSS', read: true })
    expect(d.annotations.marginNotes).toHaveLength(1)
    expect(d.annotations.marginNotes[0].strokeIds).toHaveLength(10)
    expect(d.annotations.marginNotes[0].box[2]).toBeGreaterThan(90)
  })
  it('becomes part of it when dropped in front of it, or as its next line', () => {
    const front = doc({ WEIGHT: script('w', 46, 100, 6, 0), LOSS: script('l', 0, 101, 4, 30) })
    expect(joinMovedNote(front, 'LOSS', at(60))?.into).toBe('WEIGHT')
    const under = doc({ TOP: script('t', 0, 100, 8, 0), NEXT: script('n', 0, 124, 8, 30) })
    expect(joinMovedNote(under, 'NEXT', at(60))?.into).toBe('TOP')
    expect(under.annotations.marginNotes).toHaveLength(1)
  })
  it('stays a note of its own when dropped well away', () => {
    const d = doc({ LOSS: script('l', 0, 100, 4, 0), WEIGHT: script('w', 160, 100, 6, 30) })
    expect(joinMovedNote(d, 'WEIGHT', at(60))).toBeUndefined()
    expect(d.annotations.marginNotes).toHaveLength(2)
  })
  it('keeps typed text: the two texts are put together as the ink lies, and nothing is read again', () => {
    const moved = doc({ LOSS: script('l', 0, 100, 4, 0), WEIGHT: script('w', 46, 101, 6, 30) }, { LOSS: { text: 'loss' }, WEIGHT: { text: 'Weight', corrected: true } })
    expect(joinMovedNote(moved, 'WEIGHT', at(60))).toEqual({ into: 'LOSS', read: false })
    expect(moved.annotations.marginNotes).toHaveLength(1)
    expect(moved.annotations.marginNotes[0]).toMatchObject({ text: 'loss Weight', corrected: true })
    const other = doc({ LOSS: script('l', 0, 100, 4, 0), WEIGHT: script('w', 46, 101, 6, 30) }, { LOSS: { text: 'Loss', corrected: true }, WEIGHT: { text: 'weight' } })
    expect(joinMovedNote(other, 'WEIGHT', at(60))).toEqual({ into: 'LOSS', read: false })
    expect(other.annotations.marginNotes[0]).toMatchObject({ text: 'Loss weight', corrected: true })
    const under = doc({ TOP: script('t', 0, 100, 8, 0), NEXT: script('n', 0, 124, 8, 30) }, { TOP: { text: 'first line', corrected: true }, NEXT: { text: 'second' } })
    expect(joinMovedNote(under, 'NEXT', at(60))?.read).toBe(false)
    expect(under.annotations.marginNotes[0].text).toBe('first line\nsecond')
  })
  it('joins a typed note with a note read as words and formulas, keeping both texts (4 Dec)', () => {
    const pieces = [{ kind: 'text' as const, text: 'values for', strokeIds: ['w0'] }, { kind: 'math' as const, text: 'r_\\tau', strokeIds: ['w1'] }]
    const d = doc({ LOSS: script('l', 0, 100, 4, 0), WEIGHT: script('w', 46, 101, 6, 30) },
      { LOSS: { text: 'Value network computes', corrected: true }, WEIGHT: { text: 'values for $r_\\tau$', pieces } })
    expect(joinMovedNote(d, 'LOSS', at(60))).toEqual({ into: 'WEIGHT', read: false })
    expect(d.annotations.marginNotes).toHaveLength(1)
    expect(d.annotations.marginNotes[0]).toMatchObject({ text: 'Value network computes values for $r_\\tau$', corrected: true, pieces: undefined })
  })
  it('leaves a typed note alone when the other note has no text yet to join it with', () => {
    const d = doc({ LOSS: script('l', 0, 100, 4, 0), WEIGHT: script('w', 46, 101, 6, 30) }, { LOSS: { text: '' }, WEIGHT: { text: 'Weight', corrected: true } })
    expect(joinMovedNote(d, 'WEIGHT', at(60))).toBeUndefined()
    expect(d.annotations.marginNotes).toHaveLength(2)
  })
  it('keeps the links of both notes', () => {
    const d = doc({ LOSS: script('l', 0, 100, 4, 0), WEIGHT: script('w', 46, 101, 6, 30) }, { LOSS: { targetIds: ['t1'] }, WEIGHT: { targetIds: ['t2'] } })
    joinMovedNote(d, 'WEIGHT', at(60))
    expect(d.annotations.marginNotes[0].targetIds.sort()).toEqual(['t1', 't2'])
  })
})

describe('grouping writing done in one go', () => {
  it('keeps words written one after another together across a wide gap', () => {
    const a = word('a', 0, 100, 3, 0)
    const b = word('b', 90, 100, 3, 1.2)
    expect(clusterStrokes([...a, ...b], true)).toHaveLength(1)
    // Ink that was moved is grouped by where it lies only.
    expect(clusterStrokes([...a, ...b])).toHaveLength(2)
  })
  it('still splits writing done in two places one after another', () => {
    const a = word('a', 0, 100, 3, 0)
    const b = word('b', 0, 300, 3, 1.2)
    expect(clusterStrokes([...a, ...b], true)).toHaveLength(2)
  })
})

describe('touches while writing (14 Nov 23:41)', () => {
  const words = word('w', -158, 369, 5, 0).map((s) => ({ ...s, handwriting: true }))
  const now = T0 + 2000
  const base = { page: 0, now, tapExtent: 7, tapMs: 400, punctuationMs: 1000, linking: false, hitsSomething: false, dismissing: false }
  const touch: InkPoint[] = [[-80, 375, 0.5, 0]]
  it('keeps a touch between words as part of the writing, so the note keeps its mark', () => {
    expect(classifyPenTouch({ ...base, points: touch, writing: words, writingMs: 4000 })).toBe('dot')
  })
  it('still lets the touch pick a note or a mark it lands on, or a link being made', () => {
    expect(classifyPenTouch({ ...base, points: touch, writing: words, writingMs: 4000, hitsSomething: true })).toBe('tap')
    expect(classifyPenTouch({ ...base, points: touch, writing: words, writingMs: 4000, linking: true })).toBe('tap')
  })
  it('is a tap once the writing has stopped', () => {
    expect(classifyPenTouch({ ...base, now: now + 10_000, points: touch, writing: words, writingMs: 4000 })).toBe('tap')
  })
  it('makes a slow tiny touch far from any writing a tap, not a note', () => {
    const slow: InkPoint[] = [[400, 600, 0.5, 0], [403, 602, 0.5, 300]]
    expect(classifyPenTouch({ ...base, points: slow, writing: words, writingMs: 4000 })).toBe('tap')
  })
})

describe('typed text when ink is moved (27 Nov)', () => {
  // "Let's try it" with "try" typed over as "dry": three words on a line, 25 and 23 units apart.
  const lets = script('a', 0, 100, 5, 0)
  const tryIt = [...script('b', 66, 100, 3, 3), ...script('c', 114, 100, 2, 5)]
  const make = () => ({
    ink: { strokes: [...lets, ...tryIt] },
    annotations: { marginNotes: [noteOf('N', [...lets, ...tryIt], { text: "Let's dry it", corrected: true })] }
  })
  const ids = new Set(tryIt.map((s) => s.id))
  it('finds which typed words belong to which ink', () => {
    expect(splitTypedText("Let's dry it", [...lets, ...tryIt], ids)).toEqual({ moved: 'dry it', rest: "Let's" })
    expect(splitTypedText("Let's dry it", [...lets, ...tryIt], new Set(lets.map((s) => s.id)))).toEqual({ moved: "Let's", rest: 'dry it' })
    // Two typed lines over one written line do not line up.
    expect(splitTypedText("Let's\ndry it", [...lets, ...tryIt], ids)).toBeNull()
    // Two lines: each line's words go with that line's ink.
    const second = script('d', 0, 130, 4, 10)
    expect(splitTypedText("Let's dry it\nnow", [...lets, ...tryIt, ...second], new Set(second.map((s) => s.id)))).toEqual({ moved: 'now', rest: "Let's dry it" })
  })
  it('words moved away take their typed text, and the rest keeps its own; nothing is read again', () => {
    const d = make()
    let n = 0
    const toRead = moveInk(d, 0, ids, 300, 0, () => `new${++n}`, at(60))
    expect(toRead).toEqual([])
    const notes = d.annotations.marginNotes
    expect(notes).toHaveLength(2)
    expect(notes.find((x) => x.id === 'N')).toMatchObject({ text: "Let's", corrected: true })
    expect(notes.find((x) => x.id !== 'N')).toMatchObject({ text: 'dry it', corrected: true })
  })
  it('moved back, the note reads as typed again', () => {
    const d = make()
    let n = 0
    moveInk(d, 0, ids, 300, 0, () => `new${++n}`, at(60))
    const toRead = moveInk(d, 0, ids, -300, 0, () => `new${++n}`, at(90))
    expect(toRead).toEqual([])
    expect(d.annotations.marginNotes).toHaveLength(1)
    expect(d.annotations.marginNotes[0]).toMatchObject({ text: "Let's dry it", corrected: true })
    expect(d.annotations.marginNotes[0].strokeIds).toHaveLength(10)
  })
  it('moved away with Select ink and dragged back by the grip, it also reads as typed', () => {
    const d = make()
    let n = 0
    moveInk(d, 0, ids, 300, 0, () => `new${++n}`, at(60))
    const away = d.annotations.marginNotes.find((x) => x.id !== 'N')!
    d.ink.strokes = d.ink.strokes.map((s) => (ids.has(s.id) ? { ...s, points: s.points.map(([x, y, p, t]) => [x - 300, y, p, t] as InkPoint) } : s))
    away.box = [away.box[0] - 300, away.box[1], away.box[2], away.box[3]]
    expect(joinMovedNote(d, away.id, at(90))).toEqual({ into: 'N', read: false })
    expect(d.annotations.marginNotes[0].text).toBe("Let's dry it")
  })
  it('a note that was only read, not typed, is read again as before', () => {
    const d = make()
    Object.assign(d.annotations.marginNotes[0], { text: "Let's try it", corrected: false })
    let n = 0
    expect(moveInk(d, 0, ids, 300, 0, () => `new${++n}`, at(60))).toHaveLength(2)
  })
  it('puts texts together by where the ink lies', () => {
    const box = (x0: number, y0: number, x1: number, y1: number) => ({ x0, y0, x1, y1 })
    expect(joinNoteTexts([{ box: box(60, 100, 120, 115), text: 'dry it' }, { box: box(0, 100, 45, 115), text: "Let's" }])).toBe("Let's dry it")
    expect(joinNoteTexts([{ box: box(0, 100, 120, 115), text: 'one' }, { box: box(0, 124, 120, 139), text: 'two' }])).toBe('one\ntwo')
    // A word dropped after the last line of a two-line note carries that line on.
    expect(joinNoteTexts([{ box: box(0, 100, 120, 140), text: 'one\ntwo' }, { box: box(130, 124, 170, 139), text: 'three' }])).toBe('one\ntwo three')
  })
})