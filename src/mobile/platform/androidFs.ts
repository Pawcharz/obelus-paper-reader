import type { LibraryFs } from '../../shared/storage/fs'
import { notFound, posixBasename, posixJoin } from '../../shared/storage/fs'
import { fileUrl, LibraryFiles } from './native'

/** The plugin reports a missing file with this text; it becomes the ENOENT the stores expect. */
function mapError(e: unknown, path: string): unknown {
  const msg = String((e as { message?: string } | null)?.message ?? e)
  return /ENOENT|not found|does not exist|no such file/i.test(msg) ? notFound(path) : e
}

function toBase64(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

function fromBase64(b64: string): Uint8Array {
  const s = atob(b64)
  const out = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i)
  return out
}

/** The library's file access on Android: absolute paths in shared storage, through LibraryFiles. */
export const androidFs: LibraryFs = {
  join: posixJoin,
  basename: posixBasename,
  readText: async (path) => {
    try {
      return (await LibraryFiles.readText({ path })).text
    } catch (e) {
      throw mapError(e, path)
    }
  },
  readBytes: async (path) => {
    // Big files (PDFs) come through the WebView's own file server, without base64 over the bridge.
    try {
      const res = await fetch(fileUrl(path))
      if (res.ok) return new Uint8Array(await res.arrayBuffer())
    } catch {
      /* fall back to the plugin */
    }
    try {
      return fromBase64((await LibraryFiles.readBase64({ path })).data)
    } catch (e) {
      throw mapError(e, path)
    }
  },
  writeAtomic: async (path, data) => {
    if (typeof data === 'string') await LibraryFiles.writeText({ path, text: data })
    else await LibraryFiles.writeBase64({ path, data: toBase64(data) })
  },
  list: async (path) => {
    try {
      return (await LibraryFiles.list({ path })).items
    } catch (e) {
      throw mapError(e, path)
    }
  },
  mkdir: async (path) => {
    await LibraryFiles.mkdir({ path })
  },
  remove: async (path) => {
    await LibraryFiles.remove({ path })
  },
  rename: async (from, to) => {
    try {
      await LibraryFiles.rename({ from, to })
    } catch (e) {
      throw mapError(e, from)
    }
  },
  copyFile: async (from, to) => {
    try {
      await LibraryFiles.copy({ from, to })
    } catch (e) {
      throw mapError(e, from)
    }
  },
  mtime: async (path) => {
    const s = await LibraryFiles.stat({ path })
    return s.exists ? s.mtime : null
  },
  exists: async (path) => (await LibraryFiles.stat({ path })).exists
}
