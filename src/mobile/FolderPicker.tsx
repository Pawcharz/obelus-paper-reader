import { useEffect, useState } from 'react'
import { platformFs, storageRoot } from './platform'
import { Icon } from './ui'

/** Browses shared storage folder by folder, so the library is chosen without typing a path. */
export function FolderPicker({ start, onChoose }: { start: string | null; onChoose: (path: string) => void }) {
  const fs = platformFs()
  const [top, setTop] = useState('')
  const [path, setPath] = useState('')
  const [items, setItems] = useState<{ name: string; library: boolean }[] | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    void (async () => {
      const root = await storageRoot()
      setTop(root)
      setPath(start && start.startsWith(root) ? start : root)
    })()
  }, [start])

  useEffect(() => {
    if (!path) return
    setItems(null)
    setError('')
    void (async () => {
      try {
        const dirs = (await fs.list(path)).filter((d) => d.dir && !d.name.startsWith('.')).map((d) => d.name)
        dirs.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
        const marked = await Promise.all(
          dirs.map(async (name) => ({ name, library: await fs.exists(fs.join(path, name, 'papers')).catch(() => false) }))
        )
        setItems(marked)
      } catch (e) {
        setError(String(e))
        setItems([])
      }
    })()
  }, [path])

  const up = path !== top ? path.slice(0, path.lastIndexOf('/')) || '/' : null
  const here = path.startsWith(top) ? path.slice(top.length) || '/' : path

  return (
    <div className="picker">
      <div className="picker-path">
        {up && (
          <button className="icon-btn" aria-label="Up one folder" onClick={() => setPath(up)}>{Icon.back}</button>
        )}
        <span className="picker-here">{here}</span>
      </div>
      <div className="picker-list">
        {items === null && <div className="hint pad">Reading…</div>}
        {error && <div className="error pad">{error}</div>}
        {items?.length === 0 && !error && <div className="hint pad">No folders here.</div>}
        {items?.map((it) => (
          <button key={it.name} className="picker-row" onClick={() => setPath(fs.join(path, it.name))}>
            {Icon.folder}
            <span className="picker-name">{it.name}</span>
            {it.library && <span className="badge">library</span>}
          </button>
        ))}
      </div>
      <div className="picker-foot">
        <button className="btn primary big" onClick={() => onChoose(path)}>Use this folder</button>
      </div>
    </div>
  )
}
