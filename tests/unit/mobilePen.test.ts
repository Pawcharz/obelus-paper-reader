import { describe, expect, it } from 'vitest'
import type { InkPoint, MarginNote, Stroke, Target } from '../../src/shared/types'
import { SCHEMA_VERSION } from '../../src/shared/types'
import {
  applyDiff, clonePenLayer, diffLayers, eraseAlong, groupHandwriting, invertDiff, readingOf, type PenLayer
} from '../../src/mobile/reader/penLogic'

const T0 = Date.parse('2026-12-11T10:00:00Z')

function stroke(id: string, x: number, y: number, w = 20, h = 8, at = T0): Stroke {
  const points: InkPoint[] = []
  for (let i = 0; i <= 10; i++) points.push([x + (w * i) / 10, y + (i % 2 ? h : 0), 0.5, i * 20])
  return { id, page: 0, points, color: '#1f3a93', width: 1, createdAt: new Date(at).toISOString(), handwriting: true }
}

function layer(strokes: Stroke[] = [], notes: MarginNote[] = [], targets: Target[] = []): PenLayer {
  return { annotations: { schema: SCHEMA_VERSION, paperId: 'p', authorId: 'phone-1', targets, marginNotes: notes }, strokes }
}

describe('phone pen: handwriting into notes', () => {
  it('makes one note of a word written in the margin, about the mark just made', () => {
    const l = layer([stroke('s1', 620, 100), stroke('s2', 645, 100, 20, 8, T0 + 300)])
    const r = groupHandwriting(l, ['s1', 's2'], { now: T0 + 2000, linkTo: 't1', speck: 3 })
    expect(l.annotations.marginNotes).toHaveLength(1)
    const n = l.annotations.marginNotes[0]
    expect(n.strokeIds).toEqual(['s1', 's2'])
    expect(n.targetIds).toEqual(['t1'])
    expect(r).toEqual({ toRead: [n.id], linked: true })
  })

  it('carries on a note when writing goes on along its line', () => {
    const first = layer([stroke('s1', 620, 100)])
    groupHandwriting(first, ['s1'], { now: T0 + 1000, linkTo: '', speck: 3 })
    const id = first.annotations.marginNotes[0].id
    first.strokes.push(stroke('s2', 646, 100, 20, 8, T0 + 2000))
    const r = groupHandwriting(first, ['s2'], { now: T0 + 3000, linkTo: '', speck: 3 })
    expect(first.annotations.marginNotes).toHaveLength(1)
    expect(first.annotations.marginNotes[0].strokeIds).toEqual(['s1', 's2'])
    expect(r.toRead).toEqual([id])
  })

  it('drops a speck on its own', () => {
    const l = layer([stroke('s1', 620, 100, 1, 1)])
    groupHandwriting(l, ['s1'], { now: T0 + 1000, linkTo: '', speck: 3 })
    expect(l.strokes).toHaveLength(0)
    expect(l.annotations.marginNotes).toHaveLength(0)
  })
})

describe('phone pen: eraser', () => {
  it('takes the ink it passes over, and a note left with none', () => {
    const l = layer([stroke('s1', 620, 100)])
    groupHandwriting(l, ['s1'], { now: T0 + 1000, linkTo: '', speck: 3 })
    const r = eraseAlong(l, 0, [615, 104], [645, 104], 4)
    expect(r.erased).toBe(true)
    expect(l.strokes).toHaveLength(0)
    expect(l.annotations.marginNotes).toHaveLength(0)
  })

  it('takes a mark drawn with the ink, and its notes stay', () => {
    const t: Target = { id: 't1', kind: 'text', page: 0, rects: [[100, 100, 50, 10]], strokeIds: ['u1'], style: 'underline', createdAt: '' }
    const note = { id: 'm1', page: 0, box: [620, 100, 20, 8], strokeIds: [], text: 'x', candidates: [], corrected: false, kind: 'note', targetIds: ['t1'], createdAt: '', updatedAt: '', input: 'typed' } as MarginNote
    const l = layer([stroke('u1', 100, 112, 50, 1)], [note], [t])
    eraseAlong(l, 0, [120, 108], [125, 116], 4)
    expect(l.annotations.targets).toHaveLength(0)
    expect(l.annotations.marginNotes[0].targetIds).toEqual([])
  })

  it('does nothing over empty paper', () => {
    const l = layer([stroke('s1', 620, 100)])
    expect(eraseAlong(l, 0, [10, 10], [20, 20], 4).erased).toBe(false)
    expect(l.strokes).toHaveLength(1)
  })
})

describe('phone pen: changes as diffs', () => {
  it('applies a change to a newer copy of the file without losing what the sync brought', () => {
    const before = layer([stroke('s1', 620, 100)])
    const after = clonePenLayer(before)
    after.strokes.push(stroke('s2', 700, 300))
    const d = diffLayers(before, after)
    const synced = clonePenLayer(before)
    synced.strokes.push(stroke('other', 10, 10))
    applyDiff(synced, d)
    expect(synced.strokes.map((s) => s.id)).toEqual(['s1', 'other', 's2'])
  })

  it('undoes a change with its opposite', () => {
    const before = layer([stroke('s1', 620, 100)])
    groupHandwriting(before, ['s1'], { now: T0 + 1000, linkTo: '', speck: 3 })
    const after = clonePenLayer(before)
    eraseAlong(after, 0, [615, 104], [645, 104], 4)
    const d = diffLayers(before, after)
    const back = clonePenLayer(after)
    applyDiff(back, invertDiff(d, before))
    expect(back).toEqual(before)
  })
})

describe('phone pen: readings', () => {
  it('keeps the other readings of each word', () => {
    expect(readingOf(['the cat', 'the cot', 'he cat sat'])).toEqual({ text: 'the cat', candidates: [['the'], ['cat', 'cot']] })
    expect(readingOf([])).toEqual({ text: '', candidates: [] })
  })
})
