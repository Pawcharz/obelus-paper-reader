import type { Annotations, MarginNote, Stroke, Target } from '../../shared/types'
import { isTyped } from '../../shared/types'
import { boxToRect, clusterBox, clusterStrokes, notesToJoin, pointInRect, strokeNearPath } from '../../shared/inkLogic'
import { newId } from '../../shared/ids'

/**
 * Pen mode's changes to the phone's own notes, as plain functions (ReaderScreen wires them to the
 * pen). They follow the desktop's pen mode (src/renderer/reader/Reader.tsx), so notes written on
 * the phone are the same kind of thing as notes written on the computer.
 */

/** The phone's own notes and ink on one paper. */
export interface PenLayer {
  annotations: Annotations
  strokes: Stroke[]
}

type Kind = 'targets' | 'marginNotes' | 'strokes'
const KINDS: Kind[] = ['targets', 'marginNotes', 'strokes']
type Item = Target | MarginNote | Stroke

/**
 * A change, as the items it adds or replaces (whole) and the ids it removes. Pen changes are made
 * on what is shown and saved as these, applied to the files as they are when written, so whatever
 * arrived through the sync in the meantime is kept; undo applies the opposite one.
 */
export interface LayerDiff {
  put: { targets: Target[]; marginNotes: MarginNote[]; strokes: Stroke[] }
  remove: { targets: string[]; marginNotes: string[]; strokes: string[] }
}

function list(l: PenLayer, k: Kind): Item[] {
  return k === 'strokes' ? l.strokes : l.annotations[k]
}

function setList(l: PenLayer, k: Kind, items: Item[]): void {
  if (k === 'strokes') l.strokes = items as Stroke[]
  else if (k === 'targets') l.annotations.targets = items as Target[]
  else l.annotations.marginNotes = items as MarginNote[]
}

export function emptyDiff(): LayerDiff {
  return { put: { targets: [], marginNotes: [], strokes: [] }, remove: { targets: [], marginNotes: [], strokes: [] } }
}

export function isEmptyDiff(d: LayerDiff): boolean {
  return KINDS.every((k) => d.put[k].length === 0 && d.remove[k].length === 0)
}

/** A copy to change: the notes and marks are copied whole, the strokes are shared (they are only ever added or removed, never changed). */
export function clonePenLayer(l: PenLayer): PenLayer {
  return { annotations: structuredClone(l.annotations), strokes: [...l.strokes] }
}

export function diffLayers(before: PenLayer, after: PenLayer): LayerDiff {
  const d = emptyDiff()
  for (const k of KINDS) {
    const old = new Map(list(before, k).map((x) => [x.id, x]))
    const now = new Set<string>()
    for (const x of list(after, k)) {
      now.add(x.id)
      const was = old.get(x.id)
      if (!was || (was !== x && (k === 'strokes' || JSON.stringify(was) !== JSON.stringify(x)))) (d.put[k] as Item[]).push(x)
    }
    for (const id of old.keys()) if (!now.has(id)) d.remove[k].push(id)
  }
  return d
}

/** The diff that takes `d` back, given the layer as it was before `d`. */
export function invertDiff(d: LayerDiff, before: PenLayer): LayerDiff {
  const out = emptyDiff()
  for (const k of KINDS) {
    const old = new Map(list(before, k).map((x) => [x.id, x]))
    for (const x of d.put[k]) {
      const was = old.get(x.id)
      if (was) (out.put[k] as Item[]).push(was)
      else out.remove[k].push(x.id)
    }
    for (const id of d.remove[k]) {
      const was = old.get(id)
      if (was) (out.put[k] as Item[]).push(was)
    }
  }
  return out
}

export function applyDiff(l: PenLayer, d: LayerDiff): void {
  for (const k of KINDS) {
    const gone = new Set(d.remove[k])
    const items = list(l, k).filter((x) => !gone.has(x.id))
    const at = new Map(items.map((x, i) => [x.id, i]))
    for (const x of d.put[k] as Item[]) {
      const i = at.get(x.id)
      if (i === undefined) {
        at.set(x.id, items.length)
        items.push(structuredClone(x))
      } else items[i] = structuredClone(x)
    }
    setList(l, k, items)
  }
}

/**
 * Handwriting strokes left alone for a moment become notes, as on the computer: each group of
 * strokes written together carries on a note it is next to, or starts a new one. A new or carried
 * on note is about `linkTo` (the mark just made with the pen), if there is one. A speck on its own,
 * smaller than `speck`, is a slip of the pen and goes. Returns the notes to read again.
 */
export function groupHandwriting(
  l: PenLayer,
  strokeIds: string[],
  opts: { now: number; linkTo: string; speck: number }
): { toRead: string[]; linked: boolean } {
  const want = new Set(strokeIds)
  const live = l.strokes.filter((s) => want.has(s.id))
  const toRead: string[] = []
  let linkTo = opts.linkTo
  let linked = false
  const stamp = new Date(opts.now).toISOString()
  for (const page of [...new Set(live.map((s) => s.page))]) {
    for (const cluster of clusterStrokes(live.filter((s) => s.page === page), true)) {
      const ids = cluster.map((s) => s.id)
      const box = clusterBox(cluster)
      const fresh = new Set(ids)
      const byId = new Map(l.strokes.map((s) => [s.id, s]))
      const start = Math.min(...cluster.map((s) => Date.parse(s.createdAt) || opts.now))
      const notes = l.annotations.marginNotes.filter((n) => !isTyped(n))
      const nearby = notesToJoin(cluster, notes, (id) => (fresh.has(id) ? undefined : byId.get(id)), start)
      if (nearby.length) {
        const [kept, ...absorbed] = nearby
        const boxes = [...nearby.map((n) => n.box), boxToRect(box)]
        const x0 = Math.min(...boxes.map((b) => b[0]))
        const y0 = Math.min(...boxes.map((b) => b[1]))
        const x1 = Math.max(...boxes.map((b) => b[0] + b[2]))
        const y1 = Math.max(...boxes.map((b) => b[1] + b[3]))
        kept.box = [x0, y0, x1 - x0, y1 - y0]
        kept.strokeIds = [...nearby.flatMap((n) => n.strokeIds), ...ids]
        kept.targetIds = [...new Set(nearby.flatMap((n) => n.targetIds))]
        if (linkTo && !kept.targetIds.includes(linkTo)) kept.targetIds.push(linkTo)
        if (linkTo) {
          linkTo = ''
          linked = true
        }
        kept.updatedAt = stamp
        const gone = new Set(absorbed.map((n) => n.id))
        l.annotations.marginNotes = l.annotations.marginNotes.filter((n) => !gone.has(n.id))
        toRead.push(kept.id)
      } else if (Math.max(box.x1 - box.x0, box.y1 - box.y0) <= opts.speck) {
        l.strokes = l.strokes.filter((s) => !fresh.has(s.id))
      } else {
        const note: MarginNote = {
          id: newId('m'), page, box: boxToRect(box), strokeIds: ids, text: '', candidates: [],
          corrected: false, kind: 'note', targetIds: linkTo ? [linkTo] : [], createdAt: stamp, updatedAt: stamp
        }
        if (linkTo) {
          linkTo = ''
          linked = true
        }
        l.annotations.marginNotes.push(note)
        toRead.push(note.id)
      }
    }
  }
  return { toRead: [...new Set(toRead)], linked }
}

/**
 * The eraser moved from `a` to `b` on a page: the ink it passes over goes, and with it a note left
 * with no ink, or a mark drawn with it. Where there is no ink it takes a typed note, then a mark.
 * Returns the handwritten notes that lost some ink, to read again.
 */
export function eraseAlong(
  l: PenLayer,
  page: number,
  a: [number, number],
  b: [number, number],
  radius: number
): { changedNotes: string[]; erased: boolean } {
  const hit = l.strokes.filter((s) => s.page === page && strokeNearPath(s, a[0], a[1], b[0], b[1], radius))
  if (hit.length === 0) {
    const typed = l.annotations.marginNotes.find((n) => n.page === page && isTyped(n) && pointInRect(n.box, b[0], b[1], 2))
    if (typed) {
      l.annotations.marginNotes = l.annotations.marginNotes.filter((n) => n.id !== typed.id)
      return { changedNotes: [], erased: true }
    }
    const mark = l.annotations.targets.find((t) => t.page === page && (t.rects ?? []).some((r) => pointInRect(r, b[0], b[1], 2)))
    if (mark) {
      removeTarget(l, mark.id)
      return { changedNotes: [], erased: true }
    }
    return { changedNotes: [], erased: false }
  }
  const ids = new Set(hit.map((s) => s.id))
  l.strokes = l.strokes.filter((s) => !ids.has(s.id))
  for (const t of [...l.annotations.targets]) {
    if (t.strokeIds?.some((id) => ids.has(id))) removeTarget(l, t.id)
  }
  const changed: string[] = []
  for (const n of [...l.annotations.marginNotes]) {
    if (!n.strokeIds.some((id) => ids.has(id))) continue
    n.strokeIds = n.strokeIds.filter((id) => !ids.has(id))
    if (n.strokeIds.length === 0) {
      l.annotations.marginNotes = l.annotations.marginNotes.filter((x) => x.id !== n.id)
      continue
    }
    const rest = l.strokes.filter((s) => n.strokeIds.includes(s.id))
    if (rest.length) n.box = boxToRect(clusterBox(rest))
    n.updatedAt = new Date().toISOString()
    changed.push(n.id)
  }
  return { changedNotes: changed, erased: true }
}

/** A mark goes with the ink it was drawn with; its notes stay, about nothing. */
export function removeTarget(l: PenLayer, id: string): void {
  const t = l.annotations.targets.find((x) => x.id === id)
  if (!t) return
  const ink = new Set(t.strokeIds ?? [])
  l.annotations.targets = l.annotations.targets.filter((x) => x.id !== id)
  l.strokes = l.strokes.filter((s) => !ink.has(s.id))
  for (const n of l.annotations.marginNotes) n.targetIds = n.targetIds.filter((x) => x !== id)
}

/**
 * The words of the best reading, each with the same word from other readings of the same length,
 * as the desktop keeps a note's candidates.
 */
export function readingOf(candidates: string[]): { text: string; candidates: string[][] } {
  const texts = candidates.map((c) => c.trim()).filter(Boolean)
  if (texts.length === 0) return { text: '', candidates: [] }
  const best = texts[0].split(/\s+/)
  const per = best.map((w) => [w])
  for (const other of texts.slice(1)) {
    const ws = other.split(/\s+/)
    if (ws.length !== best.length) continue
    ws.forEach((w, i) => {
      if (!per[i].includes(w)) per[i].push(w)
    })
  }
  return { text: texts[0], candidates: per }
}
