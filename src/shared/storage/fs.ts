/**
 * The file access the library code needs, so the same paper and map stores run on the desktop
 * (Node's fs, main/storage/nodeFs.ts) and on Android (Capacitor, mobile/storage/capacitorFs.ts).
 *
 * Paths are whatever the platform uses: the stores only build them with `join` and never take
 * them apart beyond `basename`.
 */
export interface DirItem {
  name: string
  dir: boolean
}

export interface LibraryFs {
  join(...parts: string[]): string
  /** The last part of a path, without `ext` when it ends with it. */
  basename(path: string, ext?: string): string
  /** Fails with an error whose `code` is 'ENOENT' when the file is not there. */
  readText(path: string): Promise<string>
  readBytes(path: string): Promise<Uint8Array>
  /** Writes to a temporary name and renames, making the folders on the way. */
  writeAtomic(path: string, data: string | Uint8Array): Promise<void>
  /** Fails with an error whose `code` is 'ENOENT' when the folder is not there. */
  list(dir: string): Promise<DirItem[]>
  /** Makes the folder and any above it; nothing happens if it is there. */
  mkdir(dir: string): Promise<void>
  /** Removes a file or a whole folder; nothing happens if it is not there. */
  remove(path: string): Promise<void>
  /** Moves a file or folder, making the folder it goes into. */
  rename(from: string, to: string): Promise<void>
  copyFile(from: string, to: string): Promise<void>
  /** Last modified time in milliseconds, or null when it is not there. */
  mtime(path: string): Promise<number | null>
  exists(path: string): Promise<boolean>
}

export function notFound(path: string): Error {
  return Object.assign(new Error(`ENOENT: no such file or directory, '${path}'`), { code: 'ENOENT' })
}

export function isNotFound(e: unknown): boolean {
  return (e as { code?: string } | null)?.code === 'ENOENT'
}

/** A JSON file's contents, or null when it is not there. */
export async function readJson<T>(fs: LibraryFs, path: string): Promise<T | null> {
  try {
    return JSON.parse(await fs.readText(path)) as T
  } catch (e) {
    if (isNotFound(e)) return null
    throw e
  }
}

/** Path helpers for '/'-separated paths (Android, and tests). */
export function posixJoin(...parts: string[]): string {
  const absolute = parts[0]?.startsWith('/') ?? false
  const out: string[] = []
  for (const part of parts.join('/').split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') out.pop()
    else out.push(part)
  }
  return (absolute ? '/' : '') + out.join('/')
}

export function posixBasename(path: string, ext?: string): string {
  const name = path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? ''
  return ext && name.endsWith(ext) && name !== ext ? name.slice(0, -ext.length) : name
}
