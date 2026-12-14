import {
  Annotations,
  IdentityInfo,
  InkFile,
  Layer,
  LayerOwner,
  PaperEntry,
  PaperMeta,
  SCHEMA_VERSION,
  SideNote
} from '../types'
import { folderNameFor, newId, safeSegment } from '../ids'
import { Answer, answerFromData } from '../answers'
import type { NoteFix } from '../api'
import { isNotFound, LibraryFs, posixBasename, readJson } from './fs'
import { parseFrontmatter, renderFrontmatter } from './frontmatter'

function str(v: unknown): string {
  if (v === null || v === undefined) return ''
  if (v instanceof Date) return v.toISOString().slice(0, 10)
  return String(v)
}

function strList(v: unknown): string[] {
  return Array.isArray(v) ? v.map(str).filter(Boolean) : []
}

export function metaFromData(data: Record<string, unknown>): PaperMeta | null {
  if (!data.id) return null
  const status = str(data.status)
  const year = Number(data.year)
  return {
    id: str(data.id),
    title: str(data.title) || 'Untitled',
    authors: strList(data.authors),
    year: Number.isFinite(year) && year > 0 ? year : null,
    venue: str(data.venue),
    arxiv: str(data.arxiv),
    doi: str(data.doi),
    url: str(data.url),
    tags: strList(data.tags),
    status: status === 'reading' || status === 'skimmed' || status === 'read' ? status : 'unread',
    read_on: str(data.read_on),
    added: str(data.added),
    has_pdf: data.has_pdf === true,
    short_name: str(data.short_name),
    ...(str(data.original) ? { original: str(data.original) } : {}),
    ...(strList(data.todo).length ? { todo: strList(data.todo) } : {})
  }
}

export interface NewPaper {
  meta: Omit<PaperMeta, 'added' | 'tags' | 'status' | 'read_on' | 'has_pdf'> &
    Partial<Pick<PaperMeta, 'added' | 'tags' | 'status' | 'read_on'>>
  /** Where the PDF is now. Absent for a stub. */
  pdf?: { path: string; move: boolean }
}

/**
 * All file access for one workspace folder. Knows nothing about Electron or Android: files are
 * reached through `fs` (storage/fs.ts), so the same code runs on both and can be tested alone.
 */
export class PaperStore {
  private index = new Map<string, PaperEntry>()
  private loaded = false

  constructor(
    readonly root: string,
    readonly fs: LibraryFs
  ) {}

  private join(...parts: string[]): string {
    return this.fs.join(...parts)
  }

  get papersDir(): string {
    return this.join(this.root, 'papers')
  }

  async ensure(name: string, id: string): Promise<void> {
    await this.fs.mkdir(this.papersDir)
    await this.fs.mkdir(this.join(this.root, 'maps'))
    const wsFile = this.join(this.root, 'workspace.json')
    if (!(await this.fs.exists(wsFile))) {
      await this.fs.writeAtomic(wsFile, JSON.stringify({ schema: SCHEMA_VERSION, id, name }, null, 2))
    }
  }

  /** Reads every paper.md. Unreadable folders are skipped so one bad folder cannot hide the library. */
  async refresh(): Promise<PaperEntry[]> {
    const next = new Map<string, PaperEntry>()
    let names: string[] = []
    try {
      names = (await this.fs.list(this.papersDir)).filter((d) => d.dir).map((d) => d.name)
    } catch (e) {
      if (!isNotFound(e)) throw e
    }
    await Promise.all(
      names.map(async (name) => {
        const folder = this.join(this.papersDir, name)
        try {
          const text = await this.fs.readText(this.join(folder, 'paper.md'))
          const meta = metaFromData(parseFrontmatter(text).data)
          if (meta) next.set(meta.id, { meta, folder })
        } catch {
          /* not a paper folder */
        }
      })
    )
    this.index = next
    this.loaded = true
    return this.list()
  }

  list(): PaperEntry[] {
    return [...this.index.values()].sort((a, b) => b.meta.added.localeCompare(a.meta.added))
  }

  private async ensureLoaded(): Promise<void> {
    if (!this.loaded) await this.refresh()
  }

  async get(id: string): Promise<PaperEntry | null> {
    await this.ensureLoaded()
    return this.index.get(id) ?? null
  }

  private async require(id: string): Promise<PaperEntry> {
    const entry = await this.get(id)
    if (!entry) throw new Error(`Paper not found: ${id}`)
    return entry
  }

  pdfPath(entry: PaperEntry): string {
    return this.join(entry.folder, 'paper.pdf')
  }

  /** Adds a paper, or fills in the PDF of a paper that exists as a stub. */
  async add(input: NewPaper): Promise<PaperEntry> {
    await this.ensureLoaded()
    const existing = this.index.get(input.meta.id)
    if (existing) {
      if (input.pdf && !existing.meta.has_pdf) {
        await this.placePdf(existing.folder, input.pdf)
        return this.update(existing.meta.id, { has_pdf: true })
      }
      return existing
    }
    const has_pdf = !!input.pdf
    const meta: PaperMeta = {
      tags: [],
      status: 'unread',
      read_on: '',
      added: new Date().toISOString(),
      ...input.meta,
      has_pdf
    }
    const folder = await this.uniqueFolder(folderNameFor(meta.id, meta.title))
    await this.fs.mkdir(folder)
    if (input.pdf) await this.placePdf(folder, input.pdf)
    await this.writeMeta(folder, meta, '')
    const entry = { meta, folder }
    this.index.set(meta.id, entry)
    return entry
  }

  private async uniqueFolder(name: string): Promise<string> {
    let candidate = this.join(this.papersDir, name)
    for (let i = 2; await this.fs.exists(candidate); i++) candidate = this.join(this.papersDir, `${name}-${i}`)
    return candidate
  }

  private async placePdf(folder: string, pdf: { path: string; move: boolean }): Promise<void> {
    const dest = this.join(folder, 'paper.pdf')
    if (pdf.move) await this.fs.rename(pdf.path, dest)
    else await this.fs.copyFile(pdf.path, dest)
  }

  private async writeMeta(folder: string, meta: PaperMeta, body: string): Promise<void> {
    await this.fs.writeAtomic(
      this.join(folder, 'paper.md'),
      renderFrontmatter(meta as unknown as Record<string, unknown>, body)
    )
  }

  async update(id: string, patch: Partial<PaperMeta>): Promise<PaperEntry> {
    const entry = await this.require(id)
    const file = this.join(entry.folder, 'paper.md')
    const { body } = parseFrontmatter(await this.fs.readText(file))
    const meta: PaperMeta = { ...entry.meta, ...patch, id: entry.meta.id }
    await this.writeMeta(entry.folder, meta, body)
    const updated = { meta, folder: entry.folder }
    this.index.set(id, updated)
    return updated
  }

  private layerDir(entry: PaperEntry, authorId: string): string {
    return this.join(entry.folder, 'people', safeSegment(authorId))
  }

  async loadLayer(paperId: string, authorId: string): Promise<Layer> {
    const entry = await this.require(paperId)
    const dir = this.layerDir(entry, authorId)
    const annotations = (await readJson<Annotations>(this.fs, this.join(dir, 'annotations.json'))) ?? {
      schema: SCHEMA_VERSION,
      paperId,
      authorId,
      targets: [],
      marginNotes: []
    }
    const ink = (await readJson<InkFile>(this.fs, this.join(dir, 'ink.json'))) ?? {
      schema: SCHEMA_VERSION,
      paperId,
      authorId,
      strokes: []
    }
    return { annotations, ink }
  }

  /**
   * Every identity's notes on a paper, by folder name under people/, so a reader can show the
   * notes written signed out on another device next to its own.
   */
  async loadAllLayers(paperId: string): Promise<{ person: string; layer: Layer }[]> {
    const entry = await this.require(paperId)
    let people: string[] = []
    try {
      people = (await this.fs.list(this.join(entry.folder, 'people'))).filter((d) => d.dir).map((d) => d.name)
    } catch {
      return []
    }
    const out: { person: string; layer: Layer }[] = []
    for (const person of people.sort()) {
      try {
        out.push({ person, layer: await this.loadLayer(paperId, person) })
      } catch {
        /* a broken file should not hide the others */
      }
    }
    return out
  }

  async saveLayer(paperId: string, authorId: string, layer: Layer): Promise<void> {
    const entry = await this.require(paperId)
    const dir = this.layerDir(entry, authorId)
    const loadedAs = layer.annotations.authorId
    if (loadedAs && loadedAs !== authorId) {
      // Loaded under another identity, before a sign-in or sign-out: join it with what is saved
      // here rather than replace it, so notes merged in from other computers are kept.
      const saved = await this.loadLayer(paperId, authorId)
      layer = {
        annotations: {
          ...layer.annotations,
          authorId,
          targets: unionById(layer.annotations.targets, saved.annotations.targets),
          marginNotes: unionById(layer.annotations.marginNotes, saved.annotations.marginNotes)
        },
        ink: { ...layer.ink, authorId, strokes: unionById(layer.ink.strokes, saved.ink.strokes) }
      }
    }
    await this.fs.writeAtomic(this.join(dir, 'annotations.json'), JSON.stringify(layer.annotations, null, 2))
    await this.fs.writeAtomic(this.join(dir, 'ink.json'), JSON.stringify(layer.ink))
  }

  /** Saves only the annotations, when the ink did not change (the caller handles another identity). */
  async saveAnnotations(paperId: string, authorId: string, annotations: Layer['annotations']): Promise<void> {
    const entry = await this.require(paperId)
    await this.fs.writeAtomic(
      this.join(this.layerDir(entry, authorId), 'annotations.json'),
      JSON.stringify(annotations, null, 2)
    )
  }

  /** Saves the picture of a region target and returns its path relative to the layer folder. */
  async saveRegionImage(
    paperId: string,
    authorId: string,
    targetId: string,
    png: Uint8Array
  ): Promise<string> {
    const entry = await this.require(paperId)
    const relative = `regions/${safeSegment(targetId)}.png`
    await this.fs.writeAtomic(this.join(this.layerDir(entry, authorId), relative), png)
    return relative
  }

  /** The names of the files in a folder, or none when it is not there. */
  private async files(dir: string): Promise<string[]> {
    try {
      return (await this.fs.list(dir)).filter((d) => !d.dir).map((d) => d.name)
    } catch {
      return []
    }
  }

  async listSideNotes(paperId: string): Promise<SideNote[]> {
    const entry = await this.require(paperId)
    const dirs: string[] = [this.join(entry.folder, 'group', 'notes')]
    try {
      for (const person of await this.fs.list(this.join(entry.folder, 'people'))) {
        if (person.dir) dirs.push(this.join(entry.folder, 'people', person.name, 'notes'))
      }
    } catch {
      /* no layers yet */
    }
    const notes: SideNote[] = []
    for (const dir of dirs) {
      for (const f of await this.files(dir)) {
        if (!f.endsWith('.md')) continue
        const path = this.join(dir, f)
        try {
          notes.push(sideNoteFromText(await this.fs.readText(path), path))
        } catch {
          /* removed between listing and reading */
        }
      }
    }
    return notes.sort((a, b) => a.created.localeCompare(b.created))
  }

  async createSideNote(
    paperId: string,
    authorId: string,
    init: Partial<Pick<SideNote, 'title' | 'kind' | 'body' | 'generated_by' | 'targets'>>
  ): Promise<SideNote> {
    const entry = await this.require(paperId)
    const id = newId('n')
    const path = this.join(this.layerDir(entry, authorId), 'notes', `${id}.md`)
    const note: SideNote = {
      id,
      author: authorId,
      generated_by: init.generated_by ?? '',
      kind: init.kind ?? 'note',
      targets: init.targets ?? [],
      created: new Date().toISOString(),
      title: init.title ?? 'New note',
      pinned: false,
      body: init.body ?? '',
      path
    }
    await this.saveSideNote(note)
    return note
  }

  async saveSideNote(note: SideNote): Promise<void> {
    this.assertInside(note.path)
    const { path, body, ...front } = note
    await this.fs.writeAtomic(path, renderFrontmatter(front as Record<string, unknown>, body))
  }

  /** Deletes a side note's file for good (Android has no Recycle Bin to send it to). */
  async removeSideNote(path: string): Promise<void> {
    this.assertInside(path)
    if (!path.endsWith('.md')) throw new Error('Not a side note')
    await this.fs.remove(path)
  }

  /**
   * The answers and comments an agent wrote for this person: every Markdown file in the layer's
   * `answers/` folder. A file that cannot be read is skipped; one with odd contents is still listed.
   */
  async listAnswers(paperId: string, authorId: string): Promise<Answer[]> {
    const entry = await this.require(paperId)
    const dir = this.join(this.layerDir(entry, authorId), 'answers')
    const answers: Answer[] = []
    for (const f of (await this.files(dir)).sort()) {
      if (!f.endsWith('.md')) continue
      const path = this.join(dir, f)
      try {
        const text = await this.fs.readText(path)
        const time = new Date((await this.fs.mtime(path)) ?? Date.now()).toISOString()
        const { data, body } = parseFrontmatter(text)
        answers.push(answerFromData(data, body, path, time))
      } catch {
        /* removed between listing and reading */
      }
    }
    return answers
  }

  /** Note texts an agent read from the ink, waiting for the app to apply them (shared/api.ts NoteFix). */
  async listNoteFixes(paperId: string, authorId: string): Promise<NoteFix[]> {
    const entry = await this.require(paperId)
    const dir = this.join(this.layerDir(entry, authorId), 'fixes')
    const fixes: NoteFix[] = []
    for (const f of (await this.files(dir)).sort()) {
      if (!f.endsWith('.md')) continue
      const path = this.join(dir, f)
      try {
        const { data, body } = parseFrontmatter(await this.fs.readText(path))
        const about = /^note:(\S+)$/.exec(String(data.about ?? '').trim())
        const text = body.replace(/^\s*\n/, '').replace(/\s+$/, '')
        if (about && text) fixes.push({ path, noteId: about[1], text })
      } catch {
        /* removed between listing and reading */
      }
    }
    return fixes
  }

  /** Deletes a fix file once its text is in the note; only files in a fixes folder of this workspace. */
  async removeNoteFix(path: string): Promise<void> {
    this.assertInside(path)
    if (!/\/people\/[^/]+\/fixes\/[^/]+\.md$/i.test(path.replace(/\\/g, '/'))) throw new Error('Not a note fix file')
    await this.fs.remove(path)
  }

  /** Checks an answer file belongs to this workspace and is one, before it goes to the Recycle Bin. */
  answerPath(path: string): string {
    this.assertInside(path)
    if (!/\/people\/[^/]+\/answers\/[^/]+\.md$/i.test(path.replace(/\\/g, '/'))) throw new Error('Not an answer file')
    return path
  }

  /** Checks a side note path belongs to this workspace, before it is moved to the Recycle Bin. */
  sideNotePath(path: string): string {
    this.assertInside(path)
    return path
  }

  /** The folder of a paper, so all of it can go to the Recycle Bin, and forgets the paper. */
  /** Copies the HTML report a paper was made from into its folder as `name`. */
  async addOriginal(id: string, from: string, name: string): Promise<PaperEntry> {
    const entry = await this.require(id)
    await this.fs.copyFile(from, this.join(entry.folder, name))
    return this.update(id, { original: name })
  }

  async takePaperFolder(id: string): Promise<string> {
    const entry = await this.require(id)
    this.index.delete(id)
    return entry.folder
  }

  private assertInside(path: string): void {
    const root = this.join(this.root, 'papers', ' ').trimEnd().toLowerCase()
    if (!this.join(path).toLowerCase().startsWith(root)) throw new Error('Path is outside the workspace')
  }

  /**
   * Who each account identity is, as a computer signed in to it wrote down:
   * `people/<authorId>.json` at the library's top. The phone, which does not sign in, shows
   * these names instead of bare ids.
   */
  async identities(): Promise<Record<string, IdentityInfo>> {
    const out: Record<string, IdentityInfo> = {}
    let files: { name: string; dir: boolean }[] = []
    try {
      files = await this.fs.list(this.join(this.root, 'people'))
    } catch {
      return out
    }
    for (const f of files) {
      if (f.dir || !f.name.endsWith('.json')) continue
      try {
        const data = (await readJson(this.fs, this.join(this.root, 'people', f.name))) as Partial<IdentityInfo> | null
        if (data && typeof data.name === 'string') {
          out[f.name.slice(0, -5)] = { name: data.name, email: typeof data.email === 'string' ? data.email : '' }
        }
      } catch {
        /* a half-synced file: skipped */
      }
    }
    return out
  }

  /** Writes down who an identity is; leaves the file alone when it already says so. */
  async recordIdentity(authorId: string, info: IdentityInfo): Promise<void> {
    const dir = this.join(this.root, 'people')
    const file = this.join(dir, `${safeSegment(authorId)}.json`)
    try {
      const old = (await readJson(this.fs, file)) as Partial<IdentityInfo> | null
      if (old && old.name === info.name && old.email === info.email) return
    } catch {
      /* unreadable: written again */
    }
    await this.fs.mkdir(dir)
    await this.fs.writeAtomic(file, JSON.stringify({ name: info.name, email: info.email }, null, 2))
  }

  /** Every `people/` folder in the library: one per computer used signed out, one per account. */
  async layerOwners(current: string): Promise<LayerOwner[]> {
    await this.refresh()
    const owners = new Map<string, LayerOwner>()
    for (const entry of this.list()) {
      let people: string[] = []
      try {
        people = (await this.fs.list(this.join(entry.folder, 'people'))).filter((d) => d.dir).map((d) => d.name)
      } catch {
        continue
      }
      for (const id of people) {
        const dir = this.join(entry.folder, 'people', id)
        const changed = await this.newestChange(dir)
        if (changed === null) continue
        const o = owners.get(id) ?? { authorId: id, papers: 0, lastChanged: '', current: id === current }
        o.papers++
        const iso = new Date(changed).toISOString()
        if (iso > o.lastChanged) o.lastChanged = iso
        owners.set(id, o)
      }
    }
    return [...owners.values()].sort((a, b) => b.lastChanged.localeCompare(a.lastChanged))
  }

  /**
   * Moves every note of `from` into `to`, in every paper, so they show as one person's. Nothing is
   * lost: marks, notes and strokes are joined by id, keeping `to`'s copy of any both have, and a
   * file that exists in both is kept under a new name. Returns how many papers had notes to move.
   */
  async mergeLayers(from: string, to: string): Promise<number> {
    if (safeSegment(from) === safeSegment(to)) return 0
    await this.refresh()
    let moved = 0
    for (const entry of this.list()) {
      const src = this.layerDir(entry, from)
      if (!(await this.fs.exists(src))) continue
      const dest = this.layerDir(entry, to)
      if (!(await this.fs.exists(dest))) {
        await this.fs.rename(src, dest)
        await this.relabelNotes(this.join(dest, 'notes'), to)
        await this.relabelLayer(dest, entry.meta.id, to)
      } else {
        await this.joinLayer(src, dest, entry.meta.id, to)
        await this.fs.remove(src)
      }
      moved++
    }
    return moved
  }

  private async relabelLayer(dir: string, paperId: string, authorId: string): Promise<void> {
    for (const name of ['annotations.json', 'ink.json']) {
      const file = this.join(dir, name)
      const data = await readJson<Record<string, unknown>>(this.fs, file).catch(() => null)
      if (data)
        await this.fs.writeAtomic(file, JSON.stringify({ ...data, paperId, authorId }, null, name === 'ink.json' ? 0 : 2))
    }
  }

  private async relabelNotes(dir: string, authorId: string): Promise<void> {
    for (const f of await this.files(dir)) {
      if (!f.endsWith('.md')) continue
      const path = this.join(dir, f)
      const text = await this.fs.readText(path)
      const { data, body } = parseFrontmatter(text)
      if (!data.author || data.author === authorId) continue
      await this.fs.writeAtomic(path, renderFrontmatter({ ...data, author: authorId }, body))
    }
  }

  private async joinLayer(src: string, dest: string, paperId: string, authorId: string): Promise<void> {
    const a = await readJson<Annotations>(this.fs, this.join(src, 'annotations.json')).catch(() => null)
    if (a) {
      const b = await readJson<Annotations>(this.fs, this.join(dest, 'annotations.json')).catch(() => null)
      const joined: Annotations = {
        schema: SCHEMA_VERSION,
        paperId,
        authorId,
        targets: unionById(b?.targets ?? [], a.targets ?? []),
        marginNotes: unionById(b?.marginNotes ?? [], a.marginNotes ?? [])
      }
      await this.fs.writeAtomic(this.join(dest, 'annotations.json'), JSON.stringify(joined, null, 2))
    }
    const i = await readJson<InkFile>(this.fs, this.join(src, 'ink.json')).catch(() => null)
    if (i) {
      const j = await readJson<InkFile>(this.fs, this.join(dest, 'ink.json')).catch(() => null)
      const joined: InkFile = { schema: SCHEMA_VERSION, paperId, authorId, strokes: unionById(j?.strokes ?? [], i.strokes ?? []) }
      await this.fs.writeAtomic(this.join(dest, 'ink.json'), JSON.stringify(joined))
    }
    // Side notes, region pictures and anything else: moved over, renamed if the name is taken.
    await this.moveTree(src, dest, new Set(['annotations.json', 'ink.json']))
    await this.relabelNotes(this.join(dest, 'notes'), authorId)
  }

  /** Moves the files of `src` into `dest`, keeping both when a name exists in each. */
  private async moveTree(src: string, dest: string, skip: Set<string>): Promise<void> {
    let items: { name: string; dir: boolean }[] = []
    try {
      items = await this.fs.list(src)
    } catch {
      return
    }
    await this.fs.mkdir(dest)
    for (const item of items) {
      if (skip.has(item.name)) continue
      const from = this.join(src, item.name)
      if (item.dir) {
        await this.moveTree(from, this.join(dest, item.name), new Set())
        continue
      }
      let to = this.join(dest, item.name)
      if (await this.fs.exists(to)) {
        const dot = item.name.lastIndexOf('.')
        const stem = dot > 0 ? item.name.slice(0, dot) : item.name
        const ext = dot > 0 ? item.name.slice(dot) : ''
        for (let n = 2; await this.fs.exists(to); n++) to = this.join(dest, `${stem}-${n}${ext}`)
      }
      await this.fs.rename(from, to)
    }
  }

  /** The newest modified time of any file under `dir`, or null when it holds no files. */
  private async newestChange(dir: string): Promise<number | null> {
    let newest: number | null = null
    let items: { name: string; dir: boolean }[] = []
    try {
      items = await this.fs.list(dir)
    } catch {
      return null
    }
    for (const item of items) {
      const path = this.join(dir, item.name)
      const t = item.dir ? await this.newestChange(path) : await this.fs.mtime(path)
      if (t !== null && (newest === null || t > newest)) newest = t
    }
    return newest
  }

  /** Matches titles, authors, tags, margin notes and side notes. All words must match. */
  async search(query: string, authorId: string): Promise<string[]> {
    await this.ensureLoaded()
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    if (words.length === 0) return this.list().map((e) => e.meta.id)
    const hits: string[] = []
    await Promise.all(
      this.list().map(async (entry) => {
        const text = await this.searchableText(entry, authorId)
        if (words.every((w) => text.includes(w))) hits.push(entry.meta.id)
      })
    )
    return hits
  }

  private async searchableText(entry: PaperEntry, authorId: string): Promise<string> {
    const { meta } = entry
    const parts = [meta.short_name ?? '', meta.title, meta.authors.join(' '), meta.tags.join(' '), meta.venue, meta.arxiv]
    const annotations = await readJson<Annotations>(
      this.fs,
      this.join(this.layerDir(entry, authorId), 'annotations.json')
    ).catch(() => null)
    if (annotations) parts.push(...annotations.marginNotes.map((n) => n.text))
    const notes = await this.listSideNotes(meta.id).catch(() => [] as SideNote[])
    parts.push(...notes.flatMap((n) => [n.title, n.body]))
    const answers = await this.listAnswers(meta.id, authorId).catch(() => [] as Answer[])
    parts.push(...answers.map((a) => a.body))
    return parts.join('\n').toLowerCase()
  }
}

/** Items of `first` and of `second`, by id; `first`'s copy wins when both have one. */
function unionById<T extends { id: string }>(first: T[], second: T[]): T[] {
  const seen = new Set(first.map((x) => x.id))
  return [...first, ...second.filter((x) => !seen.has(x.id))]
}

export function sideNoteFromText(text: string, path: string): SideNote {
  const { data, body } = parseFrontmatter(text)
  return {
    id: str(data.id) || posixBasename(path, '.md'),
    author: str(data.author),
    generated_by: str(data.generated_by),
    kind: str(data.kind) || 'note',
    targets: strList(data.targets),
    created: str(data.created),
    title: str(data.title) || posixBasename(path, '.md'),
    pinned: data.pinned === true,
    body: body.replace(/^\r?\n/, ''),
    path
  }
}
