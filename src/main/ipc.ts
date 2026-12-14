import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { resourcePath } from './resourcePath'
import { folderMovedOnce } from './appFolders'
import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { freemem, homedir } from 'node:os'
import { basename, join } from 'node:path'
import chokidar, { FSWatcher } from 'chokidar'
import type { AddOutcome, AddToMapOutcome, ChangeEvent, ManualDetails, PdfHints, RebuildCommit, RebuildInfo, RebuildResult, RebuildStart, SignInOutcome } from '../shared/api'
import {
  Annotations,
  AppSettings,
  InkFile,
  Layer,
  PaperEntry,
  PaperMeta,
  PreviewItem,
  PreviewOutcome,
  ReadingMap,
  ResolvedPaper,
  SideNote,
  Workspace,
  UsageEvent,
  ModelPackId,
  SCHEMA_VERSION
} from '../shared/types'
import { findArxivId, findDoi, newId, paperIdFor, safeSegment } from '../shared/ids'
import { mapContains, mapShortName, suggestReferenceEdge } from '../shared/mapLogic'
import { SettingsStore } from './settings'
import { gatherLogs, pruneLogs, UsageLog } from './usageLog'
import { DEV_BUILD } from '../shared/build'
import { PaperStore } from './storage/paperStore'
import { MapStore } from './storage/mapStore'
import { exists, readJson, writeAtomic } from './storage/atomic'
import { FileChange, fingerprint, keepVersion, layerFolders, listVersions, paperFiles, replaceFiles, restoreVersion, versionDir } from './storage/paperVersions'
import { NullEngine, RecognitionEngine, recognizerChoice } from './recognition/engine'
import { WindowsInkEngine } from './recognition/windowsInk'
import { MathEngine } from './recognition/mathEngine'
import { modelGate } from './recognition/modelGate'
import { applyInkChanges, type LayerSave } from '../shared/layerDelta'
import { VlmEngine } from './recognition/vlmEngine'
import { WordChecker } from './recognition/wordChecker'
import type { DoubtfulWord } from '../shared/wordCheck'
import { labFiles, ModelMissingError, ModelStore } from './models/store'
import { MODEL_PACKS, packsFor } from './models/catalog'
import { Fetcher, defaultFetcher, Resolver } from '../shared/lookup/resolve'
import { titleSimilarity } from '../shared/lookup/refText'
import { purgeCache, touch } from './cache'
import { fakeFetcher } from './lookup/fakeFetcher'
import { writeAgentGuide } from './agentGuide'
import { htmlToPdf, ReadMathPicture } from './htmlToPdf'
import { cleanPrintedLatex, PRINTED_MATH_PROMPT } from '../shared/reportMath'
import { isHtmlFile } from '../shared/htmlReport'
import { googleClient, googleClientFile } from './auth/config'
import { addById, addFromFile, fetchPdfForStub, looksLikePdf, metaFromResolved, TODO_REPORT_PDF, waitsForReportPdf, type AddDeps } from '../shared/addPaper'
import { SignInHandle, signInWithGoogle } from './auth/google'
import { accountAuthorId, currentAuthorId } from '../shared/account'

const PURGE_INTERVAL_MS = 6 * 60 * 60 * 1000
/** Free memory a word check needs before it may load the handwriting model (about 3.5 GB) and leave room. */
const WORD_CHECK_LOAD_FREE_BYTES = 5 * 1024 ** 3

function previewsDir(): string {
  // Windows: %LOCALAPPDATA%\Obelus (PaperReader before 0.3.1, moved once). Elsewhere inside the settings folder.
  const local = process.env.LOCALAPPDATA
  const base = process.env.PAPER_READER_CACHE ?? (local ? folderMovedOnce(local, 'PaperReader', 'Obelus') : join(app.getPath('userData'), 'PaperReader'))
  return join(base, 'previews')
}

/** Deleting never destroys: files go to the Recycle Bin, where they can be restored. */
async function trash(path: string): Promise<void> {
  await shell.trashItem(path)
}

export async function registerIpc(getWindow: () => BrowserWindow | null): Promise<() => void> {
  const settings = new SettingsStore(app.getPath('userData'))
  // Both logs, usage (usage-*.jsonl) and performance (perf-*.jsonl), share one folder.
  const logDir = join(app.getPath('userData'), 'logs')
  await gatherLogs(['usage-logs', 'perf-logs'].map((d) => join(app.getPath('userData'), d)), logDir).catch(() => undefined)
  const usageLog = new UsageLog(logDir)
  /** Each open paper's ink as last saved, which the window's ink changes apply to. */
  const savedInk = new Map<string, { seq: number; ink: InkFile }>()
  const perfLog = new UsageLog(logDir, 'perf')
  // Logs are kept 180 days and 1 GB in all (pruneLogs); checked at start and twice a day, as the
  // app can stay open for days.
  const prune = () => void pruneLogs([usageLog.files, perfLog.files]).catch(() => undefined)
  prune()
  setInterval(prune, 12 * 3_600_000).unref()
  modelGate.onSpan = (s) => { void perfLog.append([{ type: 'model', ...s }]) }
  const mainContext = () => {
    const cpu: Record<string, number> = {}
    for (const m of app.getAppMetrics()) {
      const k = m.type === 'Tab' ? 'renderer' : m.type === 'GPU' ? 'gpu' : m.type === 'Browser' ? 'main' : 'other'
      cpu[k] = Math.round((cpu[k] ?? 0) + m.cpu.percentCPUUsage)
    }
    return { model: modelGate.current(), freeMemMB: Math.round(freemem() / 2 ** 20), cpu }
  }
  // Local models (downloaded on request into <userData>/models): the maths reader on Windows, the
  // handwriting reader on Linux. Files the lab scripts set up on the author's PCs are used as they are.
  const models = new ModelStore(join(app.getPath('userData'), 'models'), {
    overrideDir: async (id) => (id === 'math' ? (await settings.get()).mathModelDir : undefined),
    legacy: labFiles,
    onStatus: (s) => getWindow()?.webContents.send('models', s)
  })
  const packFiles = (id: ModelPackId) => async () => {
    const found = await models.files(id)
    if (!found) throw new ModelMissingError(`The ${MODEL_PACKS[id].title.toLowerCase()} is not downloaded.`)
    return found.files
  }
  const engine: RecognitionEngine =
    process.platform === 'win32'
      ? new WindowsInkEngine(resourcePath('ink-sidecar.ps1'))
      : process.platform === 'linux'
        ? new VlmEngine({ files: packFiles('text') })
        : new NullEngine()
  const mathEngine = new MathEngine(packFiles('math'))
  // On Windows the handwriting model, when it is there, gives a second opinion on words Windows Ink
  // could not read (shared/wordCheck.ts). Its server starts only when a word is first asked about.
  const secondReader = engine instanceof WindowsInkEngine ? new VlmEngine({ files: packFiles('text') }) : null
  const wordChecker = engine instanceof WindowsInkEngine && secondReader ? new WordChecker(secondReader, (w) => engine.spell(w)) : null
  const wordCheckOn = async () => !!wordChecker && (await settings.get()).checkWords !== false && (await models.files('text')) !== null
  /**
   * The word check is a second opinion, worth less than a smooth pen. Loading its model takes about
   * 3.5 GB: on 4 Dec, with 4 GB free, that left 500 MB, and writing, scrolling and dragging stalled
   * for 0.2-0.85 s while it ran. So a check that would load it needs that much free memory; an idle
   * maths model is unloaded to make it (it loads again when next needed). Without it, the words stay
   * as Windows read them. Once loaded, it runs as before.
   */
  const wordCheckFits = async () => !!secondReader?.loaded() || modelGate.makeRoom(WORD_CHECK_LOAD_FREE_BYTES)
  // Equations in an HTML report with no LaTeX are read from their picture: by the handwriting model
  // (Qwen3.5 4B, measured best on printed symbols) when it is there, else by the maths model.
  const pictureVlm = engine instanceof VlmEngine ? engine : secondReader
  const mathPictureReader = async (): Promise<ReadMathPicture | undefined> => {
    if ((await settings.get()).readMathPictures === false) return undefined
    if (pictureVlm && (await models.files('text'))) {
      return async (png) => {
        const r = await pictureVlm.readImage(png, false, { prompt: PRINTED_MATH_PROMPT, maxTokens: 400 })
        return r.ok ? cleanPrintedLatex(r.raw) : ''
      }
    }
    if (await models.files('math')) {
      return async (png) => {
        const r = await mathEngine.recognize(png)
        return r.ok ? cleanPrintedLatex(r.raw) : ''
      }
    }
    return undefined
  }
  const fetcher: Fetcher = process.env.PAPER_READER_FAKE_NET ? fakeFetcher : defaultFetcher
  const resolver = new Resolver(
    fetcher,
    process.env.PAPER_READER_FAKE_NET ? { arxivGapMs: 0, retryDelays: [] } : {}
  )
  const openPreviews = new Set<string>()
  const previewCache = new Map<string, PreviewItem>()

  async function workspaceOf(s: AppSettings): Promise<Workspace> {
    const ws = s.workspaces.find((w) => w.id === s.activeWorkspaceId)
    if (!ws) throw new Error('No workspace selected')
    return ws
  }
  let storeCache: { root: string; store: PaperStore } | null = null
  async function store(): Promise<PaperStore> {
    const s = await settings.get()
    const ws = await workspaceOf(s)
    if (storeCache?.root !== ws.path) {
      storeCache = { root: ws.path, store: new PaperStore(ws.path) }
      // Tells Claude Code and other agents how to read the notes and link to them.
      void writeAgentGuide(ws.path).catch(() => undefined)
      void recordAccount(storeCache.store, s)
    }
    return storeCache.store
  }
  /** Writes the signed-in account's name into the library, for the phone app (docs/android.md). */
  async function recordAccount(st: PaperStore, s: AppSettings): Promise<void> {
    const account = s.profile.account
    if (!account) return
    await st.recordIdentity(accountAuthorId(account), { name: account.name, email: account.email }).catch(() => undefined)
  }
  async function maps(): Promise<MapStore> {
    return new MapStore((await workspaceOf(await settings.get())).path)
  }
  async function author(): Promise<string> {
    return currentAuthorId(await settings.get())
  }
  let signIn: SignInHandle | null = null

  /** Moves the notes of `from` into `to` in every library this computer knows, and says so to the window. */
  async function mergeEverywhere(from: string[], to: string): Promise<number> {
    const s = await settings.get()
    let papers = 0
    for (const ws of s.workspaces) {
      if (!(await exists(ws.path))) continue
      const st = storeCache?.root === ws.path ? storeCache.store : new PaperStore(ws.path)
      for (const id of from) papers += await st.mergeLayers(id, to)
    }
    send({ kind: 'papers' })
    return papers
  }

  function send(event: ChangeEvent): void {
    getWindow()?.webContents.send('change', event)
  }

  // Work on a paper's files goes one at a time, so a save never lands while the files are being replaced.
  let fileWork: Promise<unknown> = Promise.resolve()
  function inTurn<T>(work: () => Promise<T>): Promise<T> {
    const run = fileWork.then(work, work)
    fileWork = run.catch(() => undefined)
    return run
  }
  /** Reports converted again and waiting for their notes to be carried over (see rebuildStart). */
  const rebuilds = new Map<string, { id: string; folder: string; pdfPath: string; print: string }>()

  async function rebuildInfoFor(id: string): Promise<RebuildInfo & { entry?: PaperEntry }> {
    const entry = await (await store()).get(id)
    const me = safeSegment(await author())
    if (!entry) return { hasOriginal: false, reason: 'This paper is not in the library any more.', people: [], me, previous: null }
    const people = await layerFolders(entry.folder)
    const newest = (await listVersions(entry.folder))[0]
    const previous = newest ? { name: newest.name, made: newest.made, kind: newest.kind } : null
    const base = { people, me, previous, entry }
    if (!entry.meta.original) return { ...base, hasOriginal: false, reason: 'This paper was not made from an HTML report.' }
    if (!(await exists(join(entry.folder, entry.meta.original)))) {
      return { ...base, hasOriginal: false, reason: `The HTML report (${entry.meta.original}) is no longer in the paper's folder, so there is nothing to rebuild it from. Nothing was changed.` }
    }
    return { ...base, hasOriginal: true }
  }

  let watcher: FSWatcher | null = null
  const timers = new Map<string, NodeJS.Timeout>()
  function debounced(key: string, event: ChangeEvent): void {
    clearTimeout(timers.get(key))
    timers.set(key, setTimeout(() => send(event), 150))
  }
  async function watchWorkspace(): Promise<void> {
    await watcher?.close()
    watcher = null
    const s = await settings.get()
    const ws = s.workspaces.find((w) => w.id === s.activeWorkspaceId)
    if (!ws) return
    const ignored = (p: string): boolean => /\.pdf$|\.tmp-\d+|[\\/]ink\.json$|\.png$/i.test(p)
    watcher = chokidar.watch(ws.path, { ignoreInitial: true, ignored })
    const handle = (p: string): void => {
      const norm = p.replace(/\\/g, '/')
      const noteMatch = /^(.*\/papers\/[^/]+)\/(?:people\/[^/]+|group)\/(?:notes|answers|fixes)\/[^/]+\.md$/.exec(norm)
      if (noteMatch) debounced(`notes:${noteMatch[1]}`, { kind: 'notes', folder: noteMatch[1] })
      else if (norm.endsWith('/paper.md')) {
        debounced('papers', { kind: 'papers' })
      } else if (/\/maps\/[^/]+\.json$/.test(norm)) debounced('maps', { kind: 'maps' })
    }
    watcher.on('add', handle).on('change', handle).on('unlink', handle)
  }
  await watchWorkspace()

  async function purge(): Promise<void> {
    const s = await settings.get()
    await purgeCache(previewsDir(), {
      maxAgeMs: s.cacheMaxAgeDays * 24 * 60 * 60 * 1000,
      maxBytes: s.cacheMaxBytes,
      keep: openPreviews
    })
  }
  await purge().catch(() => undefined)
  const purgeTimer = setInterval(() => void purge().catch(() => undefined), PURGE_INTERVAL_MS)

  /**
   * Gives a paper that just entered the library the short name a map box gave it, unless it already
   * has one, so the box keeps its name after the download.
   */
  async function withMapName(entry: PaperEntry): Promise<PaperEntry> {
    if (entry.meta.short_name?.trim()) return entry
    const name = mapShortName(await (await maps()).list(), entry.meta.id)
    return name ? (await store()).update(entry.meta.id, { short_name: name }) : entry
  }

  /**
   * Makes the PDF of an HTML report the phone added (it cannot: shared/addPaper.ts), as adding
   * the report here would. The notes, if any were made since, stay where they are.
   */
  async function makeReportPdf(id: string): Promise<AddOutcome> {
    const st = await store()
    const entry = await st.get(id)
    if (!entry || !waitsForReportPdf(entry.meta)) return entry ? { ok: true, entry } : { ok: false, reason: 'Paper not found.' }
    await fs.mkdir(previewsDir(), { recursive: true })
    const pdfPath = join(previewsDir(), `${newId('report')}.pdf`)
    try {
      await htmlToPdf(join(entry.folder, entry.meta.original!), pdfPath, { readMaths: await mathPictureReader() })
      const done = await inTurn(async () => {
        const now = await st.get(id)
        if (!now || !waitsForReportPdf(now.meta)) return now
        await st.add({ meta: now.meta, pdf: { path: pdfPath, move: true } })
        const todo = (now.meta.todo ?? []).filter((t) => t !== TODO_REPORT_PDF)
        return st.update(id, { todo: todo.length ? todo : undefined })
      })
      send({ kind: 'papers' })
      return done ? { ok: true, entry: done } : { ok: false, reason: 'Paper not found.' }
    } catch (e) {
      return { ok: false, reason: `This report could not be turned into a PDF. ${(e as Error).message}` }
    } finally {
      await fs.rm(pdfPath, { force: true }).catch(() => undefined)
    }
  }

  /** Reports the phone added are made into PDFs in the background, one at a time, once per run if one fails. */
  const reportsTried = new Set<string>()
  let makingReports = false
  async function finishWaitingReports(st: PaperStore): Promise<void> {
    if (makingReports) return
    makingReports = true
    try {
      for (const e of st.list()) {
        if (!waitsForReportPdf(e.meta) || reportsTried.has(e.meta.id)) continue
        reportsTried.add(e.meta.id)
        await makeReportPdf(e.meta.id)
      }
    } finally {
      makingReports = false
    }
  }

  /** Finds a library paper by arXiv ID, DOI or, failing those, a very similar title. */
  async function findInLibrary(paper: ResolvedPaper | undefined, title: string): Promise<string> {
    const entries = await (await store()).refresh()
    if (paper?.arxiv) {
      const hit = entries.find((e) => e.meta.arxiv === paper.arxiv)
      if (hit) return hit.meta.id
    }
    if (paper?.doi) {
      const hit = entries.find((e) => e.meta.doi.toLowerCase() === paper.doi.toLowerCase())
      if (hit) return hit.meta.id
    }
    if (title) {
      const hit = entries.find((e) => titleSimilarity(e.meta.title, title) >= 0.85)
      if (hit) return hit.meta.id
    }
    return ''
  }

  /** Downloads a PDF into the cache, for adding (shared/addPaper.ts). */
  async function downloadPdf(url: string): Promise<string | null> {
    try {
      const res = await fetcher(url)
      if (!res.ok) return null
      const bytes = new Uint8Array(await res.arrayBuffer())
      if (!looksLikePdf(bytes)) return null
      await fs.mkdir(previewsDir(), { recursive: true })
      const dest = join(previewsDir(), `${newId('add')}.pdf`)
      await writeAtomic(dest, bytes)
      return dest
    } catch {
      return null
    }
  }

  const adder = async (): Promise<AddDeps> => ({
    store: await store(),
    finder: resolver,
    hash: async (data) => createHash('sha256').update(data).digest('hex').slice(0, 12),
    download: downloadPdf,
    withMapName
  })

  const handlers: Record<string, (...args: never[]) => unknown> = {
    getSettings: () => settings.get(),
    updateSettings: async (patch: Partial<AppSettings>) => {
      if (patch.profile) {
        // Who is signed in, and this computer's identity, change only through sign-in and sign-out.
        const { profile } = await settings.get()
        const { account: _a, authorId: _id, ...rest } = patch.profile
        patch = { ...patch, profile: { ...rest, authorId: profile.authorId, ...(profile.account ? { account: profile.account } : {}) } }
      }
      return settings.update(patch)
    },
    pickFolder: async () => {
      const win = getWindow()
      const r = win
        ? await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] })
        : { canceled: true, filePaths: [] }
      return r.canceled ? null : r.filePaths[0]
    },
    defaultLibraryPath: () =>
      join(process.env.OneDrive || join(homedir(), 'OneDrive'), 'Paper Library'),
    addWorkspace: async (path: string, name: string) => {
      const s = await settings.get()
      const existing = s.workspaces.find((w) => w.path.toLowerCase() === path.toLowerCase())
      const ws: Workspace = existing ?? { id: randomUUID(), name, path }
      await new PaperStore(path).ensure(ws.name, ws.id)
      await settings.update({
        workspaces: existing ? s.workspaces : [...s.workspaces, ws],
        activeWorkspaceId: ws.id
      })
      await watchWorkspace()
      return ws
    },
    setActiveWorkspace: async (id: string) => {
      await settings.update({ activeWorkspaceId: id })
      await watchWorkspace()
    },

    accountStatus: async () => {
      const s = await settings.get()
      return {
        account: s.profile.account ?? null,
        authorId: currentAuthorId(s),
        computerAuthorId: s.profile.authorId,
        googleConfigured: !!(await googleClient(app.getPath('userData'))),
        googleClientFile: googleClientFile(app.getPath('userData'))
      }
    },
    signInWithGoogle: async (): Promise<SignInOutcome> => {
      const client = await googleClient(app.getPath('userData'))
      if (!client) return { ok: false, reason: 'Google sign-in is not set up in this copy of Obelus.' }
      signIn?.cancel()
      const handle = signInWithGoogle(client, (url) => shell.openExternal(url))
      signIn = handle
      try {
        const account = await handle.result
        const before = await settings.get()
        const next = await settings.update({ profile: { ...before.profile, account } })
        // This computer's own notes join the account's, so they follow it to other computers.
        const merged = await mergeEverywhere([before.profile.authorId], currentAuthorId(next))
        if (storeCache) await recordAccount(storeCache.store, next)
        getWindow()?.focus()
        return { ok: true, settings: next, merged }
      } catch (e) {
        return { ok: false, reason: e instanceof Error ? e.message : String(e) }
      } finally {
        if (signIn === handle) signIn = null
      }
    },
    cancelSignIn: () => {
      signIn?.cancel()
      signIn = null
    },
    signOut: async () => {
      const s = await settings.get()
      const { account: _gone, ...profile } = s.profile
      return settings.update({ profile })
    },
    listLayerOwners: async () => (await store()).layerOwners(await author()),
    mergeLayers: async (ids: string[]) => {
      const to = await author()
      return mergeEverywhere(ids.filter((id) => id !== to), to)
    },

    listPapers: async () => {
      const st = await store()
      const list = await st.refresh()
      void finishWaitingReports(st).catch(() => undefined)
      return list
    },
    makeReportPdf: (id: string) => makeReportPdf(id),
    searchPapers: async (q: string) => (await store()).search(q, await author()),
    updatePaper: async (id: string, patch: Partial<PaperMeta>) => (await store()).update(id, patch),
    readPdf: async (id: string) => {
      const st = await store()
      const entry = await st.get(id)
      if (!entry) throw new Error('Paper not found')
      return fs.readFile(st.pdfPath(entry))
    },
    readFileBytes: async (path: string) => {
      if (!path.toLowerCase().endsWith('.pdf')) throw new Error('Only PDF files can be read')
      return fs.readFile(path)
    },
    pickPdf: async () => {
      const win = getWindow()
      const r = win
        ? await dialog.showOpenDialog(win, {
            title: 'Add a PDF or an HTML report',
            properties: ['openFile'],
            filters: [
              { name: 'PDF or HTML report', extensions: ['pdf', 'html', 'htm'] },
              { name: 'PDF', extensions: ['pdf'] },
              { name: 'HTML report', extensions: ['html', 'htm'] }
            ]
          })
        : { canceled: true, filePaths: [] }
      return r.canceled ? null : r.filePaths[0]
    },

    convertHtml: async (path: string) => {
      if (!isHtmlFile(path)) return { ok: false as const, reason: 'Only .html files can be turned into a PDF' }
      await fs.mkdir(previewsDir(), { recursive: true })
      const pdfPath = join(previewsDir(), `${newId('html')}.pdf`)
      try {
        const { title } = await htmlToPdf(path, pdfPath, { readMaths: await mathPictureReader() })
        return { ok: true as const, pdfPath, titleGuess: title }
      } catch (e) {
        return { ok: false as const, reason: `This report could not be turned into a PDF. ${(e as Error).message}` }
      }
    },
    rebuildInfo: async (id: string): Promise<RebuildInfo> => {
      const { entry: _entry, ...info } = await rebuildInfoFor(id)
      return info
    },
    rebuildStart: async (id: string): Promise<RebuildStart> => {
      const info = await rebuildInfoFor(id)
      const entry = info.entry
      if (!entry || !info.hasOriginal) return { ok: false, reason: info.reason ?? 'This paper cannot be rebuilt.' }
      if (!entry.meta.has_pdf) return { ok: false, reason: 'This paper has no PDF to carry notes over from.' }
      await fs.mkdir(previewsDir(), { recursive: true })
      const pdfPath = join(previewsDir(), `${newId('rebuild')}.pdf`)
      try {
        await htmlToPdf(join(entry.folder, entry.meta.original!), pdfPath, { readMaths: await mathPictureReader() })
      } catch (e) {
        return { ok: false, reason: `The report could not be turned into a PDF again. ${(e as Error).message} Nothing was changed.` }
      }
      return inTurn(async () => {
        const layers: { person: string; layer: Layer }[] = []
        for (const person of await layerFolders(entry.folder)) {
          const dir = join(entry.folder, 'people', person)
          const annotations = (await readJson<Annotations>(join(dir, 'annotations.json'))) ??
            { schema: SCHEMA_VERSION, paperId: id, authorId: person, targets: [], marginNotes: [] }
          const ink = (await readJson<InkFile>(join(dir, 'ink.json'))) ?? { schema: SCHEMA_VERSION, paperId: id, authorId: person, strokes: [] }
          layers.push({ person, layer: { annotations, ink } })
        }
        const notes: { relative: string; text: string }[] = []
        for (const relative of await paperFiles(entry.folder)) {
          if (relative.endsWith('.md')) notes.push({ relative, text: await fs.readFile(join(entry.folder, relative), 'utf8') })
        }
        const token = newId('rb')
        rebuilds.set(token, { id, folder: entry.folder, pdfPath, print: await fingerprint(entry.folder) })
        return { ok: true, token, oldPdf: await fs.readFile(join(entry.folder, 'paper.pdf')), newPdf: await fs.readFile(pdfPath), layers, notes }
      })
    },
    rebuildCommit: async (token: string, result: RebuildResult): Promise<RebuildCommit> => {
      const job = rebuilds.get(token)
      if (!job) return { ok: false, reason: 'This rebuild was already finished or dropped. Start it again.' }
      rebuilds.delete(token)
      try {
        return await inTurn(async () => {
          if ((await fingerprint(job.folder)) !== job.print) {
            return { ok: false as const, reason: 'The notes on this paper changed while it was being rebuilt (on this or another computer). Nothing was changed; start the rebuild again.' }
          }
          const people = new Set(await layerFolders(job.folder))
          const changes: FileChange[] = []
          for (const { person, layer } of result.layers) {
            if (!people.has(person)) throw new Error(`Unknown notes folder: ${person}`)
            changes.push({ relative: `people/${person}/annotations.json`, data: JSON.stringify(layer.annotations, null, 2) })
            changes.push({ relative: `people/${person}/ink.json`, data: JSON.stringify(layer.ink) })
          }
          for (const n of result.notes) changes.push({ relative: n.relative, data: n.text })
          for (const p of result.pictures) changes.push({ relative: p.relative, data: new Uint8Array(p.png) })
          // The PDF goes last: until then the old PDF is still the one shown.
          changes.push({ relative: 'paper.pdf', from: job.pdfPath })
          const kept = await keepVersion(job.folder, 'rebuild')
          await replaceFiles(job.folder, changes, kept)
          await writeAtomic(join(versionDir(job.folder, kept.name), 'rebuild-result.json'), JSON.stringify(result.report ?? null, null, 2)).catch(() => undefined)
          const entry = await (await store()).get(job.id)
          send({ kind: 'papers' })
          send({ kind: 'notes', folder: job.folder.replace(/\\/g, '/') })
          return { ok: true as const, backup: versionDir(job.folder, kept.name), entry: entry! }
        })
      } catch (e) {
        return { ok: false, reason: `The rebuilt report could not be saved, and the paper was left as it was. ${(e as Error).message}` }
      } finally {
        await fs.rm(job.pdfPath, { force: true }).catch(() => undefined)
      }
    },
    rebuildCancel: async (token: string) => {
      const job = rebuilds.get(token)
      rebuilds.delete(token)
      if (job) await fs.rm(job.pdfPath, { force: true }).catch(() => undefined)
    },
    restorePrevious: async (id: string) => {
      const entry = await (await store()).get(id)
      if (!entry) return { ok: false as const, reason: 'This paper is not in the library any more.' }
      try {
        return await inTurn(async () => {
          const newest = (await listVersions(entry.folder))[0]
          if (!newest) return { ok: false as const, reason: 'There is no earlier version of this paper to go back to.' }
          await restoreVersion(entry.folder, newest.name)
          send({ kind: 'papers' })
          send({ kind: 'notes', folder: entry.folder.replace(/\\/g, '/') })
          return { ok: true as const, made: newest.made }
        })
      } catch (e) {
        return { ok: false as const, reason: `The earlier version could not be put back. ${(e as Error).message}` }
      }
    },
    openOriginal: async (id: string) => {
      const st = await store()
      const entry = await st.get(id)
      if (!entry?.meta.original) return
      const err = await shell.openPath(join(entry.folder, entry.meta.original))
      if (err) throw new Error(err)
    },

    addPaperFromFile: async (path: string, hints: PdfHints, title?: string, details?: ManualDetails, originalHtml?: string): Promise<AddOutcome> =>
      addFromFile(await adder(), {
        path, bytes: await fs.readFile(originalHtml ?? path), name: basename(path), hints, title, details,
        original: originalHtml ? { path: originalHtml, name: basename(originalHtml) } : undefined
      }),
    addPaperById: async (text: string, stubOnly = false): Promise<AddOutcome> => addById(await adder(), text, stubOnly),
    fetchPdfForStub: async (id: string): Promise<AddOutcome> => fetchPdfForStub(await adder(), id),

    loadLayer: async (paperId: string) => (await store()).loadLayer(paperId, await author()),
    saveLayer: async (paperId: string, save: LayerSave): Promise<{ needFull?: boolean } | void> =>
      inTurn(async () => {
        const who = await author()
        const key = `${paperId}|${who}`
        let ink: InkFile | undefined
        if (save.ink) {
          ink = save.ink
          savedInk.set(key, { seq: save.inkSeq ?? 0, ink })
        } else if (save.inkDelta) {
          const held = savedInk.get(key)
          const strokes = held && held.seq === save.inkDelta.base ? applyInkChanges(held.ink.strokes, save.inkDelta) : null
          if (!held || !strokes) return { needFull: true }
          ink = { ...held.ink, strokes }
          savedInk.set(key, { seq: save.inkDelta.seq, ink })
        }
        // Notes loaded under another identity are joined with what is saved (PaperStore.saveLayer),
        // which needs the whole ink.
        if (!ink && save.annotations.authorId && save.annotations.authorId !== who) {
          ink = savedInk.get(key)?.ink
          if (!ink) return { needFull: true }
        }
        const st = await store()
        // The ink file is written only when the ink changed.
        if (ink) await st.saveLayer(paperId, who, { annotations: save.annotations, ink })
        else await st.saveAnnotations(paperId, who, save.annotations)
      }),
    saveRegionImage: async (paperId: string, targetId: string, png: Uint8Array) =>
      (await store()).saveRegionImage(paperId, await author(), targetId, png),

    listSideNotes: async (paperId: string) => (await store()).listSideNotes(paperId),
    createSideNote: async (paperId: string, init: { title?: string }) =>
      (await store()).createSideNote(paperId, await author(), init),
    saveSideNote: async (note: SideNote) => (await store()).saveSideNote(note),
    deleteSideNote: async (path: string) => trash((await store()).sideNotePath(path)),
    listAnswers: async (paperId: string) => (await store()).listAnswers(paperId, await author()),
    deleteAnswer: async (path: string) => trash((await store()).answerPath(path)),
    listNoteFixes: async (paperId: string) => (await store()).listNoteFixes(paperId, await author()),
    removeNoteFixes: async (paths: string[]) => {
      const st = await store()
      for (const p of paths) await st.removeNoteFix(p)
    },
    deletePaper: async (id: string) => {
      const st = await store()
      await trash(await st.takePaperFolder(id))
    },

    listRecognizers: () => engine.listRecognizers().catch(() => [] as string[]),
    recognize: async (lines: number[][][], hints?: { vocabulary: string[]; preferred: string }) =>
      engine.recognize({
        lines,
        ...recognizerChoice(await settings.get()),
        vocabulary: hints?.vocabulary,
        preferred: hints?.preferred
      }),
    /** Whether words Windows could not read are checked: switched on (the default) and the handwriting model is there. */
    wordCheckReady: wordCheckOn,
    checkWords: async (lines: number[][][], words: DoubtfulWord[], alternatives: string[][], vocabulary: string[]) =>
      (await wordCheckOn()) && (await wordCheckFits()) ? wordChecker!.check(lines, words, alternatives, vocabulary).catch(() => []) : [],
    recognizeMath: (image: string) => mathEngine.recognize(image),
    /** Whether maths inside notes is found and read: switched on (the default) and the model is there. */
    mathReady: async () => (await settings.get()).findMaths !== false && (await models.files('math')) !== null,
    interacting: async () => { modelGate.interacting() },
    listModels: async () => Promise.all(packsFor().map((p) => models.status(p.id))),
    downloadModel: async (id: ModelPackId) => {
      try {
        await models.download(id)
        return { ok: true }
      } catch (e) {
        return { ok: false, error: (e as Error).message }
      }
    },
    cancelModelDownload: async (id: ModelPackId) => models.cancel(id),
    removeModel: async (id: ModelPackId) => models.remove(id),

    previewReference: async (text: string): Promise<PreviewOutcome> => {
      // The same reference, or the same PDF reached from another reference, opens instantly.
      const textKey = text.replace(/\s+/g, ' ').trim().toLowerCase()
      const cachedByText = previewCache.get(textKey)
      if (cachedByText && (await exists(cachedByText.path))) return { ok: true, preview: cachedByText }
      // An arXiv id or DOI you already have opens at once, without asking the web.
      const arxivId = findArxivId(text)
      const doiId = findDoi(text)
      if (arxivId || doiId) {
        const libraryId = await findInLibrary({ arxiv: arxivId, doi: doiId } as ResolvedPaper, '')
        if (libraryId) return { ok: false, reason: 'Already in your library', searchText: '', libraryId }
      }
      const outcome = await resolver.resolveReference(text)
      // A paper you already have opens from the library, with your notes, instead of as a preview.
      const known = outcome.ok ? outcome.paper : outcome.paper
      const libraryId = await findInLibrary(known, known?.title ?? (outcome.ok ? '' : outcome.searchText))
      if (libraryId) {
        return { ok: false, reason: 'Already in your library', searchText: known?.title ?? '', libraryId }
      }
      if (!outcome.ok) return outcome
      const cachedByPdf = previewCache.get(outcome.paper.pdfUrl)
      if (cachedByPdf && (await exists(cachedByPdf.path))) {
        previewCache.set(textKey, cachedByPdf)
        return { ok: true, preview: cachedByPdf }
      }
      const previewId = newId('p')
      const path = join(previewsDir(), `${previewId}.pdf`)
      const got = await downloadPdf(outcome.paper.pdfUrl)
      if (!got) return { ok: false, reason: 'No open PDF found', searchText: outcome.paper.title }
      await fs.rename(got, path)
      openPreviews.add(path)
      await purge().catch(() => undefined)
      const preview = { previewId, path, paper: outcome.paper }
      previewCache.set(textKey, preview)
      previewCache.set(outcome.paper.pdfUrl, preview)
      return { ok: true, preview }
    },
    readPreview: async (previewId: string) => {
      const path = join(previewsDir(), `${previewId.replace(/[^\w-]/g, '')}.pdf`)
      await touch(path)
      return fs.readFile(path)
    },
    addPreview: async (preview: PreviewItem, citingPaperId: string, fromMapId: string): Promise<AddOutcome> => {
      const st = await store()
      if (!(await exists(preview.path))) return { ok: false, reason: 'The preview has expired. Open it again.' }
      const meta = await metaFromResolved(preview.paper, (await adder()).hash, preview.previewId)
      const entry = await withMapName(await st.add({ meta, pdf: { path: preview.path, move: true } }))
      openPreviews.delete(preview.path)
      for (const [k, v] of previewCache) if (v.path === preview.path) previewCache.delete(k)
      await fs.rm(preview.path, { force: true }).catch(() => undefined)
      if (citingPaperId) {
        const ms = await maps()
        const all = await ms.list()
        const map =
          all.find((m) => m.id === fromMapId && mapContains(m, citingPaperId)) ??
          all.find((m) => mapContains(m, citingPaperId))
        const citing = (await st.get(citingPaperId))?.meta
        if (map) await ms.save(suggestReferenceEdge(map, entry.meta.id, entry.meta, citingPaperId, citing ?? {}))
      }
      return { ok: true, entry }
    },
    /**
     * Puts a cited paper on the map as a suggestion, without opening or downloading it: the paper
     * from the library if it is there, otherwise a box that downloads the PDF when opened. The map
     * is the one the citing paper was opened from, or else the first map that holds it.
     */
    addReferenceToMap: async (text: string, citingPaperId: string, fromMapId: string): Promise<AddToMapOutcome> => {
      if (!citingPaperId) return { ok: false, reason: 'Open the paper from your library first.' }
      const ms = await maps()
      const all = await ms.list()
      const map = all.find((m) => m.id === fromMapId && mapContains(m, citingPaperId)) ?? all.find((m) => mapContains(m, citingPaperId))
      if (!map) return { ok: false, reason: 'This paper is on no map yet. Add it to a map first (Maps → Add paper).' }
      const outcome = await resolver.resolveReference(text)
      const known = outcome.paper
      const title = known?.title || (outcome.ok ? '' : outcome.searchText) || text.slice(0, 120)
      const libraryId = await findInLibrary(known, title)
      const id = libraryId || (known && (known.arxiv || known.doi)
        ? paperIdFor(known.arxiv, known.doi)
        : `ref:${createHash('sha256').update(title.toLowerCase()).digest('hex').slice(0, 12)}`)
      if (id === citingPaperId) return { ok: false, reason: 'That reference is this paper.' }
      if (mapContains(map, id)) return { ok: true, title, mapName: map.name, already: true }
      const st = await store()
      const citing = (await st.get(citingPaperId))?.meta
      const libMeta = libraryId ? (await st.get(libraryId))?.meta : undefined
      const when = { year: known?.year ?? libMeta?.year ?? null, arxiv: known?.arxiv || libMeta?.arxiv || '', text }
      let next = suggestReferenceEdge(map, id, when, citingPaperId, citing ?? {})
      if (!libraryId) next = { ...next, nodes: next.nodes.map((n) => (n.paperId === id ? { ...n, title } : n)) }
      await ms.save(next)
      return { ok: true, title, mapName: map.name, already: false }
    },
    searchWeb: async (text: string) => {
      const template = (await settings.get()).searchUrlTemplate
      const url = template.replace('{q}', encodeURIComponent(text))
      if (process.env.PAPER_READER_FAKE_NET) {
        await writeAtomic(join(app.getPath('userData'), 'last-search.txt'), url)
        return
      }
      if (/^https?:\/\//i.test(url)) await shell.openExternal(url)
    },
    openExternal: async (url: string) => {
      if (/^https?:\/\//i.test(url)) await shell.openExternal(url)
    },

    logUsage: async (events: UsageEvent[]) => {
      // Always on in public builds; a development build can switch it off, and then nothing is written.
      if (!Array.isArray(events) || (DEV_BUILD && !(await settings.get()).usageLog)) return
      await usageLog.append(events.filter((e) => e && typeof e.ms === 'number' && typeof e.type === 'string'))
    },
    logPerf: async (records: Array<Record<string, unknown> & { ms: number; type: string }>) => {
      if (!Array.isArray(records)) return
      const ok = records.filter((r) => r && typeof r.ms === 'number' && typeof r.type === 'string')
      // A slow stretch gets what only the main process knows: which model was running, free memory,
      // and how busy the app's own processes were (the GPU process draws the screen).
      for (const r of ok) if (r.type === 'jank') Object.assign(r, mainContext())
      await perfLog.append(ok)
    },
    usageLogFolder: () => usageLog.dir,
    openUsageLogFolder: async () => {
      await fs.mkdir(usageLog.dir, { recursive: true })
      await shell.openPath(usageLog.dir)
    },

    listMaps: async () => (await maps()).list(),
    createMap: async (name: string) => (await maps()).create(name),
    saveMap: async (map: ReadingMap) => (await maps()).save(map),
    removeMap: async (id: string) => {
      const file = (await maps()).fileOf(id)
      if (await exists(file)) await trash(file)
    }
  }

  for (const [channel, fn] of Object.entries(handlers)) {
    ipcMain.handle(channel, (_e, ...args) => (fn as (...a: unknown[]) => unknown)(...args))
  }

  return () => {
    clearInterval(purgeTimer)
    void watcher?.close()
    engine.dispose()
    mathEngine.dispose()
    secondReader?.dispose()
    for (const p of packsFor()) models.cancel(p.id)
  }
}

export type { PaperEntry }
