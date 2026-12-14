import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { memoryFs } from './memoryFs'
import { PaperStore } from '../../src/shared/storage/paperStore'
import {
  addById, addFromFile, addReportForLater, fetchPdfForStub, looksLikePdf, TODO_REPORT_PDF, waitsForReportPdf, type AddDeps, type PaperFinder
} from '../../src/shared/addPaper'
import { lookupTextFrom } from '../../src/mobile/adding'
import type { ResolvedPaper } from '../../src/shared/types'

const ROOT = '/storage/emulated/0/Paper Library'
const PDF = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55])

const dreamer: ResolvedPaper = {
  title: 'Dream to Control: Learning Behaviors by Latent Imagination', authors: ['Danijar Hafner'], year: 2019,
  venue: 'ICLR', arxiv: '1912.01603', doi: '', url: 'https://arxiv.org/abs/1912.01603', pdfUrl: 'https://arxiv.org/pdf/1912.01603', source: 'arxiv'
}

async function setup(finder: Partial<PaperFinder> = {}, downloads = true) {
  const fs = memoryFs()
  const store = new PaperStore(ROOT, fs)
  await store.ensure('Personal', 'ws1')
  const asked: string[] = []
  let n = 0
  const d: AddDeps = {
    store,
    finder: {
      byArxivId: async (id) => { asked.push(`arxiv:${id}`); return finder.byArxivId ? finder.byArxivId(id) : null },
      byDoi: async (doi) => { asked.push(`doi:${doi}`); return finder.byDoi ? finder.byDoi(doi) : null },
      byTitle: async (t) => { asked.push(`title:${t}`); return finder.byTitle ? finder.byTitle(t) : null }
    },
    hash: async (data) => createHash('sha256').update(data).digest('hex').slice(0, 12),
    download: async () => {
      if (!downloads) return null
      const p = `/cache/download-${++n}.pdf`
      await fs.writeAtomic(p, PDF)
      return p
    },
    withMapName: async (e) => e
  }
  return { fs, store, d, asked }
}

describe('adding papers (shared by the computer and the phone)', () => {
  it('looks up an arXiv link and downloads its PDF into the library', async () => {
    const { fs, store, d } = await setup({ byArxivId: async () => dreamer })
    const r = await addById(d, 'https://arxiv.org/abs/1912.01603v2')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.entry.meta.id).toBe('arxiv:1912.01603')
    expect(r.entry.meta.has_pdf).toBe(true)
    expect(fs.files.get(`${r.entry.folder}/paper.pdf`)).toEqual(PDF)
    // The download was moved in, not left in the cache.
    expect([...fs.files.keys()].some((k) => k.startsWith('/cache/'))).toBe(false)
    expect((await store.refresh()).length).toBe(1)
  })

  it('lists a paper by title only when no open PDF downloads, and fills it in later', async () => {
    const { fs, d } = await setup({ byArxivId: async () => dreamer }, false)
    const r = await addById(d, '1912.01603')
    expect(r.ok && r.entry.meta.has_pdf).toBe(false)
    const later: AddDeps = { ...d, download: async () => { await fs.writeAtomic('/cache/x.pdf', PDF); return '/cache/x.pdf' } }
    const filled = await fetchPdfForStub(later, 'arxiv:1912.01603')
    expect(filled.ok && filled.entry.meta.has_pdf).toBe(true)
    expect(filled.ok && filled.entry.meta.id).toBe('arxiv:1912.01603')
  })

  it('says so when the lookup finds nothing', async () => {
    const { d } = await setup()
    const r = await addById(d, '10.1000/nothing')
    expect(r).toEqual({ ok: false, reason: 'No paper found for that ID.' })
  })

  it('looks a PDF file up by the arXiv ID on its first page, and copies it in', async () => {
    const { fs, d, asked } = await setup({ byArxivId: async () => dreamer })
    await fs.writeAtomic('/cache/dreamer.pdf', PDF)
    const r = await addFromFile(d, {
      path: '/cache/dreamer.pdf', bytes: PDF, name: 'dreamer.pdf',
      hints: { firstPageText: 'Published at ICLR arXiv:1912.01603v3 [cs.LG]', titleGuess: 'Dream to Control' }
    })
    expect(asked).toEqual(['arxiv:1912.01603'])
    expect(r.ok && r.entry.meta.title).toBe(dreamer.title)
    expect(fs.files.has('/cache/dreamer.pdf')).toBe(true)
  })

  it('asks for the details of a PDF nothing was found for, then adds it with them', async () => {
    const { fs, d } = await setup()
    await fs.writeAtomic('/cache/notes.pdf', PDF)
    const file = { path: '/cache/notes.pdf', bytes: PDF, name: 'notes.pdf', hints: { firstPageText: 'Lecture notes', titleGuess: 'Lecture notes' } }
    const first = await addFromFile(d, file)
    expect(first).toMatchObject({ ok: false, needsTitle: true, titleGuess: 'Lecture notes' })
    const r = await addFromFile(d, { ...file, title: 'RL lecture notes', details: { authors: ['A. Teacher'], year: 2024, url: '' } })
    expect(r.ok && r.entry.meta).toMatchObject({ title: 'RL lecture notes', authors: ['A. Teacher'], year: 2024, has_pdf: true })
  })

  it('keeps a report added on the phone for the computer to make its PDF', async () => {
    const { fs, store, d } = await setup()
    const html = new TextEncoder().encode('<html><head><title>Run 42</title></head><body>$x^2$</body></html>')
    await fs.writeAtomic('/cache/run42.html', html)
    const r = await addReportForLater(d, { path: '/cache/run42.html', name: 'run42.html', bytes: html, title: 'Run 42', details: { authors: [], year: 2026, url: '' } })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.entry.meta).toMatchObject({ has_pdf: false, original: 'original.html', todo: [TODO_REPORT_PDF] })
    expect(waitsForReportPdf(r.entry.meta)).toBe(true)
    expect(fs.files.get(`${r.entry.folder}/original.html`)).toEqual(html)
    // The mark survives a fresh read of the library (the computer's).
    const again = new PaperStore(ROOT, fs)
    expect(waitsForReportPdf((await again.get(r.entry.meta.id))!.meta)).toBe(true)
    // Adding the same report again is the same paper.
    const twice = await addReportForLater(d, { path: '/cache/run42.html', name: 'run42.html', bytes: html, title: 'Run 42 again' })
    expect(twice.ok && twice.existed).toBe(true)
    expect((await store.refresh()).length).toBe(1)
  })

  it('when the computer adds the same report, its PDF goes to the paper the phone added', async () => {
    const { fs, store, d } = await setup()
    const html = new TextEncoder().encode('<html><body>report</body></html>')
    await fs.writeAtomic('/cache/r.html', html)
    const phone = await addReportForLater(d, { path: '/cache/r.html', name: 'r.html', bytes: html, title: 'Report' })
    await fs.writeAtomic('/cache/r.pdf', PDF)
    const pc = await addFromFile(d, {
      path: '/cache/r.pdf', bytes: html, name: 'r.pdf', hints: { firstPageText: '', titleGuess: '' }, title: 'Report',
      original: { path: '/cache/r.html', name: 'r.html' }
    })
    expect(pc.ok && phone.ok && pc.entry.meta.id).toBe(phone.ok && phone.entry.meta.id)
    expect(pc.ok && pc.existed).toBe(false)
    expect(pc.ok && pc.entry.meta.has_pdf).toBe(true)
    expect(pc.ok && waitsForReportPdf(pc.entry.meta)).toBe(false)
    expect((await store.refresh()).length).toBe(1)
  })

  it('tells PDFs by their first bytes', () => {
    expect(looksLikePdf(PDF)).toBe(true)
    expect(looksLikePdf(new TextEncoder().encode('<html>'))).toBe(false)
  })

  it('takes the link out of shared text', () => {
    expect(lookupTextFrom('Look at this https://arxiv.org/abs/2301.04104 cool')).toBe('https://arxiv.org/abs/2301.04104')
    expect(lookupTextFrom('  Mastering Diverse Domains through World Models ')).toBe('Mastering Diverse Domains through World Models')
  })
})
