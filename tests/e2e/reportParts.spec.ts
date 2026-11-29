import { expect, Page, test } from '@playwright/test'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { fixtures, launch, Launched } from './helpers'
import type { Layer } from '../../src/shared/types'

// Marking part of an equation in a report whose maths KaTeX, MathJax's HTML output or the browser's MathML drew (issue #6): the PDF carries each
// part's LaTeX over the place it is drawn, so an underline or a loop gives exactly the part it is on.
// The pen is driven through the app, at places read from the PDF itself.

interface Part { str: string; x0: number; x1: number; top: number; bottom: number }

/** The text of the PDF's first page, each piece with its box in page units (from the top left). */
async function pieces(path: string): Promise<Part[]> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await fs.readFile(path)) }).promise
  const page = await doc.getPage(1)
  const height = page.view[3]
  const out: Part[] = []
  for (const item of (await page.getTextContent()).items) {
    if (!('str' in item) || !item.str.trim()) continue
    const [x, y, h] = [item.transform[4], item.transform[5], item.height]
    out.push({ str: item.str, x0: x, x1: x + item.width, top: height - y - h * 0.8, bottom: height - y + h * 0.2 })
  }
  await doc.cleanup()
  return out
}

/** One pen stroke through points in page units. */
async function penStroke(page: Page, points: [number, number][]) {
  await page.evaluate(async ({ points }) => {
    const canvas = document.querySelector('[data-testid="live-0"]') as HTMLCanvasElement
    const wrap = canvas.closest('.page-wrap') as HTMLElement
    const zoom = Number(wrap.dataset.zoom), margin = Number(wrap.dataset.margin)
    const rect = wrap.getBoundingClientRect()
    const at = ([x, y]: number[]) => ({ clientX: rect.left + (x + margin) * zoom, clientY: rect.top + y * zoom })
    const base = { bubbles: true, pointerId: 77, pointerType: 'pen', isPrimary: true, pressure: 0.5 }
    canvas.dispatchEvent(new PointerEvent('pointerdown', { ...base, ...at(points[0]), button: 0, buttons: 1 }))
    for (const p of points.slice(1)) {
      canvas.dispatchEvent(new PointerEvent('pointermove', { ...base, ...at(p), button: -1, buttons: 1 }))
      await new Promise((r) => setTimeout(r, 2))
    }
    canvas.dispatchEvent(new PointerEvent('pointerup', { ...base, ...at(points[points.length - 1]), button: 0, buttons: 0 }))
  }, { points })
}
const underline = (x0: number, x1: number, y: number): [number, number][] => {
  const out: [number, number][] = []
  for (let x = x0; x <= x1; x += 3) out.push([x, y + Math.sin(x / 6) * 0.5])
  return out
}
const loop = (x0: number, x1: number, y0: number, y1: number): [number, number][] => {
  const out: [number, number][] = []
  for (let i = 0; i <= 40; i++) {
    const t = (2 * Math.PI * i) / 40
    out.push([(x0 + x1) / 2 + ((x1 - x0) / 2) * Math.cos(t), (y0 + y1) / 2 + ((y1 - y0) / 2) * Math.sin(t)])
  }
  return out
}

let run: Launched
let paperId = ''
let parts: Part[] = []
const targets = async () => {
  await run.page.waitForTimeout(600)
  const layer: Layer = await run.page.evaluate((id) => window.api.loadLayer(id), paperId)
  return layer.annotations.targets
}
const part = (str: string): Part => {
  const p = parts.find((x) => x.str === str)
  if (!p) throw new Error(`no piece ${str} among ${parts.map((x) => x.str).join(' | ')}`)
  return p
}

/** Converts a report fixture, adds it as a paper and opens it. */
async function open(report: string) {
  run = await launch()
  const c = await run.page.evaluate((p) => window.api.convertHtml(p), join(fixtures, 'reports', report))
  if (!c.ok) throw new Error(c.reason)
  parts = await pieces(c.pdfPath)
  const entry = await run.page.evaluate(async ({ path }) => {
    const r = await window.api.addPaperFromFile(path, { firstPageText: '', titleGuess: '' }, 'A Report With Maths')
    if (!r.ok) throw new Error(r.reason)
    return r.entry
  }, { path: c.pdfPath })
  paperId = entry.meta.id
  await run.page.getByTestId('nav-map').click()
  await run.page.getByTestId('nav-library').click()
  await run.page.getByTestId('paper-row').first().click()
  await run.page.waitForSelector('[data-testid="pdf-0"][data-rendered]')
  await run.page.waitForTimeout(300)
}
test.afterEach(async () => {
  await run?.close().catch(() => undefined)
  if (run) await fs.rm(run.dir, { recursive: true, force: true }).catch(() => undefined)
})

test('KaTeX: an underline below one part of a numbered equation quotes that part', async () => {
  await open('katex.html')
  // The bracket with the fraction in it, the last part of equation (3).
  const bracket = parts.find((p) => p.str.startsWith('\\left('))!
  await penStroke(run.page, underline(bracket.x0 + 4, bracket.x1 - 4, bracket.bottom + 1.5))
  await expect.poll(async () => (await targets()).length, { timeout: 10000 }).toBe(1)
  const t = (await targets())[0]
  expect(t.kind).toBe('text')
  expect(t.display).toBe('$\\left( \\frac{y_i - f_\\theta(x_i)}{\\sigma_i} \\right)^2$')
})

test('KaTeX: an underline below two parts of maths in a sentence quotes those two', async () => {
  await open('katex.html')
  // "\min" and the bracket after it, in $w = \min(1000,\ 1/\sigma)$; "1000" is the part after those.
  const min = part('\\min')
  const thousand = part('¦1000')
  await penStroke(run.page, underline(min.x0 + 1, thousand.x1 - 1, min.bottom + 1.5))
  await expect.poll(async () => (await targets()).length, { timeout: 10000 }).toBe(1)
  expect((await targets())[0].display).toBe('$\\min(1000$')
})

test('KaTeX: a loop round two parts of a numbered equation is those parts, in that equation', async () => {
  await open('katex.html')
  const sum = part('\\sum_{i=1}^{n}')
  const w = part('w_i')
  await penStroke(run.page, loop(sum.x0 - 3, w.x1 + 3, sum.top - 4, sum.bottom + 4))
  await expect.poll(async () => (await targets())[0]?.latex ?? '', { timeout: 10000 }).not.toBe('')
  const t = await targets()
  expect(t).toHaveLength(1)
  expect(t[0].style).toBe('equation')
  expect(t[0].latex).toBe('\\sum_{i=1}^{n} w_i')
  expect(t[0].equation).toBe('3')
})

test('MathJax HTML output: a loop round the fraction of a numbered equation is that fraction, in that equation', async () => {
  await open('mathjax-chtml.html')
  const frac = part('\\frac{1}{N}')
  await penStroke(run.page, loop(frac.x0 - 3, frac.x1 + 3, frac.top - 4, frac.bottom + 4))
  await expect.poll(async () => (await targets())[0]?.latex ?? '', { timeout: 10000 }).not.toBe('')
  const t = await targets()
  expect(t).toHaveLength(1)
  expect(t[0].style).toBe('equation')
  expect(t[0].latex).toBe('\\frac{1}{N}')
  expect(t[0].equation).toBe('2')
})

test('MathML: an underline below the bracket of an equation with no TeX quotes the bracket', async () => {
  await open('mathml.html')
  const bracket = parts.find((p) => p.str.includes('{(\\frac'))!
  await penStroke(run.page, underline(bracket.x0 + 3, bracket.x1 - 3, bracket.bottom + 1.5))
  await expect.poll(async () => (await targets()).length, { timeout: 10000 }).toBe(1)
  expect((await targets())[0].display).toBe('${(\\frac{y_i-\\mu}{\\sigma})}^2$')
})