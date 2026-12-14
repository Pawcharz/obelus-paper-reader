import { LibraryFs, notFound, posixBasename, posixJoin } from '../../src/shared/storage/fs'

/** A library held in memory with '/' paths, as the Android app sees its files. */
export function memoryFs(): LibraryFs & { files: Map<string, string | Uint8Array> } {
  const files = new Map<string, string | Uint8Array>()
  const dirs = new Set<string>(['/'])
  const parent = (p: string) => p.slice(0, p.lastIndexOf('/')) || '/'
  const mkdirs = (p: string) => {
    for (let d = p; d && d !== '/'; d = parent(d)) dirs.add(d)
  }
  const get = (p: string) => {
    const v = files.get(p)
    if (v === undefined) throw notFound(p)
    return v
  }
  return {
    files,
    join: posixJoin,
    basename: posixBasename,
    readText: async (p) => {
      const v = get(p)
      return typeof v === 'string' ? v : new TextDecoder().decode(v)
    },
    readBytes: async (p) => {
      const v = get(p)
      return typeof v === 'string' ? new TextEncoder().encode(v) : v
    },
    writeAtomic: async (p, data) => {
      mkdirs(parent(p))
      files.set(p, data)
    },
    list: async (d) => {
      if (!dirs.has(d)) throw notFound(d)
      const names = new Map<string, boolean>()
      for (const f of files.keys()) if (parent(f) === d) names.set(f.slice(d.length + 1), false)
      for (const x of dirs) if (x !== d && parent(x) === d) names.set(x.slice(d.length + 1), true)
      return [...names].map(([name, dir]) => ({ name, dir }))
    },
    mkdir: async (d) => mkdirs(d),
    remove: async (p) => {
      for (const f of [...files.keys()]) if (f === p || f.startsWith(p + '/')) files.delete(f)
      for (const d of [...dirs]) if (d === p || d.startsWith(p + '/')) dirs.delete(d)
    },
    rename: async (from, to) => {
      if (files.has(from)) {
        mkdirs(parent(to))
        files.set(to, files.get(from)!)
        files.delete(from)
        return
      }
      if (!dirs.has(from)) throw notFound(from)
      for (const f of [...files.keys()]) if (f.startsWith(from + '/')) {
        const dest = to + f.slice(from.length)
        mkdirs(parent(dest))
        files.set(dest, files.get(f)!)
        files.delete(f)
      }
      for (const d of [...dirs]) if (d === from || d.startsWith(from + '/')) {
        dirs.delete(d)
        mkdirs(to + d.slice(from.length))
      }
    },
    copyFile: async (from, to) => {
      mkdirs(parent(to))
      files.set(to, get(from))
    },
    mtime: async (p) => (files.has(p) ? 1_700_000_000_000 : null),
    exists: async (p) => files.has(p) || dirs.has(p)
  }
}
