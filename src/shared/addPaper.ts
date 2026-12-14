import type { AddOutcome, ManualDetails, PdfHints } from './api'
import { findArxivId, findDoi, paperIdFor } from './ids'
import type { PaperStore } from './storage/paperStore'
import type { PaperEntry, PaperMeta, ResolvedPaper } from './types'

/**
 * Adding papers, the same on the computer and on the phone: by arXiv ID, DOI or title, or from a
 * PDF file, or an HTML report. What differs between the two is passed in (AddDeps).
 */

export type NewMeta = Pick<PaperMeta, 'id' | 'title' | 'authors' | 'year' | 'venue' | 'arxiv' | 'doi' | 'url'>

/** How papers are found online: shared/lookup/resolve.ts's Resolver. */
export interface PaperFinder {
  byArxivId(id: string): Promise<ResolvedPaper | null>
  byDoi(doi: string): Promise<ResolvedPaper | null>
  byTitle(title: string): Promise<ResolvedPaper | null>
}

export interface AddDeps {
  store: PaperStore
  finder: PaperFinder
  /** The first 12 hex digits of the SHA-256 of the bytes (or of the text's UTF-8). */
  hash(data: Uint8Array | string): Promise<string>
  /** Downloads a PDF to a temporary file and returns its path, or null when it is not a PDF or fails. */
  download(url: string): Promise<string | null>
  /** Gives a paper that just entered the library the short name a map box gave it. */
  withMapName(entry: PaperEntry): Promise<PaperEntry>
}

/** Whether the bytes are a PDF: "%PDF" near the start. */
export function looksLikePdf(bytes: Uint8Array): boolean {
  const head = bytes.subarray(0, 1024)
  for (let i = 0; i + 3 < head.length; i++) {
    if (head[i] === 0x25 && head[i + 1] === 0x50 && head[i + 2] === 0x44 && head[i + 3] === 0x46) return true
  }
  return false
}

export async function metaFromResolved(p: ResolvedPaper, hash: AddDeps['hash'], localHash = ''): Promise<NewMeta> {
  // A paper with neither identifier still needs an ID of its own.
  const h = localHash || (await hash(p.title))
  return {
    id: paperIdFor(p.arxiv, p.doi, h),
    title: p.title,
    authors: p.authors,
    year: p.year,
    venue: p.venue,
    arxiv: p.arxiv,
    doi: p.doi,
    url: p.url
  }
}

/** Work a paper waits for that only the computer can do. */
export const TODO_REPORT_PDF = 'report-pdf'

export interface FileToAdd {
  /** Where the PDF is now; copied into the library, never moved. */
  path: string
  /** Its bytes, for the paper's ID; or the report's, for a report. */
  bytes: Uint8Array
  /** Its file name, which may hold an arXiv ID. */
  name: string
  hints: PdfHints
  /** Set when the reader checked or typed the details (no lookup then). */
  title?: string
  details?: ManualDetails
  /** For a report: the HTML file the PDF was made from, copied in beside it. */
  original?: { path: string; name: string }
}

function manualMeta(id: string, title: string, details?: ManualDetails): NewMeta {
  return { id, title, authors: details?.authors ?? [], year: details?.year ?? null, venue: '', arxiv: '', doi: '', url: details?.url ?? '' }
}

/** A PDF file, or a report with the PDF made from it: looked up online unless the details are given. */
export async function addFromFile(d: AddDeps, f: FileToAdd): Promise<AddOutcome> {
  const st = d.store
  // A report's PDF differs with every conversion, so the report itself decides which paper it is.
  const hash = await d.hash(f.bytes)
  if (f.original) {
    // Reports are not looked up online: a title search could match an unrelated published paper.
    if (!f.title) return { ok: false, reason: 'A report needs a title.', needsTitle: true, titleGuess: f.hints.titleGuess }
    const meta = manualMeta(paperIdFor('', '', hash), f.title, f.details)
    const before = await st.get(meta.id)
    // Added on the phone first and waiting for its PDF: this is it, not a second copy.
    const waited = !!before && waitsForReportPdf(before.meta)
    let entry = await st.add({ meta, pdf: { path: f.path, move: true } })
    if (!before) entry = await st.addOriginal(entry.meta.id, f.original.path, /\.htm$/i.test(f.original.name) ? 'original.htm' : 'original.html')
    if (waited) entry = await st.update(entry.meta.id, { todo: (entry.meta.todo ?? []).filter((t) => t !== TODO_REPORT_PDF) })
    return { ok: true, entry, existed: !!before && !waited }
  }
  if (f.title) {
    const entry = await st.add({ meta: manualMeta(paperIdFor('', '', hash), f.title, f.details), pdf: { path: f.path, move: false } })
    return { ok: true, entry }
  }
  const text = f.hints.firstPageText
  let found: ResolvedPaper | null = null
  try {
    const arxiv = findArxivId(text) || findArxivId(f.name.replace(/\.pdf$/i, ''))
    if (arxiv) found = await d.finder.byArxivId(arxiv)
    const doi = findDoi(text)
    if (!found && doi) found = await d.finder.byDoi(doi)
    if (!found && f.hints.titleGuess) found = await d.finder.byTitle(f.hints.titleGuess)
  } catch {
    /* offline or a service is down: ask for the title */
  }
  if (!found) return { ok: false, reason: 'No details found for this PDF.', needsTitle: true, titleGuess: f.hints.titleGuess }
  const meta = await metaFromResolved(found, d.hash, hash)
  const existed = !!(await st.get(meta.id))?.meta.has_pdf
  const entry = await d.withMapName(await st.add({ meta, pdf: { path: f.path, move: false } }))
  return { ok: true, entry, existed }
}

/** An arXiv ID or link, a DOI, or a title: looked up, and its open PDF downloaded when there is one. */
export async function addById(d: AddDeps, text: string, stubOnly = false): Promise<AddOutcome> {
  const st = d.store
  let found: ResolvedPaper | null = null
  try {
    const arxiv = findArxivId(text)
    const doi = findDoi(text)
    if (arxiv) found = await d.finder.byArxivId(arxiv)
    else if (doi) found = await d.finder.byDoi(doi)
    else if (text.trim().split(/\s+/).length >= 3) found = await d.finder.byTitle(text.trim())
  } catch {
    return { ok: false, reason: 'The lookup failed. Check the connection and try again.' }
  }
  if (!found) return { ok: false, reason: 'No paper found for that ID.' }
  const meta = await metaFromResolved(found, d.hash)
  const prior = await st.get(meta.id)
  if (prior && (prior.meta.has_pdf || stubOnly)) return { ok: true, entry: prior, existed: true }
  const tmp = stubOnly || !found.pdfUrl ? null : await d.download(found.pdfUrl)
  const entry = await d.withMapName(await st.add(tmp ? { meta, pdf: { path: tmp, move: true } } : { meta }))
  return { ok: true, entry }
}

/** Finds and downloads the open PDF of a paper added without one. */
export async function fetchPdfForStub(d: AddDeps, id: string): Promise<AddOutcome> {
  const st = d.store
  const entry = await st.get(id)
  if (!entry) return { ok: false, reason: 'Paper not found.' }
  let found: ResolvedPaper | null = null
  try {
    if (entry.meta.arxiv) found = await d.finder.byArxivId(entry.meta.arxiv)
    else if (entry.meta.doi) found = await d.finder.byDoi(entry.meta.doi)
    else found = await d.finder.byTitle(entry.meta.title)
  } catch {
    /* reported below */
  }
  const tmp = found?.pdfUrl ? await d.download(found.pdfUrl) : null
  if (!found || !tmp) return { ok: false, reason: 'No open PDF found' }
  // Keeps the stub's own ID, so it is filled in and not duplicated.
  const updated = await d.withMapName(await st.add({ meta: { ...(await metaFromResolved(found, d.hash)), id }, pdf: { path: tmp, move: true } }))
  return { ok: true, entry: updated }
}

/**
 * An HTML report added where it cannot be turned into a PDF (the phone): kept as it is, with a
 * note that the computer should make its PDF (TODO_REPORT_PDF). Its ID is the report's, as when
 * the computer adds it, so the two never become two papers.
 */
export async function addReportForLater(
  d: Pick<AddDeps, 'store' | 'hash'>,
  report: { path: string; name: string; bytes: Uint8Array; title: string; details?: ManualDetails }
): Promise<AddOutcome> {
  const st = d.store
  const meta = manualMeta(paperIdFor('', '', await d.hash(report.bytes)), report.title, report.details)
  const prior = await st.get(meta.id)
  if (prior) return { ok: true, entry: prior, existed: true }
  const entry = await st.add({ meta })
  await st.addOriginal(entry.meta.id, report.path, /\.htm$/i.test(report.name) ? 'original.htm' : 'original.html')
  return { ok: true, entry: await st.update(entry.meta.id, { todo: [TODO_REPORT_PDF] }) }
}

/** Whether a paper still waits for the computer to make its PDF from its report. */
export function waitsForReportPdf(meta: Pick<PaperMeta, 'todo' | 'has_pdf' | 'original'>): boolean {
  return !meta.has_pdf && !!meta.original && (meta.todo ?? []).includes(TODO_REPORT_PDF)
}
