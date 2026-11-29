import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fingerprint, isPaperFile, keepVersion, layerFolders, listVersions, paperFiles, replaceFiles, restoreVersion, versionDir } from '../../src/main/storage/paperVersions'

// Before a report's PDF is replaced, the paper as it is goes into a dated folder in the paper's
// own folder, and can be put back. Nothing is ever deleted.

let folder: string

async function put(relative: string, text: string): Promise<void> {
  await fs.mkdir(join(folder, relative, '..'), { recursive: true })
  await fs.writeFile(join(folder, relative), text)
}
const read = (relative: string): Promise<string> => fs.readFile(join(folder, relative), 'utf8')
const there = (relative: string): Promise<boolean> => fs.access(join(folder, relative)).then(() => true, () => false)

beforeEach(async () => {
  folder = await fs.mkdtemp(join(tmpdir(), 'pr-versions-'))
  await put('paper.md', '---\nid: local:1\n---\n')
  await put('paper.pdf', 'old pdf')
  await put('original.html', '<p>report</p>')
  await put('people/me/annotations.json', '{"targets":["old"]}')
  await put('people/me/ink.json', '{"strokes":["old"]}')
  await put('people/me/notes/answers.md', 'see [p](page:2)')
  await put('people/me/regions/t_1.png', 'old picture')
  await put('people/ann/annotations.json', '{"targets":["ann old"]}')
  await put('people/empty/notes/only-a-note.md', 'a note')
  await put('group/notes/shared.md', 'for everyone')
})

afterEach(async () => {
  await fs.rm(folder, { recursive: true, force: true })
})

describe('what belongs to a paper', () => {
  it('lists the PDF, each person\'s marks, ink, side notes and pictures, and the group notes', async () => {
    expect(await paperFiles(folder)).toEqual([
      'paper.pdf',
      'people/ann/annotations.json',
      'people/empty/notes/only-a-note.md',
      'people/me/annotations.json',
      'people/me/ink.json',
      'people/me/notes/answers.md',
      'people/me/regions/t_1.png',
      'group/notes/shared.md'
    ])
  })
  it('counts as people those with marks or ink', async () => {
    expect(await layerFolders(folder)).toEqual(['ann', 'me'])
  })
  it('refuses paths outside those', () => {
    expect(isPaperFile('people/me/annotations.json')).toBe(true)
    expect(isPaperFile('people/me/notes/a.md')).toBe(true)
    expect(isPaperFile('paper.md')).toBe(false)
    expect(isPaperFile('original.html')).toBe(false)
    expect(isPaperFile('people/../../x/annotations.json')).toBe(false)
    expect(isPaperFile('people/me/notes/../../../../a.md')).toBe(false)
    expect(isPaperFile('backups/x/paper.pdf')).toBe(false)
    expect(isPaperFile('C:/x/paper.pdf')).toBe(false)
  })
  it('the fingerprint changes when a note changes, and not otherwise', async () => {
    const a = await fingerprint(folder)
    expect(await fingerprint(folder)).toBe(a)
    await put('people/ann/annotations.json', '{"targets":["ann new"]}')
    expect(await fingerprint(folder)).not.toBe(a)
  })
})

describe('keeping a version', () => {
  it('copies everything into a dated folder and leaves the paper as it is', async () => {
    const v = await keepVersion(folder, 'rebuild', new Date(2026, 10, 29, 14, 5, 33))
    expect(v.name).toBe('2026-11-29 14.05.33 before rebuild')
    const dir = versionDir(folder, v.name)
    expect(await fs.readFile(join(dir, 'paper.pdf'), 'utf8')).toBe('old pdf')
    expect(await fs.readFile(join(dir, 'people/me/ink.json'), 'utf8')).toBe('{"strokes":["old"]}')
    expect(await fs.readFile(join(dir, 'people/me/regions/t_1.png'), 'utf8')).toBe('old picture')
    expect(await fs.readFile(join(dir, 'people/ann/annotations.json'), 'utf8')).toBe('{"targets":["ann old"]}')
    expect(await fs.readFile(join(dir, 'group/notes/shared.md'), 'utf8')).toBe('for everyone')
    expect(await read('paper.pdf')).toBe('old pdf')
    // A backup is not taken for a person's notes: it sits outside people/.
    expect(await layerFolders(folder)).toEqual(['ann', 'me'])
    expect(await paperFiles(folder)).toHaveLength(8)
  })
  it('two in the same second get different folders; the newest is listed first', async () => {
    const when = new Date(2026, 10, 29, 14, 5, 33)
    const a = await keepVersion(folder, 'rebuild', when)
    const b = await keepVersion(folder, 'rebuild', when)
    const c = await keepVersion(folder, 'restore', new Date(2026, 10, 30, 9, 0, 0))
    expect(b.name).not.toBe(a.name)
    expect((await listVersions(folder)).map((v) => v.name)).toEqual([c.name, b.name, a.name])
  })
  it('a folder that was never finished is not offered', async () => {
    await put('backups/2026-11-29 10.00.00 before rebuild/paper.pdf', 'half')
    expect(await listVersions(folder)).toEqual([])
  })
})

describe('replacing the files', () => {
  it('writes them all', async () => {
    const kept = await keepVersion(folder, 'rebuild')
    await put('new.pdf', 'new pdf')
    await replaceFiles(folder, [
      { relative: 'people/me/annotations.json', data: '{"targets":["new"]}' },
      { relative: 'people/me/regions/t_2.png', data: new Uint8Array([1, 2, 3]) },
      { relative: 'paper.pdf', from: join(folder, 'new.pdf') }
    ], kept)
    expect(await read('paper.pdf')).toBe('new pdf')
    expect(await read('people/me/annotations.json')).toBe('{"targets":["new"]}')
    expect(await there('people/me/regions/t_2.png')).toBe(true)
  })
  it('puts everything back when one of them cannot be written', async () => {
    const kept = await keepVersion(folder, 'rebuild')
    await expect(replaceFiles(folder, [
      { relative: 'people/me/annotations.json', data: '{"targets":["new"]}' },
      { relative: 'people/me/regions/t_2.png', data: 'new picture' },
      { relative: 'paper.pdf', from: join(folder, 'no-such-file.pdf') }
    ], kept)).rejects.toThrow()
    expect(await read('people/me/annotations.json')).toBe('{"targets":["old"]}')
    expect(await read('paper.pdf')).toBe('old pdf')
    expect(await there('people/me/regions/t_2.png')).toBe(false)
  })
  it('never writes outside the paper', async () => {
    const kept = await keepVersion(folder, 'rebuild')
    await expect(replaceFiles(folder, [{ relative: '../escape/annotations.json', data: 'x' }], kept)).rejects.toThrow(/Not a file of this paper/)
    await expect(replaceFiles(folder, [{ relative: 'paper.md', data: 'x' }], kept)).rejects.toThrow(/Not a file of this paper/)
    expect(await read('paper.md')).toContain('local:1')
  })
})

describe('restoring the previous version', () => {
  it('puts the old files back and keeps the new ones as a version too, so it can be taken back', async () => {
    const before = await keepVersion(folder, 'rebuild', new Date(2026, 10, 29, 14, 0, 0))
    await replaceFiles(folder, [
      { relative: 'paper.pdf', data: 'new pdf' },
      { relative: 'people/me/annotations.json', data: '{"targets":["new"]}' },
      { relative: 'people/me/notes/answers.md', data: 'see [p](page:3)' }
    ], before)
    // Written after the rebuild: it must survive a restore.
    await put('people/me/notes/later.md', 'written later')

    const r = await restoreVersion(folder, before.name, new Date(2026, 10, 29, 15, 0, 0))
    expect(r.kept.kind).toBe('restore')
    expect(await read('paper.pdf')).toBe('old pdf')
    expect(await read('people/me/annotations.json')).toBe('{"targets":["old"]}')
    expect(await read('people/me/notes/answers.md')).toBe('see [p](page:2)')
    expect(await read('people/me/notes/later.md')).toBe('written later')

    // The newest version is now the rebuilt paper: restoring again brings the rebuild back.
    const newest = (await listVersions(folder))[0]
    expect(newest.name).toBe(r.kept.name)
    await restoreVersion(folder, newest.name, new Date(2026, 10, 29, 16, 0, 0))
    expect(await read('paper.pdf')).toBe('new pdf')
    expect(await read('people/me/annotations.json')).toBe('{"targets":["new"]}')
    expect(await read('people/me/notes/answers.md')).toBe('see [p](page:3)')
    expect(await listVersions(folder)).toHaveLength(3)
  })
  it('refuses a version that is missing a file, and changes nothing', async () => {
    const v = await keepVersion(folder, 'rebuild')
    await fs.rm(join(versionDir(folder, v.name), 'paper.pdf'))
    await put('paper.pdf', 'new pdf')
    await expect(restoreVersion(folder, v.name)).rejects.toThrow(/missing paper.pdf/)
    expect(await read('paper.pdf')).toBe('new pdf')
    expect(await listVersions(folder)).toHaveLength(1)
  })
  it('refuses a name that is not a kept version', async () => {
    await expect(restoreVersion(folder, '../..')).rejects.toThrow()
  })
})
