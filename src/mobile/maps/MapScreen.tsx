import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import ELK from 'elkjs/lib/elk.bundled.js'
import type { PaperEntry, ReadingMap } from '../../shared/types'
import { acceptEdge, addEdge, addNode, groupItems, nodeLabel, papersInGroup, removeEdge, removeNode, ungroup } from '../../shared/mapLogic'
import { absoluteBoxes, applyPositions, dropBox, LaidNode, LayoutEdge, toElk, visibleGraph } from '../../shared/mapLayout'
import { pinchView, Point, View } from '../../shared/pinch'
import { newId } from '../../shared/ids'
import { waitsForReportPdf } from '../../shared/addPaper'
import { addByText, deleteMap, fetchPdf, phoneStorageRoot } from '../adding'
import type { MobileLibrary } from '../library'
import { Confirm, Icon, Sheet } from '../ui'

const elk = new ELK()
const MIN_ZOOM = 0.15
const MAX_ZOOM = 2.5
/** The smallest zoom a map opens at, as on the computer: below it the titles cannot be read. */
const READABLE = 0.6
const MAP_KEY = 'obelus.mobile.map'
const viewKey = (id: string) => `obelus.mobile.mapView.${id}`

type Box = { x: number; y: number; width: number; height: number; leaf: boolean }

interface Laid {
  mapId: string
  boxes: Map<string, Box>
  edges: LayoutEdge[]
  groups: Map<string, { title: string; collapsed: boolean; memberCount: number }>
}

/** A box's place in world units, the stage's view and its size: where it is on screen. */
function fitView(boxes: Map<string, Box>, w: number, h: number): View {
  if (boxes.size === 0 || w === 0) return { x: 0, y: 0, zoom: 1 }
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const b of boxes.values()) {
    x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y)
    x1 = Math.max(x1, b.x + b.width); y1 = Math.max(y1, b.y + b.height)
  }
  const fit = Math.min((w - 24) / (x1 - x0), (h - 24) / (y1 - y0))
  // Too small to read: start at the top left at a readable size instead of showing it all.
  const zoom = Math.min(1, Math.max(READABLE, fit))
  const cx = fit >= READABLE ? (w - (x1 - x0) * zoom) / 2 : 12
  const cy = fit >= READABLE ? (h - (y1 - y0) * zoom) / 2 : 12
  return { x: cx - x0 * zoom, y: cy - y0 * zoom, zoom }
}

/** What a finger is on: a paper, a group (its title bar, or a folded group), an arrow, or the fold switch. */
function hitAt(clientX: number, clientY: number): { paper?: string; group?: string; edge?: string; fold?: string } {
  const el = document.elementFromPoint(clientX, clientY) as Element | null
  const fold = el?.closest<HTMLElement>('[data-fold]')?.dataset.fold
  if (fold) return { fold }
  return {
    paper: el?.closest<HTMLElement>('[data-paper]')?.dataset.paper,
    group: el?.closest<HTMLElement>('[data-group]')?.dataset.group,
    edge: el?.closest<SVGElement>('[data-edge]')?.dataset.edge
  }
}

/**
 * The reading maps: the same layout as on the computer (automatic, then moved by hand), panned with
 * one finger and zoomed with two. Tapping a paper opens it, downloading it first when there is no
 * PDF yet. Edit (the pencil) changes the map, as on the computer: tap boxes to select them, drag a
 * selected box to move it (into or out of a group), draw arrows, group, ungroup, add and remove
 * papers. Maps are made, laid out again and deleted from the map list.
 */
export function MapScreen({ library, onBack, onOpen, onOpenReport, notify }: {
  library: MobileLibrary
  onBack: () => void
  onOpen: (entry: PaperEntry) => void
  onOpenReport: (entry: PaperEntry) => void
  notify: (text: string) => void
}) {
  const [maps, setMaps] = useState<ReadingMap[] | null>(null)
  const [mapId, setMapId] = useState(() => localStorage.getItem(MAP_KEY) ?? '')
  const [folds, setFolds] = useState<Record<string, boolean>>({})
  const [papers, setPapers] = useState<Map<string, PaperEntry>>(new Map())
  const [laid, setLaid] = useState<Laid | null>(null)
  const [view, setView] = useState<View>({ x: 0, y: 0, zoom: 1 })
  const [choosing, setChoosing] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const stage = useRef<HTMLDivElement>(null)

  // Editing
  const [editing, setEditing] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [edgeSel, setEdgeSel] = useState<LayoutEdge | null>(null)
  const [arrowFrom, setArrowFrom] = useState<string | null>(null)
  const [dragging, setDragging] = useState<{ id: string; dx: number; dy: number } | null>(null)
  const [naming, setNaming] = useState<'' | 'group' | 'map'>('')
  const [nameText, setNameText] = useState('')
  const [adding, setAdding] = useState(false)
  const [confirm, setConfirm] = useState<{ text: string; yes: string; run: () => void } | null>(null)
  const undo = useRef<ReadingMap[]>([])
  const [, setUndoCount] = useState(0)

  const loadPapers = useCallback(async () => {
    const entries = await library.listPapers()
    setPapers(new Map(entries.map((e) => [e.meta.id, e])))
  }, [library])

  useEffect(() => {
    void (async () => {
      try {
        const [list] = await Promise.all([library.maps.list(), loadPapers()])
        setMaps(list)
      } catch (e) {
        setError(`Could not read the maps: ${String(e)}`)
        setMaps([])
      }
    })()
  }, [library, loadPapers])

  const base = useMemo(() => (maps && maps.length ? maps.find((m) => m.id === mapId) ?? maps[0] : null), [maps, mapId])

  const map = useMemo(() => {
    if (!base) return null
    // Folding here is only for this screen; the file keeps what the computer set.
    return { ...base, groups: base.groups.map((g) => (g.id in folds ? { ...g, collapsed: folds[g.id] } : g)) }
  }, [base, folds])

  useEffect(() => {
    if (!map) return
    let cancelled = false
    void (async () => {
      const graph = visibleGraph(map)
      const auto = (await elk.layout(toElk(graph) as never)) as unknown as LaidNode
      if (cancelled) return
      const boxes = absoluteBoxes(applyPositions(auto, map.positions ?? {}))
      setLaid({
        mapId: map.id,
        boxes,
        edges: graph.edges,
        groups: new Map(graph.groups.map((g) => [`group:${g.id}`, { title: g.title, collapsed: g.collapsed, memberCount: g.memberCount }]))
      })
      setDragging(null)
    })().catch((e) => setError(`Could not lay out the map: ${String(e)}`))
    return () => { cancelled = true }
  }, [map])

  // A new map opens where it was left, or fitted to the screen.
  const shownFor = useRef('')
  useLayoutEffect(() => {
    if (!laid || shownFor.current === laid.mapId || !stage.current) return
    shownFor.current = laid.mapId
    let saved: View | null = null
    try {
      saved = JSON.parse(localStorage.getItem(viewKey(laid.mapId)) ?? 'null') as View | null
    } catch { /* fitted instead */ }
    setView(saved ?? fitView(laid.boxes, stage.current.clientWidth, stage.current.clientHeight))
  }, [laid])

  useEffect(() => {
    if (!laid) return
    const t = setTimeout(() => {
      try { localStorage.setItem(viewKey(laid.mapId), JSON.stringify(view)) } catch { /* not kept */ }
    }, 300)
    return () => clearTimeout(t)
  }, [view, laid])

  const clearPicks = () => {
    setSelected(new Set())
    setEdgeSel(null)
    setArrowFrom(null)
  }

  const choose = (id: string) => {
    setChoosing(false)
    setFolds({})
    clearPicks()
    undo.current = []
    setUndoCount(0)
    setMapId(id)
    try { localStorage.setItem(MAP_KEY, id) } catch { /* not kept */ }
  }

  /** Every change is written to the map's file at once, and can be undone while this screen is open. */
  const commit = async (next: ReadingMap, record = true) => {
    if (record && base && base.id === next.id) {
      undo.current.push(base)
      if (undo.current.length > 100) undo.current.shift()
      setUndoCount(undo.current.length)
    }
    setMaps((all) => (all ?? []).map((m) => (m.id === next.id ? next : m)))
    try {
      await library.maps.save(next)
    } catch (e) {
      notify(`Could not save the map: ${String(e)}`)
    }
  }

  const undoLast = () => {
    const prev = undo.current.pop()
    setUndoCount(undo.current.length)
    if (prev) { clearPicks(); void commit(prev, false) }
  }

  // ---------- opening papers ----------

  const openPaper = async (id: string) => {
    const entry = papers.get(id)
    if (entry?.meta.has_pdf) { onOpen(entry); return }
    if (entry && waitsForReportPdf(entry.meta)) { onOpenReport(entry); return }
    const title = entry?.meta.title ?? base?.nodes.find((n) => n.paperId === id)?.title ?? id
    setBusy(`Downloading ${title}`)
    try {
      const r = entry ? await fetchPdf(library, id) : await addByText(library, id.replace(/^doi:/, ''))
      if (r.ok && r.entry.meta.has_pdf) {
        await loadPapers()
        onOpen(r.entry)
      } else {
        await loadPapers()
        notify(r.ok ? `No open PDF found for ${title}. It is listed by title in the library.` : r.reason)
      }
    } catch (e) {
      notify(`Could not download it: ${String(e)}`)
    } finally {
      setBusy('')
    }
  }

  // ---------- touch: one finger pans (or moves a selected box), two zoom, a tap acts ----------

  const pointers = useRef(new Map<number, Point>())
  const gesture = useRef<{ view: View; start: Point[]; moved: boolean; t: number; drag: string | null } | null>(null)

  const local = (e: React.PointerEvent): Point => {
    const r = stage.current!.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }
  const restart = (drag: string | null) => {
    const pts = [...pointers.current.values()]
    const prev = gesture.current
    gesture.current = { view, start: pts, moved: prev?.moved ?? false, t: prev?.t ?? Date.now(), drag }
  }

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    stage.current?.setPointerCapture(e.pointerId)
    const first = pointers.current.size === 0
    if (first) gesture.current = null
    pointers.current.set(e.pointerId, local(e))
    // In Edit, a finger put down on a selected box moves that box.
    let drag: string | null = null
    if (first && editing) {
      const h = hitAt(e.clientX, e.clientY)
      const id = h.paper ?? h.group
      if (id && selected.has(id) && laid?.boxes.has(id)) drag = id
    }
    restart(pointers.current.size === 1 ? drag : null)
    if (pointers.current.size > 1) setDragging(null)
  }
  const onPointerMove = (e: React.PointerEvent) => {
    if (!pointers.current.has(e.pointerId)) return
    pointers.current.set(e.pointerId, local(e))
    const g = gesture.current
    if (!g) return
    const pts = [...pointers.current.values()]
    if (pts.length >= 2 && g.start.length >= 2) {
      g.moved = true
      setView(pinchView(g.view, [g.start[0], g.start[1]], [pts[0], pts[1]], MIN_ZOOM, MAX_ZOOM))
    } else if (pts.length === 1) {
      const dx = pts[0].x - g.start[0].x
      const dy = pts[0].y - g.start[0].y
      if (Math.hypot(dx, dy) > 8) g.moved = true
      if (!g.moved) return
      if (g.drag) setDragging({ id: g.drag, dx: dx / g.view.zoom, dy: dy / g.view.zoom })
      else setView({ ...g.view, x: g.view.x + dx, y: g.view.y + dy })
    }
  }
  const onPointerUp = (e: React.PointerEvent) => {
    if (!pointers.current.has(e.pointerId)) return
    pointers.current.delete(e.pointerId)
    const g = gesture.current
    if (pointers.current.size > 0) {
      restart(null)
      return
    }
    gesture.current = null
    if (g?.drag && g.moved && dragging && base && laid) {
      void commit(dropBox(base, laid.boxes, dragging.id, dragging.dx, dragging.dy))
      return
    }
    setDragging(null)
    if (g && !g.moved && Date.now() - g.t < 600) tap(e.clientX, e.clientY)
  }

  const toggleFold = (group: string) => {
    const g = laid?.groups.get(group)
    if (g) setFolds((f) => ({ ...f, [group.slice(6)]: !g.collapsed }))
  }

  const tap = (clientX: number, clientY: number) => {
    const h = hitAt(clientX, clientY)
    if (h.fold) { toggleFold(h.fold); return }
    if (!editing) {
      if (h.group) toggleFold(h.group)
      else if (h.paper) void openPaper(h.paper)
      return
    }
    if (arrowFrom) {
      if (h.paper && h.paper !== arrowFrom && base) {
        const r = addEdge(base, { from: arrowFrom, to: h.paper, status: 'confirmed' })
        if (r.ok) void commit(r.map)
        else notify(r.reason)
      } else if (!h.paper) notify('Arrow not drawn.')
      setArrowFrom(null)
      return
    }
    if (h.edge) {
      setSelected(new Set())
      setEdgeSel(laid?.edges.find((x) => x.id === h.edge) ?? null)
      return
    }
    const id = h.paper ?? h.group
    setEdgeSel(null)
    if (!id) { setSelected(new Set()); return }
    setSelected((s) => {
      const next = new Set(s)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const zoomBy = (k: number) => {
    const s = stage.current
    if (!s) return
    const c: Point = { x: s.clientWidth / 2, y: s.clientHeight / 2 }
    const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, view.zoom * k))
    const wx = (c.x - view.x) / view.zoom
    const wy = (c.y - view.y) / view.zoom
    setView({ x: c.x - wx * zoom, y: c.y - wy * zoom, zoom })
  }

  // ---------- changing the map ----------

  const nodes = base?.nodes ?? []
  const label = (id: string) => nodeLabel(id, nodes.find((n) => n.paperId === id), papers.get(id)?.meta)

  const removeSelected = () => {
    if (!base) return
    const ids = new Set<string>()
    for (const item of selected) {
      if (item.startsWith('group:')) for (const id of papersInGroup(base, item.slice(6))) ids.add(id)
      else ids.add(item)
    }
    if (ids.size === 0) { notify('The selected groups hold no papers.'); return }
    const one = ids.size === 1 ? label([...ids][0]) : ''
    setConfirm({
      text: `${one ? `Remove "${one}" from this map?` : `Remove ${ids.size} papers from this map?`} They stay in your library, and Undo brings them back.`,
      yes: 'Remove from map',
      run: () => {
        let m = base
        for (const id of ids) m = removeNode(m, id)
        void commit(m)
        setSelected(new Set())
      }
    })
  }

  const finishNaming = async () => {
    const name = nameText.trim()
    if (!name) { notify(naming === 'group' ? 'Type a name for the group first.' : 'Type a name for the new map first.'); return }
    if (naming === 'group' && base) {
      void commit(groupItems(base, [...selected], newId('g'), name))
      setSelected(new Set())
    } else if (naming === 'map') {
      try {
        const m = await library.maps.create(name)
        setMaps((all) => [...(all ?? []), m].sort((a, b) => a.name.localeCompare(b.name)))
        choose(m.id)
        setEditing(true)
        notify(`Made the map "${name}". Add papers to it with Add papers.`)
      } catch (e) {
        notify(`Could not make the map: ${String(e)}`)
      }
    }
    setNaming('')
    setNameText('')
  }

  const askDeleteMap = () => {
    if (!base) return
    const m = base
    setChoosing(false)
    setConfirm({
      text: `Delete the map "${m.name}"? It goes to Obelus trash on this phone for 30 days. The papers stay in your library.`,
      yes: 'Delete map',
      run: () => void (async () => {
        try {
          const where = await deleteMap(library, m.id, await phoneStorageRoot(library))
          setMaps((all) => (all ?? []).filter((x) => x.id !== m.id))
          setEditing(false)
          clearPicks()
          undo.current = []
          notify(`Moved to ${where}`)
        } catch (e) {
          notify(`Could not delete the map: ${String(e)}`)
        }
      })()
    })
  }

  const layOutAgain = () => {
    setChoosing(false)
    if (!base) return
    if (!base.positions || Object.keys(base.positions).length === 0) {
      notify('Nothing was moved by hand; the map is already laid out automatically.')
      return
    }
    const { positions: _drop, ...rest } = base
    void commit(rest)
    notify('Laid out automatically again. Undo brings back where you had moved things.')
  }

  // ---------- drawing ----------

  const boxes = laid && laid.mapId === map?.id ? laid.boxes : null
  const items = boxes ? [...boxes.entries()] : []
  // While a box is dragged it and everything inside it follow the finger.
  const dragBox = dragging && boxes?.get(dragging.id)
  const follows = (id: string, b: Box) =>
    !!dragBox && (id === dragging!.id || (!dragBox.leaf && b.x >= dragBox.x && b.y >= dragBox.y &&
      b.x + b.width <= dragBox.x + dragBox.width && b.y + b.height <= dragBox.y + dragBox.height))
  const at = (id: string, b: Box): Box => (follows(id, b) ? { ...b, x: b.x + dragging!.dx, y: b.y + dragging!.dy } : b)
  const openGroups = items.filter(([id, b]) => id.startsWith('group:') && !b.leaf).map(([id, b]) => [id, at(id, b)] as const)
  const leaves = items.filter(([, b]) => b.leaf).map(([id, b]) => [id, at(id, b)] as const)
  const placed = new Map<string, Box>([...openGroups, ...leaves])
  let worldW = 0, worldH = 0
  for (const [, b] of items) { worldW = Math.max(worldW, b.x + b.width); worldH = Math.max(worldH, b.y + b.height) }

  const selPapers = [...selected].filter((s) => !s.startsWith('group:'))
  const selGroups = [...selected].filter((s) => s.startsWith('group:'))

  return (
    <div className="screen maps">
      <header className="topbar">
        <button className="icon-btn" aria-label="Back to the library" onClick={onBack}>{Icon.back}</button>
        <button className="topbar-title map-picker" onClick={() => maps && setChoosing(true)}>
          <div className="paper-name">{base?.name ?? 'Reading maps'}</div>
          <div className="hint small">{editing ? 'Editing' : maps && maps.length > 1 ? `${maps.length} maps · tap to choose` : 'Tap for maps'}</div>
        </button>
        {editing ? (
          <>
            <button className="icon-btn" aria-label="Undo" disabled={undo.current.length === 0} onClick={undoLast}>{Icon.undo}</button>
            <button className="icon-btn" aria-label="Show the whole map"
              onClick={() => boxes && stage.current && setView(fitView(boxes, stage.current.clientWidth, stage.current.clientHeight))}>{Icon.fit}</button>
            <button className="btn small primary" onClick={() => { setEditing(false); clearPicks() }}>Done</button>
          </>
        ) : (
          <>
            <button className="icon-btn" aria-label="Show the whole map"
              onClick={() => boxes && stage.current && setView(fitView(boxes, stage.current.clientWidth, stage.current.clientHeight))}>{Icon.fit}</button>
            {base && <button className="icon-btn" aria-label="Edit this map" onClick={() => setEditing(true)}>{Icon.edit}</button>}
          </>
        )}
      </header>
      {error && <div className="error pad">{error}</div>}
      {maps && maps.length === 0 && !error && (
        <div className="empty pad">
          <p>No reading maps in this library yet.</p>
          <button className="btn primary" onClick={() => setNaming('map')}>New map</button>
        </div>
      )}
      <div ref={stage} className={`map-stage${editing ? ' editing' : ''}`}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}>
        {!boxes && maps && maps.length > 0 && <div className="hint pad">Laying out the map…</div>}
        {boxes && (
          <div className="map-zoom" onPointerDown={(e) => e.stopPropagation()}>
            <button className="icon-btn" aria-label="Zoom in" onClick={() => zoomBy(1.4)}>{Icon.plus}</button>
            <button className="icon-btn" aria-label="Zoom out" onClick={() => zoomBy(1 / 1.4)}>{Icon.minus}</button>
          </div>
        )}
        {boxes && base && base.nodes.length === 0 && (
          <div className="hint pad">This map is empty. {editing ? 'Add papers with the button below.' : 'Tap the pencil, then Add papers.'}</div>
        )}
        {boxes && (
          <div className="map-world" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`, width: worldW, height: worldH }}>
            {openGroups.map(([id, b]) => (
              <div key={id} className={`map-group${selected.has(id) ? ' selected' : ''}`} style={{ left: b.x, top: b.y, width: b.width, height: b.height }}>
                <div className="map-group-head" data-group={id}>
                  <span>{laid?.groups.get(id)?.title}</span><span className="map-fold" data-fold={id}>Fold</span>
                </div>
              </div>
            ))}
            <svg className="map-edges" width={worldW + 40} height={worldH + 40}>
              <defs>
                <marker id="map-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                  <path d="M0 0L10 5L0 10z" fill="#868e96" />
                </marker>
                <marker id="map-arrow-s" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                  <path d="M0 0L10 5L0 10z" fill="#e8590c" />
                </marker>
                <marker id="map-arrow-on" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                  <path d="M0 0L10 5L0 10z" style={{ fill: 'var(--accent)' }} />
                </marker>
              </defs>
              {laid?.edges.map((e) => {
                const s = placed.get(e.source)
                const t = placed.get(e.target)
                if (!s || !t) return null
                const sx = s.x + s.width / 2, sy = s.y + s.height
                const tx = t.x + t.width / 2, ty = t.y
                const dy = Math.max(30, Math.abs(ty - sy) / 2)
                const suggested = e.status === 'suggested'
                const on = edgeSel?.id === e.id
                const d = `M${sx} ${sy}C${sx} ${sy + dy} ${tx} ${ty - dy} ${tx} ${ty}`
                return (
                  <g key={e.id}>
                    <path d={d} fill="none" style={{ stroke: on ? 'var(--accent)' : suggested ? '#e8590c' : '#868e96' }} strokeWidth={on ? 3 : 1.5}
                      strokeDasharray={suggested ? '6 5' : undefined} markerEnd={`url(#${on ? 'map-arrow-on' : suggested ? 'map-arrow-s' : 'map-arrow'})`} />
                    {editing && e.editable && <path className="map-edge-hit" data-edge={e.id} d={d} />}
                  </g>
                )
              })}
            </svg>
            {leaves.map(([id, b]) => {
              const sel = selected.has(id) ? ' selected' : ''
              if (id.startsWith('group:')) {
                const g = laid?.groups.get(id)
                return (
                  <div key={id} className={`map-group folded${sel}`} data-group={id} style={{ left: b.x, top: b.y, width: b.width, height: b.height }}>
                    <span>{g?.title} ({g?.memberCount})</span>
                    <span className="map-fold" data-fold={id}>Open</span>
                  </div>
                )
              }
              const entry = papers.get(id)
              const title = label(id)
              const full = entry?.meta.title ?? title
              const status = entry?.meta.status ?? 'unread'
              const stub = !entry?.meta.has_pdf
              const marker = status === 'read' ? (entry?.meta.read_on ? `Read on ${entry.meta.read_on}` : 'Read')
                : status === 'skimmed' ? (entry?.meta.read_on ? `Skimmed on ${entry.meta.read_on}` : 'Skimmed') : status === 'reading' ? 'Reading'
                : entry && waitsForReportPdf(entry.meta) ? 'Waiting for the computer' : stub ? 'No PDF yet: tap to download' : 'To read'
              return (
                <div key={id} className={`map-paper status-${status}${stub ? ' stub' : ''}${sel}${arrowFrom === id ? ' arrow-from' : ''}`} data-paper={id}
                  style={{ left: b.x, top: b.y, width: b.width, height: b.height }}>
                  {full !== title ? (
                    <>
                      <div className="map-paper-name">{title}</div>
                      <div className="map-paper-title">{full}</div>
                    </>
                  ) : <div className="map-paper-only">{title}</div>}
                  <div className="map-paper-marker">{marker}</div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {editing && arrowFrom && (
        <div className="actionbar hint-bar" role="status">
          <span>Tap the paper the arrow from {label(arrowFrom)} goes to</span>
          <button className="act icon" aria-label="Cancel the arrow" onClick={() => setArrowFrom(null)}>✕</button>
        </div>
      )}
      {editing && !arrowFrom && edgeSel && (
        <div className="actionbar" role="toolbar">
          {edgeSel.status === 'suggested' && (
            <button className="act primary" onClick={() => { if (base) void commit(acceptEdge(base, edgeSel.from, edgeSel.to)); setEdgeSel(null) }}>Keep arrow</button>
          )}
          <button className="act danger" onClick={() => { if (base) void commit(removeEdge(base, edgeSel.from, edgeSel.to)); setEdgeSel(null) }}>Remove arrow</button>
          <button className="act icon" aria-label="Close" onClick={() => setEdgeSel(null)}>✕</button>
        </div>
      )}
      {editing && !arrowFrom && !edgeSel && selected.size > 0 && (
        <div className="actionbar" role="toolbar">
          {selPapers.length === 1 && selGroups.length === 0 && (
            <button className="act" onClick={() => { setArrowFrom(selPapers[0]); setSelected(new Set()) }}>Arrow</button>
          )}
          <button className="act" onClick={() => { setNameText(''); setNaming('group') }}>Group</button>
          {selGroups.length === 1 && selPapers.length === 0 && (
            <button className="act" onClick={() => { if (base) void commit(ungroup(base, selGroups[0].slice(6))); setSelected(new Set()) }}>Ungroup</button>
          )}
          <button className="act danger" onClick={removeSelected}>Remove</button>
          <button className="act icon" aria-label="Clear the selection" onClick={() => setSelected(new Set())}>✕</button>
        </div>
      )}
      {editing && !arrowFrom && !edgeSel && selected.size === 0 && (
        <div className="actionbar hint-bar" role="toolbar">
          <span>Tap boxes or arrows to change them; drag a selected box to move it</span>
          <button className="act primary narrow" onClick={() => setAdding(true)}>Add papers</button>
        </div>
      )}

      <Sheet open={choosing} onClose={() => setChoosing(false)} title="Reading maps">
        <div className="menu">
          {maps?.map((m) => (
            <button key={m.id} className={`menu-item${m.id === base?.id ? ' on' : ''}`} onClick={() => choose(m.id)}>
              {Icon.map}<span>{m.name}</span><span className="hint small">{m.nodes.length} papers</span>
            </button>
          ))}
          <button className="menu-item" onClick={() => { setChoosing(false); setNameText(''); setNaming('map') }}>{Icon.plus}<span>New map</span></button>
          {base && <button className="menu-item" onClick={layOutAgain}>{Icon.refresh}<span>Lay out "{base.name}" automatically again</span></button>}
          {base && <button className="menu-item danger" onClick={askDeleteMap}>{Icon.trash}<span>Delete "{base.name}"</span></button>}
        </div>
      </Sheet>

      <Sheet open={naming !== ''} onClose={() => setNaming('')} title={naming === 'group' ? 'Group the selected boxes' : 'New reading map'}>
        <div className="form">
          <label className="field">
            <span className="field-label">{naming === 'group' ? 'Name of the group' : 'Name of the map'}</span>
            <input className="field-input" value={nameText} autoFocus enterKeyHint="done"
              placeholder={naming === 'group' ? 'Such as Model-based RL' : 'Such as World models'}
              onChange={(e) => setNameText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void finishNaming() }} />
          </label>
          <div className="dialog-buttons">
            <button className="btn" onClick={() => setNaming('')}>Cancel</button>
            <button className="btn primary" onClick={() => void finishNaming()}>{naming === 'group' ? 'Group' : 'Make map'}</button>
          </div>
        </div>
      </Sheet>

      {adding && base && (
        <AddToMap library={library} map={base} papers={papers} notify={notify} setBusy={setBusy}
          onAdd={async (id, fresh) => {
            if (fresh) await loadPapers()
            await commit(addNode(base, id))
          }}
          onClose={() => setAdding(false)} />
      )}

      {confirm && (
        <Confirm text={confirm.text} yes={confirm.yes} onNo={() => setConfirm(null)} onYes={() => { const c = confirm; setConfirm(null); c.run() }} />
      )}
      {busy && (
        <div className="sheet-wrap center">
          <div className="dialog"><p>{busy}…</p></div>
        </div>
      )}
    </div>
  )
}

/**
 * Adding papers to a map: from the library, found by title, short name or author; or looked up
 * online by arXiv ID, DOI or title and listed by title only, as on the computer.
 */
function AddToMap({ library, map, papers, notify, setBusy, onAdd, onClose }: {
  library: MobileLibrary
  map: ReadingMap
  papers: Map<string, PaperEntry>
  notify: (text: string) => void
  setBusy: (text: string) => void
  onAdd: (paperId: string, fresh: boolean) => Promise<void>
  onClose: () => void
}) {
  const [text, setText] = useState('')
  const onMap = new Set(map.nodes.map((n) => n.paperId))
  const q = text.trim().toLowerCase()
  const found = [...papers.values()]
    .filter((p) => !onMap.has(p.meta.id))
    .filter((p) => !q || p.meta.title.toLowerCase().includes(q) || (p.meta.short_name ?? '').toLowerCase().includes(q)
      || p.meta.authors.some((a) => a.toLowerCase().includes(q)) || p.meta.id === text.trim())
    .slice(0, 40)

  const lookUp = async () => {
    const t = text.trim()
    if (!t) return
    setBusy(`Looking up ${t}`)
    try {
      const r = await addByText(library, t, true)
      if (!r.ok) { notify(r.reason); return }
      if (onMap.has(r.entry.meta.id)) { notify(`Already on this map: ${r.entry.meta.title}`); return }
      await onAdd(r.entry.meta.id, true)
      notify(`Added to the map: ${r.entry.meta.title}`)
      setText('')
    } catch (e) {
      notify(`Could not look it up: ${String(e)}`)
    } finally {
      setBusy('')
    }
  }

  return (
    <Sheet open onClose={onClose} title={`Add papers to ${map.name}`} tall>
      <div className="form">
        <input className="field-input" value={text} placeholder="Search the library, or an arXiv ID, DOI or title" enterKeyHint="search"
          onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && found.length === 0) void lookUp() }} />
        {q && (
          <button className="btn wide" onClick={() => void lookUp()}>Look up “{text.trim()}” online and add it</button>
        )}
        <div className="menu">
          {found.map((p) => (
            <button key={p.meta.id} className="menu-item" onClick={() => {
              void onAdd(p.meta.id, false).then(() => notify(`Added to the map: ${p.meta.short_name || p.meta.title}`))
            }}>
              {Icon.plus}<span>{p.meta.short_name && !p.meta.title.startsWith(p.meta.short_name) ? `${p.meta.short_name}: ${p.meta.title}` : p.meta.title}</span>
            </button>
          ))}
          {found.length === 0 && <p className="hint">{q ? 'Nothing in the library matches. Look it up online above.' : 'Every paper in the library is on this map.'}</p>}
        </div>
      </div>
    </Sheet>
  )
}
