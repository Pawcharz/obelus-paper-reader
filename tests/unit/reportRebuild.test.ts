import { describe, expect, it } from 'vitest'
import { DocPage, alignTokens, countEntries, planRebuild, rebuildLayer, remapNoteLinks, summaryLine } from '../../src/shared/reportRebuild'
import { Word, buildQuote, rectsForWords } from '../../src/shared/pageText'
import type { Layer, MarginNote, Rect, Stroke, Target } from '../../src/shared/types'

// A report rebuilt from its HTML: the same words in the same order, on pages that break elsewhere,
// with maths written as LaTeX. Everything written on the old PDF must land on the same words.

const PAGE_W = 500
const LINE_H = 14
const TOP = 40
const LEFT = 50

/**
 * Sets text as a PDF would: words left to right, a new line when one is full, a new page after
 * `lines` lines. "\n" starts a new line; "<gap:N>" leaves N units empty (a figure).
 */
function typeset(text: string, lines: number, opts: { width?: number; pageWidth?: number } = {}): DocPage[] {
  const width = opts.width ?? 400
  const pageWidth = opts.pageWidth ?? PAGE_W
  const height = TOP * 2 + lines * LINE_H
  const pages: DocPage[] = [{ width: pageWidth, height, words: [] }]
  let x = LEFT
  let y = TOP
  const newLine = (extra = 0): void => {
    x = LEFT
    y += LINE_H + extra
    if (y + LINE_H > height - TOP + 0.01) {
      pages.push({ width: pageWidth, height, words: [] })
      y = TOP
    }
  }
  for (const token of text.split(/[ ]+/).filter(Boolean)) {
    if (token === '\n') { if (x > LEFT) newLine(); continue }
    const gap = /^<gap:(\d+)>$/.exec(token)
    if (gap) {
      if (x > LEFT) newLine()
      const h = Number(gap[1])
      if (y + h > height - TOP) { pages.push({ width: pageWidth, height, words: [] }); y = TOP }
      y += h
      continue
    }
    const w = token.length * 6
    if (x + w > LEFT + width) newLine()
    const page = pages[pages.length - 1]
    page.words.push({ text: token, rect: [x, y, w, 10], index: page.words.length })
    x += w + 4
  }
  return pages
}

const sentence = (i: number): string => `Sentence number ${i} tells of item${i} and of thing${i} in the model.`
const prose = (from: number, to: number): string => Array.from({ length: to - from + 1 }, (_, k) => sentence(from + k)).join(' ')

/** Where a run of words is: [page, first position, last position]. */
function find(pages: DocPage[], phrase: string, nth = 0): { page: number; first: number; last: number; words: Word[] } {
  const want = phrase.split(' ')
  let seen = 0
  for (let p = 0; p < pages.length; p++) {
    const ws = pages[p].words
    for (let i = 0; i + want.length <= ws.length; i++) {
      if (want.every((t, k) => ws[i + k].text === t) && seen++ === nth) return { page: p, first: i, last: i + want.length - 1, words: ws.slice(i, i + want.length) }
    }
  }
  throw new Error(`not found: ${phrase}`)
}

function textMark(pages: DocPage[], id: string, phrase: string, nth = 0, style: Target['style'] = 'underline'): Target {
  const at = find(pages, phrase, nth)
  return {
    id, kind: 'text', page: at.page, quote: buildQuote(pages[at.page].words, at.first, at.last), rects: rectsForWords(at.words),
    style, strokeIds: [`s_${id}`], createdAt: '2026-11-20T10:00:00Z'
  }
}

function stroke(id: string, page: number, pts: [number, number][]): Stroke {
  return { id, page, points: pts.map(([x, y], i) => [x, y, 0.5, i * 10]), color: '#000', width: 1.5, createdAt: '2026-11-20T10:00:00Z' }
}

function note(id: string, page: number, box: Rect, strokeIds: string[], targetIds: string[], more: Partial<MarginNote> = {}): MarginNote {
  return {
    id, page, box, strokeIds, text: `note ${id}`, candidates: [], corrected: false, kind: 'note', targetIds,
    createdAt: '2026-11-20T10:00:00Z', updatedAt: '2026-11-20T10:00:00Z', ...more
  }
}

function layerOf(targets: Target[], marginNotes: MarginNote[] = [], strokes: Stroke[] = []): Layer {
  return {
    annotations: { schema: 1, paperId: 'p', authorId: 'a', targets, marginNotes },
    ink: { schema: 1, paperId: 'p', authorId: 'a', strokes }
  }
}

const entryOf = (r: ReturnType<typeof rebuildLayer>, id: string) => r.entries.find((e) => e.id === id)!

describe('lining up the words of two PDFs', () => {
  it('keeps what is the same and leaves out what changed', () => {
    const a = 'the state x t moves by a step'.split(' ')
    const b = 'the state $x_t$ moves by a step'.split(' ')
    expect([...alignTokens(a, b)]).toEqual([0, 1, -1, -1, 3, 4, 5, 6])
  })
  it('follows text that was added or taken out', () => {
    const a = 'one two three four five six'.split(' ')
    const b = 'one two inserted words three five six seven'.split(' ')
    expect([...alignTokens(a, b)]).toEqual([0, 1, 4, -1, 5, 6])
  })
  it('lines up long texts by the words that occur once', () => {
    const a = prose(1, 900).split(' ')
    const b = [...prose(1, 400).split(' '), 'something', 'new', ...prose(401, 900).split(' ')]
    const map = alignTokens(a, b)
    expect(map[0]).toBe(0)
    expect(map[a.length - 1]).toBe(b.length - 1)
    expect([...map].filter((x) => x < 0)).toHaveLength(0)
  })
})

describe('page breaks that moved', () => {
  const text = prose(1, 60)
  const oldPages = typeset(text, 20)
  const newPages = typeset(text, 16)
  const plan = planRebuild(oldPages, newPages)

  /** Words that are on another page now. */
  const phrase = ((): string => {
    for (let i = 1; i <= 60; i++) {
      const p = `item${i} and of thing${i}`
      try {
        const [was, now] = [find(oldPages, p), find(newPages, p)]
        if (was.page !== now.page && was.words[0].rect[1] !== now.words[0].rect[1]) return p
      } catch { /* split over two pages */ }
    }
    throw new Error('no line changed page')
  })()

  it('the PDFs differ in pages, not in words', () => {
    expect(oldPages.length).not.toBe(newPages.length)
    expect([...plan.map].every((g) => g >= 0)).toBe(true)
  })

  it('an underline lands on the same words, on their new page, with their new boxes', () => {
    const mark = textMark(oldPages, 't1', phrase)
    const now = find(newPages, phrase)
    expect(now.page).not.toBe(mark.page)
    const r = rebuildLayer(plan, layerOf([mark]))
    const t = r.layer.annotations.targets[0]
    expect(t.page).toBe(now.page)
    expect(t.rects).toEqual(rectsForWords(now.words))
    expect(t.quote).toEqual(buildQuote(newPages[now.page].words, now.first, now.last))
    expect(t.id).toBe('t1')
    expect(t.style).toBe('underline')
    expect(t.strokeIds).toEqual(['s_t1'])
    expect(entryOf(r, 't1')).toMatchObject({ type: 'mark', status: 'placed', from: { page: mark.page }, to: { page: now.page } })
  })

  it('a mark over two lines is rebuilt as the lines it now covers', () => {
    const phrase = `${sentence(12)} ${sentence(13)}`
    const mark = textMark(oldPages, 't1', phrase, 0, 'circle')
    const now = find(newPages, phrase)
    const t = rebuildLayer(plan, layerOf([mark])).layer.annotations.targets[0]
    expect(t.rects).toEqual(rectsForWords(now.words))
    expect(t.rects!.length).toBeGreaterThan(1)
    expect(t.quote!.exact).toBe(phrase)
  })

  it('a handwritten note goes with the mark it is linked to, as one block, and keeps what it holds', () => {
    const mark = textMark(oldPages, 't1', phrase)
    const y = mark.rects![0][1]
    const strokes = [
      stroke('s1', mark.page!, [[-120, y - 2], [-100, y + 6], [-90, y]]),
      stroke('s2', mark.page!, [[-80, y + 12], [-60, y + 20]]),
      stroke('s_t1', mark.page!, [[mark.rects![0][0], y + 11], [mark.rects![0][0] + 100, y + 11]])
    ]
    const n = note('m1', mark.page!, [-120, y - 2, 60, 22], ['s1', 's2'], ['t1'], {
      corrected: true, text: 'why here?', kind: 'question',
      pieces: [{ kind: 'text', text: 'why', strokeIds: ['s1'] }, { kind: 'text', text: 'here?', strokeIds: ['s2'] }]
    })
    const r = rebuildLayer(plan, layerOf([mark], [n], strokes))
    const now = find(newPages, phrase)
    const dy = now.words[0].rect[1] - y
    const moved = r.layer.annotations.marginNotes[0]
    expect(moved).toMatchObject({ id: 'm1', text: 'why here?', corrected: true, kind: 'question', targetIds: ['t1'], strokeIds: ['s1', 's2'], page: now.page })
    expect(moved.pieces).toEqual(n.pieces)
    // In the margin: same distance from the page's edge, moved down or up with the line.
    expect(moved.box).toEqual([-120, y - 2 + dy, 60, 22])
    const s1 = r.layer.ink.strokes.find((s) => s.id === 's1')!
    expect(s1.page).toBe(now.page)
    expect(s1.points[0].slice(0, 2)).toEqual([-120, y - 2 + dy])
    expect(s1.points[1].slice(2)).toEqual(strokes[0].points[1].slice(2))
    // The stroke the underline was drawn with stays under its words.
    const drawn = r.layer.ink.strokes.find((s) => s.id === 's_t1')!
    expect(drawn.page).toBe(now.page)
    expect(drawn.points[0][1]).toBeCloseTo(now.words[0].rect[1] + 11)
    expect(entryOf(r, 'm1')).toMatchObject({ type: 'note', status: 'placed', label: 'why here?' })
  })

  it('a note linked to nothing goes with the line of text beside it', () => {
    const beside = find(oldPages, 'thing45')
    const y = beside.words[0].rect[1]
    const n = note('m2', beside.page, [PAGE_W + 20, y - 3, 80, 16], ['s3'], [])
    const strokes = [stroke('s3', beside.page, [[PAGE_W + 20, y], [PAGE_W + 90, y + 10]])]
    const r = rebuildLayer(plan, layerOf([], [n], strokes))
    const now = find(newPages, 'thing45')
    const moved = r.layer.annotations.marginNotes[0]
    expect(moved.page).toBe(now.page)
    expect(moved.box[1]).toBeCloseTo(now.words[0].rect[1] - 3)
    expect(moved.box[0]).toBe(PAGE_W + 20)
    expect(r.layer.ink.strokes[0].points[0][1]).toBeCloseTo(now.words[0].rect[1])
    expect(entryOf(r, 'm2').status).toBe('placed')
  })

  it('loose ink moves as one drawing with the text beside it', () => {
    const beside = find(oldPages, 'thing22')
    const y = beside.words[0].rect[1]
    const strokes = [
      stroke('a1', beside.page, [[-60, y], [-40, y + 8], [-30, y + 2]]),
      stroke('a2', beside.page, [[-32, y + 4], [-20, y + 10]])
    ]
    const r = rebuildLayer(plan, layerOf([], [], strokes))
    const now = find(newPages, 'thing22')
    const dy = now.words[0].rect[1] - y
    const [a1, a2] = r.layer.ink.strokes
    expect(a1.page).toBe(now.page)
    expect(a2.page).toBe(now.page)
    expect(a1.points.map((p) => p[1] - dy)).toEqual(strokes[0].points.map((p) => p[1]))
    expect(a2.points.map((p) => p[1] - dy)).toEqual(strokes[1].points.map((p) => p[1]))
    expect(r.entries.filter((e) => e.type === 'ink')).toHaveLength(1)
    expect(r.entries[0]).toMatchObject({ type: 'ink', status: 'placed', label: 'Ink, 2 strokes' })
  })

  it('marks of a whole page or the whole paper, and a typed note, are carried over', () => {
    const pageMark: Target = { id: 'tp', kind: 'page', page: 2, createdAt: 'x' }
    const paperMark: Target = { id: 'tw', kind: 'paper', createdAt: 'x' }
    const first = oldPages[2].words[0]
    const typed = note('m3', 2, [-150, first.rect[1], 120, 30], [], ['tp'], { input: 'typed', fontSize: 11, text: 'typed words' })
    const r = rebuildLayer(plan, layerOf([pageMark, paperMark], [typed]))
    expect(r.layer.annotations.targets[0].page).toBe(plan.pageMap[2])
    expect(r.layer.annotations.targets[1]).toEqual(paperMark)
    const moved = r.layer.annotations.marginNotes[0]
    expect(moved).toMatchObject({ input: 'typed', fontSize: 11, text: 'typed words', targetIds: ['tp'] })
    const now = find(newPages, first.text)
    expect(moved.page).toBe(now.page)
    expect(moved.box[1]).toBeCloseTo(now.words[0].rect[1])
  })

  it('a note typed over hidden ink moves its hidden ink too', () => {
    const beside = find(oldPages, 'thing45')
    const y = beside.words[0].rect[1]
    const hidden = [stroke('h1', beside.page, [[-90, y], [-50, y + 8]])]
    const n = note('m4', beside.page, [-90, y, 40, 8], [], [], { input: 'typed', hiddenInk: hidden })
    const r = rebuildLayer(plan, layerOf([], [n]))
    const now = find(newPages, 'thing45')
    const moved = r.layer.annotations.marginNotes[0]
    expect(moved.hiddenInk![0].page).toBe(now.page)
    expect(moved.hiddenInk![0].points[0][1]).toBeCloseTo(now.words[0].rect[1])
  })
})

describe('the same words written more than once', () => {
  const repeated = 'the loss goes down again'
  const text = `${prose(1, 10)} ${repeated} here. ${prose(11, 25)} ${repeated} there. ${prose(26, 45)} ${repeated} at last. ${prose(46, 50)}`
  const oldPages = typeset(text, 20)
  const newPages = typeset(text, 13)
  const plan = planRebuild(oldPages, newPages)

  it('each mark stays on its own occurrence', () => {
    const marks = [0, 1, 2].map((n) => textMark(oldPages, `t${n}`, repeated, n))
    const r = rebuildLayer(plan, layerOf(marks))
    for (const n of [0, 1, 2]) {
      const now = find(newPages, repeated, n)
      const t = r.layer.annotations.targets[n]
      expect(t.page).toBe(now.page)
      expect(t.rects).toEqual(rectsForWords(now.words))
      expect(t.quote!.suffix).toBe(buildQuote(newPages[now.page].words, now.first, now.last).suffix)
    }
    expect(countEntries(r.entries)).toEqual({ placed: 3, rough: 0, unplaced: 0 })
  })

  it('a mark whose boxes are stale is found by its words, the words before and after choosing the place', () => {
    const second = textMark(oldPages, 't1', repeated, 1)
    // As if made on another version of the PDF: the page it names is not there.
    const stale: Target = { ...second, page: 99, rects: [[60, 400, 80, 10]] }
    const r = rebuildLayer(plan, layerOf([stale]))
    const now = find(newPages, repeated, 1)
    expect(r.layer.annotations.targets[0].page).toBe(now.page)
    expect(r.layer.annotations.targets[0].rects).toEqual(rectsForWords(now.words))
    expect(entryOf(r, 't1').status).toBe('rough')
  })
})

describe('maths: loose symbols in the old PDF, LaTeX in the new one', () => {
  const before = prose(1, 12)
  const after = prose(13, 30)
  const oldText = `${before} The state x t moves by a step of ∆ = 1 / 8 each time. \n x t+∆ = x t + ∆ ( x̂ − x t ) / ( 1 − t ) (6) \n ${after}`
  const newText = `${before} The state $x_t$ moves by a step of $\\Delta = 1/8$ each time. \n $$x_{t+\\Delta} = x_t + \\Delta\\, \\frac{\\hat{x} - x_t}{1 - t} \\tag{6}$$ \n ${after}`
  const oldPages = typeset(oldText, 20)
  const newPages = typeset(newText, 15)
  const plan = planRebuild(oldPages, newPages)

  it('a quote with maths inside is found by the words around the maths, and reads as LaTeX afterwards', () => {
    const mark = textMark(oldPages, 't1', 'The state x t moves by a step')
    const r = rebuildLayer(plan, layerOf([mark]))
    const t = r.layer.annotations.targets[0]
    const now = find(newPages, 'The state $x_t$ moves by a step')
    expect(t.page).toBe(now.page)
    expect(t.quote!.exact).toBe('The state $x_t$ moves by a step')
    expect(t.display).toBe('The state $x_t$ moves by a step')
    expect(t.rects).toEqual(rectsForWords(now.words))
    expect(entryOf(r, 't1').status).toBe('placed')
  })

  it('a mark on the maths alone lands on its LaTeX', () => {
    const mark = textMark(oldPages, 't1', '∆ = 1 / 8')
    const r = rebuildLayer(plan, layerOf([mark]))
    const t = r.layer.annotations.targets[0]
    expect(t.quote!.exact).toBe('$\\Delta = 1/8$')
    expect(t.display).toBe('$\\Delta = 1/8$')
    expect(entryOf(r, 't1').status).toBe('placed')
  })

  it('a mark on part of the maths is placed roughly and says so', () => {
    const mark = textMark(oldPages, 't1', '/ 8')
    const r = rebuildLayer(plan, layerOf([mark]))
    const t = r.layer.annotations.targets[0]
    expect(t.page).toBe(find(newPages, '$\\Delta').page)
    expect(t.quote!.exact).toBe('1/8$')
    expect(t.display).toBe('$1/8$')
    expect(entryOf(r, 't1')).toMatchObject({ status: 'rough' })
    expect(entryOf(r, 't1').reason).toMatch(/maths/)
  })

  it('a circled equation becomes a box round its LaTeX, with its number and LaTeX read again', () => {
    const eq = find(oldPages, 'x t+∆ = x t + ∆ ( x̂ − x t ) / ( 1 − t )')
    const box = rectsForWords(eq.words)[0]
    const old: Target = {
      id: 'te', kind: 'region', style: 'equation', page: eq.page, rects: [[box[0] - 2, box[1] - 2, box[2] + 4, box[3] + 4]],
      quote: { exact: eq.words.map((w) => w.text).join(' '), prefix: '', suffix: '' }, equation: '6', latex: 'x_{t+∆} = x_t', image: 'regions/te.png',
      strokeIds: ['s_te'], createdAt: 'x'
    }
    const r = rebuildLayer(plan, layerOf([old]))
    const t = r.layer.annotations.targets[0]
    const now = find(newPages, '$$x_{t+\\Delta} = x_t + \\Delta\\, \\frac{\\hat{x} - x_t}{1 - t} \\tag{6}$$')
    const want = rectsForWords(now.words)[0]
    expect(t).toMatchObject({ id: 'te', kind: 'region', style: 'equation', page: now.page, equation: '6', image: 'regions/te.png' })
    expect(t.latex).toBe('x_{t+\\Delta} = x_t + \\Delta\\, \\frac{\\hat{x} - x_t}{1 - t}')
    expect(t.rects).toEqual([[want[0] - 2, want[1] - 2, want[2] + 4, want[3] + 4]])
    expect(entryOf(r, 'te')).toMatchObject({ type: 'equation', status: 'placed' })
    expect(r.pictures).toEqual([{ targetId: 'te', page: now.page, rect: t.rects![0], image: 'regions/te.png' }])
  })

  it('an equation the old PDF had no text for is placed by the lines round it, then snaps to its LaTeX', () => {
    const blind = typeset(`${before} The state moves by a step of each time. \n <gap:14> ${after}`, 20)
    const p = planRebuild(blind, newPages)
    const above = find(blind, 'each time.')
    const y = above.words[0].rect[1] + LINE_H
    const old: Target = { id: 'te', kind: 'region', style: 'equation', page: above.page, rects: [[LEFT - 2, y - 2, 260, 14]], createdAt: 'x' }
    const r = rebuildLayer(p, layerOf([old]))
    const t = r.layer.annotations.targets[0]
    const now = find(newPages, '$$x_{t+\\Delta} = x_t + \\Delta\\, \\frac{\\hat{x} - x_t}{1 - t} \\tag{6}$$')
    expect(t.page).toBe(now.page)
    expect(t.equation).toBe('6')
    expect(t.latex).toContain('\\frac{\\hat{x} - x_t}{1 - t}')
    expect(t.rects![0][1]).toBeCloseTo(now.words[0].rect[1] - 2)
    expect(entryOf(r, 'te').status).toBe('placed')
  })
})

describe('a box round a figure', () => {
  const text = `${prose(1, 14)} \n <gap:90> \n Figure 1. A caption under the picture. \n ${prose(15, 40)}`
  const oldPages = typeset(text, 24)
  const caption = find(oldPages, 'Figure 1. A caption')
  const top = caption.words[0].rect[1] - 90
  const region: Target = { id: 'tr', kind: 'region', style: 'region', page: caption.page, rects: [[80, top, 300, 84]], image: 'regions/tr.png', createdAt: 'x' }

  it('moves by as much as the lines above and below it', () => {
    const newPages = typeset(`A new first line. \n ${text}`, 24)
    const r = rebuildLayer(planRebuild(oldPages, newPages), layerOf([region]))
    const now = find(newPages, 'Figure 1. A caption')
    const t = r.layer.annotations.targets[0]
    expect(t.page).toBe(now.page)
    expect(t.rects).toEqual([[80, now.words[0].rect[1] - 90, 300, 84]])
    expect(entryOf(r, 'tr')).toMatchObject({ type: 'region', status: 'placed' })
    expect(r.pictures[0]).toMatchObject({ targetId: 'tr', page: now.page })
  })

  it('goes to the next page with its caption when a page break now falls above it', () => {
    // Shorter pages: the picture no longer fits under the text above it.
    const newPages = typeset(text, 13)
    const now = find(newPages, 'Figure 1. A caption')
    const above = find(newPages, 'thing14')
    expect(above.page).toBe(now.page - 1)
    const r = rebuildLayer(planRebuild(oldPages, newPages), layerOf([region]))
    const t = r.layer.annotations.targets[0]
    expect(t.page).toBe(now.page)
    expect(t.rects![0][1]).toBeCloseTo(now.words[0].rect[1] - 90)
    expect(entryOf(r, 'tr').status).toBe('placed')
  })

  it('a table goes where the words inside it went', () => {
    const table = `${prose(1, 6)} \n Legs 1.11 0.99 \n Arms 2.20 1.75 \n Head 0.40 0.38 \n ${prose(7, 30)}`
    const o = typeset(table, 20)
    const n = typeset(`${prose(50, 58)} ${table}`, 20)
    const head = find(o, 'Legs 1.11 0.99')
    const y = head.words[0].rect[1]
    const box: Target = { id: 'tt', kind: 'region', style: 'region', page: head.page, rects: [[LEFT - 4, y - 4, 120, 3 * LINE_H + 4]], createdAt: 'x' }
    const r = rebuildLayer(planRebuild(o, n), layerOf([box]))
    const now = find(n, 'Legs 1.11 0.99')
    expect(r.layer.annotations.targets[0].page).toBe(now.page)
    expect(r.layer.annotations.targets[0].rects![0][1]).toBeCloseTo(now.words[0].rect[1] - 4)
    expect(entryOf(r, 'tt').status).toBe('placed')
  })
})

describe('what cannot be placed is kept and listed', () => {
  const oldText = `${prose(1, 20)} This paragraph was taken out of the report later. ${prose(21, 40)}`
  const newText = prose(1, 40)
  const oldPages = typeset(oldText, 12)
  const newPages = typeset(newText, 30)
  const plan = planRebuild(oldPages, newPages)

  it('a mark on words the new PDF does not have stays at its old place, on a page that exists', () => {
    const mark = textMark(oldPages, 't1', 'paragraph was taken out')
    const last = textMark(oldPages, 't2', 'item40 and of thing40')
    expect(last.page).toBeGreaterThan(newPages.length - 1)
    const r = rebuildLayer(plan, layerOf([mark, last]))
    const t = r.layer.annotations.targets[0]
    expect(t.quote).toEqual(mark.quote)
    expect(t.rects).toHaveLength(mark.rects!.length)
    expect(t.page).toBe(Math.min(mark.page!, newPages.length - 1))
    expect(entryOf(r, 't1')).toMatchObject({ status: 'unplaced', reason: 'Its words are not in the new PDF.' })
    expect(entryOf(r, 't2').status).toBe('placed')
    expect(summaryLine(r.entries)).toBe('2 marks carried over to the new PDF: 1 could not be placed.')
  })

  it('its note is still placed, by the text beside it', () => {
    const mark = textMark(oldPages, 't1', 'paragraph was taken out')
    const y = mark.rects![0][1]
    const n = note('m1', mark.page!, [-100, y, 60, 12], [], ['t1'])
    const r = rebuildLayer(plan, layerOf([mark], [n]))
    expect(r.layer.annotations.marginNotes[0].targetIds).toEqual(['t1'])
    expect(entryOf(r, 'm1').status).not.toBe('unplaced')
    expect(r.layer.annotations.marginNotes[0].page).toBeLessThan(newPages.length)
  })

  it('ink on a page with no text at all stays where it was, inside the new PDF', () => {
    const blank: DocPage[] = [...oldPages, { width: PAGE_W, height: 2000, words: [] }]
    const p = planRebuild(blank, newPages)
    const page = blank.length - 1
    const strokes = [stroke('z1', page, [[10, 1900], [60, 1950]])]
    const n = note('mz', page, [200, 1800, 80, 40], [], [])
    const r = rebuildLayer(p, layerOf([], [n], strokes))
    const s = r.layer.ink.strokes[0]
    expect(s.page).toBe(newPages.length - 1)
    expect(Math.max(...s.points.map((q) => q[1]))).toBeLessThanOrEqual(newPages[newPages.length - 1].height)
    expect(s.points[1][0] - s.points[0][0]).toBe(50)
    expect(r.layer.annotations.marginNotes[0].page).toBe(newPages.length - 1)
    expect(countEntries(r.entries)).toEqual({ placed: 0, rough: 0, unplaced: 2 })
    expect(summaryLine(r.entries)).toBe('1 note and 1 drawing carried over to the new PDF: 2 could not be placed.')
  })

  it('nothing is ever dropped', () => {
    const marks = [textMark(oldPages, 't1', 'paragraph was taken out'), textMark(oldPages, 't2', 'thing7')]
    const notes = [note('m1', 0, [-80, 50, 40, 10], ['s1'], ['t1']), note('m2', 1, [-80, 60, 40, 10], [], [])]
    const strokes = [stroke('s1', 0, [[-80, 50], [-40, 60]]), stroke('s_t1', marks[0].page!, [[60, 60], [90, 60]]), stroke('free', 2, [[10, 80], [30, 95]])]
    const r = rebuildLayer(plan, layerOf(marks, notes, strokes))
    expect(r.layer.annotations.targets.map((t) => t.id)).toEqual(['t1', 't2'])
    expect(r.layer.annotations.marginNotes.map((n) => n.id)).toEqual(['m1', 'm2'])
    expect(r.layer.ink.strokes.map((s) => s.id)).toEqual(['s1', 's_t1', 'free'])
    expect(r.layer.ink.strokes.every((s) => s.page < newPages.length)).toBe(true)
    expect(r.entries).toHaveLength(5)
  })
})

describe('a page that changed width', () => {
  it('keeps margin notes at their margin', () => {
    const text = prose(1, 30)
    const oldPages = typeset(text, 20)
    const newPages = typeset(text, 20, { pageWidth: PAGE_W + 100 })
    const beside = find(oldPages, 'thing9')
    const y = beside.words[0].rect[1]
    const left = note('ml', beside.page, [-100, y, 60, 12], [], [])
    const right = note('mr', beside.page, [PAGE_W + 30, y, 60, 12], [], [])
    const r = rebuildLayer(planRebuild(oldPages, newPages), layerOf([], [left, right]))
    expect(r.layer.annotations.marginNotes[0].box[0]).toBe(-100)
    expect(r.layer.annotations.marginNotes[1].box[0]).toBe(PAGE_W + 130)
  })
})

describe('links in side notes', () => {
  const text = `${prose(1, 30)} \n Figure 3. One network, three modes. \n ${prose(31, 60)}`
  const oldPages = typeset(text, 20)
  const newPages = typeset(text, 14)
  const plan = planRebuild(oldPages, newPages)
  const was = find(oldPages, 'Figure 3. One').page + 1
  const now = find(newPages, 'Figure 3. One').page + 1

  it('point at the page their words are on now', () => {
    expect(now).not.toBe(was)
    const body = `See [the figure](<text:${was}:Figure 3. One network, three modes>) and [again](text:${was}:Figure%203.) and [p. 1](page:1), [my note](note:m_1), [web](https://example.org/page:3).`
    const r = remapNoteLinks(plan, body)
    expect(r.body).toBe(`See [the figure](<text:${now}:Figure 3. One network, three modes>) and [again](text:${now}:Figure%203.) and [p. 1](page:1), [my note](note:m_1), [web](https://example.org/page:3).`)
    expect(r.changed).toBe(2)
    expect(r.lost).toEqual([])
  })

  it('a page link follows most of the page', () => {
    const last = oldPages.length
    const r = remapNoteLinks(plan, `[end](page:${last})`)
    expect(r.body).toBe(`[end](page:${plan.pageMap[last - 1] + 1})`)
  })

  it('a quote on the wrong page is looked for everywhere; one that is nowhere is left and reported', () => {
    const r = remapNoteLinks(plan, `[a](<text:1:Figure 3. One network>) [b](<text:2:words that are nowhere>)`)
    expect(r.body).toBe(`[a](<text:${now}:Figure 3. One network>) [b](<text:2:words that are nowhere>)`)
    expect(r.lost).toEqual(['words that are nowhere'])
  })
})

describe('the summary', () => {
  it('says what was carried over and what needs a look', () => {
    const text = prose(1, 30)
    const oldPages = typeset(text, 20)
    const plan = planRebuild(oldPages, typeset(text, 16))
    const r = rebuildLayer(plan, layerOf([textMark(oldPages, 't1', 'thing7'), textMark(oldPages, 't2', 'thing8')], [note('m1', 0, [-80, 60, 40, 10], [], ['t1'])]))
    expect(summaryLine(r.entries)).toBe('2 marks and 1 note carried over to the new PDF, each on the same words as before.')
    expect(summaryLine([])).toBe('There was nothing written on it to move.')
  })
})

describe('room that grew or shrank between lines', () => {
  // In the old PDF the equation took 60 units between two lines; in the new one it takes 30.
  const before = prose(1, 6)
  const after = prose(7, 20)
  const oldPages = typeset(`${before} \n <gap:60> \n ${after}`, 40)
  const newPages = typeset(`${before} \n <gap:30> \n ${after}`, 40)
  const plan = planRebuild(oldPages, newPages)
  const above = find(oldPages, 'model.', 5)
  const below = find(oldPages, 'Sentence number 7')
  const top = above.words[0].rect[1] + 10
  const bottom = below.words[0].rect[1]

  it('a box round what lies between them is as tall as the room there is now', () => {
    const box: Target = { id: 'tr', kind: 'region', style: 'region', page: 0, rects: [[60, top + 4, 300, bottom - top - 8]], createdAt: 'x' }
    const r = rebuildLayer(plan, layerOf([box]))
    const [a2, b2] = [find(newPages, 'model.', 5), find(newPages, 'Sentence number 7')]
    const rect = r.layer.annotations.targets[0].rects![0]
    expect(rect[1]).toBeCloseTo(a2.words[0].rect[1] + 10 + 4)
    expect(rect[1] + rect[3]).toBeCloseTo(b2.words[0].rect[1] - 4)
    expect(rect[3]).toBeCloseTo(bottom - top - 8 - 30)
    expect(entryOf(r, 'tr').status).toBe('placed')
  })

  it('a note beside it keeps its share of the way from the line above to the line below', () => {
    const middle = (above.words[0].rect[1] + 5 + below.words[0].rect[1] + 5) / 2
    const n = note('m1', 0, [-90, middle - 5, 60, 10], [], [])
    const r = rebuildLayer(plan, layerOf([], [n]))
    const [a2, b2] = [find(newPages, 'model.', 5), find(newPages, 'Sentence number 7')]
    const moved = r.layer.annotations.marginNotes[0]
    expect(moved.box[1] + 5).toBeCloseTo((a2.words[0].rect[1] + 5 + b2.words[0].rect[1] + 5) / 2)
    expect(entryOf(r, 'm1').status).toBe('placed')
  })
})

describe('a report whose words were changed', () => {
  const oldText = `${prose(1, 8)} The token's flow time, encoded as sines and cosines. ${prose(9, 20)}`
  const newText = `${prose(1, 8)} Flow time as a wave: sin and cos of it. ${prose(9, 20)}`
  const oldPages = typeset(oldText, 30)
  const newPages = typeset(newText, 22)
  const plan = planRebuild(oldPages, newPages)

  it('a mark on a reworded sentence goes on the words that are there now, and is listed as rough', () => {
    const mark = textMark(oldPages, 't1', "The token's flow time, encoded as sines and cosines.")
    const r = rebuildLayer(plan, layerOf([mark]))
    const t = r.layer.annotations.targets[0]
    expect(t.quote!.exact).toBe('Flow time as a wave: sin and cos of it.')
    expect(entryOf(r, 't1')).toMatchObject({ status: 'rough', reason: 'The report says this in other words now; it was placed on the words that are there instead.' })
  })

  it('a mark made before the PDF was last replaced, whose words are gone, stays on the words where it was drawn', () => {
    // The PDF in the library already says it the new way; the mark still quotes the old words.
    const current = typeset(newText, 30)
    const at = find(current, 'Flow time as a wave: sin and cos of it.')
    const stale: Target = {
      id: 't1', kind: 'text', page: at.page, style: 'underline', rects: rectsForWords(at.words), createdAt: 'x',
      quote: { exact: "The token's flow time, encoded as sines and cosines.", prefix: '', suffix: '' }
    }
    const r = rebuildLayer(planRebuild(current, newPages), layerOf([stale]))
    const now = find(newPages, 'Flow time as a wave: sin and cos of it.')
    const t = r.layer.annotations.targets[0]
    expect(t.page).toBe(now.page)
    expect(t.rects).toEqual(rectsForWords(now.words))
    expect(t.quote!.exact).toBe('Flow time as a wave: sin and cos of it.')
    expect(entryOf(r, 't1')).toMatchObject({ status: 'rough', reason: 'The words it quotes are not in the PDF any more; it was kept on the words where it was drawn.' })
  })

  it('two marks joined into one, whose quote is not one run of words, are still found under their boxes', () => {
    const a = find(oldPages, 'item3 and of')
    const b = find(oldPages, 'thing4 in the')
    const joined: Target = {
      id: 't1', kind: 'text', page: a.page, style: 'underline', rects: [...rectsForWords(a.words), ...rectsForWords(b.words)], createdAt: 'x',
      quote: { exact: 'item3 and of thing4 in the', prefix: '', suffix: '' }
    }
    const r = rebuildLayer(plan, layerOf([joined]))
    const t = r.layer.annotations.targets[0]
    expect(t.quote!.exact).toBe('item3 and of thing4 in the')
    expect(t.rects).toEqual([...rectsForWords(find(newPages, 'item3 and of').words), ...rectsForWords(find(newPages, 'thing4 in the').words)])
    expect(entryOf(r, 't1').status).toBe('placed')
  })
})

describe('writing on the page, linked to words that moved along their line', () => {
  const text = prose(1, 20)
  const oldPages = typeset(text, 30)
  const newPages = typeset(`Seven more words were put in here. ${text}`, 30)
  const plan = planRebuild(oldPages, newPages)

  it('follows them up and down, stays where it was sideways, and is listed', () => {
    const mark = textMark(oldPages, 't1', 'thing9')
    const now = find(newPages, 'thing9')
    expect(Math.abs(now.words[0].rect[0] - mark.rects![0][0])).toBeGreaterThan(40)
    const y = mark.rects![0][1]
    const onPage = note('m1', 0, [300, y + 12, 50, 10], ['s1'], ['t1'])
    const inMargin = note('m2', 0, [-90, y, 50, 10], [], ['t1'])
    const r = rebuildLayer(plan, layerOf([mark], [onPage, inMargin], [stroke('s1', 0, [[300, y + 12], [350, y + 22]])]))
    const dy = now.words[0].rect[1] - y
    expect(r.layer.annotations.marginNotes[0].box).toEqual([300, y + 12 + dy, 50, 10])
    expect(r.layer.ink.strokes[0].points[0].slice(0, 2)).toEqual([300, y + 12 + dy])
    expect(entryOf(r, 'm1')).toMatchObject({ status: 'rough' })
    expect(r.layer.annotations.marginNotes[1].box).toEqual([-90, y + dy, 50, 10])
    expect(entryOf(r, 'm2').status).toBe('placed')
  })
})
