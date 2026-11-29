import { expect, Page, test } from '@playwright/test'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { fixtures, launch, Launched, repoRoot } from './helpers'
import type { Layer, PaperEntry, Rect, Stroke } from '../../src/shared/types'

// "Rebuild from the HTML report" (issue #6): a report already in the library gets its PDF made again
// from the kept HTML, and everything written on the old PDF is moved to the same words in the new one.

interface W { text: string; rect: Rect }
interface P { width: number; height: number; words: W[] }

/** The words of a PDF with their boxes, read with PDF.js as the reader reads them (letters taken as equally wide). */
async function pdfPages(path: string): Promise<P[]> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await fs.readFile(path)), verbosity: 0 }).promise
  const pages: P[] = []
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p)
    const vp = page.getViewport({ scale: 1 })
    const words: W[] = []
    for (const it of (await page.getTextContent()).items) {
      if (!('str' in it) || !it.str.trim() || it.width <= 0) continue
      const t = it.transform as number[]
      const [x, base] = vp.convertToViewportPoint(t[4], t[5])
      const h = Math.hypot(t[2], t[3])
      const cw = it.width / it.str.length
      for (const m of it.str.matchAll(/\S+/g)) words.push({ text: m[0], rect: [x + m.index * cw, base - h * 0.8, m[0].length * cw, h] })
    }
    pages.push({ width: vp.width, height: vp.height, words })
  }
  await doc.cleanup()
  return pages
}

const letters = (s: string): string => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')

/** Where a word is: the page and the word. */
function locate(pages: P[], text: string): { page: number; word: W } {
  for (let p = 0; p < pages.length; p++) {
    const word = pages[p].words.find((w) => w.text === text || w.text === `${text},` || w.text === `${text}.`)
    if (word) return { page: p, word }
  }
  throw new Error(`"${text}" is not in the PDF`)
}

/** The words of a page whose middle lies inside any of the boxes. */
function under(page: P, rects: Rect[], pad = 1): W[] {
  return page.words.filter((w) => {
    const x = w.rect[0] + w.rect[2] / 2
    const y = w.rect[1] + w.rect[3] / 2
    return rects.some((r) => x >= r[0] - pad && x <= r[0] + r[2] + pad && y >= r[1] - pad && y <= r[1] + r[3] + pad)
  })
}

/** A few words of prose on one line, with the given word among them, to underline. */
function lineAround(pages: P[], text: string, before = 2, count = 5): { page: number; words: W[]; y: number } {
  const at = locate(pages, text)
  const mid = (w: W): number => w.rect[1] + w.rect[3] / 2
  const line = pages[at.page].words.filter((w) => Math.abs(mid(w) - mid(at.word)) < 6).sort((a, b) => a.rect[0] - b.rect[0])
  const from = Math.max(0, Math.min(line.indexOf(at.word) - before, line.length - count))
  const words = line.slice(from, from + count)
  const prose = words.find((w) => /^[A-Za-z]+[.,]?$/.test(w.text)) ?? at.word
  return { page: at.page, words, y: prose.rect[1] + prose.rect[3] + 1 }
}

/**
 * The boxes lie on the quoted words. The word boxes read here are a little off at their edges
 * (letters are taken as equally wide), so a short neighbour may count as covered too.
 */
function expectCovers(page: P, rects: Rect[], quote: string): void {
  const covered = letters(under(page, rects, 0).map((w) => w.text).join(''))
  expect(covered).toContain(letters(quote).slice(2, -2))
  expect(Math.abs(covered.length - letters(quote).length)).toBeLessThanOrEqual(3)
}

/** The word of a page nearest to a point: the line of text beside it. */
function nearest(page: P, x: number, y: number): W {
  let best = page.words[0]
  let bestD = Infinity
  for (const w of page.words) {
    const d = Math.abs(w.rect[1] + w.rect[3] / 2 - y) * 4 + Math.max(w.rect[0] - x, 0, x - w.rect[0] - w.rect[2])
    if (d < bestD) { bestD = d; best = w }
  }
  return best
}

/** Dispatches a simulated pen stroke. Points are in PDF page units. */
async function penStroke(page: Page, pageIndex: number, points: [number, number][], stepMs = 2): Promise<void> {
  await page.evaluate(
    async ({ pageIndex, points, stepMs }) => {
      const canvas = document.querySelector(`[data-testid="live-${pageIndex}"]`) as HTMLCanvasElement
      const wrap = canvas.closest('.page-wrap') as HTMLElement
      const zoom = Number(wrap.dataset.zoom)
      const margin = Number(wrap.dataset.margin)
      const rect = wrap.getBoundingClientRect()
      const client = ([x, y]: [number, number]) => ({ clientX: rect.left + (x + margin) * zoom, clientY: rect.top + y * zoom })
      const base = { bubbles: true, pointerId: 77, pointerType: 'pen', isPrimary: true, pressure: 0.5 }
      canvas.dispatchEvent(new PointerEvent('pointerdown', { ...base, ...client(points[0]), button: 0, buttons: 1 }))
      for (const p of points.slice(1)) {
        canvas.dispatchEvent(new PointerEvent('pointermove', { ...base, ...client(p), button: -1, buttons: 1 }))
        if (stepMs) await new Promise((r) => setTimeout(r, stepMs))
      }
      canvas.dispatchEvent(new PointerEvent('pointerup', { ...base, ...client(points[points.length - 1]), button: 0, buttons: 0 }))
    },
    { pageIndex, points, stepMs }
  )
}

function hline(x0: number, x1: number, y: number): [number, number][] {
  const out: [number, number][] = []
  for (let x = x0; x <= x1; x += 5) out.push([x, y + Math.sin(x / 6) * 0.8])
  return out
}

/** A squiggle that looks like a written word: wide and slow enough not to be taken for a tap of the pen. */
function writing(x: number, y: number, w = 70): [number, number][] {
  const out: [number, number][] = []
  for (let i = 0; i <= w; i += 2) out.push([x + i, y + 5 + Math.sin(i / 2) * 5])
  return out
}

/** A loop drawn round a box. */
function loop(r: Rect, pad = 6): [number, number][] {
  const cx = r[0] + r[2] / 2
  const cy = r[1] + r[3] / 2
  const out: [number, number][] = []
  for (let a = 0; a <= 360; a += 6) {
    const t = (a * Math.PI) / 180
    out.push([cx + (r[2] / 2 + pad) * 1.25 * Math.cos(t), cy + (r[3] / 2 + pad) * 1.45 * Math.sin(t)])
  }
  return out
}

async function goToPage(page: Page, index: number): Promise<void> {
  await page.getByTestId('page-input').fill(String(index + 1))
  await page.getByTestId('page-input').press('Enter')
  await page.waitForSelector(`[data-testid="pdf-${index}"][data-rendered]`)
  await page.waitForTimeout(400)
}

async function layerOf(page: Page, id: string): Promise<Layer> {
  await page.waitForTimeout(600)
  return page.evaluate((id) => window.api.loadLayer(id), id)
}

async function readLayer(folder: string, person = 'test-author'): Promise<Layer> {
  const dir = join(folder, 'people', person)
  return {
    annotations: JSON.parse(await fs.readFile(join(dir, 'annotations.json'), 'utf8')),
    ink: JSON.parse(await fs.readFile(join(dir, 'ink.json'), 'utf8'))
  }
}

/** The report with MathJax given by its full path, as a report from elsewhere loads it from the web. */
async function reportHtml(dir: string, extraCss = ''): Promise<string> {
  const html = (await fs.readFile(join(fixtures, 'reports', 'long-report.html'), 'utf8'))
    .replace('../../../node_modules/mathjax/es5/tex-svg.js', pathToFileURL(join(repoRoot, 'node_modules', 'mathjax', 'es5', 'tex-svg.js')).href)
    .replace('</style>', `${extraCss}</style>`)
  expect(html).toContain('file:///')
  const path = join(dir, `report-${extraCss ? 'spaced' : 'plain'}.html`)
  await fs.writeFile(path, html)
  return path
}

/**
 * A PDF of the report as the app made them before 27 Nov: printed as it is, with no LaTeX text for
 * the maths, here also on shorter pages, so its pages break in other places than a new conversion's.
 */
async function oldStylePdf(run: Launched, htmlPath: string, out: string): Promise<void> {
  const base64 = await run.app.evaluate(async ({ BrowserWindow }, url) => {
    const win = new BrowserWindow({ show: false, width: 1000, height: 1200, webPreferences: { sandbox: true } })
    try {
      await win.loadURL(url)
      await win.webContents.executeJavaScript(
        'new Promise((done) => { const wait = () => (window.MathJax && MathJax.startup && MathJax.startup.promise ? MathJax.startup.promise.then(() => done(true)) : setTimeout(wait, 50)); wait() })'
      )
      const pdf = await win.webContents.printToPDF({
        printBackground: true, pageSize: { width: 11.22, height: 12 }, margins: { top: 0.4, bottom: 0.4, left: 0.4, right: 0.4 }
      })
      return pdf.toString('base64')
    } finally {
      win.destroy()
    }
  }, pathToFileURL(htmlPath).href)
  await fs.writeFile(out, Buffer.from(base64, 'base64'))
}

async function addReport(run: Launched, pdfPath: string, htmlPath: string): Promise<PaperEntry> {
  const entry = await run.page.evaluate(async ({ pdfPath, htmlPath }) => {
    const r = await window.api.addPaperFromFile(pdfPath, { firstPageText: '', titleGuess: '' }, 'A long report to rebuild', undefined, htmlPath)
    if (!r.ok) throw new Error(r.reason)
    return r.entry
  }, { pdfPath, htmlPath })
  await run.page.getByTestId('nav-map').click()
  await run.page.getByTestId('nav-library').click()
  return entry
}

async function openPaper(run: Launched): Promise<void> {
  await run.page.getByTestId('paper-row').first().click()
  await run.page.waitForSelector('[data-testid="pdf-0"][data-rendered]')
  await run.page.waitForTimeout(300)
}

async function rebuildFromMenu(run: Launched): Promise<void> {
  await run.page.getByTestId('nav-library').click()
  await run.page.getByTestId('row-menu').first().click()
  await run.page.getByTestId('rebuild-report').click()
  await expect(run.page.getByTestId('confirm-dialog')).toContainText('Rebuild')
  await run.page.getByTestId('confirm-ok').click()
}

function boxOf(strokes: Stroke[]): Rect {
  const xs = strokes.flatMap((s) => s.points.map((p) => p[0]))
  const ys = strokes.flatMap((s) => s.points.map((p) => p[1]))
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)]
}

let run: Launched
test.beforeEach(async () => {
  run = await launch()
})
test.afterEach(async () => {
  await run.close().catch(() => undefined)
  await fs.rm(run.dir, { recursive: true, force: true }).catch(() => undefined)
})

test('an old report is rebuilt: marks, notes and ink land on the same words, and the old version is kept', async () => {
  test.setTimeout(240000)
  const html = await reportHtml(run.dir)
  const oldPdf = join(run.dir, 'old-style.pdf')
  await oldStylePdf(run, html, oldPdf)
  const was = await pdfPages(oldPdf)
  // The old PDF has no LaTeX: its equations are drawings.
  expect(was.flatMap((p) => p.words).some((w) => w.text.includes('\\frac'))).toBe(false)
  const entry = await addReport(run, oldPdf, html)
  const oldBytes = await fs.readFile(join(entry.folder, 'paper.pdf'))
  await openPaper(run)

  // Where things will be after the rebuild, to choose a paragraph that is on another page then.
  const preview = await run.page.evaluate((p) => window.api.convertHtml(p), html)
  if (!preview.ok) throw new Error(preview.reason)
  const will = await pdfPages(preview.pdfPath)
  const moving = [13, 14, 15, 16, 19, 20, 21, 22, 23].find((n) => locate(was, `marker${n}b`).page !== locate(will, `marker${n}b`).page)!
  expect(moving).toBeTruthy()
  const marker = `marker${moving}b`

  // 1. An underline under five words round that paragraph's second marker, and a handwritten note beside it, which links to it.
  const under16 = locate(was, marker)
  const line16 = lineAround(was, marker)
  await goToPage(run.page, under16.page)
  await penStroke(run.page, under16.page, hline(line16.words[0].rect[0] + 1, line16.words[4].rect[0] + line16.words[4].rect[2] - 1, line16.y))
  await expect.poll(async () => (await layerOf(run.page, entry.meta.id)).annotations.targets.length).toBe(1)
  await penStroke(run.page, under16.page, writing(-150, under16.word.rect[1] - 4), 8)
  await expect.poll(async () => (await layerOf(run.page, entry.meta.id)).annotations.marginNotes.length, { timeout: 20000 }).toBe(1)
  await run.page.waitForTimeout(2500)

  // 2. A second note, in the other margin beside "marker33a": only the first note after a mark links to it, so this one is linked to nothing.
  const beside33 = locate(was, 'marker33a')
  await goToPage(run.page, beside33.page)
  await penStroke(run.page, beside33.page, writing(was[beside33.page].width + 30, beside33.word.rect[1] - 2), 8)
  await expect.poll(async () => (await layerOf(run.page, entry.meta.id)).annotations.marginNotes.length, { timeout: 20000 }).toBe(2)
  await run.page.waitForTimeout(2500)

  // 3. A box drawn with the Region tool round equation (17), which the old PDF has no text for.
  const above17 = locate(was, 'marker17c')
  const below17 = locate(was, 'marker18a')
  expect(below17.page).toBe(above17.page)
  await goToPage(run.page, above17.page)
  const eqTop = above17.word.rect[1] + above17.word.rect[3] + 6
  const eqBottom = below17.word.rect[1] - 6
  await run.page.getByTestId('tool-region').click()
  await penStroke(run.page, above17.page, [[150, eqTop], [400, (eqTop + eqBottom) / 2], [650, eqBottom]])
  await expect.poll(async () => (await layerOf(run.page, entry.meta.id)).annotations.targets.find((t) => t.kind === 'region')?.image ?? '', { timeout: 15000 }).toContain('regions/')
  await run.page.getByTestId('tool-pen').click()

  // 4. Loose ink: a line struck through the words from "marker40a" on.
  const through40 = locate(was, 'marker40a')
  await goToPage(run.page, through40.page)
  const [sx, sy] = [through40.word.rect[0] + 2, through40.word.rect[1] + through40.word.rect[3] / 2]
  const strike: [number, number][] = []
  for (let i = 0; i <= 30; i++) strike.push([sx + i * 6, sy + i * 1.2])
  await penStroke(run.page, through40.page, strike)

  // The squiggles read as nothing much; the notes get the text a reader would have corrected them to.
  await run.page.waitForTimeout(2500)
  await run.page.getByTestId('doc-close').first().click()
  await run.page.waitForTimeout(800)
  await run.page.evaluate(async (id) => {
    const layer = await window.api.loadLayer(id)
    for (const n of layer.annotations.marginNotes) {
      n.text = n.targetIds.length ? 'why this marker?' : 'check later'
      n.corrected = true
    }
    await window.api.saveLayer(id, layer)
  }, entry.meta.id)

  // A second person has notes on the same paper (a copy of mine, to compare with afterwards).
  const before = await layerOf(run.page, entry.meta.id)
  await fs.cp(join(entry.folder, 'people', 'test-author'), join(entry.folder, 'people', 'someone-else'), { recursive: true })

  expect(before.annotations.targets.map((t) => `${t.kind}/${t.style}`)).toEqual(['text/underline', 'region/region'])
  expect(before.annotations.marginNotes.map((n) => n.targetIds.length)).toEqual([1, 0])
  expect(before.annotations.marginNotes).toHaveLength(2)
  const mark = before.annotations.targets[0]
  const region = before.annotations.targets[1]
  const linked = before.annotations.marginNotes.find((n) => n.targetIds.length)!
  const unlinked = before.annotations.marginNotes.find((n) => !n.targetIds.length)!
  expect(linked.targetIds).toEqual([mark.id])
  expect(mark.quote!.exact).toContain(marker)
  expect(mark.quote!.exact.split(' ').length).toBeGreaterThanOrEqual(4)
  const taken = new Set([...before.annotations.marginNotes.flatMap((n) => n.strokeIds), ...before.annotations.targets.flatMap((t) => t.strokeIds ?? [])])
  const loose = before.ink.strokes.filter((s) => !taken.has(s.id))
  expect(loose).toHaveLength(1)
  expect(loose[0].page).toBe(through40.page)

  // ---- Rebuild, from the paper's menu in the Library. Its open tab closes.
  await rebuildFromMenu(run)
  await expect(run.page.getByTestId('rebuild-result')).toBeVisible({ timeout: 90000 })
  await expect(run.page.getByTestId('doc-tab')).toHaveCount(0)
  await expect(run.page.getByTestId('rebuild-summary')).toContainText('2 marks, 2 notes and 1 drawing carried over to the new PDF')
  await expect(run.page.getByTestId('rebuild-others')).toContainText('One other person has notes on this paper')
  await expect(run.page.getByTestId('rebuild-unplaced')).toHaveCount(0)

  const now = await pdfPages(join(entry.folder, 'paper.pdf'))
  const after = await readLayer(entry.folder)
  expect(now.length).not.toBe(was.length)
  // The new PDF carries the maths as LaTeX.
  expect(now.flatMap((p) => p.words).some((w) => w.text.includes('\\frac'))).toBe(true)

  // The underline: the same words, under boxes that lie on them in the new PDF, which is on another page.
  const mark2 = after.annotations.targets[0]
  expect(mark2.id).toBe(mark.id)
  expect(mark2.quote!.exact).toBe(mark.quote!.exact)
  expect(mark2.page).toBe(locate(now, marker).page)
  expect(mark2.page).not.toBe(mark.page)
  expectCovers(now[mark2.page!], mark2.rects!, mark.quote!.exact)
  expect(mark2.page === mark.page && mark2.rects![0][1] === mark.rects![0][1]).toBe(false)

  // Its note: the same text and link, as far from its mark as before, its strokes moved with it.
  const linked2 = after.annotations.marginNotes.find((n) => n.id === linked.id)!
  expect(linked2.text).toBe('why this marker?')
  expect(linked2.corrected).toBe(true)
  expect(linked2.targetIds).toEqual([mark.id])
  expect(linked2.strokeIds).toEqual(linked.strokeIds)
  expect(linked2.page).toBe(mark2.page)
  expect(linked2.box[1] - mark2.rects![0][1]).toBeCloseTo(linked.box[1] - mark.rects![0][1], 3)
  expect(linked2.box[0]).toBeCloseTo(linked.box[0], 3)
  const strokesOf = (layer: Layer, ids: string[]): Stroke[] => ids.map((id) => layer.ink.strokes.find((s) => s.id === id)!)
  const inkWas = boxOf(strokesOf(before, linked.strokeIds))
  const inkNow = boxOf(strokesOf(after, linked.strokeIds))
  expect(inkNow[1] - linked2.box[1]).toBeCloseTo(inkWas[1] - linked.box[1], 3)
  expect(inkNow.slice(2)).toEqual(inkWas.slice(2).map((v) => expect.closeTo(v, 3)))
  expect(strokesOf(after, linked.strokeIds).every((s) => s.page === linked2.page)).toBe(true)
  // The stroke the underline was drawn with lies under the same words.
  const drawn = strokesOf(after, mark.strokeIds!)[0]
  expect(drawn.page).toBe(mark2.page)
  expect(drawn.points[0][1] - mark2.rects![0][1]).toBeCloseTo(strokesOf(before, mark.strokeIds!)[0].points[0][1] - mark.rects![0][1], 3)

  // The box round the equation: between the same two lines, and now holding the equation's LaTeX, number included.
  const region2 = after.annotations.targets[1]
  const [above2, below2] = [locate(now, 'marker17c'), locate(now, 'marker18a')]
  expect(region2.page).toBe(above2.page)
  const r2 = region2.rects![0]
  expect(r2[1]).toBeGreaterThan(above2.word.rect[1] + above2.word.rect[3] - 1)
  expect(r2[1] + r2[3]).toBeLessThan(below2.word.rect[1] + 1)
  const inBox = under(now[region2.page!], region2.rects!).map((w) => w.text).join(' ')
  expect(inBox).toContain('\\tag{17}')
  expect(inBox).not.toContain('marker')
  // Its picture was taken again from the new PDF.
  const picture = join(entry.folder, 'people', 'test-author', region.image!)
  expect((await fs.readFile(picture)).subarray(1, 4).toString()).toBe('PNG')

  // The unlinked note: beside the same line, at the same distance from the page's edge.
  const unlinked2 = after.annotations.marginNotes.find((n) => n.id === unlinked.id)!
  expect(unlinked2.targetIds).toEqual([])
  expect(unlinked2.text).toBe('check later')
  const besideWas = nearest(was[unlinked.page], was[unlinked.page].width, unlinked.box[1] + unlinked.box[3] / 2)
  const besideNow = nearest(now[unlinked2.page], now[unlinked2.page].width, unlinked2.box[1] + unlinked2.box[3] / 2)
  expect(besideNow.text).toBe(besideWas.text)
  expect(unlinked2.page).toBe(locate(now, 'marker33a').page)
  expect(unlinked2.box[0] - now[unlinked2.page].width).toBeCloseTo(unlinked.box[0] - was[unlinked.page].width, 3)

  // The loose ink: still starting on "marker40a", the same shape.
  const loose2 = after.ink.strokes.find((s) => s.id === loose[0].id)!
  const start40 = locate(now, 'marker40a')
  expect(loose2.page).toBe(start40.page)
  expect(loose2.points[0][1] - start40.word.rect[1]).toBeCloseTo(loose[0].points[0][1] - through40.word.rect[1], 0)
  expect(loose2.points[0][0] - start40.word.rect[0]).toBeCloseTo(loose[0].points[0][0] - through40.word.rect[0], 0)
  expect(boxOf([loose2]).slice(2)).toEqual(boxOf(loose).slice(2).map((v) => expect.closeTo(v, 3)))

  // The test would prove little if everything had stayed on its page: the old PDF's pages are shorter.
  expect([mark2.page !== mark.page, linked2.page !== linked.page, region2.page !== region.page, unlinked2.page !== unlinked.page, loose2.page !== loose[0].page].filter(Boolean).length).toBeGreaterThanOrEqual(3)

  // Nothing was lost, and the other person's notes were moved the same way.
  expect(after.annotations.targets.map((t) => t.id)).toEqual(before.annotations.targets.map((t) => t.id))
  expect(after.annotations.marginNotes.map((n) => n.id)).toEqual(before.annotations.marginNotes.map((n) => n.id))
  expect(after.ink.strokes.map((s) => s.id)).toEqual(before.ink.strokes.map((s) => s.id))
  const other = await readLayer(entry.folder, 'someone-else')
  expect(other.annotations.targets.map((t) => [t.page, t.rects])).toEqual(after.annotations.targets.map((t) => [t.page, t.rects]))
  expect(other.annotations.marginNotes.map((n) => [n.page, n.box])).toEqual(after.annotations.marginNotes.map((n) => [n.page, n.box]))

  // The old version is kept in the paper's folder: the PDF, the notes, the picture.
  const backups = await fs.readdir(join(entry.folder, 'backups'))
  expect(backups).toHaveLength(1)
  expect(backups[0]).toMatch(/^\d{4}-\d\d-\d\d \d\d\.\d\d\.\d\d before rebuild$/)
  const kept = join(entry.folder, 'backups', backups[0])
  expect((await fs.readFile(join(kept, 'paper.pdf'))).equals(oldBytes)).toBe(true)
  const keptLayer = JSON.parse(await fs.readFile(join(kept, 'people', 'test-author', 'annotations.json'), 'utf8')) as Layer['annotations']
  expect(keptLayer.targets[0].rects).toEqual(mark.rects)
  await fs.access(join(kept, 'people', 'test-author', 'ink.json'))
  await fs.access(join(kept, 'people', 'test-author', region.image!))
  await fs.access(join(kept, 'people', 'someone-else', 'annotations.json'))
  await fs.access(join(kept, 'rebuild-result.json'))
  await expect(run.page.getByTestId('rebuild-backup')).toContainText(backups[0])
  // The backup is not taken for a person with notes.
  expect((await fs.readdir(join(entry.folder, 'people'))).sort()).toEqual(['someone-else', 'test-author'])

  // ---- The rebuilt report opens in the reader with its notes; the underlined words can be read under the mark.
  await run.page.getByTestId('rebuild-open').click()
  await run.page.waitForSelector('[data-testid="pdf-0"][data-rendered]')
  await expect(run.page.getByTestId('page-count')).toHaveText(`/ ${now.length}`)
  const shown = await layerOf(run.page, entry.meta.id)
  expect(shown.annotations.targets[0].rects).toEqual(mark2.rects)

  // ---- "Restore the previous version" puts everything back, and keeps the rebuilt version too.
  await run.page.getByTestId('nav-library').click()
  await run.page.getByTestId('row-menu').first().click()
  await run.page.getByTestId('restore-previous').click()
  await expect(run.page.getByTestId('confirm-dialog')).toContainText('before the report was rebuilt')
  await run.page.getByTestId('confirm-ok').click()
  await expect(run.page.getByTestId('toast').last()).toContainText('Restored', { timeout: 20000 })
  await expect(run.page.getByTestId('doc-tab')).toHaveCount(0)
  expect((await fs.readFile(join(entry.folder, 'paper.pdf'))).equals(oldBytes)).toBe(true)
  const restored = await readLayer(entry.folder)
  expect(restored.annotations.targets.map((t) => [t.page, t.rects])).toEqual(before.annotations.targets.map((t) => [t.page, t.rects]))
  expect(restored.annotations.marginNotes.map((n) => [n.page, n.box])).toEqual(before.annotations.marginNotes.map((n) => [n.page, n.box]))
  expect(restored.ink.strokes.map((s) => [s.page, s.points[0]])).toEqual(before.ink.strokes.map((s) => [s.page, s.points[0]]))
  expect(await fs.readdir(join(entry.folder, 'backups'))).toHaveLength(2)
})

test('a circled equation is found again by its LaTeX, and a marked sentence with maths keeps its maths', async () => {
  test.setTimeout(240000)
  // The paper's PDF was made from the report when it was set wider apart, so its pages break
  // elsewhere; the report kept beside it is the one as it is now.
  const html = await reportHtml(run.dir)
  const spaced = await reportHtml(run.dir, ' p { margin: 30px 0; }')
  const made = await run.page.evaluate((p) => window.api.convertHtml(p), spaced)
  if (!made.ok) throw new Error(made.reason)
  const was = await pdfPages(made.pdfPath)
  const entry = await addReport(run, made.pdfPath, html)
  await openPaper(run)

  // A loop round equation (24).
  const tag = locate(was, '\\tag{24}$$')
  const eqWords = was[tag.page].words.filter((w) => Math.abs(w.rect[1] + w.rect[3] / 2 - (tag.word.rect[1] + tag.word.rect[3] / 2)) < 30 && !/^(Paragraph|marker)/.test(w.text) && w.rect[1] > locate(was, 'marker24c').word.rect[1] + 8 && w.rect[1] < locate(was, 'marker25a').word.rect[1] - 8)
  expect(eqWords.map((w) => w.text).join(' ')).toContain('$$y_{24}')
  const xs = eqWords.map((w) => w.rect[0])
  const box: Rect = [Math.min(...xs), Math.min(...eqWords.map((w) => w.rect[1])), Math.max(...eqWords.map((w) => w.rect[0] + w.rect[2])) - Math.min(...xs), 0]
  box[3] = Math.max(...eqWords.map((w) => w.rect[1] + w.rect[3])) - box[1]
  await goToPage(run.page, tag.page)
  await penStroke(run.page, tag.page, loop(box))
  await expect.poll(async () => (await layerOf(run.page, entry.meta.id)).annotations.targets[0]?.style ?? '').toBe('equation')

  // An underline under the sentence of paragraph 35 that has maths in it.
  const state = locate(was, '$x_{35}$')
  const part = lineAround(was, '$x_{35}$', 2, 6)
  await goToPage(run.page, state.page)
  await penStroke(run.page, state.page, hline(part.words[0].rect[0] + 1, part.words[5].rect[0] + part.words[5].rect[2] - 1, part.y))
  await expect.poll(async () => (await layerOf(run.page, entry.meta.id)).annotations.targets.length).toBe(2)
  const before = await layerOf(run.page, entry.meta.id)
  const [eq, text] = before.annotations.targets
  expect(eq).toMatchObject({ kind: 'region', style: 'equation', equation: '24' })
  expect(eq.latex).toContain('\\frac{b_{24}}{1 - t}')
  expect(text.display).toContain('$x_{35}$')
  await run.page.waitForTimeout(1500)

  await rebuildFromMenu(run)
  await expect(run.page.getByTestId('rebuild-result')).toBeVisible({ timeout: 90000 })
  await expect(run.page.getByTestId('rebuild-summary')).toContainText('2 marks carried over to the new PDF, each on the same words as before.')

  const now = await pdfPages(join(entry.folder, 'paper.pdf'))
  const after = await readLayer(entry.folder)
  const [eq2, text2] = after.annotations.targets
  const tag2 = locate(now, '\\tag{24}$$')
  expect(eq2).toMatchObject({ id: eq.id, kind: 'region', style: 'equation', equation: '24', latex: eq.latex, page: tag2.page })
  const r = eq2.rects![0]
  const inBox = under(now[tag2.page], [r], 3).map((w) => w.text).join(' ')
  expect(inBox).toContain('$$y_{24}')
  expect(inBox).toContain('\\tag{24}$$')
  expect(inBox).not.toContain('marker')
  expect(eq2.page === eq.page && Math.abs(r[1] - eq.rects![0][1]) < 1).toBe(false)
  expect(text2.quote!.exact).toBe(text.quote!.exact)
  expect(text2.display).toBe(text.display)
  expect(text2.page).toBe(locate(now, '$x_{35}$').page)
  expectCovers(now[text2.page!], text2.rects!, text.quote!.exact)
})

test('a report whose HTML is gone is not touched, and says why', async () => {
  const html = await reportHtml(run.dir)
  const made = await run.page.evaluate((p) => window.api.convertHtml(p), html)
  if (!made.ok) throw new Error(made.reason)
  const entry = await addReport(run, made.pdfPath, html)
  const bytes = await fs.readFile(join(entry.folder, 'paper.pdf'))
  await fs.rm(join(entry.folder, 'original.html'))

  await run.page.getByTestId('row-menu').first().click()
  // Nothing to go back to yet, so that is not offered.
  await expect(run.page.getByTestId('restore-previous')).toHaveCount(0)
  await run.page.getByTestId('rebuild-report').click()
  await expect(run.page.getByTestId('toast').last()).toContainText('The HTML report (original.html) is no longer in the paper\'s folder')
  await expect(run.page.getByTestId('confirm-dialog')).toHaveCount(0)
  expect((await fs.readFile(join(entry.folder, 'paper.pdf'))).equals(bytes)).toBe(true)
  expect(await fs.readdir(entry.folder)).not.toContain('backups')
})

test('a paper that is not a report has no rebuild in its menu', async () => {
  await run.page.evaluate(async (path) => {
    const r = await window.api.addPaperFromFile(path, { firstPageText: '', titleGuess: '' }, 'A Sample Paper')
    if (!r.ok) throw new Error(r.reason)
  }, join(fixtures, 'sample.pdf'))
  await run.page.getByTestId('nav-map').click()
  await run.page.getByTestId('nav-library').click()
  await run.page.getByTestId('row-menu').first().click()
  await expect(run.page.getByTestId('edit-details')).toBeVisible()
  await expect(run.page.getByTestId('rebuild-report')).toHaveCount(0)
})
