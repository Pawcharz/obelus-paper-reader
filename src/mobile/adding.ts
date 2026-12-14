import { addById, addFromFile, addReportForLater, fetchPdfForStub, type AddDeps } from '../shared/addPaper'
import type { AddOutcome, ManualDetails, PdfHints } from '../shared/api'
import { isHtmlFile, titleFromHtml } from '../shared/htmlReport'
import { Resolver, type Fetcher } from '../shared/lookup/resolve'
import { mapShortName } from '../shared/mapLogic'
import type { PaperEntry } from '../shared/types'
import { extractHints } from '../renderer/reader/pdf'
import type { MobileLibrary } from './library'
import { Incoming, isNative, LibraryFiles, type IncomingFile } from './platform/native'

/**
 * Adding and deleting papers on the phone, with the same code as the computer (shared/addPaper.ts).
 * Lookups and downloads go through the app (IncomingPlugin), which the web page cannot do itself.
 * HTML reports are kept as they are and wait for the computer to make their PDF.
 */

/** A web request through the app, answered as fetch would. */
const nativeFetch: Fetcher = async (url) => {
  const r = await Incoming.getText({ url })
  return new Response(r.text, { status: r.status })
}

const resolver = new Resolver(isNative() ? nativeFetch : (url) => fetch(url))

async function sha12(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource))
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 12)
}

function deps(lib: MobileLibrary): AddDeps {
  return {
    store: lib.papers,
    finder: resolver,
    hash: sha12,
    download: async (url) => (isNative() ? (await Incoming.downloadPdf({ url })).path : null),
    withMapName: async (entry: PaperEntry) => {
      if (entry.meta.short_name?.trim()) return entry
      const name = mapShortName(await lib.maps.list().catch(() => []), entry.meta.id)
      return name ? lib.papers.update(entry.meta.id, { short_name: name }) : entry
    }
  }
}

/** What a file turned out to be, before it is added: a report or a PDF no lookup found needs details. */
export type FileCheck =
  | { done: AddOutcome }
  | { needs: 'details'; file: IncomingFile; report: boolean; hints: PdfHints; title: string; authors: string[]; year: number | null }

const forget = (file: IncomingFile) => (isNative() ? LibraryFiles.remove({ path: file.path }).catch(() => undefined) : Promise.resolve())

/** A picked or shared file: a PDF is looked up and added; a report, or a PDF nothing was found for, needs its details. */
export async function addFile(lib: MobileLibrary, file: IncomingFile): Promise<FileCheck> {
  if (isHtmlFile(file.name) || /html/.test(file.mime ?? '')) {
    const html = await lib.fs.readText(file.path)
    const name = file.name.replace(/\.x?html?$/i, '')
    return { needs: 'details', file, report: true, hints: { firstPageText: '', titleGuess: '' }, title: titleFromHtml(html) || name, authors: [], year: new Date().getFullYear() }
  }
  const bytes = await lib.fs.readBytes(file.path)
  const hints = await extractHints(bytes)
  const r = await addFromFile(deps(lib), { path: file.path, bytes, name: file.name, hints })
  if (!r.ok && r.needsTitle) {
    return { needs: 'details', file, report: false, hints, title: r.titleGuess ?? '', authors: hints.authorsGuess ?? [], year: hints.yearGuess ?? null }
  }
  await forget(file)
  return { done: r }
}

/** Adds a file whose details the reader checked or typed. */
export async function addFileWithDetails(
  lib: MobileLibrary, check: Extract<FileCheck, { needs: 'details' }>, title: string, details: ManualDetails, shortName: string
): Promise<AddOutcome> {
  const { file } = check
  const bytes = await lib.fs.readBytes(file.path)
  const r = check.report
    ? await addReportForLater(deps(lib), { path: file.path, name: file.name, bytes, title, details })
    : await addFromFile(deps(lib), { path: file.path, bytes, name: file.name, hints: check.hints, title, details })
  if (r.ok && shortName && !r.existed) r.entry = await lib.papers.update(r.entry.meta.id, { short_name: shortName })
  await forget(file)
  return r
}

/** An arXiv ID or link, a DOI, or a title. */
export function addByText(lib: MobileLibrary, text: string, stubOnly = false): Promise<AddOutcome> {
  return addById(deps(lib), text, stubOnly)
}

/** Downloads the open PDF of a paper listed by title only. */
export function fetchPdf(lib: MobileLibrary, id: string): Promise<AddOutcome> {
  return fetchPdfForStub(deps(lib), id)
}

/** Shared text that is a link or an ID worth looking up: the first URL in it, or all of it. */
export function lookupTextFrom(text: string): string {
  const url = /https?:\/\/\S+/.exec(text)?.[0]
  return (url ?? text).trim()
}

const TRASH = 'Obelus trash'
const KEEP_DAYS = 30

/**
 * Deleting moves the paper's folder out of the library into "Obelus trash" at the top of the
 * phone's storage, which nothing syncs: FolderSync then deletes it on the computers (where it goes
 * to their own recycle bin). Folders there are named with the day they were deleted and are
 * removed after 30 days.
 */
export async function deletePaper(lib: MobileLibrary, entry: PaperEntry, storageRoot: string): Promise<string> {
  return toTrash(lib, await lib.papers.takePaperFolder(entry.meta.id), lib.fs.basename(entry.folder), storageRoot)
}

/** A reading map goes to the same trash, as "map <its file name>". */
export async function deleteMap(lib: MobileLibrary, id: string, storageRoot: string): Promise<string> {
  const file = lib.maps.fileOf(id)
  return toTrash(lib, file, `map ${lib.fs.basename(file)}`, storageRoot)
}

/** The top of the phone's shared storage, where the trash goes: outside the synced library. */
export async function phoneStorageRoot(lib: MobileLibrary): Promise<string> {
  return isNative() ? (await LibraryFiles.storageRoot()).path : lib.root.replace(/[\\/][^\\/]+$/, '')
}

async function toTrash(lib: MobileLibrary, from: string, name: string, storageRoot: string): Promise<string> {
  const fs = lib.fs
  const trash = fs.join(storageRoot, TRASH)
  const day = new Date().toISOString().slice(0, 10)
  let dest = fs.join(trash, `${day} ${name}`)
  for (let i = 2; await fs.exists(dest); i++) dest = fs.join(trash, `${day} ${name} ${i}`)
  await fs.mkdir(trash)
  await fs.rename(from, dest)
  await purgeTrash(lib, trash).catch(() => undefined)
  return `${TRASH}/${fs.basename(dest)}`
}

async function purgeTrash(lib: MobileLibrary, trash: string): Promise<void> {
  const cutoff = Date.now() - KEEP_DAYS * 86_400_000
  for (const item of await lib.fs.list(trash)) {
    const day = /^(\d{4}-\d{2}-\d{2}) /.exec(item.name)?.[1]
    if (day && Date.parse(day) < cutoff) await lib.fs.remove(lib.fs.join(trash, item.name))
  }
}
