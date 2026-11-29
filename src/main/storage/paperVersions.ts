import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { dirname, join } from 'node:path'
import { exists, readJson, withRetry, writeAtomic } from './atomic'

/**
 * Kept versions of a paper: its PDF and everything written on it, copied into
 * `<paper>/backups/<date> <why>/` before the PDF is replaced (a report rebuilt from its HTML), so
 * the change can be taken back. Nothing here ever deletes a version.
 */

export type VersionKind = 'rebuild' | 'restore'

export interface VersionInfo {
  /** Folder name under `backups/`. */
  name: string
  kind: VersionKind
  /** ISO time it was made. */
  made: string
  /** Files it holds, relative to the paper's folder, with forward slashes. */
  files: string[]
}

interface Manifest extends Omit<VersionInfo, 'name'> {
  schema: number
}

const BACKUPS = 'backups'

/** A path, relative to the paper's folder, that belongs to what is written on the paper. */
export function isPaperFile(relative: string): boolean {
  return (
    relative === 'paper.pdf' ||
    /^people\/[^/\\]+\/(annotations\.json|ink\.json|notes\/[^/\\]+\.md|regions\/[^/\\]+\.png)$/.test(relative) ||
    /^group\/notes\/[^/\\]+\.md$/.test(relative)
  ) && !relative.split('/').includes('..')
}

async function names(dir: string): Promise<string[]> {
  try {
    return (await fs.readdir(dir)).sort()
  } catch {
    return []
  }
}

/** The people who wrote on the paper: the folders under `people/` that hold marks or ink. */
export async function layerFolders(folder: string): Promise<string[]> {
  const out: string[] = []
  for (const person of await names(join(folder, 'people'))) {
    const dir = join(folder, 'people', person)
    if ((await exists(join(dir, 'annotations.json'))) || (await exists(join(dir, 'ink.json')))) out.push(person)
  }
  return out
}

/** The PDF and every file of marks, ink, side notes and region pictures, relative to the paper's folder. */
export async function paperFiles(folder: string): Promise<string[]> {
  const out: string[] = []
  if (await exists(join(folder, 'paper.pdf'))) out.push('paper.pdf')
  for (const person of await names(join(folder, 'people'))) {
    const base = `people/${person}`
    for (const f of ['annotations.json', 'ink.json']) if (await exists(join(folder, base, f))) out.push(`${base}/${f}`)
    for (const f of await names(join(folder, base, 'notes'))) if (f.endsWith('.md')) out.push(`${base}/notes/${f}`)
    for (const f of await names(join(folder, base, 'regions'))) if (f.endsWith('.png')) out.push(`${base}/regions/${f}`)
  }
  for (const f of await names(join(folder, 'group', 'notes'))) if (f.endsWith('.md')) out.push(`group/notes/${f}`)
  return out.filter(isPaperFile)
}

/** Changes whenever any of those files does, so work done on a stale copy is never written back. */
export async function fingerprint(folder: string): Promise<string> {
  const hash = createHash('sha256')
  for (const f of await paperFiles(folder)) {
    hash.update(f)
    hash.update(await withRetry(() => fs.readFile(join(folder, f))))
  }
  return hash.digest('hex')
}

function stamp(now: Date): string {
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())} ${p(now.getHours())}.${p(now.getMinutes())}.${p(now.getSeconds())}`
}

/** Copies the paper as it is now into a new dated folder under `backups/`. */
export async function keepVersion(folder: string, kind: VersionKind, now = new Date()): Promise<VersionInfo> {
  const label = kind === 'rebuild' ? 'before rebuild' : 'before restore'
  let name = `${stamp(now)} ${label}`
  for (let i = 2; await exists(join(folder, BACKUPS, name)); i++) name = `${stamp(now)} ${label} ${i}`
  const dir = join(folder, BACKUPS, name)
  const files = await paperFiles(folder)
  for (const f of files) {
    await fs.mkdir(dirname(join(dir, f)), { recursive: true })
    await withRetry(() => fs.copyFile(join(folder, f), join(dir, f)))
  }
  // Checked before anything is replaced: every copy is there and as long as its original.
  for (const f of files) {
    const [a, b] = await Promise.all([fs.stat(join(folder, f)), fs.stat(join(dir, f))])
    if (a.size !== b.size) throw new Error(`The backup of ${f} is not complete`)
  }
  const manifest: Manifest = { schema: 1, kind, made: now.toISOString(), files }
  // Written last: a folder without it is a backup that was never finished, and is not offered.
  await writeAtomic(join(dir, 'version.json'), JSON.stringify(manifest, null, 2))
  return { name, kind, made: manifest.made, files }
}

/** Kept versions, newest first. */
export async function listVersions(folder: string): Promise<VersionInfo[]> {
  const out: VersionInfo[] = []
  for (const name of await names(join(folder, BACKUPS))) {
    const m = await readJson<Manifest>(join(folder, BACKUPS, name, 'version.json')).catch(() => null)
    if (m && Array.isArray(m.files) && typeof m.made === 'string') out.push({ name, kind: m.kind, made: m.made, files: m.files.filter(isPaperFile) })
  }
  return out.sort((a, b) => b.made.localeCompare(a.made) || b.name.localeCompare(a.name))
}

export function versionDir(folder: string, name: string): string {
  if (!name || /[\\/]|^\.+$/.test(name)) throw new Error('Not a kept version')
  return join(folder, BACKUPS, name)
}

export interface FileChange {
  /** Relative to the paper's folder, forward slashes. */
  relative: string
  /** What to write, or a file to copy from. */
  data?: string | Uint8Array
  from?: string
}

/**
 * Replaces the given files, all or none: if any of them cannot be written, the ones already
 * written are put back from the kept version and the error is passed on.
 */
export async function replaceFiles(folder: string, changes: FileChange[], kept: VersionInfo): Promise<void> {
  for (const c of changes) if (!isPaperFile(c.relative)) throw new Error(`Not a file of this paper: ${c.relative}`)
  const done: string[] = []
  try {
    for (const c of changes) {
      const data = c.data ?? (await withRetry(() => fs.readFile(c.from!)))
      done.push(c.relative)
      await writeAtomic(join(folder, c.relative), data)
    }
  } catch (e) {
    const had = new Set(kept.files)
    for (const f of done) {
      if (had.has(f)) await writeAtomic(join(folder, f), await fs.readFile(join(versionDir(folder, kept.name), f))).catch(() => undefined)
      else await fs.rm(join(folder, f), { force: true }).catch(() => undefined)
    }
    throw e
  }
}

/**
 * Puts a kept version back. The paper as it is now is kept first, as a version of its own, so this
 * can be taken back too. Files made since that version (a new side note) are left where they are.
 */
export async function restoreVersion(folder: string, name: string, now = new Date()): Promise<{ restored: VersionInfo; kept: VersionInfo }> {
  const restored = (await listVersions(folder)).find((v) => v.name === name)
  if (!restored) throw new Error('That version is not there any more')
  const dir = versionDir(folder, name)
  for (const f of restored.files) if (!(await exists(join(dir, f)))) throw new Error(`The kept version is missing ${f}`)
  const kept = await keepVersion(folder, 'restore', now)
  await replaceFiles(folder, restored.files.map((f) => ({ relative: f, from: join(dir, f) })), kept)
  return { restored, kept }
}
