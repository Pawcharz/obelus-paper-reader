import { describe, expect, it } from 'vitest'
import { memoryFs } from './memoryFs'
import { posixBasename, posixJoin } from '../../src/shared/storage/fs'
import { PaperStore } from '../../src/shared/storage/paperStore'
import { MapStore } from '../../src/shared/storage/mapStore'
import { MobileLibrary } from '../../src/mobile/library'
import { noteSnippet } from '../../src/mobile/reader/marks'
import { describeIdentity } from '../../src/mobile/identity'
import type { MarginNote } from '../../src/shared/types'

const ROOT = '/storage/emulated/0/Paper Library'

async function libraryWithPaper() {
  const fs = memoryFs()
  const store = new PaperStore(ROOT, fs)
  await store.ensure('Personal', 'ws1')
  await fs.writeAtomic('/tmp/x.pdf', new Uint8Array([37, 80, 68, 70]))
  const entry = await store.add({
    meta: { id: 'arxiv:1912.01603', title: 'Dream to Control', authors: ['Danijar Hafner'], year: 2019, venue: '', arxiv: '1912.01603', doi: '', url: '' },
    pdf: { path: '/tmp/x.pdf', move: false }
  })
  return { fs, store, entry }
}

describe('posix paths for Android', () => {
  it('joins and names paths', () => {
    expect(posixJoin('/storage/emulated/0', 'Paper Library', 'papers')).toBe('/storage/emulated/0/Paper Library/papers')
    expect(posixJoin('/a/', '/b', './c', '../d')).toBe('/a/b/d')
    expect(posixBasename('/a/b/note.md', '.md')).toBe('note')
    expect(posixBasename('C:\\lib\\n_1.md', '.md')).toBe('n_1')
  })
})

describe('shared paper store on a non-Node file system', () => {
  it('adds, lists and updates papers', async () => {
    const { store, entry, fs } = await libraryWithPaper()
    expect(entry.folder.startsWith(`${ROOT}/papers/`)).toBe(true)
    expect(await fs.exists(store.pdfPath(entry))).toBe(true)
    const again = new PaperStore(ROOT, fs)
    const list = await again.refresh()
    expect(list.map((p) => p.meta.title)).toEqual(['Dream to Control'])
    const upd = await again.update('arxiv:1912.01603', { status: 'read', read_on: '2026-12-08' })
    expect(upd.meta.status).toBe('read')
    expect(await fs.readText(`${entry.folder}/paper.md`)).toContain('status: read')
  })

  it('keeps each identity apart and loads them all', async () => {
    const { store, fs } = await libraryWithPaper()
    const lib = new MobileLibrary(ROOT, fs, 'phone-abc')
    await lib.changeAnnotations('arxiv:1912.01603', (a) => {
      a.targets.push({ id: 't1', kind: 'text', page: 0, rects: [[1, 2, 3, 4]], style: 'selection', createdAt: 'now' })
    })
    const desk = (await store.loadLayer('arxiv:1912.01603', 'google-1'))
    desk.annotations.marginNotes.push({
      id: 'm1', page: 0, box: [-100, 10, 90, 20], strokeIds: [], text: 'from the laptop', candidates: [], corrected: false,
      kind: 'note', targetIds: [], createdAt: 'x', updatedAt: 'x', input: 'typed'
    })
    await store.saveAnnotations('arxiv:1912.01603', 'google-1', desk.annotations)
    const all = await store.loadAllLayers('arxiv:1912.01603')
    expect(all.map((l) => l.person)).toEqual(['google-1', 'phone-abc'])
    const others = await lib.otherLayers('arxiv:1912.01603')
    expect(others.map((o) => o.layer.annotations.marginNotes[0]?.text)).toEqual(['from the laptop'])
    const mine = await lib.myAnnotations('arxiv:1912.01603')
    expect(mine.authorId).toBe('phone-abc')
    expect(mine.targets.map((t) => t.id)).toEqual(['t1'])
  })

  it('changes the notes as they are on disk, keeping what a sync brought in meanwhile', async () => {
    const { fs } = await libraryWithPaper()
    const lib = new MobileLibrary(ROOT, fs, 'google-1')
    await lib.changeAnnotations('arxiv:1912.01603', (a) => void a.targets.push({ id: 'phone', kind: 'paper', createdAt: 'x' }))
    // The laptop's version arrives through FolderSync with a mark of its own.
    const other = new PaperStore(ROOT, fs)
    const synced = (await other.loadLayer('arxiv:1912.01603', 'google-1')).annotations
    synced.targets.push({ id: 'laptop', kind: 'paper', createdAt: 'y' })
    await other.saveAnnotations('arxiv:1912.01603', 'google-1', synced)
    const after = await lib.changeAnnotations('arxiv:1912.01603', (a) => void a.targets.push({ id: 'phone2', kind: 'paper', createdAt: 'z' }))
    expect(after.targets.map((t) => t.id)).toEqual(['phone', 'laptop', 'phone2'])
  })

  it('makes, lists and deletes side notes', async () => {
    const { fs } = await libraryWithPaper()
    const lib = new MobileLibrary(ROOT, fs, 'phone-abc')
    const n = await lib.createSideNote('arxiv:1912.01603', 'Summary', 'Body with $x$')
    expect(n.path).toContain('/people/phone-abc/notes/')
    expect((await lib.listSideNotes('arxiv:1912.01603')).map((s) => s.title)).toEqual(['Summary'])
    await lib.saveSideNote({ ...n, body: 'Changed' })
    expect((await lib.listSideNotes('arxiv:1912.01603'))[0].body).toBe('Changed')
    await lib.deleteSideNote(n.path)
    expect(await lib.listSideNotes('arxiv:1912.01603')).toEqual([])
    await expect(lib.deleteSideNote('/elsewhere/x.md')).rejects.toThrow()
  })

  it('lists identities and merges one into another', async () => {
    const { store } = await libraryWithPaper()
    await store.saveAnnotations('arxiv:1912.01603', 'phone-abc', { schema: 1, paperId: 'arxiv:1912.01603', authorId: 'phone-abc', targets: [{ id: 'a', kind: 'paper', createdAt: '' }], marginNotes: [] })
    await store.saveAnnotations('arxiv:1912.01603', 'google-1', { schema: 1, paperId: 'arxiv:1912.01603', authorId: 'google-1', targets: [{ id: 'b', kind: 'paper', createdAt: '' }], marginNotes: [] })
    expect((await store.layerOwners('google-1')).map((o) => o.authorId).sort()).toEqual(['google-1', 'phone-abc'])
    expect(await store.mergeLayers('phone-abc', 'google-1')).toBe(1)
    const merged = await store.loadLayer('arxiv:1912.01603', 'google-1')
    expect(merged.annotations.targets.map((t) => t.id)).toEqual(['b', 'a'])
    expect((await store.layerOwners('google-1')).map((o) => o.authorId)).toEqual(['google-1'])
  })

  it('stores maps', async () => {
    const fs = memoryFs()
    const maps = new MapStore(ROOT, fs)
    const m = await maps.create('World models')
    const m2 = await maps.create('World models')
    expect(m2.id).not.toBe(m.id)
    expect((await maps.list()).map((x) => x.name)).toEqual(['World models', 'World models'])
  })

  it('writes down who an account is, once, and reads it back for the phone', async () => {
    const fs = memoryFs()
    const store = new PaperStore(ROOT, fs)
    expect(await store.identities()).toEqual({})
    await store.recordIdentity('google-123', { name: 'Ada Lovelace', email: 'ada@example.com' })
    const file = `${ROOT}/people/google-123.json`
    expect(JSON.parse(await fs.readText(file))).toEqual({ name: 'Ada Lovelace', email: 'ada@example.com' })
    fs.files.set(file, JSON.stringify({ name: 'Ada Lovelace', email: 'ada@example.com', extra: 1 }))
    await store.recordIdentity('google-123', { name: 'Ada Lovelace', email: 'ada@example.com' })
    expect(await fs.readText(file)).toContain('extra') // unchanged: nothing to sync
    fs.files.set(`${ROOT}/people/broken.json`, '{ half')
    expect(await store.identities()).toEqual({ 'google-123': { name: 'Ada Lovelace', email: 'ada@example.com' } })
    const names = await store.identities()
    expect(describeIdentity('google-123', 'phone-1', names).title).toBe('Ada Lovelace')
    expect(describeIdentity('google-999', 'phone-1', names)).toMatchObject({ title: 'Google account', account: true })
    expect(describeIdentity('phone-1', 'phone-1', names).title).toBe('This phone')
  })
})

describe('note labels on the page edge', () => {
  const note = (text: string, input?: 'typed' | 'ink'): MarginNote => ({ text, input } as MarginNote)
  it('shows the first words, cut at a word', () => {
    expect(noteSnippet(note('Imagination as training signal'))).toBe('Imagination as training…')
    expect(noteSnippet(note('Short one'))).toBe('Short one')
    expect(noteSnippet(note('  spaced\n out  '))).toBe('spaced out')
  })
  it('says what an unread note is', () => {
    expect(noteSnippet(note('', 'ink'))).toBe('Handwriting')
    expect(noteSnippet(note('', 'typed'))).toBe('(empty)')
  })
})
