import { promises as fs } from 'node:fs'
import { basename, join } from 'node:path'
import type { LibraryFs } from '../../shared/storage/fs'
import { moveFile, withRetry, writeAtomic } from './atomic'

/** The library's file access on the desktop, with the retries OneDrive's locks need (atomic.ts). */
export const nodeFs: LibraryFs = {
  join,
  basename: (path, ext) => basename(path, ext),
  readText: (path) => withRetry(() => fs.readFile(path, 'utf8')),
  readBytes: async (path) => new Uint8Array(await withRetry(() => fs.readFile(path))),
  writeAtomic,
  list: async (dir) =>
    (await fs.readdir(dir, { withFileTypes: true })).map((d) => ({ name: d.name, dir: d.isDirectory() })),
  mkdir: async (dir) => {
    await fs.mkdir(dir, { recursive: true })
  },
  remove: (path) => fs.rm(path, { recursive: true, force: true }),
  rename: async (from, to) => {
    const stat = await fs.stat(from)
    if (stat.isDirectory()) {
      await withRetry(() => fs.rename(from, to)).catch(async () => {
        // A rename across a locked folder can fail on OneDrive: copy, then remove.
        await fs.cp(from, to, { recursive: true })
        await fs.rm(from, { recursive: true, force: true })
      })
    } else await moveFile(from, to)
  },
  copyFile: (from, to) => withRetry(() => fs.copyFile(from, to)),
  mtime: async (path) => (await fs.stat(path).catch(() => null))?.mtimeMs ?? null,
  exists: async (path) => {
    try {
      await fs.access(path)
      return true
    } catch {
      return false
    }
  }
}
