import { expect, Page, test } from '@playwright/test'
import { existsSync, promises as fs, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fixtures, launch, Launched } from './helpers'
import type { Layer, Stroke } from '../../src/shared/types'

// Notes that are moved, joined and typed over, driven through the app with real handwriting: "I want a
// chocolate", written on 27 Nov 2026, replayed with the pen's own timing. Personal data, kept out of
// the public repository: the tests skip themselves without it.
const fixture = join(fixtures, 'real-notes-moves.json')
const entries: { strokes: Stroke[] }[] = existsSync(fixture) ? JSON.parse(readFileSync(fixture, 'utf8')) : []
const all = [...(entries[0]?.strokes ?? [])].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
const iWant = all.slice(0, 7)
const aChocolate = all.slice(7)

/** Draws strokes as the pen did: every point at its own time within the stroke. */
async function draw(page: Page, strokes: Stroke[], dx = 0, dy = 0) {
  for (const s of strokes) {
    await gesture(page, s.points.map((p) => [p[0] + dx, p[1] + dy, p[3] ?? 0]))
    await page.waitForTimeout(60)
  }
}
/** One pen stroke through points [x, y, ms since it began], in page units. */
async function gesture(page: Page, points: number[][]) {
  await page.evaluate(async ({ points }) => {
    const canvas = document.querySelector('[data-testid="live-0"]') as HTMLCanvasElement
    const wrap = canvas.closest('.page-wrap') as HTMLElement
    const zoom = Number(wrap.dataset.zoom), margin = Number(wrap.dataset.margin)
    const rect = wrap.getBoundingClientRect()
    const at = ([x, y]: number[]) => ({ clientX: rect.left + (x + margin) * zoom, clientY: rect.top + y * zoom })
    const base = { bubbles: true, pointerId: 77, pointerType: 'pen', isPrimary: true, pressure: 0.5 }
    canvas.dispatchEvent(new PointerEvent('pointerdown', { ...base, ...at(points[0]), button: 0, buttons: 1 }))
    for (const [i, p] of points.slice(1).entries()) {
      canvas.dispatchEvent(new PointerEvent('pointermove', { ...base, ...at(p), button: -1, buttons: 1 }))
      await new Promise((r) => setTimeout(r, Math.max(1, Math.min(40, (p[2] ?? 0) - (points[i][2] ?? 0)))))
    }
    canvas.dispatchEvent(new PointerEvent('pointerup', { ...base, ...at(points[points.length - 1]), button: 0, buttons: 0 }))
  }, { points })
}
const steady = (pts: [number, number][], stepMs = 6): number[][] => pts.map(([x, y], i) => [x, y, i * stepMs])
const boxOf = (strokes: Stroke[], dx = 0, dy = 0) => {
  const xs = strokes.flatMap((s) => s.points.map((p) => p[0] + dx)), ys = strokes.flatMap((s) => s.points.map((p) => p[1] + dy))
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) }
}
/** A loop drawn round a box, a little outside it. */
const loopRound = (b: ReturnType<typeof boxOf>, pad = 3): number[][] => {
  const [x0, y0, x1, y1] = [b.x0 - pad, b.y0 - pad, b.x1 + pad, b.y1 + pad]
  const pts: [number, number][] = []
  for (let x = x0; x <= x1; x += 6) pts.push([x, y0])
  for (let y = y0; y <= y1; y += 6) pts.push([x1, y])
  for (let x = x1; x >= x0; x -= 6) pts.push([x, y1])
  for (let y = y1; y >= y0; y -= 6) pts.push([x0, y])
  pts.push([x0, y0])
  return steady(pts, 4)
}
const dragFrom = (x: number, y: number, dx: number, dy: number): number[][] =>
  steady(Array.from({ length: 13 }, (_, i) => [x + (dx * i) / 12, y + (dy * i) / 12] as [number, number]), 12)

let run: Launched
let paperId = ''
const layer = async (): Promise<Layer> => {
  await run.page.waitForTimeout(600)
  return run.page.evaluate((id) => window.api.loadLayer(id), paperId)
}
const notes = async () => (await layer()).annotations.marginNotes
const counts = async () => (await notes()).map((n) => n.strokeIds.length).sort((a, b) => a - b)
const texts = async () => (await notes()).map((n) => n.text).sort()

test.skip(all.length === 0, 'needs the real notes')
test.beforeEach(async () => {
  test.setTimeout(240000)
  run = await launch()
  // The notes are in English, and read with the English recogniser, as on the tablet they were written on.
  await run.close()
  const settingsFile = join(run.userData, 'settings.json')
  const settings = JSON.parse(await fs.readFile(settingsFile, 'utf8'))
  await fs.writeFile(settingsFile, JSON.stringify({ ...settings, recognizer: 'Microsoft English (US) Handwriting Recognizer', ...(process.env.SPLIT_DEBUG ? { usageLog: true } : {}),
    // The handwriting model's second opinion is on only in the test of it.
    checkWords: test.info().title.includes('second opinion') }))
  run = await launch({ dir: run.dir })
  // A full-size page with room to write on, as wide as the page the note was written on.
  // For the second-opinion test, a page whose own text has the word "after" in it, as real papers do.
  const report = test.info().title.includes('second opinion') ? 'mathjax-svg.html' : 'no-maths.html'
  const c = await run.page.evaluate((p) => window.api.convertHtml(p), join(fixtures, 'reports', report))
  if (!c.ok) throw new Error(c.reason)
  const entry = await run.page.evaluate(async ({ path }) => {
    const r = await window.api.addPaperFromFile(path, { firstPageText: '', titleGuess: '' }, 'A Plain Report')
    if (!r.ok) throw new Error(r.reason)
    return r.entry
  }, { path: c.pdfPath })
  paperId = entry.meta.id
  await run.page.getByTestId('nav-map').click()
  await run.page.getByTestId('nav-library').click()
  await run.page.getByTestId('paper-row').first().click()
  await run.page.waitForSelector('[data-testid="pdf-0"][data-rendered]')
  // A writing zoom: zoomed far out, a quick small letter is the size of a tap.
  for (let i = 0; i < 5; i++) await run.page.locator('.tool-group button:visible', { hasText: /^\+$/ }).first().click()
  await run.page.waitForTimeout(2500)
})
test.afterEach(async () => {
  await run?.close().catch(() => undefined)
  if (run) await fs.rm(run.dir, { recursive: true, force: true }).catch(() => undefined)
})

/** Taps a note and drags it by its grip, by this much in page units. */
async function dragByGrip(noteBox: number[], dx: number, dy: number) {
  const [x, y, w, h] = noteBox
  await gesture(run.page, [[x + w / 2, y + h / 2, 0], [x + w / 2 + 0.3, y + h / 2, 20]])
  await expect(run.page.getByTestId('note-grip')).toBeVisible()
  const g = (await run.page.getByTestId('note-grip').boundingBox())!
  const zoom = Number(await run.page.locator('[data-page="0"]').getAttribute('data-zoom'))
  const [sx, sy] = [g.x + g.width / 2, g.y + g.height / 2]
  await run.page.mouse.move(sx, sy)
  await run.page.mouse.down()
  await run.page.mouse.move(sx + (dx * zoom) / 2, sy + (dy * zoom) / 2, { steps: 6 })
  await run.page.mouse.move(sx + dx * zoom, sy + dy * zoom, { steps: 6 })
  await run.page.mouse.up()
}

test('a note dragged by its grip next to another becomes one note with it, and Undo parts them', async () => {
  await draw(run.page, iWant)
  await expect.poll(counts, { timeout: 15000 }).toEqual([iWant.length])
  // Far to the right: a note of its own.
  await draw(run.page, aChocolate, 150)
  await expect.poll(counts, { timeout: 15000 }).toEqual([iWant.length, aChocolate.length])
  await expect.poll(async () => (await notes()).every((n) => !!n.engine), { timeout: 20000 }).toBe(true)
  const far = (await notes()).find((n) => n.strokeIds.length === aChocolate.length)!
  await dragByGrip(far.box, -150, 0)
  await expect.poll(counts, { timeout: 10000 }).toEqual([all.length])
  await expect.poll(async () => (await notes())[0].text.toLowerCase(), { timeout: 20000 }).toContain('chocolate')
  console.log('grip move, read as:', JSON.stringify(await texts()))
  await run.page.getByTestId('undo').click()
  await expect.poll(counts, { timeout: 10000 }).toEqual([iWant.length, aChocolate.length])
})

test('typed text follows its ink: words moved out of a note and back, by Select ink or by the grip', async () => {
  await draw(run.page, all)
  await expect.poll(counts, { timeout: 15000 }).toEqual([all.length])
  await expect.poll(async () => !!(await notes())[0].engine, { timeout: 20000 }).toBe(true)
  const whole = (await notes())[0]
  console.log('written, read as:', JSON.stringify(whole.text))
  const [x, y, w, h] = whole.box
  await gesture(run.page, [[x + w / 2, y + h / 2, 0], [x + w / 2 + 0.3, y + h / 2, 20]])
  await run.page.getByTestId('note-edit-open').click()
  await run.page.getByTestId('note-edit-text').fill('I need a chocolate')
  await run.page.getByTestId('note-save-text').click()
  await expect.poll(async () => (await notes())[0].corrected).toBe(true)

  // "a chocolate" taken out with Select ink.
  await run.page.getByTestId('tool-select').click()
  const b = boxOf(aChocolate)
  await gesture(run.page, loopRound(b))
  await expect(run.page.getByTestId('ink-selection-0')).toBeVisible()
  await expect(run.page.getByTestId('ink-selection-menu')).toContainText(`${aChocolate.length} strokes`)
  await gesture(run.page, dragFrom((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, 150, 0))
  await expect.poll(texts, { timeout: 10000 }).toEqual(['I need', 'a chocolate'])
  expect((await notes()).every((n) => n.corrected)).toBe(true)
  // And put back with Select ink: the note reads as typed again.
  await gesture(run.page, dragFrom((b.x0 + b.x1) / 2 + 150, (b.y0 + b.y1) / 2, -150, 0))
  await expect.poll(texts, { timeout: 10000 }).toEqual(['I need a chocolate'])
  expect((await notes())[0]).toMatchObject({ corrected: true })
  expect((await notes())[0].strokeIds).toHaveLength(all.length)

  // Out again, and back by the grip this time.
  await gesture(run.page, dragFrom((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, 150, 0))
  await expect.poll(texts, { timeout: 10000 }).toEqual(['I need', 'a chocolate'])
  await run.page.getByTestId('tool-pen').click()
  const far = (await notes()).find((n) => n.text === 'a chocolate')!
  await dragByGrip(far.box, -150, 0)
  await expect.poll(texts, { timeout: 10000 }).toEqual(['I need a chocolate'])
  // Undo takes back the move, not the typing.
  await run.page.getByTestId('undo').click()
  await expect.poll(texts, { timeout: 10000 }).toEqual(['I need', 'a chocolate'])
})

test('a paragraph whose lines climb and overlap is read line by line, not as garbage (#9)', async () => {
  // The real three-line paragraph of 26 Nov 2026: "In dragging, KV of past tokens is cached. / After
  // 8th steps, new denoised pose (now at t=1) / is committed and cached as well (joins previous tokens)".
  // Its second and third lines were taken for one and read as: Hin"e'us tokens)
  const grouping = join(fixtures, 'real-notes-grouping.json')
  test.skip(!existsSync(grouping), 'needs the real notes of 26 Nov')
  const para: Stroke[] = [...(JSON.parse(readFileSync(grouping, 'utf8')) as { note: string; strokes: Stroke[] }[])
    .find((e) => e.note === 'm_mwxkzfr1shl43se9')!.strokes].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
  // In the bursts it was written in, each read as it lands, as when writing.
  let burst: Stroke[] = []
  for (const [i, s] of para.entries()) {
    if (i > 0 && Date.parse(s.createdAt) - Date.parse(para[i - 1].createdAt) > 1500) {
      await draw(run.page, burst)
      await run.page.waitForTimeout(1000)
      burst = []
    }
    burst.push(s)
  }
  await draw(run.page, burst)
  await expect.poll(async () => (await notes()).length, { timeout: 15000 }).toBe(1)
  await run.page.waitForTimeout(6000)
  const note = (await notes())[0]
  if (process.env.SPLIT_DEBUG) {
    console.log('WORDS', JSON.stringify(note.candidates.map((c) => c[0])))
    const dir = join(run.userData, 'usage-logs')
    for (const f of await fs.readdir(dir).catch(() => [] as string[])) {
      const lines = (await fs.readFile(join(dir, f), 'utf8')).split('\n').filter((l) => l.includes('"note.split"'))
      console.log('SPLIT', lines.at(-1))
    }
  }
  console.log('paragraph read as:', JSON.stringify(note.text), 'maths:', JSON.stringify((note.pieces ?? []).filter((p) => p.kind === 'math').map((p) => p.text)))
  expect(note.strokeIds.length).toBeGreaterThanOrEqual(para.length - 3)
  expect(note.text.split('\n')).toHaveLength(3)
  expect(note.text).not.toContain('"')
  expect(note.text.toLowerCase()).toContain('cached')
  // "(now at t=1)" is a remark with a formula in it: only "t=1" may be maths, never "now at".
  expect(note.text).toContain('(now at')
  for (const p of (note.pieces ?? []).filter((x) => x.kind === 'math')) expect(p.text.replace(/\s/g, '')).not.toMatch(/now|at/)
})

test('words Windows could not read get a second opinion from the handwriting model', async () => {
  // The same paragraph: Windows Ink reads "Atter 8th steps" and "commited", neither a word. The local
  // handwriting model, shown each of those words alone, reads "After" and "committed".
  const grouping = join(fixtures, 'real-notes-grouping.json')
  const model = join(process.env.USERPROFILE ?? '', 'code', 'vlm-models', 'qwen3.5-4b', 'model-Q4_K_M.gguf')
  test.skip(!existsSync(grouping) || !existsSync(model), 'needs the real notes of 26 Nov and the handwriting model')
  const para: Stroke[] = [...(JSON.parse(readFileSync(grouping, 'utf8')) as { note: string; strokes: Stroke[] }[])
    .find((e) => e.note === 'm_mwxkzfr1shl43se9')!.strokes].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
  await draw(run.page, para)
  await expect.poll(async () => (await notes()).length, { timeout: 15000 }).toBe(1)
  // First as Windows read it, then with the checked words put in (the model has to start first).
  if (process.env.SPLIT_DEBUG) {
    await run.page.waitForTimeout(90000)
    const dir = join(run.userData, 'usage-logs')
    for (const f of await fs.readdir(dir).catch(() => [] as string[])) {
      for (const l of (await fs.readFile(join(dir, f), 'utf8')).split('\n').filter((x) => /words-checked|"note.recognized"/.test(x))) console.log('LOG', l.slice(0, 500))
    }
    console.log('TEXT', JSON.stringify((await notes())[0].text), JSON.stringify((await notes())[0].candidates.map((c) => c.slice(0, 3))))
  }
  await expect.poll(async () => (await notes())[0].text, { timeout: 150000, intervals: [2000] }).toContain('After 8th')
  const note = (await notes())[0]
  console.log('second opinion, read as:', JSON.stringify(note.text))
  expect(note.text).toContain('committed')
  expect(note.text).not.toContain('Atter')
  expect(note.corrected).toBe(false)
  // What Windows read is still among the word's alternatives.
  expect(note.candidates.find((c) => c[0] === 'After')).toContain('Atter')
})

test('a line written between a note above and a note below makes the three one note', async () => {
  await draw(run.page, all)
  await expect.poll(counts, { timeout: 15000 }).toEqual([all.length])
  // Two lines' height lower: a paragraph of its own.
  await draw(run.page, all, 0, 76)
  await expect.poll(counts, { timeout: 15000 }).toEqual([all.length, all.length])
  await run.page.waitForTimeout(7000)
  // The line between them.
  await draw(run.page, all, 0, 38)
  await expect.poll(counts, { timeout: 15000 }).toEqual([all.length * 3])
  await expect.poll(async () => (await notes())[0].text.split('\n').length, { timeout: 20000 }).toBe(3)
  console.log('three lines, read as:', JSON.stringify(await texts()))
})
