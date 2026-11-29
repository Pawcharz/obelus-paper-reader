import type { PaperEntry } from '../../shared/types'
import type { RebuildResult } from '../../shared/api'
import { DocPage, RebuildEntry, planRebuild, rebuildLayer, remapNoteLinks } from '../../shared/reportRebuild'
import { PdfDoc, cropRegion, loadPageData, openPdf, pageSizes } from '../reader/pdf'

/** What a rebuild did, for the result box. */
export interface RebuildOutcome {
  entry: PaperEntry
  pagesBefore: number
  pagesAfter: number
  /** One list per person with notes on the paper; `mine` marks the reader's own. */
  people: { person: string; mine: boolean; entries: RebuildEntry[] }[]
  /** Side-note links whose page number changed, and quotes that links point at but the new PDF does not have. */
  linksChanged: number
  linksLost: string[]
  /** The folder the paper as it was is kept in. */
  backup: string
}

async function pagesOf(doc: PdfDoc): Promise<DocPage[]> {
  const sizes = await pageSizes(doc)
  const pages: DocPage[] = []
  for (let i = 0; i < doc.numPages; i++) pages.push({ ...sizes[i], words: (await loadPageData(doc, i)).words })
  return pages
}

/**
 * Turns a report's kept HTML into a PDF again and carries everything written on the old PDF over
 * to it. The main process converts and, at the end, swaps the files; the words of both PDFs are
 * read here, as the reader reads them, so marks land on the same word boxes the reader draws.
 */
export async function rebuildReport(paperId: string, progress: (label: string) => void): Promise<{ ok: true; outcome: RebuildOutcome } | { ok: false; reason: string }> {
  progress('Turning the HTML report into a PDF again')
  const start = await window.api.rebuildStart(paperId)
  if (!start.ok) return start
  let oldDoc: PdfDoc | null = null
  let newDoc: PdfDoc | null = null
  try {
    progress('Reading the old and the new PDF')
    // Copies: PDF.js takes the bytes it is given away.
    oldDoc = await openPdf(new Uint8Array(start.oldPdf))
    newDoc = await openPdf(new Uint8Array(start.newPdf))
    if (newDoc.numPages === 0) throw new Error('The new PDF has no pages.')
    const plan = planRebuild(await pagesOf(oldDoc), await pagesOf(newDoc))

    progress('Moving your marks and notes to the new PDF')
    const info = await window.api.rebuildInfo(paperId)
    const result: RebuildResult = { layers: [], notes: [], pictures: [], report: null }
    const people: RebuildOutcome['people'] = []
    for (const { person, layer } of start.layers) {
      const moved = rebuildLayer(plan, layer)
      result.layers.push({ person, layer: moved.layer })
      people.push({ person, mine: person === info.me, entries: moved.entries })
      for (const p of moved.pictures) {
        try {
          result.pictures.push({ relative: `people/${person}/${p.image}`, png: await cropRegion(newDoc, p.page, p.rect) })
        } catch {
          /* the old picture stays */
        }
      }
    }
    let linksChanged = 0
    const linksLost: string[] = []
    for (const note of start.notes) {
      const r = remapNoteLinks(plan, note.text)
      linksChanged += r.changed
      linksLost.push(...r.lost)
      if (r.body !== note.text) result.notes.push({ relative: note.relative, text: r.body })
    }
    const summary = { pagesBefore: plan.oldPages.length, pagesAfter: plan.newPages.length, people, linksChanged, linksLost }
    result.report = { made: new Date().toISOString(), ...summary }

    progress('Saving, with the old version kept')
    const done = await window.api.rebuildCommit(start.token, result)
    if (!done.ok) return done
    return { ok: true, outcome: { entry: done.entry, ...summary, backup: done.backup } }
  } catch (e) {
    await window.api.rebuildCancel(start.token).catch(() => undefined)
    return { ok: false, reason: `The report could not be rebuilt, and nothing was changed. ${(e as Error).message}` }
  } finally {
    void oldDoc?.loadingTask.destroy().catch(() => undefined)
    void newDoc?.loadingTask.destroy().catch(() => undefined)
  }
}
