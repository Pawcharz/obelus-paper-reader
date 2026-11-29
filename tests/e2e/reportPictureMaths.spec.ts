import { expect, test } from '@playwright/test'
import { existsSync, promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fixtures, launch, Launched } from './helpers'

// Equations in an HTML report that come with no LaTeX are read from their picture by the local
// handwriting model, and get a LaTeX text layer like the rest (issue #6). Needs the model, as the lab
// set it up (or downloaded into the app): skipped where it is missing.

const lab = join(homedir(), 'code')
const hasModel = existsSync(join(lab, 'vlm-models', 'qwen3.5-4b', 'model-Q4_K_M.gguf')) &&
  existsSync(join(lab, 'math-ink-demo', 'llama', process.platform === 'win32' ? 'llama-server.exe' : 'llama-server'))

async function pdfText(path: string): Promise<string> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await fs.readFile(path)) }).promise
  const parts: string[] = []
  for (let p = 1; p <= doc.numPages; p++) {
    for (const item of (await (await doc.getPage(p)).getTextContent()).items) if ('str' in item) parts.push(item.str)
  }
  await doc.cleanup()
  return parts.join(' ').replace(/\s+/g, ' ').replace(/ ?¦/g, '')
}

let run: Launched
test.skip(!hasModel, 'needs the local handwriting model')
test.beforeAll(async () => {
  run = await launch()
})
test.afterAll(async () => {
  await run?.close()
})

test('equations with no LaTeX are read from their picture; an empty picture is not', async () => {
  test.setTimeout(300000)
  const file = join(fixtures, 'reports', 'picture-maths.html')

  // Off: no text over them.
  const off = await run.page.evaluate((p) => window.api.convertHtml(p), file)
  if (!off.ok) throw new Error(off.reason)
  expect(await pdfText(off.pdfPath)).not.toContain('$')

  await run.page.evaluate(() => window.api.updateSettings({ readMathPictures: true }))
  const on = await run.page.evaluate((p) => window.api.convertHtml(p), file)
  if (!on.ok) throw new Error(on.reason)
  const t = await pdfText(on.pdfPath)
  // In its sentence, and the display equation on its own; spacing as the model writes it.
  const flat = t.replace(/ /g, '')
  expect(flat).toMatch(/Energyis\$E=mc\^\{?2\}?\$forabodyatrest\./)
  expect(flat).toMatch(/\$\$x\^\{?2\}?\+y\^\{?2\}?=1\$\$/)
  // The SVG drew its symbols as characters: printed as a picture, so only the LaTeX is text.
  expect(t).not.toMatch(/x 2 \+ y 2/)
  // Two equations read, the empty placeholder not.
  expect(t.split('$').length - 1).toBe(6)
  expect(t).toContain('Plain text after the maths.')
})
