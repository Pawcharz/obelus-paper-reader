import type { Answer } from './answers'
import type { LayerSave } from './layerDelta'
import {
  Account,
  AppSettings,
  LayerOwner,
  Layer,
  PaperEntry,
  PaperMeta,
  PreviewItem,
  PreviewOutcome,
  ReadingMap,
  RecognitionResult,
  ModelPackId,
  DoubtfulWord,
  ModelStatus,
  SideNote,
  UsageEvent,
  Workspace
} from './types'

export type AddToMapOutcome =
  | { ok: true; title: string; mapName: string; already: boolean }
  | { ok: false; reason: string }

export type AddOutcome =
  | { ok: true; entry: PaperEntry; existed?: boolean }
  | { ok: false; reason: string; needsTitle?: boolean; titleGuess?: string }

export interface PdfHints {
  firstPageText: string
  titleGuess: string
  /** From the PDF's own details and first page, for the reader to check when no lookup finds it. */
  authorsGuess?: string[]
  yearGuess?: number | null
}

/** Details typed or checked by the reader for a paper no lookup found. */
export interface ManualDetails {
  authors: string[]
  year: number | null
  url: string
}

export interface AccountStatus {
  account: Account | null
  /** Whose notes are shown: the account's while signed in, else this computer's own. */
  authorId: string
  computerAuthorId: string
  /** Whether this copy of the app has a Google client to sign in with. */
  googleConfigured: boolean
  /** Where a google-oauth.json file sets one up. */
  googleClientFile: string
}

export type SignInOutcome =
  | { ok: true; settings: AppSettings; merged: number }
  | { ok: false; reason: string }

/** What the Library needs to offer "Rebuild from the HTML report" and "Restore the previous version" for a paper. */
export interface RebuildInfo {
  /** The paper was made from an HTML report, and that report is still in its folder. */
  hasOriginal: boolean
  /** Why it cannot be rebuilt, when it cannot. */
  reason?: string
  /** Everyone with marks or notes on this paper, as folder names under people/. */
  people: string[]
  /** Whose notes are shown on this computer. */
  me: string
  /** The newest kept version, which "Restore the previous version" puts back. */
  previous: { name: string; made: string; kind: 'rebuild' | 'restore' } | null
}

/** A report converted again, with everything needed to carry the notes over to the new PDF. */
export type RebuildStart =
  | {
      ok: true
      token: string
      oldPdf: Uint8Array
      newPdf: Uint8Array
      layers: { person: string; layer: Layer }[]
      /** Side notes as their whole files, by path relative to the paper's folder. */
      notes: { relative: string; text: string }[]
    }
  | { ok: false; reason: string }

/** The notes as carried over, to be written together with the new PDF. */
export interface RebuildResult {
  layers: { person: string; layer: Layer }[]
  /** Only the side notes that changed. */
  notes: { relative: string; text: string }[]
  /** Region pictures taken again from the new PDF, by path relative to the paper's folder. */
  pictures: { relative: string; png: Uint8Array }[]
  /** What happened to each mark and note, kept beside the backup for later reading. */
  report: unknown
}

export type RebuildCommit = { ok: true; backup: string; entry: PaperEntry } | { ok: false; reason: string }

/**
 * A note's text as an agent read it from the ink, in `people/<id>/fixes/<anything>.md` with
 * `about: note:<id>` and the text as the body. The app applies it as an ordinary edit and deletes
 * the file, so nothing but the app ever writes annotations.json, open or closed.
 */
export interface NoteFix {
  path: string
  noteId: string
  text: string
}

export type ChangeEvent =
  /** A side note, an answer or a note fix of the paper in `folder` was added, changed or removed. */
  | { kind: 'notes'; folder: string }
  | { kind: 'papers' }
  | { kind: 'maps' }

/** Everything the interface can ask of the main process. */
export interface Api {
  getSettings(): Promise<AppSettings>
  updateSettings(patch: Partial<AppSettings>): Promise<AppSettings>
  pickFolder(): Promise<string | null>
  defaultLibraryPath(): Promise<string>
  addWorkspace(path: string, name: string): Promise<Workspace>
  setActiveWorkspace(id: string): Promise<void>

  accountStatus(): Promise<AccountStatus>
  /** Opens Google's sign-in in the browser and waits for it; this computer's notes join the account's. */
  signInWithGoogle(): Promise<SignInOutcome>
  cancelSignIn(): Promise<void>
  /** Back to this computer's own identity. The account's notes stay in the library, under its id. */
  signOut(): Promise<AppSettings>
  /** Every identity with notes in the library: one per computer used signed out, one per account. */
  listLayerOwners(): Promise<LayerOwner[]>
  /** Moves those identities' notes into the current one's; returns how many papers had some. */
  mergeLayers(authorIds: string[]): Promise<number>

  listPapers(): Promise<PaperEntry[]>
  searchPapers(query: string): Promise<string[]>
  updatePaper(id: string, patch: Partial<PaperMeta>): Promise<PaperEntry>
  readPdf(id: string): Promise<Uint8Array>
  pathForFile(file: File): string
  pickPdf(): Promise<string | null>
  /**
   * Adds a paper from a PDF file. For an HTML report, `path` is the PDF convertHtml made and
   * `originalHtml` the report, which is kept beside it; a title must then be given.
   */
  addPaperFromFile(path: string, hints: PdfHints, title?: string, details?: ManualDetails, originalHtml?: string): Promise<AddOutcome>
  /** Turns an HTML report into a PDF in the cache, ready for addPaperFromFile. */
  convertHtml(path: string): Promise<{ ok: true; pdfPath: string; titleGuess: string } | { ok: false; reason: string }>
  /** Whether a paper can be rebuilt from its HTML report, who wrote on it, and the version to go back to. */
  rebuildInfo(id: string): Promise<RebuildInfo>
  /** Turns the kept HTML report into a PDF again and hands back both PDFs and everything written on the old one. Changes nothing. */
  rebuildStart(id: string): Promise<RebuildStart>
  /** Keeps the paper as it is in a dated backup folder, then puts the new PDF and the moved notes in its place: all or nothing. */
  rebuildCommit(token: string, result: RebuildResult): Promise<RebuildCommit>
  /** Drops a rebuild that was started and not finished. */
  rebuildCancel(token: string): Promise<void>
  /** Puts the newest kept version back, keeping the paper as it is now as a version of its own. */
  restorePrevious(id: string): Promise<{ ok: true; made: string } | { ok: false; reason: string }>
  /** Opens the HTML report a paper was made from, in the default browser. */
  openOriginal(id: string): Promise<void>
  addPaperById(text: string, stubOnly?: boolean): Promise<AddOutcome>
  fetchPdfForStub(id: string): Promise<AddOutcome>
  /** Makes the PDF of an HTML report added on the phone, which waits for it (shared/addPaper.ts). */
  makeReportPdf(id: string): Promise<AddOutcome>
  readFileBytes(path: string): Promise<Uint8Array>

  loadLayer(paperId: string): Promise<Layer>
  /**
   * Saves the notes. The ink goes whole once, then as changes against the last save (shared/layerDelta.ts);
   * needFull asks for the whole ink again (the main process lost track, after a restart say).
   */
  saveLayer(paperId: string, save: LayerSave): Promise<{ needFull?: boolean } | void>
  saveRegionImage(paperId: string, targetId: string, png: Uint8Array): Promise<string>

  listSideNotes(paperId: string): Promise<SideNote[]>
  createSideNote(paperId: string, init: { title?: string }): Promise<SideNote>
  saveSideNote(note: SideNote): Promise<void>
  deleteSideNote(path: string): Promise<void>
  /** Answers and comments an agent attached to this paper's margin notes and marks (shared/answers.ts). */
  listAnswers(paperId: string): Promise<Answer[]>
  /** Moves an answer's file to the Recycle Bin. */
  deleteAnswer(path: string): Promise<void>
  /** Text an agent set for handwritten notes, waiting to be applied (people/<id>/fixes/*.md). */
  listNoteFixes(paperId: string): Promise<NoteFix[]>
  /** Deletes fix files once their text is in the notes. */
  removeNoteFixes(paths: string[]): Promise<void>
  deletePaper(id: string): Promise<void>

  listRecognizers(): Promise<string[]>
  recognize(lines: number[][][], hints?: { vocabulary: string[]; preferred: string }): Promise<RecognitionResult>
  /** Whether words the text reader could not read get a second opinion: on in Settings and the handwriting model is there (Windows). */
  wordCheckReady(): Promise<boolean>
  /**
   * Asks the local handwriting model about words that are not real words (see shared/wordCheck.ts).
   * `lines` as given to `recognize`; `alternatives[i]` the other readings of words[i]. Returns the
   * words to replace: none when it is off, the model is missing, or it has nothing better.
   */
  checkWords(lines: number[][][], words: DoubtfulWord[], alternatives: string[][], vocabulary: string[]): Promise<{ index: number; from: string; to: string; ms: number }[]>
  /** Reads a PNG (data: URL) of handwritten maths with the local maths model; LaTeX after cleanup. */
  recognizeMath(image: string): Promise<{ ok: boolean; latex: string; raw: string; ms: number; error?: string; missing?: boolean }>
  /** Whether maths inside notes is found and read: switched on in Settings and the maths model is there. */
  mathReady(): Promise<boolean>
  /**
   * The reader is erasing, dragging, scrolling or zooming: local model requests wait until it has
   * been still for a moment, so what is on screen keeps up with the pen (main/recognition/modelGate.ts).
   */
  interacting(): Promise<void>
  /** The local models offered on this system (none on macOS), with their download state. */
  listModels(): Promise<ModelStatus[]>
  /** Downloads a model (only after the user said yes); resolves when it is ready or failed. */
  downloadModel(id: ModelPackId): Promise<{ ok: boolean; error?: string }>
  cancelModelDownload(id: ModelPackId): Promise<void>
  removeModel(id: ModelPackId): Promise<void>
  /** Download progress and every other change of a model's state. */
  onModels(listener: (status: ModelStatus) => void): () => void

  previewReference(text: string): Promise<PreviewOutcome>
  readPreview(previewId: string): Promise<Uint8Array>
  addPreview(preview: PreviewItem, citingPaperId: string, fromMapId: string): Promise<AddOutcome>
  searchWeb(text: string): Promise<void>
  /** Adds a cited paper to the map as a suggestion, without a preview. */
  addReferenceToMap(text: string, citingPaperId: string, fromMapId: string): Promise<AddToMapOutcome>
  openExternal(url: string): Promise<void>
  /** Appends to the usage log; ignored while logging is off in the settings. */
  logUsage(events: UsageEvent[]): Promise<void>
  /**
   * Appends to the performance log (<userData>/logs/perf-*.jsonl), always on: frame counts per activity and
   * slow stretches with what filled them (renderer/perf.ts). The main process adds model activity.
   */
  logPerf(records: Array<Record<string, unknown> & { ms: number; type: string }>): Promise<void>
  usageLogFolder(): Promise<string>
  openUsageLogFolder(): Promise<void>

  listMaps(): Promise<ReadingMap[]>
  createMap(name: string): Promise<ReadingMap>
  saveMap(map: ReadingMap): Promise<void>
  removeMap(id: string): Promise<void>

  onChange(listener: (event: ChangeEvent) => void): () => void
}
