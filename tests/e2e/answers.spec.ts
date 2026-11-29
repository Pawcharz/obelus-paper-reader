import { expect, Page, test } from '@playwright/test'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { fixtures, launch, Launched } from './helpers'
import type { PaperEntry } from '../../src/shared/types'

/** Answers an agent writes as files, attached to a margin note or a mark (shared/answers.ts, issue #12). */

const NOTE = 'm_question1'
const MARK = 't_mark1'

async function addSample(run: Launched): Promise<PaperEntry> {
  return run.page.evaluate(
    async (path) => {
      const r = await window.api.addPaperFromFile(path, { firstPageText: '', titleGuess: '' }, 'Sample')
      if (!r.ok) throw new Error(r.reason)
      return r.entry
    },
    join(fixtures, 'sample.pdf')
  )
}

async function openFirst(page: Page) {
  await page.getByTestId('nav-map').click()
  await page.getByTestId('nav-library').click()
  await page.getByTestId('paper-row').first().locator('.title-cell').click()
  await page.waitForSelector('[data-testid="pdf-0"][data-rendered]')
  await page.waitForTimeout(300)
}

/** A paper with one typed question in the margin and one marked sentence, as the reader left them. */
async function paperWithQuestion(run: Launched): Promise<{ entry: PaperEntry; layer: string; answers: string }> {
  const entry = await addSample(run)
  const layer = join(entry.folder, 'people', 'test-author')
  const stamp = '2026-11-20T09:00:00.000Z'
  await fs.mkdir(layer, { recursive: true })
  await fs.writeFile(join(layer, 'annotations.json'), JSON.stringify({
    schema: 1, paperId: entry.meta.id, authorId: 'test-author',
    targets: [{ id: MARK, kind: 'text', page: 0, style: 'underline', rects: [[90, 330, 140, 12]], quote: { exact: 'a marked sentence', prefix: '', suffix: '' }, createdAt: stamp }],
    marginNotes: [{
      id: NOTE, page: 0, box: [-190, 150, 150, 16], strokeIds: [], text: 'Why is the loss squared?', candidates: [], corrected: true,
      kind: 'question', targetIds: [], createdAt: stamp, updatedAt: stamp, input: 'typed', fontSize: 11
    }]
  }, null, 2))
  return { entry, layer, answers: join(layer, 'answers') }
}

const answerFile = (about: string, body: string, kind = 'answer') =>
  `---\nabout: ${about}\nkind: ${kind}\ngenerated_by: claude\ncreated: 2026-11-29T10:00:00Z\n---\n\n${body}\n`

let run: Launched
test.beforeEach(async () => {
  run = await launch()
})
test.afterEach(async () => {
  await run.close().catch(() => undefined)
  await fs.rm(run.dir, { recursive: true, force: true }).catch(() => undefined)
})

test('an answer written by another program appears on its note, survives a restart, and goes when deleted', async () => {
  const { layer, answers } = await paperWithQuestion(run)
  let p = run.page
  await openFirst(p)
  const noteBadge = () => p.locator(`[data-testid="answer-badge"][data-about="note:${NOTE}"]`)
  const markBadge = () => p.locator(`[data-testid="answer-badge"][data-about="mark:${MARK}"]`)
  await expect(p.locator(`[data-note="${NOTE}"]`)).toBeVisible()
  await expect(p.getByTestId('answer-badge')).toHaveCount(0)
  const before = await fs.readFile(join(layer, 'annotations.json'), 'utf8')

  // The agent writes a file; the note shows it has an answer, without a restart.
  await fs.mkdir(answers, { recursive: true })
  await fs.writeFile(join(answers, 'why-squared.md'), answerFile(`note:${NOTE}`, 'Squaring makes the gradient $2x$, which is **linear**.'))
  await expect(noteBadge()).toBeVisible({ timeout: 8000 })
  await expect(p.getByTestId('answer-badge')).toHaveCount(1)

  // A tap opens it right there, typeset, under the note and not over it.
  await noteBadge().click()
  const card = p.getByTestId('answer-card')
  await expect(card).toContainText('Squaring makes the gradient')
  await expect(card.locator('.katex')).toHaveCount(1)
  await expect(card.locator('strong')).toHaveText('linear')
  await expect(card.getByTestId('answer-by')).toContainText('Answer · claude')
  const noteBox = (await p.locator(`[data-note="${NOTE}"]`).boundingBox())!
  const cardBox = (await card.boundingBox())!
  expect(cardBox.y).toBeGreaterThanOrEqual(noteBox.y + noteBox.height)

  // The file changes on disk; the open answer follows.
  await fs.writeFile(join(answers, 'why-squared.md'), answerFile(`note:${NOTE}`, 'Rewritten: it penalises large errors more.'))
  await expect(card).toContainText('Rewritten: it penalises', { timeout: 8000 })

  // The same answer sits beside its note in the notes pane.
  const item = p.getByTestId('mark-item').filter({ hasText: 'Why is the loss squared?' })
  await expect(item.getByTestId('pane-answers')).toContainText('Rewritten: it penalises')

  // It closes with its own button, and a tap on the badge opens it again.
  await card.getByTestId('answer-close').click()
  await expect(card).toHaveCount(0)

  // A comment on a mark, nobody having asked.
  await fs.writeFile(join(answers, 'on-mark.md'), answerFile(`mark:${MARK}`, 'This sentence is the key assumption.', 'comment'))
  await expect(markBadge()).toBeVisible({ timeout: 8000 })
  await markBadge().click()
  await expect(card).toContainText('key assumption')
  await expect(card.getByTestId('answer-by')).toContainText('Comment · claude')
  await expect(p.getByTestId('mark-comment-item').getByTestId('pane-answers')).toContainText('key assumption')
  await card.getByTestId('answer-close').click()

  // An answer to a note that was deleted since: nothing breaks, and it is listed where it can be deleted.
  await fs.writeFile(join(answers, 'gone.md'), answerFile('note:m_deleted_long_ago', 'An answer whose question is gone.'))
  await expect(p.getByTestId('loose-answers')).toContainText('question is gone', { timeout: 8000 })
  await expect(p.getByTestId('answer-badge')).toHaveCount(2)

  // Find goes to an answer and opens it.
  await p.getByTestId('find-open').click()
  await p.getByTestId('find-input').fill('penalises')
  await expect(p.getByTestId('find-count')).toContainText('of 1', { timeout: 8000 })
  await p.getByTestId('find-next').click()
  await expect(card).toContainText('Rewritten: it penalises')
  await p.getByTestId('find-close').click()
  await card.getByTestId('answer-close').click()

  // Selecting the note shows the answer in its menu too.
  await p.getByTestId('mark-item').filter({ hasText: 'Why is the loss squared?' }).locator('.link-row').click()
  await expect(p.getByTestId('note-menu').getByTestId('menu-answers')).toContainText('Rewritten: it penalises')

  // Nothing of the reader's own was changed by any of this.
  expect(await fs.readFile(join(layer, 'annotations.json'), 'utf8')).toBe(before)

  // After a restart the answers are still on their note and mark.
  run = await run.relaunch()
  p = run.page
  await openFirst(p)
  await expect(noteBadge()).toBeVisible({ timeout: 8000 })
  await expect(markBadge()).toBeVisible()

  // Deleted in the app: asked first, then the file leaves the folder and the badge goes.
  await noteBadge().click()
  await p.getByTestId('answer-card').getByTestId('answer-delete').click()
  await p.getByTestId('confirm-ok').click()
  await expect(noteBadge()).toHaveCount(0, { timeout: 8000 })
  await expect(p.getByTestId('answer-card')).toHaveCount(0)
  await expect.poll(async () => (await fs.readdir(answers)).sort()).toEqual(['gone.md', 'on-mark.md'])
  await expect(p.locator(`[data-note="${NOTE}"]`)).toBeVisible()

  // Deleted from outside: gone from the page as well.
  await fs.rm(join(answers, 'on-mark.md'))
  await expect(markBadge()).toHaveCount(0, { timeout: 8000 })
  await fs.rm(join(answers, 'gone.md'))
  await expect(p.getByTestId('loose-answers')).toHaveCount(0, { timeout: 8000 })
})

test('an answer opens and closes with a pen tap or a finger tap alone', async () => {
  const { answers } = await paperWithQuestion(run)
  const p = run.page
  await fs.mkdir(answers, { recursive: true })
  await fs.writeFile(join(answers, 'a.md'), answerFile(`note:${NOTE}`, 'Short answer.'))
  await openFirst(p)
  const badge = p.locator(`[data-testid="answer-badge"][data-about="note:${NOTE}"]`)
  await expect(badge).toBeVisible({ timeout: 8000 })
  const card = p.getByTestId('answer-card')
  // A tap as the tablet sends it: pointer events of that kind, then the click.
  const tap = (testId: string, pointerType: string) => p.getByTestId(testId).first().evaluate((el, pointerType) => {
    const r = el.getBoundingClientRect()
    const at = { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, pointerId: 7, pointerType, isPrimary: true }
    el.dispatchEvent(new PointerEvent('pointerdown', { ...at, buttons: 1 }))
    el.dispatchEvent(new PointerEvent('pointerup', at))
    el.dispatchEvent(new MouseEvent('click', at))
  }, pointerType)
  for (const pointerType of ['pen', 'touch']) {
    await tap('answer-badge', pointerType)
    await expect(card).toContainText('Short answer.')
    // The tap selected no note, so the answer is all that opened.
    await expect(p.getByTestId('note-menu')).toHaveCount(0)
    // The same mark closes it again, and so does the card's own button.
    await tap('answer-badge', pointerType)
    await expect(card).toHaveCount(0)
    await tap('answer-badge', pointerType)
    await expect(card).toHaveCount(1)
    await tap('answer-close', pointerType)
    await expect(card).toHaveCount(0)
  }
  // A pen tap on blank paper closes it too, as it closes a note's menu, and leaves no dot of ink.
  await tap('answer-badge', 'pen')
  await expect(card).toHaveCount(1)
  await p.getByTestId('live-0').evaluate((el) => {
    const wrap = el.closest('.page-wrap') as HTMLElement
    const r = wrap.getBoundingClientRect()
    const zoom = Number(wrap.dataset.zoom)
    const margin = Number(wrap.dataset.margin)
    const at = (dx: number) => ({ bubbles: true, pointerId: 77, pointerType: 'pen', isPrimary: true, pressure: 0.5, clientX: r.left + (margin + 300 + dx) * zoom, clientY: r.top + 30 * zoom })
    el.dispatchEvent(new PointerEvent('pointerdown', { ...at(0), button: 0, buttons: 1 }))
    el.dispatchEvent(new PointerEvent('pointermove', { ...at(0.3), button: -1, buttons: 1 }))
    el.dispatchEvent(new PointerEvent('pointerup', { ...at(0.3), button: 0, buttons: 0 }))
  })
  await expect(card).toHaveCount(0)
  await p.waitForTimeout(1200)
  const strokes = await p.evaluate(async () => {
    const papers = await window.api.listPapers()
    return (await window.api.loadLayer(papers[0].meta.id)).ink.strokes.length
  })
  expect(strokes).toBe(0)
})
