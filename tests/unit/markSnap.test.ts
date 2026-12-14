import { describe, expect, it } from 'vitest'
import { resnapMarks } from '../../src/shared/markSnap'
import { wordsFromItems } from '../../src/shared/pageText'
import type { Rect, Target } from '../../src/shared/types'

// "the DeepMind Control Suite with": letters measured at their real widths now.
const line = { str: 'the DeepMind Control Suite with', x: 100, baseline: 200, width: 150, fontHeight: 10 }
const words = wordsFromItems([line])

function mark(id: string, exact: string, rects: Rect[], extra: Partial<Target> = {}): Target {
  return { id, kind: 'text', page: 3, quote: { exact, prefix: '', suffix: '' }, rects, ...extra } as Target
}

describe('re-snapping old marks to the words as measured now', () => {
  const now = words.slice(1, 4)
  const x0 = now[0].rect[0]
  const x1 = now[2].rect[0] + now[2].rect[2]
  const y = now[0].rect[1]

  it('moves a mark that sits a little off its words onto them', () => {
    const old = mark('t1', 'DeepMind Control Suite', [[x0 + 3, y, x1 - x0 + 2, 10]])
    const fixes = resnapMarks([old], 3, words)
    expect(fixes.get('t1')).toEqual([[x0, y, x1 - x0, 10]])
  })

  it('leaves marks that already fit, on other pages, not text, or not found nearby', () => {
    const fits = mark('a', 'DeepMind Control Suite', [[x0, y, x1 - x0, 10]])
    const otherPage = mark('b', 'DeepMind Control Suite', [[x0 + 3, y, x1 - x0, 10]], { page: 4 })
    const region = mark('c', 'DeepMind', [[x0 + 3, y, 20, 10]], { kind: 'region' })
    const far = mark('d', 'DeepMind Control Suite', [[x0, y + 300, x1 - x0, 10]])
    const missing = mark('e', 'Atari games', [[x0, y, 40, 10]])
    expect(resnapMarks([fits, otherPage, region, far, missing], 3, words).size).toBe(0)
  })

  it('never matches inside a longer word', () => {
    const on = mark('f', 'on', [[x0 + 50, y, 8, 10]])
    expect(resnapMarks([on], 3, words).size).toBe(0)
  })
})
