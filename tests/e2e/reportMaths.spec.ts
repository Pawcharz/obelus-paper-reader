import { expect, test } from '@playwright/test'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { fixtures, launch, Launched } from './helpers'

// HTML reports are printed to PDF with each equation's LaTeX as invisible text over it (issue #6).
// Each fixture is converted by the app and the PDF's text is read back with PDF.js, as the reader does.

const reports = join(fixtures, 'reports')

async function pdfText(path: string): Promise<{ text: string; pages: number }> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await fs.readFile(path)) }).promise
  const parts: string[] = []
  for (let p = 1; p <= doc.numPages; p++) {
    const content = await (await doc.getPage(p)).getTextContent()
    for (const item of content.items) if ('str' in item) parts.push(item.str)
  }
  const pages = doc.numPages
  await doc.cleanup()
  // Each part of an equation is its own piece of text; one written right against the part before
  // it starts with a broken bar (see texPieces), and is joined without a space.
  return { text: parts.join(' ').replace(/\s+/g, ' ').replace(/ ?\u00a6/g, ''), pages }
}

/** How many of the first page's shapes are drawn as an outline (a stroked line) rather than filled. */
async function strokedPaths(path: string): Promise<number> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await fs.readFile(path)) }).promise
  const ops = await (await doc.getPage(1)).getOperatorList()
  const { constructPath, stroke, closeStroke, fillStroke, eoFillStroke, closeFillStroke, closeEOFillStroke } = pdfjs.OPS
  const outlined = new Set<number>([stroke, closeStroke, fillStroke, eoFillStroke, closeFillStroke, closeEOFillStroke])
  let n = 0
  ops.fnArray.forEach((f, i) => { if (f === constructPath && outlined.has(ops.argsArray[i][0])) n++ })
  await doc.cleanup()
  return n
}

interface Piece { str: string; x: number; y: number; w: number; h: number }
interface Box { x: number; y: number; w: number; h: number }
/**
 * The first page's pieces of text with their places, and the boxes of its pictures (an equation
 * drawn with characters is printed as one picture). In PDF units, y upwards; a piece's y is its baseline.
 */
async function pdfLayout(path: string): Promise<{ pieces: Piece[]; pictures: Box[] }> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await fs.readFile(path)) }).promise
  const page = await doc.getPage(1)
  const pieces: Piece[] = []
  for (const item of (await page.getTextContent()).items) {
    if ('str' in item && item.str.trim()) pieces.push({ str: item.str, x: item.transform[4], y: item.transform[5], w: item.width, h: item.height })
  }
  const ops = await page.getOperatorList()
  const { save, restore, transform, paintImageXObject } = pdfjs.OPS
  const mul = (a: number[], b: number[]): number[] => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]]
  let m = [1, 0, 0, 1, 0, 0]
  const stack: number[][] = []
  const pictures: Box[] = []
  ops.fnArray.forEach((f, i) => {
    if (f === save) stack.push(m)
    else if (f === restore) m = stack.pop() ?? m
    else if (f === transform) m = mul(m, ops.argsArray[i] as number[])
    else if (f === paintImageXObject) pictures.push({ x: m[4], y: Math.min(m[5], m[5] + m[3]), w: Math.abs(m[0]), h: Math.abs(m[3]) })
  })
  await doc.cleanup()
  return { pieces, pictures }
}

let run: Launched
const layouts = new Map<string, { pieces: Piece[]; pictures: Box[] }>()

/**
 * Checks that an equation is in the PDF as these pieces of text, one per part: in order from left
 * to right without overlapping, on one line, and each inside the picture the equation is printed as.
 * Returns the pieces, and the text before and after them.
 */
function expectParts(name: string, parts: string[]): { own: Piece[]; before?: Piece; after?: Piece } {
  const { pieces, pictures } = layouts.get(name)!
  const from = pieces.findIndex((p) => p.str === parts[0])
  expect(from, `${parts[0]} among: ${pieces.map((p) => p.str).join(' | ')}`).toBeGreaterThanOrEqual(0)
  const own = pieces.slice(from, from + parts.length)
  expect(own.map((p) => p.str)).toEqual(parts)
  // The text is as tall as the equation, its baseline a fifth of the way up (see reportMathScript.ts).
  const low = (p: Piece): number => p.y - p.h * 0.2
  const high = (p: Piece): number => p.y + p.h * 0.8
  const picture = pictures.find((b) => own[0].x + own[0].w / 2 > b.x && own[0].x + own[0].w / 2 < b.x + b.w && own[0].y > b.y && own[0].y < b.y + b.h)
  expect(picture, `a picture under ${parts[0]}`).toBeTruthy()
  own.forEach((p, i) => {
    expect(p.w, p.str).toBeGreaterThan(1)
    if (i > 0) expect(p.x, `${p.str} after ${own[i - 1].str}`).toBeGreaterThanOrEqual(own[i - 1].x + own[i - 1].w - 1)
    // One line: the parts share their middle, whatever their own height.
    expect(Math.abs((low(p) + high(p)) / 2 - (low(own[0]) + high(own[0])) / 2), p.str).toBeLessThan(1.5)
    expect(p.x, p.str).toBeGreaterThanOrEqual(picture!.x - 2)
    expect(p.x + p.w, p.str).toBeLessThanOrEqual(picture!.x + picture!.w + 2)
    expect(low(p), p.str).toBeGreaterThanOrEqual(picture!.y - 3)
    expect(high(p), p.str).toBeLessThanOrEqual(picture!.y + picture!.h + 3)
  })
  return { own, before: pieces[from - 1], after: pieces[from + parts.length] }
}
/** Maths inside a sentence stands between the words before and after it, on their line. */
function expectInSentence(found: { own: Piece[]; before?: Piece; after?: Piece }, before: string, after: string): void {
  const first = found.own[0]
  const last = found.own[found.own.length - 1]
  expect(found.before?.str).toBe(before)
  expect(found.after?.str).toBe(after)
  expect(Math.abs(found.before!.y - first.y)).toBeLessThan(6)
  expect(Math.abs(found.after!.y - first.y)).toBeLessThan(6)
  expect(first.x).toBeGreaterThan(found.before!.x + found.before!.w - 1)
  expect(first.x).toBeLessThan(found.before!.x + found.before!.w + 12)
  expect(found.after!.x).toBeGreaterThan(last.x + last.w - 1)
  expect(found.after!.x).toBeLessThan(last.x + last.w + 12)
}
const texts = new Map<string, string>()
const pdfs = new Map<string, string>()

test.beforeAll(async () => {
  run = await launch()
  for (const name of ['mathjax-svg', 'mathjax-chtml', 'katex', 'mathjax-saved', 'mathml', 'no-maths', 'no-source']) {
    const file = join(reports, `${name}.html`)
    const r = await run.page.evaluate((p) => window.api.convertHtml(p), file)
    if (!r.ok) throw new Error(`${name}: ${r.reason}`)
    texts.set(name, (await pdfText(r.pdfPath)).text)
    pdfs.set(name, r.pdfPath)
    layouts.set(name, await pdfLayout(r.pdfPath))
  }
})
test.afterAll(async () => {
  await run?.close()
})

const count = (text: string, part: string): number => text.split(part).length - 1

test('MathJax SVG: inline and display maths read as their LaTeX, once each', () => {
  const t = texts.get('mathjax-svg')!
  expect(t).toContain('The state $x_t$ moves by a step of $\\Delta = 1/8$ each time.')
  expect(t).toContain('$$x_{t+\\Delta} = x_t + \\Delta\\,\\frac{\\hat{x} - x_t}{1 - t} \\tag{6}$$')
  expect(t).toContain('$\\mathcal{L}_{FK}$')
  expect(t).toContain('$w = \\min(1000,\\ 1/\\sigma)$')
  expect(t).toContain('Plain text after the maths.')
  expect(count(t, '$x_t$')).toBe(1)
})

test('MathJax SVG: the symbols are filled shapes with no outline, so they are not drawn bold', async () => {
  // MathJax outlines each glyph with a line far thinner than a pixel; a PDF draws such a line a
  // full pixel wide, which thickened every symbol.
  expect(await strokedPaths(pdfs.get('mathjax-svg')!)).toBe(0)
})

test('MathJax CHTML: LaTeX only, the loose symbols printed as a picture', () => {
  const t = texts.get('mathjax-chtml')!
  expect(t).toContain('$\\varepsilon \\sim \\mathcal{N}(0, I)$')
  expect(t).toContain('$$e_i = \\sum_{j \\le k} f_i^{(j)}$$')
  expect(t).toContain('$$L(\\theta) = \\frac{1}{N} \\sum_{n=1}^{N} w_n \\left( \\frac{y_n - f_\\theta(x_n)}{\\sigma_n} \\right)^2 \\tag{2}$$')
  expect(count(t, '\\tag{2}')).toBe(1)
  expect(t).not.toMatch(/[ε∑∼θσ]/)
  expect(t).toContain('Plain text after the maths.')
})

// Each part of an equation has its own LaTeX over the place it is drawn (a part written right against
// the one before it starts with a broken bar), so marking part of an equation gives that part.
test('MathJax CHTML: each part of an equation has its LaTeX where it is drawn', () => {
  const inline = expectParts('mathjax-chtml', ['$\\varepsilon', '\\sim', '\\mathcal{N}', '¦(', '¦0', '¦,', 'I', '¦)$'])
  expectInSentence(inline, 'Noise is drawn as', 'at every step.')
  expectParts('mathjax-chtml', ['$$e_i', '=', '\\sum_{j \\le k}', 'f_i^{(j)}$$'])
  // Numbered: the parts are inside the table MathJax builds for the number, which stays with the last part.
  expectParts('mathjax-chtml', ['$$L', '¦(', '¦\\theta', '¦)', '=', '\\frac{1}{N}', '\\sum_{n=1}^{N}', 'w_n',
    '\\left( \\frac{y_n - f_\\theta(x_n)}{\\sigma_n} \\right)^2 \\tag{2}$$'])
})

test('KaTeX: each part of an equation has its LaTeX where it is drawn', () => {
  const lambda = expectParts('katex', ['$\\lambda', '=', '0.3$'])
  expectInSentence(lambda, 'is weighted by', 'here.')
  expectParts('katex', ['$$\\hat{x}', '=', '\\frac{\\sum_i \\omega_i e_i}{\\sum_i \\omega_i}$$'])
  expectParts('katex', ['$$L', '¦(', '¦\\theta', '¦)', '=', '\\sum_{i=1}^{n}', 'w_i',
    '\\left( \\frac{y_i - f_\\theta(x_i)}{\\sigma_i} \\right)^2 \\tag{3}$$'])
  // KaTeX draws "1000" and "1/" as one run of characters each: a number is one part, "1" and "/" two.
  const weight = expectParts('katex', ['$w', '=', '\\min', '¦(', '¦1000', '¦,\\', '1', '¦/', '¦\\sigma', '¦)$'])
  expectInSentence(weight, 'The weight is', 'at most.')
  // One part only: one text over the whole of it, as before.
  const { pieces } = layouts.get('katex')!
  expect(pieces.filter((p) => p.str === '$\\mathcal{L}_{FK}$')).toHaveLength(1)
})

test('MathML: each part of an equation has its LaTeX where it is drawn', () => {
  // No TeX in the page: each child of <math> is converted by itself.
  const mean = expectParts('mathml', ['$p_k', '¦=', '¦\\frac{1}{n}$'])
  // Maths inside a sentence stays in its line (it used to be moved to a line of its own).
  expectInSentence(mean, 'The mean is', 'over all runs.')
  // TeX given in an annotation: cut into as many parts as <math> has children.
  expectParts('mathml', ['$$e^{i\\pi}', '+', '1', '=', '0$$'])
  // A space draws nothing and stays with the part before it.
  expectParts('mathml', ['$$S', '¦=', '¦\\sum_{i=1}^n', '¦w_i\\;', '¦{(\\frac{y_i-\\mu}{\\sigma})}^2$$'])
})

test('KaTeX: the TeX it was given, and none of its symbols', () => {
  const t = texts.get('katex')!
  expect(t).toContain('The loss $\\mathcal{L}_{FK}$ is weighted by $\\lambda = 0.3$ here.')
  expect(t).toContain('$$\\hat{x} = \\frac{\\sum_i \\omega_i e_i}{\\sum_i \\omega_i}$$')
  expect(t).toContain('$$L(\\theta) = \\sum_{i=1}^{n} w_i \\left( \\frac{y_i - f_\\theta(x_i)}{\\sigma_i} \\right)^2 \\tag{3}$$')
  expect(t).toContain('The weight is $w = \\min(1000,\\ 1/\\sigma)$ at most.')
  expect(count(t, '\\tag{3}')).toBe(1)
  expect(count(t, '\\lambda')).toBe(1)
  expect(t).not.toMatch(/[λω∑θσ]/)
})

test('MathJax output saved without MathJax: LaTeX from the MathML kept beside it', () => {
  const t = texts.get('mathjax-saved')!
  expect(t).toContain('Each step adds $\\Delta x_t$ to the state.')
  expect(t).toContain('$$E=mc^2$$')
})

test('MathML: its TeX annotation, else converted', () => {
  const t = texts.get('mathml')!
  expect(t).toContain('The mean is $p_k=\\frac{1}{n}$ over all runs.')
  expect(t).toContain('$$e^{i\\pi} + 1 = 0$$')
  expect(t).toContain('$$S=\\sum_{i=1}^nw_i\\;{(\\frac{y_i-\\mu}{\\sigma})}^2$$')
  expect(count(t, '\\sum')).toBe(1)
  expect(t).not.toMatch(/[π∑μσ−]/)
})

test('a report with no maths prints its text unchanged', () => {
  const t = texts.get('no-maths')!
  expect(t).toContain('Training ran for 40 epochs; validation loss fell from 0.91 to 0.42.')
  expect(t).toContain('Price: $5 per run, or $20 for the full sweep.')
})

test('maths with no source gets no text; a picture whose alt is TeX gets that TeX', () => {
  const t = texts.get('no-source')!
  expect(t).toContain('$E=mc^{2}$')
  expect(count(t, '$')).toBe(2)
  expect(t).toContain('Plain text after the maths.')
})
