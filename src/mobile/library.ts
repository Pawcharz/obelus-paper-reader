import { PaperStore } from '../shared/storage/paperStore'
import { MapStore } from '../shared/storage/mapStore'
import type { LibraryFs } from '../shared/storage/fs'
import { readJson } from '../shared/storage/fs'
import type { Annotations, IdentityInfo, Layer, LayerOwner, PaperEntry, PaperMeta, SideNote } from '../shared/types'
import { SCHEMA_VERSION } from '../shared/types'
import type { Answer } from '../shared/answers'
import type { PenLayer } from './reader/penLogic'

/**
 * The library as the phone uses it: the same stores as the desktop (shared/storage), on the
 * platform's file access. Every change to the notes is made on the file as it is now, read again
 * just before writing, so edits that arrived through FolderSync in the meantime are kept.
 */
export class MobileLibrary {
  readonly papers: PaperStore
  readonly maps: MapStore

  constructor(
    readonly root: string,
    readonly fs: LibraryFs,
    readonly authorId: string
  ) {
    this.papers = new PaperStore(root, fs)
    this.maps = new MapStore(root, fs)
  }

  /** Whether the folder looks like an Obelus library (it has papers/ or workspace.json). */
  static async looksLikeLibrary(fs: LibraryFs, root: string): Promise<boolean> {
    return (await fs.exists(fs.join(root, 'papers'))) || (await fs.exists(fs.join(root, 'workspace.json')))
  }

  async workspaceName(): Promise<string> {
    const ws = await readJson<{ name?: string }>(this.fs, this.fs.join(this.root, 'workspace.json')).catch(() => null)
    return ws?.name || this.fs.basename(this.root)
  }

  listPapers(): Promise<PaperEntry[]> {
    return this.papers.refresh()
  }

  search(query: string): Promise<string[]> {
    return this.papers.search(query, this.authorId)
  }

  updatePaper(id: string, patch: Partial<PaperMeta>): Promise<PaperEntry> {
    return this.papers.update(id, patch)
  }

  async readPdf(entry: PaperEntry): Promise<Uint8Array> {
    return this.fs.readBytes(this.papers.pdfPath(entry))
  }

  /** Every identity with notes in the library, newest first. */
  owners(): Promise<LayerOwner[]> {
    return this.papers.layerOwners(this.authorId)
  }

  /** Names of the account identities, as the computers signed in to them wrote them down. */
  identities(): Promise<Record<string, IdentityInfo>> {
    return this.papers.identities().catch(() => ({}))
  }

  /** This phone's notes on a paper. */
  async myAnnotations(paperId: string): Promise<Annotations> {
    return (await this.papers.loadLayer(paperId, this.authorId)).annotations
  }

  /** The other identities' notes on a paper, read only. */
  async otherLayers(paperId: string): Promise<{ person: string; layer: Layer }[]> {
    return (await this.papers.loadAllLayers(paperId)).filter((l) => l.person !== this.authorId)
  }

  /**
   * Changes this phone's notes: the file is read again, `change` is applied to it, and it is
   * written back. Returns the notes as saved.
   */
  async changeAnnotations(paperId: string, change: (a: Annotations) => void): Promise<Annotations> {
    const current = await this.myAnnotations(paperId).catch(
      (): Annotations => ({ schema: SCHEMA_VERSION, paperId, authorId: this.authorId, targets: [], marginNotes: [] })
    )
    const next: Annotations = structuredClone(current)
    next.authorId = this.authorId
    next.paperId = paperId
    change(next)
    await this.papers.saveAnnotations(paperId, this.authorId, next)
    return next
  }

  /** Changes this phone's notes and ink together, on the files as they are now (pen mode). */
  async changeLayer(paperId: string, change: (l: PenLayer) => void): Promise<PenLayer> {
    const current = await this.papers.loadLayer(paperId, this.authorId).catch(() => null)
    const next: PenLayer = {
      annotations: structuredClone(current?.annotations ?? { schema: SCHEMA_VERSION, paperId, authorId: this.authorId, targets: [], marginNotes: [] }),
      strokes: structuredClone(current?.ink.strokes ?? [])
    }
    next.annotations.authorId = this.authorId
    next.annotations.paperId = paperId
    change(next)
    await this.papers.saveLayer(paperId, this.authorId, {
      annotations: next.annotations,
      ink: { schema: SCHEMA_VERSION, paperId, authorId: this.authorId, strokes: next.strokes }
    })
    return next
  }

  listSideNotes(paperId: string): Promise<SideNote[]> {
    return this.papers.listSideNotes(paperId)
  }

  createSideNote(paperId: string, title: string, body = ''): Promise<SideNote> {
    return this.papers.createSideNote(paperId, this.authorId, { title, body })
  }

  saveSideNote(note: SideNote): Promise<void> {
    return this.papers.saveSideNote(note)
  }

  deleteSideNote(path: string): Promise<void> {
    return this.papers.removeSideNote(path)
  }

  listAnswers(paperId: string): Promise<Answer[]> {
    return this.papers.listAnswers(paperId, this.authorId)
  }
}
