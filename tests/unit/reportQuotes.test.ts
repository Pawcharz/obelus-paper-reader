import { describe, expect, it } from 'vitest'
import { joinLatex, latexPart, latexRunAt, latexRuns, readableText, wordsToLatex } from '../../src/shared/mathText'
import { isEquationCircle, makeEquationTarget, readableQuote } from '../../src/shared/inkLogic'
import type { Word } from '../../src/shared/pageText'

// PDFs made from HTML reports carry each equation as LaTeX text (issue #6); quotes keep it as written.
/** Words as PDF.js gives them for a line: each word's text, side by side. */
function line(text: string, size = 10): Word[] {
  let x = 0
  return text.split(' ').map((t, index) => {
    const w: Word = { text: t, rect: [x, 0, t.length * 5, size], index }
    x += t.length * 5 + 3
    return w
  })
}

describe('quotes from a report PDF, whose maths is already LaTeX', () => {
  it('keeps $…$ and $$…$$ runs as they are', () => {
    expect(readableText(line('The state $x_t$ moves by $\\Delta = 1/8$ each time.'))).toBe('The state $x_t$ moves by $\\Delta = 1/8$ each time.')
    expect(readableText(line('so $$x_{t+\\Delta} = x_t + \\frac{\\hat{x} - x_t}{1 - t}$$ holds'))).toBe('so $$x_{t+\\Delta} = x_t + \\frac{\\hat{x} - x_t}{1 - t}$$ holds')
    expect(readableText(line('weight $w = \\min(1000,\\ 1/\\sigma)$, here'))).toBe('weight $w = \\min(1000,\\ 1/\\sigma)$, here')
  })
  it('does not take a price for maths', () => {
    expect(readableText(line('costs $5 per run, or $20 in all'))).toBe('costs $5 per run, or $20 in all')
  })
  it('gives circled LaTeX back as written, without its dollars', () => {
    expect(wordsToLatex(line('$$x_{t+\\Delta} = x_t \\tag{6}$$'))).toBe('x_{t+\\Delta} = x_t')
    expect(wordsToLatex(line('\\frac{\\hat{x} - x_t}{1 - t}'))).toBe('\\frac{\\hat{x} - x_t}{1 - t}')
  })
})

describe('circling a report equation', () => {
  it('takes its number from \\tag and its LaTeX from the text', () => {
    const words = line('$$x_{t+\\Delta} = x_t \\tag{6}$$')
    const t = makeEquationTarget('t1', 3, words, { words, rects: words.map((w) => w.rect) }, [], '2026-11-27T00:00:00Z')
    expect(t.equation).toBe('6')
    expect(t.latex).toBe('x_{t+\\Delta} = x_t')
  })
})

describe('marking part of a report equation', () => {
  // The equation as the PDF carries it: one piece of LaTeX over each part that is drawn.
  const words = line('so $$x_{t+\\Delta} = x_t + \\Delta\\, \\frac{\\hat{x} - x_t}{1 - t} \\tag{6}$$ holds')
  const at = (text: string): number => words.findIndex((w) => w.text === text)
  const part = (from: number, to: number) => {
    const run = latexRunAt(words, from)!
    return latexPart(words, run, from, to)
  }
  it('finds the equation among the words', () => {
    expect(latexRuns(words)).toEqual([{ start: 1, end: words.length - 2, display: true }])
    expect(latexRunAt(words, 0)).toBeUndefined()
  })
  it('gives the part that was marked, without the dollars', () => {
    expect(part(1, 2).tex).toBe('x_{t+\\Delta} =')
    expect(part(1, 2).whole).toBe(false)
    expect(part(at('+'), at('\\Delta\\,')).tex).toBe('+ \\Delta\\,')
  })
  it('widens half a fraction to the whole fraction', () => {
    const frac = '\\frac{\\hat{x} - x_t}{1 - t}'
    expect(part(at('\\frac{\\hat{x}'), at('\\frac{\\hat{x}')).tex).toBe(frac)
    expect(part(at('x_t}{1'), at('x_t}{1')).tex).toBe(frac)
    expect(part(at('t}'), at('t}')).tex).toBe(frac)
    expect(part(at('\\Delta\\,'), at('\\frac{\\hat{x}')).tex).toBe('\\Delta\\, ' + frac)
  })
  it('keeps the number of the whole equation, and says when all of it is marked', () => {
    expect(part(at('+'), at('+')).tag).toBe('6')
    const all = part(1, words.length - 2)
    expect(all.whole).toBe(true)
    expect(all.tex).toBe('x_{t+\\Delta} = x_t + \\Delta\\, \\frac{\\hat{x} - x_t}{1 - t}')
  })
  it('a quote over part of it is shown as maths; over all of it, as the equation', () => {
    expect(readableQuote(words, at('\\Delta\\,'), at('x_t}{1'))).toBe('$\\Delta\\, \\frac{\\hat{x} - x_t}{1 - t}$')
    expect(readableQuote(words, 0, 2)).toBe('so $x_{t+\\Delta} =$')
    expect(readableQuote(words, 0, words.length - 1)).toBe('so $$x_{t+\\Delta} = x_t + \\Delta\\, \\frac{\\hat{x} - x_t}{1 - t} \\tag{6}$$ holds')
  })
  it('a circle round part of it is that part, in the numbered equation', () => {
    const circled = words.slice(at('\\Delta\\,'), at('\\frac{\\hat{x}') + 1)
    const t = makeEquationTarget('t1', 0, words, { words: circled, rects: circled.map((w) => w.rect) }, [], '2026-11-27T00:00:00Z')
    expect(t.latex).toBe('\\Delta\\, \\frac{\\hat{x} - x_t}{1 - t}')
    expect(t.equation).toBe('6')
    expect(isEquationCircle(circled, words)).toBe(true)
  })
  it('parts written without a space between them are joined without one', () => {
    const glued = line('step $\\Delta = 1 \u00a6/ \u00a68$ each')
    expect(readableQuote(glued, 0, glued.length - 1)).toBe('step $\\Delta = 1/8$ each')
    expect(readableQuote(glued, 3, 4)).toBe('$1/$')
    expect(joinLatex(glued.slice(1, 6))).toBe('$\\Delta = 1/8$')
  })
  it('maths inside a sentence is not an equation box, and plain maths is still maths', () => {
    const s = line('The sum $a + b$ is small.')
    expect(latexRuns(s)).toEqual([{ start: 2, end: 4, display: false }])
    expect(isEquationCircle(s.slice(2, 5), s)).toBe(false)
    expect(readableQuote(s, 1, 3)).toBe('sum $a +$')
  })
})
