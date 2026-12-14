import { describe, expect, it } from 'vitest'
import { applyInkChanges, inkChanges } from '../../src/shared/layerDelta'
import type { Stroke } from '../../src/shared/types'

const stroke = (id: string): Stroke => ({ id, page: 0, points: [], color: '#000', width: 1, createdAt: '' })

describe('ink saved as changes', () => {
  const a = stroke('a'), b = stroke('b'), c = stroke('c'), d = stroke('d')

  it('rebuilds the new ink from the old one after adding, erasing and moving', () => {
    const prev = [a, b, c]
    const moved = { ...b, points: [[1, 1, 0, 0.5]] } as Stroke
    const next = [a, moved, d]
    const changes = inkChanges(prev, next)
    expect(changes.removed.sort()).toEqual(['b', 'c'])
    expect(changes.added.map((x) => x.stroke)).toEqual([moved, d])
    expect(applyInkChanges(prev, changes)).toEqual(next)
  })

  it('sends nothing when the ink did not change', () => {
    const c0 = inkChanges([a, b], [a, b])
    expect(c0.added).toEqual([])
    expect(c0.removed).toEqual([])
  })

  it('refuses changes made against other ink', () => {
    const changes = inkChanges([a, b, c], [a, c])
    expect(applyInkChanges([a, c], changes)).toBeNull()
    expect(applyInkChanges([a, b, c, d], changes)).toBeNull()
  })
})
