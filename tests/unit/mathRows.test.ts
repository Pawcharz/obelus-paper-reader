import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import katex from 'katex'
import { wordsToLatex } from '../../src/shared/mathText'
import { TextItemLike, wordsFromItems } from '../../src/shared/pageText'

// Dreamer (arXiv 1912.01603) p. 2: the labelled list of its three models, Eq. (1), as PDF.js gives it.
const fixture = join(__dirname, '../fixtures/dreamer-models.json')
const have = existsSync(fixture)
const words = wordsFromItems((have ? JSON.parse(readFileSync(fixture, 'utf8')) : []) as TextItemLike[])
const inBox = (x0: number, y0: number, x1: number, y1: number) => words.filter((w) => {
  const cx = w.rect[0] + w.rect[2] / 2
  const cy = w.rect[1] + w.rect[3] / 2
  return cx >= x0 && cx <= x1 && cy >= y0 && cy <= y1
})
const squash = (s: string) => s.replace(/\s+/g, '')

describe.skipIf(!have)('maths over several lines', () => {
  it('keeps each line of a labelled list apart, with the labels as words', () => {
    const tex = wordsToLatex(inBox(195, 605, 415, 650))
    expect(() => katex.renderToString(tex, { throwOnError: true })).not.toThrow()
    expect(squash(tex)).toBe(squash(String.raw`\begin{aligned}
      \text{Representation model:} \quad & p ( s_{t} | s_{t - 1} , a_{t - 1} , o_{t} ) \\
      \text{Transition model:} \quad & q ( s_{t} | s_{t - 1} , a_{t - 1} ) \\
      \text{Reward model:} \quad & q ( r_{t} | s_{t} ) .
    \end{aligned}`))
  })

  it('reads one line of it as before, with its label as words', () => {
    const tex = wordsToLatex(inBox(195, 605, 415, 620))
    expect(squash(tex)).toBe(squash(String.raw`\text{Representation model:} \quad p ( s_{t} | s_{t - 1} , a_{t - 1} , o_{t} )`))
  })

  it('leaves the formulas alone when only they are circled', () => {
    const tex = wordsToLatex(inBox(325, 605, 415, 620))
    expect(squash(tex)).toBe(squash(String.raw`p ( s_{t} | s_{t - 1} , a_{t - 1} , o_{t} )`))
  })
})

describe.skipIf(!have)('circling an equation', () => {
  it('takes the subscripts a tight loop cuts through, and nothing else', async () => {
    const { withAttachedScripts } = await import('../../src/shared/inkLogic')
    // q(r_t | s_t): a loop whose bottom edge passes above the subscripts holds only the full-size glyphs.
    const line = inBox(325, 635, 370, 650)
    const tight = line.filter((w) => w.rect[3] >= 9 && w.text !== '.')
    expect(tight.map((w) => w.text).join(' ')).toBe('q ( r | s )')
    expect(withAttachedScripts(tight, words).map((w) => w.text).join(' ')).toBe('q ( r t | s t )')
  })
})
