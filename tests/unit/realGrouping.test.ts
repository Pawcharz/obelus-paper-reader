import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { clusterBox, lineSlant, moveInk, noteToJoin, notesToJoin, splitLines } from '../../src/shared/inkLogic'
import type { MarginNote, Stroke } from '../../src/shared/types'

// Personal data, kept out of the public repository: these tests skip themselves without it.
const fixture = join(__dirname, '../fixtures/real-notes-grouping.json')
const haveFixture = existsSync(fixture)
// Real notes from "Autoposer Omni: how it works" (26 Nov 2026), issues #7 and #8:
// - page 7 (index 6): two paragraphs written as separate notes, put back where they were before
//   the moves in the usage log (the first one by +11/+45, the second by -3/-29, its first word
//   "For" by -14/-31). "tracking," was later rewritten as "draging"; the new strokes stand in for it.
// - page 8 (index 7): "Loss W" written in front of "eights", which then became a note of its own.
type Entry = { note: string; page: number; read: string; lines: string[]; firstWord?: string[]; strokes: Stroke[] }
const entries = (haveFixture ? JSON.parse(readFileSync(fixture, 'utf8')) : []) as Entry[]
const strokesOf = (id: string) => (entries.find((e) => e.note === id)?.strokes ?? []).map((s) => ({ ...s, color: '', width: 1 }))
const para1 = strokesOf('m_mwxkzfr1shl43se9')
const para2 = strokesOf('m_mwxknuzy4wn1h57m')
const firstWord = new Set(entries.find((e) => e.note === 'm_mwxknuzy4wn1h57m')?.firstWord ?? [])
const loss = strokesOf('m_mwxmi42xbkmbotev')
const eights = strokesOf('m_mwxmi0oyuthb6mxs')

const time = (s: Stroke) => Date.parse(s.createdAt)
const noteOf = (id: string, strokes: Stroke[]): MarginNote => {
  const b = clusterBox(strokes)
  return {
    id, page: strokes[0].page, box: [b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0], strokeIds: strokes.map((s) => s.id),
    text: 'x', candidates: [], corrected: false, kind: 'note', targetIds: [], createdAt: '', updatedAt: ''
  }
}
const lookup = (...groups: Stroke[][]) => {
  const m = new Map(groups.flat().map((s) => [s.id, s]))
  return (id: string) => m.get(id)
}
/** The lines of a note in the order they were written: a line starts where the pen goes back far left. */
const writtenLines = (strokes: Stroke[]) => {
  const lines: Stroke[][] = []
  let left = Infinity
  for (const s of [...strokes].sort((a, b) => time(a) - time(b))) {
    const x = clusterBox([s]).x0
    if (lines.length === 0 || x < left - 150) lines.push([])
    lines[lines.length - 1].push(s)
    left = x
  }
  return lines
}
/** Writing added batch by batch, as the reader does: each batch carries on the notes it joins, or starts one. */
const write = (batches: { strokes: Stroke[]; start: number }[]) => {
  let notes: MarginNote[] = []
  const all = lookup(...batches.map((b) => b.strokes))
  batches.forEach(({ strokes, start }, i) => {
    const join = notesToJoin(strokes, notes, all, start)
    if (join.length === 0) { notes.push(noteOf(`n${i}`, strokes)); return }
    const [kept, ...absorbed] = join
    const ids = [...join.flatMap((n) => n.strokeIds), ...strokes.map((s) => s.id)]
    notes = notes.filter((n) => !absorbed.includes(n))
    Object.assign(kept, noteOf(kept.id, ids.map((id) => all(id)!)))
  })
  return notes
}

describe.skipIf(!haveFixture)('real notes: a second paragraph under a large note (#7)', () => {
  const top = new Set(splitLines(para2)[0])
  const first = para2.filter((s) => top.has(s) && clusterBox([s]).x0 < 800)
  it('starts a new note, however large the note above is', () => {
    // "For tracking," was written 3.5 min after the first paragraph, 35 units below it, while its
    // lines are about 26 units apart.
    const start = Math.min(...first.map(time))
    expect(noteToJoin(first, [noteOf('P1', para1)], lookup(para1), start)).toBeUndefined()
    // Even right after writing the paragraph above.
    const last = Math.max(...para1.map(time))
    expect(noteToJoin(first, [noteOf('P1', para1)], lookup(para1), last + 2000)).toBeUndefined()
  })
  it('then carries on the second paragraph, line by line, not the first', () => {
    const lines = splitLines(para2)
    for (let k = 1; k < lines.length; k++) {
      const notes = [noteOf('P1', para1), noteOf('P2', lines.slice(0, k).flat())]
      expect(noteToJoin(lines[k], notes, lookup(para1, para2), Math.min(...lines[k].map(time)))?.id).toBe('P2')
    }
  })
  it('still carries on each paragraph with a line written at the writer\'s own spacing', () => {
    const lines = writtenLines(para1)
    expect(lines).toHaveLength(3)
    for (let k = 1; k < lines.length; k++) {
      const before = lines.slice(0, k).flat()
      expect(noteToJoin(lines[k], [noteOf('P1', before)], lookup(para1), Math.min(...lines[k].map(time)) + 600_000)?.id).toBe('P1')
    }
  })
})

describe.skipIf(!haveFixture)('real notes: a first word never splits off (#8)', () => {
  it('keeps "For" with its line when the paragraph above is moved off the note', () => {
    // seq 569: the 158 strokes of the first paragraph moved by -11/-45 out of the shared note.
    const d = {
      ink: { strokes: [...para1, ...para2] },
      annotations: { marginNotes: [noteOf('m_mwxknuzy4wn1h57m', [...para1, ...para2])] }
    }
    let n = 0
    moveInk(d, 6, new Set(para1.map((s) => s.id)), -11, -45, () => `new${++n}`, 'now')
    const notes = d.annotations.marginNotes
    expect(notes).toHaveLength(2)
    const kept = notes.find((x) => x.id === 'm_mwxknuzy4wn1h57m')!
    expect(kept.strokeIds.sort()).toEqual(para2.map((s) => s.id).sort())
    expect([...firstWord].every((id) => kept.strokeIds.includes(id))).toBe(true)
  })
  it('keeps "Loss W" and "eights" one note, written right away or long after', () => {
    // 15:03:37–40 "eights"; 41.9–43.4 "Loss", 42 units to its left; 46.3 the "W" in between.
    const lossWord = loss.slice(0, 4)
    const w = loss.slice(4)
    for (const delay of [0, 600_000]) {
      const shift = (ss: Stroke[]) => ss.map((s) => ({ ...s, createdAt: new Date(time(s) + delay).toISOString() }))
      const notes = write([
        { strokes: eights, start: time(eights[0]) },
        { strokes: shift(lossWord), start: time(lossWord[0]) + delay },
        { strokes: shift(w), start: time(w[0]) + delay }
      ])
      expect(notes, `${delay} ms later`).toHaveLength(1)
      expect(notes[0].strokeIds).toHaveLength(eights.length + loss.length)
    }
  })
  it('carries on "eights" with "Loss" written just before it', () => {
    const lossWord = loss.slice(0, 4)
    expect(noteToJoin(lossWord, [noteOf('E', eights)], lookup(eights), time(lossWord[0]))?.id).toBe('E')
  })
})

describe.skipIf(!haveFixture)('real notes: lines that climb across the page are still cut apart (#9)', () => {
  // The first paragraph's three lines climb a little to the right and overlap in height, the second
  // and third most. Cut level, they came out as two lines and were read as garbage ("Hin"e'us tokens)").
  it('finds the slant and cuts the paragraph into its three written lines', () => {
    expect(lineSlant(para1)).toBeLessThan(0)
    const lines = splitLines(para1)
    const written = writtenLines(para1)
    expect(lines).toHaveLength(3)
    // The same strokes per line as the pen wrote them, give or take a dot or a late correction.
    lines.forEach((line, k) => {
      const shared = line.filter((s) => written[k].includes(s)).length
      expect(shared, `line ${k + 1}`).toBeGreaterThanOrEqual(written[k].length - 2)
    })
  })
  it('cuts the second paragraph into its four lines', () => {
    const lines = splitLines(para2)
    expect(lines.map((l) => l.length)).toHaveLength(4)
    expect(Math.min(...lines.map((l) => l.length))).toBeGreaterThan(20)
  })
})