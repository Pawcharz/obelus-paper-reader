import type { LibraryFs } from '../../shared/storage/fs'
import { notFound, posixBasename, posixJoin } from '../../shared/storage/fs'

/**
 * The library in a desktop browser, for working on the phone layout: the dev server
 * (vite.mobile.config.ts) serves a folder on this computer as /lib.
 */
async function call<T>(op: string, params: Record<string, string>, body?: BodyInit): Promise<T> {
  const q = new URLSearchParams(params).toString()
  const res = await fetch(`/__fs/${op}?${q}`, body !== undefined ? { method: 'POST', body } : {})
  const json = (await res.json()) as { ok: boolean; out: T; code?: string; message?: string }
  if (!json.ok) {
    if (json.code === 'ENOENT') throw notFound(params.path ?? '')
    throw Object.assign(new Error(json.message ?? 'failed'), { code: json.code })
  }
  return json.out
}

async function readRaw(path: string): Promise<Response> {
  const res = await fetch(`/__fs/read?${new URLSearchParams({ path })}`)
  if (res.headers.get('content-type')?.includes('json')) {
    const json = (await res.json()) as { code?: string; message?: string }
    if (json.code === 'ENOENT') throw notFound(path)
    throw new Error(json.message ?? 'failed')
  }
  return res
}

export const devFs: LibraryFs = {
  join: posixJoin,
  basename: posixBasename,
  readText: async (path) => (await readRaw(path)).text(),
  readBytes: async (path) => new Uint8Array(await (await readRaw(path)).arrayBuffer()),
  writeAtomic: async (path, data) => {
    await call('write', { path }, typeof data === 'string' ? data : new Blob([data as BlobPart]))
  },
  list: (path) => call('list', { path }),
  mkdir: async (path) => {
    await call('mkdir', { path })
  },
  remove: async (path) => {
    await call('remove', { path })
  },
  rename: async (path, to) => {
    await call('rename', { path, to })
  },
  copyFile: async (path, to) => {
    await call('copy', { path, to })
  },
  mtime: async (path) => (await call<{ mtime: number } | null>('stat', { path }))?.mtime ?? null,
  exists: async (path) => (await call<unknown>('stat', { path })) !== null
}
