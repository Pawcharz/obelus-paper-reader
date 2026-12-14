import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { isTyped, paperLabel, type InkPoint, type MarginNote, type PaperEntry, type Rect, type ReadStatus, type Stroke, type Target, finishedOn } from '../../shared/types'
import { buildQuote, nearestWord, rectsForWords, wordAt, type Word } from '../../shared/pageText'
import {
  canExtendTarget, classifyPenTouch, classifyStroke, extendTarget, fixTrailingMarks, isEquationCircle, looksLikeDrawing, makeEquationTarget,
  makeTextTarget, pointInRect, readableQuote, recentStrokesNear, splitLines, strokeNearPath, targetLabel
} from '../../shared/inkLogic'
import { newId } from '../../shared/ids'
import { estimateNoteHeight, placeNote, TYPED_MAX_WIDTH } from '../../shared/typedNotes'
import { cropRegion, loadPageData, openPdf, pageSizes, resolveDest, type PageData, type PageSize, type PdfDoc } from '../../renderer/reader/pdf'
import type { MobileLibrary } from '../library'
import type { MobileSettings } from '../settings'
import { Confirm, Icon, Sheet, useBack, useResume } from '../ui'
import { markAt, MarkRef, ShownLayer } from './marks'
import { MobilePage, PageSelection } from './MobilePage'
import { NotesPanel, PanelFocus } from './NotesPanel'
import { NoteEditor, EditorState } from './NoteEditor'
import {
  applyDiff, clonePenLayer, diffLayers, eraseAlong, groupHandwriting, invertDiff, isEmptyDiff, type LayerDiff, type PenLayer
} from './penLogic'
import { downloadHandwriting, HANDWRITING_ENGINE, handwritingState, readHandwriting } from './handwriting'

const GAP = 10
const MIN_ZOOM = 0.6
const MAX_ZOOM = 5
/** Long enough not to fire while scrolling, short enough to feel direct. */
const LONG_PRESS_MS = 450
/** Typed notes made on the phone get the text size a laptop gives them at its usual view. */
const PHONE_NOTE_FONT = 11
const STATUS_LABEL: Record<ReadStatus, string> = { unread: 'To read', reading: 'Reading', skimmed: 'Skimmed', read: 'Read' }

// ---------- pen mode, as on the computer (src/renderer/reader/Reader.tsx) ----------
/** The desktop's ink colour. */
const INK_COLOR = '#1f3a93'
/** Handwriting left alone this long becomes a note and is read. */
const GROUP_DELAY_MS = 800
const CONTINUE_WRITING_MS = 4000
const PUNCTUATION_MS = 1000
/** A pen touch smaller and shorter than this is a tap, in screen pixels. */
const TAP_PX = 10
const TAP_MS = 400
/** The eraser's reach, in screen pixels at any zoom. */
const ERASER_PX = 12
/** After the pen lifts, a hand on the screen is the palm resting, not a finger. */
const PALM_MS = 600
/** Changes are written to the files after this long without more. */
const SAVE_DELAY_MS = 700

/** The pen's eraser end (buttons 32 / button 5) or its side button (reported as the right button, 2). */
const eraserPressed = (e: PointerEvent): boolean =>
  (e.buttons & 32) !== 0 || (e.buttons & 2) !== 0 || e.button === 5 || e.button === 2
const isStylus = (e: React.TouchEvent | TouchEvent): boolean =>
  Array.from(e.touches).concat(Array.from(e.changedTouches)).some((t) => (t as Touch & { touchType?: string }).touchType === 'stylus')

interface Sel {
  page: number
  first: number
  last: number
}

/** Writing space beside a page, in page units, as the desktop's default "margin share" gives it. */
const marginOf = (size: PageSize) => size.width / 2

const posKey = (id: string) => `obelus.mobile.pos.${id}`

export function ReaderScreen({ library, entry: initial, settings, onSettings, notify, onBack }: {
  library: MobileLibrary
  entry: PaperEntry
  settings: MobileSettings
  onSettings: (patch: Partial<MobileSettings>) => void
  notify: (text: string) => void
  onBack: () => void
}) {
  const [entry, setEntry] = useState(initial)
  const [doc, setDoc] = useState<PdfDoc | null>(null)
  const [sizes, setSizes] = useState<PageSize[]>([])
  const [error, setError] = useState('')
  const [layers, setLayers] = useState<ShownLayer[]>([])
  const [viewW, setViewW] = useState(() => document.documentElement.clientWidth)
  const [zoom, setZoom] = useState(1)
  const penMode = settings.inputMode === 'pen'
  // Pen mode writes in the margins, so they are shown from the start.
  const [showMargins, setShowMargins] = useState(penMode)
  const [near, setNear] = useState<[number, number]>([0, 2])
  const [sel, setSel] = useState<Sel | null>(null)
  const [active, setActive] = useState<MarkRef | null>(null)
  const [flash, setFlash] = useState('')
  const [panel, setPanel] = useState<PanelFocus | null>(null)
  const [editor, setEditor] = useState<EditorState | null>(null)
  const [confirm, setConfirm] = useState<{ text: string; yes: string; run: () => void } | null>(null)
  const [statusOpen, setStatusOpen] = useState(false)
  const [pageNow, setPageNow] = useState(0)
  /** The box tool: one finger draws a box on a page, which becomes a region, or an equation mark round maths. */
  const [boxTool, setBoxTool] = useState(false)
  const [draft, setDraft] = useState<{ page: number; rect: Rect } | null>(null)
  const boxStart = useRef<{ page: number; x: number; y: number } | null>(null)

  const scroller = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const pageData = useRef(new Map<number, Promise<PageData>>())
  const words = useRef(new Map<number, Word[]>())

  // ---------- loading ----------

  useEffect(() => {
    let gone = false
    void (async () => {
      try {
        const bytes = await library.readPdf(initial)
        const d = await openPdf(bytes)
        const s = await pageSizes(d)
        if (gone) return
        setDoc(d)
        setSizes(s)
      } catch (e) {
        if (!gone) setError(`Could not open the PDF: ${String(e)}`)
      }
    })()
    return () => {
      gone = true
    }
  }, [library, initial])

  /** The phone's own notes and ink as shown; pen changes are made on this and saved as diffs. */
  const myRef = useRef<PenLayer | null>(null)
  const saveQueue = useRef<LayerDiff[]>([])
  const writing = useRef<Promise<void>>(Promise.resolve())
  const saveTimer = useRef(0)

  const showMine = (l: PenLayer) => {
    myRef.current = l
    setLayers((ls) => ls.map((x) => (x.mine ? { ...x, annotations: l.annotations, strokes: l.strokes } : x)))
  }

  /** Writes the pen's changes waiting to be saved, on the files as they are now. */
  const flushPen = useCallback((): Promise<void> => {
    clearTimeout(saveTimer.current)
    writing.current = writing.current.then(async () => {
      const diffs = saveQueue.current.splice(0)
      if (diffs.length === 0) return
      try {
        const saved = await library.changeLayer(initial.meta.id, (l) => { for (const d of diffs) applyDiff(l, d) })
        // Changes made while it was being written stay shown, and are written next.
        for (const d of saveQueue.current) applyDiff(saved, d)
        myRef.current = saved
        setLayers((ls) => ls.map((x) => (x.mine ? { ...x, annotations: saved.annotations, strokes: saved.strokes } : x)))
      } catch (e) {
        saveQueue.current.unshift(...diffs)
        notify(`Could not save: ${String(e)}`)
      }
    })
    return writing.current
  }, [library, initial.meta.id, notify])

  const undoStack = useRef<LayerDiff[][]>([])
  const [undoCount, setUndoCount] = useState(0)

  /**
   * Changes the phone's notes at once and saves them shortly. undo: 'new' starts a step that Undo
   * takes back, 'merge' adds to the last one, 'none' is not undone on its own. Returns whether
   * anything changed.
   */
  const commit = (fn: (l: PenLayer) => void, undo: 'new' | 'merge' | 'none'): boolean => {
    const before = myRef.current
    if (!before) return false
    const after = clonePenLayer(before)
    fn(after)
    const d = diffLayers(before, after)
    if (isEmptyDiff(d)) return false
    if (undo !== 'none') {
      const back = invertDiff(d, before)
      const top = undoStack.current[undoStack.current.length - 1]
      if (undo === 'merge' && top) top.push(back)
      else undoStack.current.push([back])
      if (undoStack.current.length > 100) undoStack.current.shift()
      setUndoCount(undoStack.current.length)
    }
    showMine(after)
    saveQueue.current.push(d)
    clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(() => void flushPen(), SAVE_DELAY_MS)
    return true
  }

  const loadLayers = useCallback(async () => {
    const id = initial.meta.id
    await flushPen()
    try {
      const mine = await library.papers.loadLayer(id, library.authorId)
      const others = settings.showOthers ? await library.otherLayers(id) : []
      myRef.current = { annotations: mine.annotations, strokes: mine.ink.strokes }
      setLayers([
        { person: library.authorId, mine: true, annotations: mine.annotations, strokes: mine.ink.strokes },
        ...others.map((o) => ({ person: o.person, mine: false, annotations: o.layer.annotations, strokes: o.layer.ink.strokes }))
      ])
    } catch (e) {
      notify(`Could not read the notes: ${String(e)}`)
    }
  }, [library, initial, settings.showOthers, notify, flushPen])

  useEffect(() => void loadLayers(), [loadLayers])
  useResume(() => void loadLayers())

  const wordsOf = useCallback(
    async (page: number): Promise<Word[]> => {
      const have = words.current.get(page)
      if (have) return have
      if (!doc) return []
      let p = pageData.current.get(page)
      if (!p) {
        p = loadPageData(doc, page)
        pageData.current.set(page, p)
      }
      const w = (await p).words
      words.current.set(page, w)
      return w
    },
    [doc]
  )

  // ---------- layout ----------

  // The scroll area's own width, not the window's: on a phone the window can grow to fit content
  // that overflows, and the pages would then keep growing with it.
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    const measure = () => setViewW(el.clientWidth)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const widest = useMemo(() => Math.max(1, ...sizes.map((s) => s.width)), [sizes])
  const fitScale = useMemo(() => {
    const units = showMargins ? widest * 2 : widest
    return (viewW - 8) / units
  }, [viewW, widest, showMargins])
  const scale = fitScale * zoom
  /** The widest page with its margins, and the 4 px either side of it. */
  const contentW = (showMargins ? widest * 2 : widest) * scale + 8

  const tops = useMemo(() => {
    const out: number[] = []
    let y = GAP
    for (const s of sizes) {
      out.push(y)
      y += s.height * scale + GAP
    }
    out.push(y)
    return out
  }, [sizes, scale])

  const updateNear = useCallback(() => {
    const el = scroller.current
    if (!el || sizes.length === 0) return
    const top = el.scrollTop - el.clientHeight
    const bottom = el.scrollTop + el.clientHeight * 2
    let first = 0
    while (first < sizes.length - 1 && tops[first + 1] < top) first++
    let last = first
    while (last < sizes.length - 1 && tops[last + 1] < bottom) last++
    setNear((n) => (n[0] === first && n[1] === last ? n : [first, last]))
    let now = 0
    while (now < sizes.length - 1 && tops[now + 1] < el.scrollTop + el.clientHeight / 3) now++
    setPageNow(now)
  }, [sizes, tops])

  useEffect(() => updateNear(), [updateNear])

  // Opens where the paper was left.
  const restored = useRef(false)
  useLayoutEffect(() => {
    if (restored.current || sizes.length === 0 || !scroller.current) return
    restored.current = true
    try {
      const saved = JSON.parse(localStorage.getItem(posKey(initial.meta.id)) ?? 'null') as { page: number; frac: number } | null
      if (saved && saved.page < sizes.length) {
        scroller.current.scrollTop = tops[saved.page] + saved.frac * sizes[saved.page].height * scale
      }
    } catch {
      /* start at the top */
    }
    updateNear()
  }, [sizes, tops, scale, initial.meta.id, updateNear])

  const savePosition = useCallback(() => {
    const el = scroller.current
    if (!el || sizes.length === 0) return
    let page = 0
    while (page < sizes.length - 1 && tops[page + 1] <= el.scrollTop) page++
    const frac = Math.max(0, (el.scrollTop - tops[page]) / (sizes[page].height * scale))
    try {
      localStorage.setItem(posKey(initial.meta.id), JSON.stringify({ page, frac }))
    } catch {
      /* not kept */
    }
  }, [sizes, tops, scale, initial.meta.id])

  const onScroll = () => {
    updateNear()
    savePosition()
  }

  /** Scrolls so a point of a page is a third of the way down the screen. */
  const scrollToPoint = (page: number, y: number, x?: number) => {
    const el = scroller.current
    if (!el || !sizes[page]) return
    el.scrollTo({ top: Math.max(0, tops[page] + y * scale - el.clientHeight / 3), behavior: 'smooth' })
    if (x !== undefined) {
      const m = showMargins ? marginOf(sizes[page]) : 0
      el.scrollTo({ left: Math.max(0, (x + m) * scale - el.clientWidth / 2) })
    }
  }

  // ---------- page coordinates ----------

  /** The page under a screen point and the point in page units. */
  const pagePoint = (clientX: number, clientY: number): { page: number; x: number; y: number } | null => {
    const el = content.current
    if (!el) return null
    for (const node of el.querySelectorAll<HTMLElement>('[data-page]')) {
      const r = node.getBoundingClientRect()
      if (clientY < r.top || clientY > r.bottom) continue
      const page = Number(node.dataset.page)
      const m = showMargins ? marginOf(sizes[page]) : 0
      return { page, x: (clientX - r.left) / scale - m, y: (clientY - r.top) / scale }
    }
    return null
  }

  /** A screen point in a given page's units, kept inside the page. */
  const pointOnPage = (page: number, clientX: number, clientY: number): { x: number; y: number } | null => {
    const node = content.current?.querySelector<HTMLElement>(`[data-page="${page}"]`)
    if (!node || !sizes[page]) return null
    const r = node.getBoundingClientRect()
    const m = showMargins ? marginOf(sizes[page]) : 0
    const x = Math.min(sizes[page].width, Math.max(0, (clientX - r.left) / scale - m))
    const y = Math.min(sizes[page].height, Math.max(0, (clientY - r.top) / scale))
    return { x, y }
  }

  const boxFrom = (start: { x: number; y: number }, end: { x: number; y: number }): Rect =>
    [Math.min(start.x, end.x), Math.min(start.y, end.y), Math.abs(end.x - start.x), Math.abs(end.y - start.y)]

  const boxDown = (clientX: number, clientY: number): boolean => {
    const pt = pagePoint(clientX, clientY)
    if (!pt || !sizes[pt.page] || pt.x < 0 || pt.x > sizes[pt.page].width) return false
    boxStart.current = { page: pt.page, x: pt.x, y: pt.y }
    setDraft({ page: pt.page, rect: [pt.x, pt.y, 0, 0] })
    return true
  }
  const boxMove = (clientX: number, clientY: number) => {
    const s = boxStart.current
    const pt = s && pointOnPage(s.page, clientX, clientY)
    if (s && pt) setDraft({ page: s.page, rect: boxFrom(s, pt) })
  }
  const boxUp = (clientX: number, clientY: number) => {
    const s = boxStart.current
    boxStart.current = null
    const pt = s && pointOnPage(s.page, clientX, clientY)
    setDraft(null)
    if (!s || !pt) return
    const rect = boxFrom(s, pt)
    // A tap, not a box: the hint bar already says what to do.
    if (rect[2] < 8 || rect[3] < 8) return
    void makeRegion(s.page, rect)
  }

  // ---------- selection ----------

  const selection = useMemo((): { page: number; view: PageSelection; text: string } | null => {
    if (!sel) return null
    const pw = words.current.get(sel.page)
    if (!pw) return null
    const ws = pw.slice(sel.first, sel.last + 1)
    if (ws.length === 0) return null
    const a = ws[0].rect
    const b = ws[ws.length - 1].rect
    return {
      page: sel.page,
      view: { rects: rectsForWords(ws), start: [a[0], a[1] + a[3]], end: [b[0] + b[2], b[1] + b[3]] },
      text: ws.map((w) => w.text).join(' ')
    }
  }, [sel])

  const clearAll = () => {
    setSel(null)
    setActive(null)
  }

  /** dx, dy: from the finger to the point the handle stands for (just above the line's bottom), kept from where it was grabbed. */
  const dragging = useRef<{ which: 'start' | 'end'; id: number; dx: number; dy: number } | null>(null)
  const onHandle = (which: 'start' | 'end', e: React.PointerEvent) => {
    e.preventDefault()
    e.stopPropagation()
    const el = e.currentTarget as HTMLElement
    el.setPointerCapture(e.pointerId)
    const host = (el.offsetParent as HTMLElement | null)?.getBoundingClientRect()
    const ax = host ? host.left + parseFloat(el.style.left) : e.clientX
    const ay = host ? host.top + parseFloat(el.style.top) - 4 : e.clientY - 22
    dragging.current = { which, id: e.pointerId, dx: ax - e.clientX, dy: ay - e.clientY }
  }
  const onHandleMove = (e: React.PointerEvent) => {
    const d = dragging.current
    if (!d || d.id !== e.pointerId || !sel) return
    const pt = pagePoint(e.clientX + d.dx, e.clientY + d.dy)
    if (!pt || pt.page !== sel.page) return
    const pw = words.current.get(sel.page)
    if (!pw) return
    const w = nearestWord(pw, pt.x, pt.y, 60)
    if (!w) return
    let { first, last } = sel
    if (d.which === 'start') first = w.index
    else last = w.index
    if (first > last) {
      ;[first, last] = [last, first]
      dragging.current = { ...d, which: d.which === 'start' ? 'end' : 'start' }
    }
    if (first !== sel.first || last !== sel.last) setSel({ page: sel.page, first, last })
  }
  const onHandleUp = (e: React.PointerEvent) => {
    if (dragging.current?.id === e.pointerId) dragging.current = null
  }

  // ---------- touch: long-press, tap and pinch ----------

  const press = useRef<{ x: number; y: number; t: number; timer: number; moved: boolean; fired: boolean } | null>(null)
  const pinch = useRef<{ d: number; mx: number; my: number; zoom: number; factor: number } | null>(null)

  const longPress = async (clientX: number, clientY: number) => {
    const pt = pagePoint(clientX, clientY)
    if (!pt || pt.x < 0 || !sizes[pt.page] || pt.x > sizes[pt.page].width) return
    const pw = await wordsOf(pt.page)
    const w = wordAt(pw, pt.x, pt.y, 4) ?? nearestWord(pw, pt.x, pt.y, 14)
    if (!w) {
      notify('No text here to select.')
      return
    }
    navigator.vibrate?.(15)
    setActive(null)
    setSel({ page: pt.page, first: w.index, last: w.index })
  }

  const tap = async (clientX: number, clientY: number) => {
    const pt = pagePoint(clientX, clientY)
    if (sel) {
      setSel(null)
      return
    }
    if (!pt) {
      setActive(null)
      return
    }
    // In pen mode the notes in the margins let the pen through, so a tap on one is found here.
    if (showMargins) {
      const notes = layers.flatMap((l) => l.annotations.marginNotes).filter((n) => n.page === pt.page && pointInRect(n.box, pt.x, pt.y, 4))
      if (notes.length) {
        setPanel({ tab: 'notes', noteIds: notes.map((n) => n.id) })
        return
      }
    }
    const hit = markAt(layers, pt.page, pt.x, pt.y, 4)
    if (hit) {
      setActive(hit)
      return
    }
    if (active) {
      setActive(null)
      return
    }
    // A link in the paper: a reference or a section jumps there, a web address opens outside.
    if (!doc) return
    let pd = pageData.current.get(pt.page)
    if (!pd) {
      pd = loadPageData(doc, pt.page)
      pageData.current.set(pt.page, pd)
    }
    const link = (await pd).links.find((l) => pt.x >= l.rect[0] && pt.x <= l.rect[0] + l.rect[2] && pt.y >= l.rect[1] && pt.y <= l.rect[1] + l.rect[3])
    if (!link) return
    if (link.url) {
      window.open(link.url, '_blank')
      return
    }
    const dest = await resolveDest(doc, link.dest)
    if (dest) scrollToPoint(dest.page, dest.y ?? 0)
  }

  const lastTouch = useRef(0)
  const onTouchStart = (e: React.TouchEvent) => {
    lastTouch.current = Date.now()
    if (penMode && (isStylus(e) || Date.now() < palmUntil.current)) return
    if (boxTool && e.touches.length === 1 && !(e.target as HTMLElement).closest('button, .handle')) {
      if (boxDown(e.touches[0].clientX, e.touches[0].clientY)) return
    }
    if (boxStart.current && e.touches.length === 2) { boxStart.current = null; setDraft(null) }
    if (e.touches.length === 2) {
      if (press.current) clearTimeout(press.current.timer)
      press.current = null
      const [a, b] = [e.touches[0], e.touches[1]]
      pinch.current = { d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), mx: (a.clientX + b.clientX) / 2, my: (a.clientY + b.clientY) / 2, zoom, factor: 1 }
      return
    }
    if (e.touches.length !== 1 || editor) return
    // Buttons on the page (note markers, notes in the margins) and the handles do their own thing.
    if ((e.target as HTMLElement).closest('button, .handle')) return
    const t = e.touches[0]
    const x = t.clientX
    const y = t.clientY
    press.current = {
      x, y, t: Date.now(), moved: false, fired: false,
      timer: window.setTimeout(() => {
        if (press.current && !press.current.moved) {
          press.current.fired = true
          void longPress(x, y)
        }
      }, LONG_PRESS_MS)
    }
  }

  const onTouchMove = (e: React.TouchEvent) => {
    if (boxStart.current && e.touches.length === 1) {
      boxMove(e.touches[0].clientX, e.touches[0].clientY)
      return
    }
    const pc = pinch.current
    if (pc && e.touches.length === 2) {
      const [a, b] = [e.touches[0], e.touches[1]]
      const d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
      const factor = Math.min(MAX_ZOOM / pc.zoom, Math.max(MIN_ZOOM / pc.zoom, d / pc.d))
      pc.factor = factor
      const el = scroller.current
      const c = content.current
      if (el && c) {
        const r = el.getBoundingClientRect()
        c.style.transformOrigin = `${el.scrollLeft + pc.mx - r.left}px ${el.scrollTop + pc.my - r.top}px`
        c.style.transform = `scale(${factor})`
      }
      return
    }
    const p = press.current
    if (p && e.touches.length === 1 && Math.hypot(e.touches[0].clientX - p.x, e.touches[0].clientY - p.y) > 10) {
      p.moved = true
      clearTimeout(p.timer)
    }
  }

  const onTouchEnd = (e: React.TouchEvent) => {
    lastTouch.current = Date.now()
    if (penMode && isStylus(e)) return
    if (boxStart.current) {
      const t = e.changedTouches[0]
      boxUp(t.clientX, t.clientY)
      return
    }
    const pc = pinch.current
    if (pc) {
      if (e.touches.length === 0) {
        pinch.current = null
        const el = scroller.current
        const c = content.current
        if (c) {
          c.style.transform = ''
          c.style.transformOrigin = ''
        }
        if (el && Math.abs(pc.factor - 1) > 0.01) {
          const r = el.getBoundingClientRect()
          const ox = el.scrollLeft + pc.mx - r.left
          const oy = el.scrollTop + pc.my - r.top
          const next = pc.zoom * pc.factor
          setZoom(next)
          requestAnimationFrame(() => {
            el.scrollLeft = ox * pc.factor - (pc.mx - r.left)
            el.scrollTop = oy * pc.factor - (pc.my - r.top)
          })
        }
      }
      return
    }
    const p = press.current
    press.current = null
    if (!p) return
    clearTimeout(p.timer)
    if (!p.moved && !p.fired && Date.now() - p.t < LONG_PRESS_MS) {
      const t = e.changedTouches[0]
      void tap(t.clientX, t.clientY)
    }
  }

  // Mouse, for the browser preview: a click taps, a long click selects.
  const mouse = useRef<{ x: number; y: number; t: number } | null>(null)
  const onMouseDown = (e: React.MouseEvent) => {
    // A touch is followed by mouse events made up from it; the touch was handled already.
    if (Date.now() - lastTouch.current < 1000) return
    if (e.button !== 0 || (e.target as HTMLElement).closest('button, .handle')) return
    if (boxTool && boxDown(e.clientX, e.clientY)) return
    mouse.current = { x: e.clientX, y: e.clientY, t: Date.now() }
  }
  const onMouseMove = (e: React.MouseEvent) => {
    if (boxStart.current && Date.now() - lastTouch.current > 1000) boxMove(e.clientX, e.clientY)
  }
  const onMouseUp = (e: React.MouseEvent) => {
    if (boxStart.current && Date.now() - lastTouch.current > 1000) {
      boxUp(e.clientX, e.clientY)
      return
    }
    const m = mouse.current
    mouse.current = null
    if (!m || Math.hypot(e.clientX - m.x, e.clientY - m.y) > 8) return
    if (Date.now() - m.t >= LONG_PRESS_MS) void longPress(e.clientX, e.clientY)
    else void tap(e.clientX, e.clientY)
  }

  // ---------- the pen ----------

  const [tool, setTool] = useState<'pen' | 'eraser'>('pen')
  /** The mark just made with the pen: the next handwriting is about it, as on the computer. */
  const [penTarget, setPenTargetState] = useState('')
  const penTargetRef = useRef('')
  const setPenTarget = (id: string) => {
    penTargetRef.current = id
    setPenTargetState(id)
  }
  const [offerPen, setOfferPen] = useState(false)
  const offeredPen = useRef(false)
  const [askDownload, setAskDownload] = useState(false)
  const askedDownload = useRef(false)
  const palmUntil = useRef(0)
  const liveSvg = useRef<SVGSVGElement>(null)
  const livePath = useRef<SVGPathElement>(null)
  const live = useRef<{
    id: number; page: number; points: InkPoint[]; t0: number; erasing: boolean; d: string
    origin: { left: number; top: number }; last: [number, number] | null; erased: boolean; changed: Set<string>
  } | null>(null)
  /** Handwriting strokes waiting to become a note. */
  const pending = useRef<string[]>([])
  const groupTimer = useRef(0)
  /** An undo step is open for the writing going on (until it becomes a note). */
  const burstOpen = useRef(false)
  const penWidth = Math.max(0.55, 1.6 / scale)

  const switchMode = (mode: 'pen' | 'typing') => {
    groupNow()
    setTool('pen')
    if (mode === 'pen') setShowMargins(true)
    onSettings({ inputMode: mode })
    notify(mode === 'pen' ? 'Pen mode: write in the margins, underline or circle text. A finger scrolls.' : 'Typing mode: hold a word to select it.')
  }

  // The words of the pages on screen, so a stroke over text can be read as a mark at once.
  useEffect(() => {
    if (!penMode || !doc) return
    for (let i = near[0]; i <= near[1]; i++) void wordsOf(i)
  }, [penMode, doc, near, wordsOf])

  const readQueue = useRef(new Set<string>())
  const readingBusy = useRef(false)
  const runReads = async (): Promise<void> => {
    if (readingBusy.current || readQueue.current.size === 0) return
    const st = await handwritingState()
    if (st === 'missing') {
      if (penMode && !askedDownload.current) {
        askedDownload.current = true
        setAskDownload(true)
      }
      return
    }
    if (st !== 'ready') return
    readingBusy.current = true
    try {
      for (;;) {
        const [next] = readQueue.current
        if (next === undefined) break
        readQueue.current.delete(next)
        const me = myRef.current
        const n = me?.annotations.marginNotes.find((x) => x.id === next)
        if (!me || !n || isTyped(n) || n.corrected) continue
        const ids = new Set(n.strokeIds)
        const strokes = me.strokes.filter((s) => ids.has(s.id))
        const r = await readHandwriting(strokes)
        if (!r) continue
        const marked = fixTrailingMarks(r.text, r.candidates, splitLines(strokes))
        commit((l) => {
          const x = l.annotations.marginNotes.find((y) => y.id === next)
          if (!x || x.corrected || x.strokeIds.join() !== n.strokeIds.join()) return
          const first = !x.engine
          x.text = marked.text
          x.candidates = marked.candidates
          x.engine = HANDWRITING_ENGINE
          if (first && x.kind === 'note' && looksLikeDrawing(strokes, marked.text)) x.kind = 'drawing'
          x.updatedAt = new Date().toISOString()
        }, 'none')
      }
    } finally {
      readingBusy.current = false
    }
    if (readQueue.current.size) void runReads()
  }
  const readNotes = (ids: string[]) => {
    for (const id of ids) readQueue.current.add(id)
    void runReads()
  }

  // Handwriting not read yet (the reader was missing, or the app closed first) is read on opening.
  const readOnOpen = useRef(false)
  useEffect(() => {
    const me = layers.find((l) => l.mine)
    if (readOnOpen.current || !me) return
    readOnOpen.current = true
    const unread = me.annotations.marginNotes.filter((n) => !isTyped(n) && !n.engine && !n.corrected && n.strokeIds.length && n.kind !== 'drawing')
    if (unread.length) readNotes(unread.map((n) => n.id))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layers])

  /** The writing waiting becomes notes now. */
  const groupNow = () => {
    clearTimeout(groupTimer.current)
    const ids = pending.current.splice(0)
    burstOpen.current = false
    if (ids.length === 0) return
    let res = { toRead: [] as string[], linked: false }
    commit((l) => { res = groupHandwriting(l, ids, { now: Date.now(), linkTo: penTargetRef.current, speck: (TAP_PX * 1.5) / scale }) }, 'merge')
    if (res.linked) setPenTarget('')
    readNotes(res.toRead)
  }

  /** A mark made with the pen; one drawn right after the last one, on the next line, extends it. */
  const addPenTarget = (target: Target, stroke: Stroke) => {
    if (pending.current.length) groupNow()
    let became = target.id
    commit((l) => {
      l.strokes.push(stroke)
      const act = l.annotations.targets.find((t) => t.id === penTargetRef.current)
      if (act) {
        const ink = new Set(act.strokeIds ?? [])
        const lastDrawn = Math.max(Date.parse(act.createdAt) || 0, ...l.strokes.filter((s) => ink.has(s.id)).map((s) => Date.parse(s.createdAt) || 0))
        if (canExtendTarget(act, target, Date.parse(target.createdAt) - lastDrawn)) {
          Object.assign(act, extendTarget(act, target))
          became = act.id
          return
        }
      }
      l.annotations.targets.push(target)
    }, 'new')
    setPenTarget(became)
    if (became === target.id && target.style === 'equation') void savePicture(target)
  }

  const savePicture = async (t: Target) => {
    if (!doc || !t.rects?.[0] || t.page === undefined) return
    try {
      const png = await cropRegion(doc, t.page, t.rects[0])
      const image = await library.papers.saveRegionImage(entry.meta.id, library.authorId, t.id, png)
      commit((l) => {
        const x = l.annotations.targets.find((y) => y.id === t.id)
        if (x) x.image = image
      }, 'none')
    } catch {
      /* the mark is kept without its picture */
    }
  }

  /** A finished pen stroke: a tap, a mark (underline or circle over text), or writing. */
  const finishStroke = (page: number, points: InkPoint[], client: [number, number]) => {
    const me = myRef.current
    if (!me || points.length === 0) return
    const now = Date.now()
    const marked = new Set(me.annotations.targets.flatMap((t) => t.strokeIds ?? []))
    const [tx, ty] = points[0]
    const hitNote = showMargins && layers.some((l) => l.annotations.marginNotes.some((n) => n.page === page && pointInRect(n.box, tx, ty, 2)))
    const touch = classifyPenTouch({
      points, page, now, linking: false,
      writing: me.strokes.filter((s) => s.page === page && !marked.has(s.id)),
      tapExtent: TAP_PX / scale, tapMs: TAP_MS, punctuationMs: PUNCTUATION_MS,
      hitsSomething: hitNote || !!markAt(layers, page, tx, ty, 4),
      dismissing: !!sel || !!active || !!penTargetRef.current,
      writingMs: CONTINUE_WRITING_MS
    })
    if (touch === 'tap') {
      if (penTargetRef.current && !markAt(layers, page, tx, ty, 4)) {
        setPenTarget('')
        return
      }
      void tap(client[0], client[1])
      return
    }
    const punctuation = touch === 'dot'
    const nearby = recentStrokesNear(points, page, me.strokes, now, CONTINUE_WRITING_MS).filter((s) => !marked.has(s.id))
    const pw = words.current.get(page) ?? []
    const classified = nearby.length || punctuation ? { kind: 'handwriting' as const, match: undefined } : classifyStroke(points, pw)
    const stroke: Stroke = { id: newId('s'), page, points, color: INK_COLOR, width: Math.round(penWidth * 100) / 100, createdAt: new Date(now).toISOString() }
    if (classified.kind === 'circle' && classified.match && isEquationCircle(classified.match.words, pw)) {
      addPenTarget(makeEquationTarget(newId('t'), page, pw, classified.match, [stroke.id], stroke.createdAt), stroke)
      return
    }
    if ((classified.kind === 'underline' || classified.kind === 'circle') && classified.match) {
      addPenTarget(makeTextTarget(newId('t'), page, pw, classified.match, classified.kind, [stroke.id], stroke.createdAt), stroke)
      return
    }
    const isWriting = classified.kind === 'handwriting'
    if (isWriting) stroke.handwriting = true
    // Plain ink that started the writing, such as a first letter over printed text, joins it.
    const joined = isWriting ? nearby.filter((s) => !s.handwriting).map((s) => s.id) : []
    const did = commit((l) => {
      if (joined.length) {
        const j = new Set(joined)
        l.strokes = l.strokes.map((s) => (j.has(s.id) ? { ...s, handwriting: true } : s))
      }
      l.strokes.push(stroke)
    }, isWriting && burstOpen.current ? 'merge' : 'new')
    if (!did || !isWriting) return
    burstOpen.current = true
    pending.current.push(...joined, stroke.id)
    clearTimeout(groupTimer.current)
    groupTimer.current = window.setTimeout(groupNow, GROUP_DELAY_MS)
  }

  const eraseStep = (page: number, x: number, y: number) => {
    const g = live.current
    const me = myRef.current
    if (!g || !me) return
    const prev = g.last ?? [x, y]
    g.last = [x, y]
    const radius = ERASER_PX / scale
    // Looked at first without copying anything, as this runs at every move of the eraser.
    const any = me.strokes.some((s) => s.page === page && strokeNearPath(s, prev[0], prev[1], x, y, radius)) ||
      me.annotations.marginNotes.some((n) => n.page === page && isTyped(n) && pointInRect(n.box, x, y, 2)) ||
      me.annotations.targets.some((t) => t.page === page && (t.rects ?? []).some((r) => pointInRect(r, x, y, 2)))
    if (!any) return
    let changed: string[] = []
    if (commit((l) => { changed = eraseAlong(l, page, prev, [x, y], radius).changedNotes }, g.erased ? 'merge' : 'new')) {
      g.erased = true
      for (const id of changed) g.changed.add(id)
    }
  }

  const undoPen = () => {
    clearTimeout(groupTimer.current)
    pending.current = []
    burstOpen.current = false
    const step = undoStack.current.pop()
    setUndoCount(undoStack.current.length)
    if (!step) return
    commit((l) => { for (const d of [...step].reverse()) applyDiff(l, d) }, 'none')
    setPenTarget('')
  }

  // The pen's events, on the page area itself: React's touch handlers cannot stop the page
  // scrolling under the pen. Read through a ref so they always see this render's state.
  const penEvents = useRef({ down: (_e: PointerEvent) => {}, move: (_e: PointerEvent) => {}, up: (_e: PointerEvent) => {}, touch: (_e: TouchEvent) => {} })
  penEvents.current.down = (e) => {
    if (e.pointerType !== 'pen') return
    if ((e.target as HTMLElement).closest('button, .handle')) return
    if (!penMode) {
      // A pen in Typing mode acts as a finger; the first one offers Pen mode, once.
      if (!offeredPen.current) {
        offeredPen.current = true
        setOfferPen(true)
      }
      return
    }
    if (editor || boxTool) return
    const pt = pagePoint(e.clientX, e.clientY)
    const c = content.current?.getBoundingClientRect()
    if (!pt || !c) return
    e.preventDefault()
    try { scroller.current?.setPointerCapture(e.pointerId) } catch { /* a pointer already gone */ }
    palmUntil.current = Number.POSITIVE_INFINITY
    const erasing = tool === 'eraser' || eraserPressed(e)
    live.current = {
      id: e.pointerId, page: pt.page, points: [], t0: e.timeStamp, erasing, d: '', origin: { left: c.left, top: c.top },
      last: null, erased: false, changed: new Set()
    }
    penEvents.current.move(e)
  }
  penEvents.current.move = (e) => {
    const g = live.current
    if (!g || e.pointerId !== g.id) return
    if (!g.erasing && eraserPressed(e)) {
      // The side button pressed while the pen is down: erase from here; the ink so far was not meant.
      g.erasing = true
      g.points = []
      g.d = ''
      livePath.current?.setAttribute('d', '')
    }
    const node = content.current?.querySelector<HTMLElement>(`[data-page="${g.page}"]`)
    if (!node || !sizes[g.page]) return
    const r = node.getBoundingClientRect()
    const m = showMargins ? marginOf(sizes[g.page]) : 0
    const events = typeof e.getCoalescedEvents === 'function' && e.type === 'pointermove' ? e.getCoalescedEvents() : []
    for (const ev of events.length ? events : [e]) {
      const x = (ev.clientX - r.left) / scale - m
      const y = (ev.clientY - r.top) / scale
      if (g.erasing) {
        eraseStep(g.page, x, y)
        continue
      }
      const pressure = ev.pressure || 0.5
      g.points.push([Math.round(x * 100) / 100, Math.round(y * 100) / 100, Math.round(pressure * 100) / 100, Math.round(ev.timeStamp - g.t0)])
      const sx = (ev.clientX - g.origin.left).toFixed(1)
      const sy = (ev.clientY - g.origin.top).toFixed(1)
      g.d += g.d ? `L${sx} ${sy}` : `M${sx} ${sy}l0.1 0`
    }
    if (!g.erasing && livePath.current) livePath.current.setAttribute('d', g.d)
  }
  penEvents.current.up = (e) => {
    const g = live.current
    if (!g || e.pointerId !== g.id) return
    live.current = null
    palmUntil.current = Date.now() + PALM_MS
    livePath.current?.setAttribute('d', '')
    if (g.erasing) {
      if (g.changed.size) readNotes([...g.changed])
      return
    }
    if (e.type === 'pointercancel') return
    finishStroke(g.page, g.points, [e.clientX, e.clientY])
  }
  penEvents.current.touch = (e) => {
    if (!penMode) return
    if (isStylus(e)) {
      // The pen writes; it must not scroll the page or make a click. On a button it presses it.
      if (!(e.target as HTMLElement).closest('button, .handle')) e.preventDefault()
      return
    }
    // A hand resting while the pen writes.
    if (live.current || Date.now() < palmUntil.current) e.preventDefault()
  }

  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const down = (e: PointerEvent) => penEvents.current.down(e)
    const move = (e: PointerEvent) => penEvents.current.move(e)
    const up = (e: PointerEvent) => penEvents.current.up(e)
    const touch = (e: TouchEvent) => penEvents.current.touch(e)
    el.addEventListener('pointerdown', down)
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
    el.addEventListener('touchstart', touch, { passive: false })
    el.addEventListener('touchmove', touch, { passive: false })
    return () => {
      el.removeEventListener('pointerdown', down)
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', up)
      el.removeEventListener('touchstart', touch)
      el.removeEventListener('touchmove', touch)
    }
  }, [])

  // Leaving the paper: what is waiting becomes notes and is written.
  const leave = useRef(() => {})
  leave.current = () => {
    groupNow()
    void flushPen()
  }
  useEffect(() => () => leave.current(), [])
  useResume(() => void flushPen())

  // ---------- changes to the phone's notes ----------

  const change = async (fn: (a: ShownLayer['annotations']) => void): Promise<boolean> => {
    // After the pen's changes, so the two never write over each other.
    await flushPen()
    let ok = false
    writing.current = writing.current.then(async () => {
      try {
        const saved = await library.changeAnnotations(entry.meta.id, fn)
        if (myRef.current) myRef.current = { ...myRef.current, annotations: saved }
        setLayers((ls) => ls.map((l) => (l.mine ? { ...l, annotations: saved } : l)))
        ok = true
      } catch (e) {
        notify(`Could not save: ${String(e)}`)
      }
    })
    await writing.current
    return ok
  }

  const targetFromSelection = (): Target | null => {
    if (!sel) return null
    const pw = words.current.get(sel.page)
    if (!pw) return null
    const display = readableQuote(pw, sel.first, sel.last)
    return {
      id: newId('t'), kind: 'text', page: sel.page, quote: buildQuote(pw, sel.first, sel.last), ...(display ? { display } : {}),
      rects: rectsForWords(pw.slice(sel.first, sel.last + 1)), style: 'selection', createdAt: new Date().toISOString()
    }
  }

  /**
   * A box becomes an equation mark when it is drawn round displayed maths (its LaTeX and number
   * come from the paper's text, as on the computer), and a region otherwise. A picture of it is
   * kept beside the notes, as the computer does.
   */
  const makeRegion = async (page: number, rect: Rect) => {
    const pw = await wordsOf(page)
    const inside = pw.filter((w) => pointInRect(rect, w.rect[0] + w.rect[2] / 2, w.rect[1] + w.rect[3] / 2))
    const stamp = new Date().toISOString()
    const t: Target = inside.length && isEquationCircle(inside, pw)
      ? makeEquationTarget(newId('t'), page, pw, { words: inside, rects: inside.map((w) => w.rect) }, [], stamp)
      : { id: newId('t'), kind: 'region', page, rects: [rect], style: 'region', createdAt: stamp }
    if (!(await change((a) => void a.targets.push(t)))) return
    setBoxTool(false)
    setActive({ id: t.id, person: library.authorId })
    notify(t.style === 'equation' ? `Marked ${targetLabel(t)}` : 'Region marked')
    if (!doc || !t.rects?.[0]) return
    try {
      const png = await cropRegion(doc, page, t.rects[0])
      const image = await library.papers.saveRegionImage(entry.meta.id, library.authorId, t.id, png)
      await change((a) => {
        const x = a.targets.find((y) => y.id === t.id)
        if (x) x.image = image
      })
    } catch {
      /* the mark is kept without its picture */
    }
  }

  const markSelection = async () => {
    const t = targetFromSelection()
    if (!t) return
    if (await change((a) => void a.targets.push(t))) {
      setSel(null)
      setActive({ id: t.id, person: library.authorId })
    }
  }

  const noteOnSelection = () => {
    const t = targetFromSelection()
    if (!t) return
    setSel(null)
    setEditor({ kind: 'new', page: t.page ?? 0, targetIds: [t.id], newTarget: t, about: t })
  }

  const copySelection = async () => {
    if (!selection) return
    try {
      await navigator.clipboard.writeText(selection.text)
      notify('Copied.')
    } catch {
      notify('Could not copy.')
    }
    setSel(null)
  }

  const myLayer = layers.find((l) => l.mine)
  const activeLayer = active ? layers.find((l) => l.person === active.person) : undefined
  const activeTarget = active ? activeLayer?.annotations.targets.find((t) => t.id === active.id) : undefined
  const activeNotes = active && activeLayer ? activeLayer.annotations.marginNotes.filter((n) => n.targetIds.includes(active.id)) : []

  const noteOnMark = () => {
    if (!activeTarget || !active) return
    if (active.person === library.authorId) {
      setEditor({ kind: 'new', page: activeTarget.page ?? 0, targetIds: [activeTarget.id], about: activeTarget })
      return
    }
    // A note on someone else's mark gets a copy of the mark in the phone's own notes, as files of
    // another identity are never written.
    const copy: Target = { ...activeTarget, id: newId('t'), strokeIds: [], createdAt: new Date().toISOString() }
    delete copy.image
    setEditor({ kind: 'new', page: activeTarget.page ?? 0, targetIds: [copy.id], about: activeTarget, newTarget: copy })
  }

  const deleteMark = () => {
    if (!activeTarget || !active || active.person !== library.authorId) return
    const id = activeTarget.id
    const linked = activeNotes.length
    setConfirm({
      text: linked ? `Delete this mark? Its ${linked} note${linked > 1 ? 's stay' : ' stays'}, about nothing.` : 'Delete this mark?',
      yes: 'Delete',
      run: () => {
        void change((a) => {
          a.targets = a.targets.filter((t) => t.id !== id)
          for (const n of a.marginNotes) n.targetIds = n.targetIds.filter((x) => x !== id)
        })
        setActive(null)
      }
    })
  }

  const saveNote = async (state: EditorState, text: string): Promise<boolean> => {
    const stamp = new Date().toISOString()
    if (state.kind === 'edit') {
      const id = state.noteId
      if (!text.trim()) {
        return change((a) => void (a.marginNotes = a.marginNotes.filter((n) => n.id !== id)))
      }
      return change((a) => {
        const n = a.marginNotes.find((m) => m.id === id)
        if (n) Object.assign(n, { text, updatedAt: stamp })
      })
    }
    if (!text.trim()) return true
    const size = sizes[state.page]
    if (!size) return false
    const margin = marginOf(size)
    const width = Math.min(TYPED_MAX_WIDTH, Math.max(60, margin - 12))
    const others = (myLayer?.annotations.marginNotes ?? []).filter((n) => n.page === state.page).map((n) => n.box)
    const height = estimateNoteHeight(text, width, PHONE_NOTE_FONT)
    const placed = placeNote({ pageWidth: size.width, pageHeight: size.height, margin, others, markRects: state.about?.rects, width, height })
    const note: MarginNote = {
      id: newId('m'), page: state.page, box: placed.box, strokeIds: [], text, candidates: [], corrected: false, kind: 'note',
      targetIds: state.targetIds, createdAt: stamp, updatedAt: stamp, input: 'typed', fontSize: PHONE_NOTE_FONT
    }
    const ok = await change((a) => {
      if (state.newTarget && !a.targets.some((t) => t.id === state.newTarget!.id)) a.targets.push(state.newTarget)
      a.marginNotes.push(note)
    })
    if (ok && state.newTarget) setActive({ id: state.newTarget.id, person: library.authorId })
    return ok
  }

  const deleteNote = (noteId: string) => {
    setConfirm({
      text: 'Delete this note?',
      yes: 'Delete',
      run: () => void change((a) => void (a.marginNotes = a.marginNotes.filter((n) => n.id !== noteId)))
    })
  }

  /** From a note card: shows what it is about on the page. */
  const goToNote = (person: string, note: MarginNote) => {
    setPanel(null)
    const layer = layers.find((l) => l.person === person)
    const target = layer?.annotations.targets.find((t) => note.targetIds.includes(t.id) && t.page !== undefined && t.rects?.length)
    if (target) {
      scrollToPoint(target.page!, target.rects![0][1])
      setActive({ id: target.id, person })
      setFlash(target.id)
      setTimeout(() => setFlash(''), 1600)
    } else scrollToPoint(note.page, note.box[1], showMargins ? note.box[0] : undefined)
  }

  const setStatus = async (status: ReadStatus) => {
    setStatusOpen(false)
    const read_on = finishedOn(entry.meta, status)
    try {
      setEntry(await library.updatePaper(entry.meta.id, { status, read_on }))
    } catch (e) {
      notify(`Could not save: ${String(e)}`)
    }
  }

  // Back closes what is open on the page before leaving the paper.
  useBack(sel || active ? clearAll : null)

  const noteCount = layers.reduce((n, l) => n + l.annotations.marginNotes.length, 0)

  return (
    <div className="screen reader">
      <header className="topbar">
        <button className="icon-btn" aria-label="Back to the library" onClick={onBack}>{Icon.back}</button>
        <div className="topbar-title">
          <div className="paper-name">{paperLabel(entry.meta)}</div>
          {sizes.length > 0 && <div className="hint small">p. {pageNow + 1} of {sizes.length}</div>}
        </div>
        <button className={`status small status-${entry.meta.status}`} onClick={() => setStatusOpen(true)}>{STATUS_LABEL[entry.meta.status]}</button>
        <button className={`icon-btn${showMargins ? ' on' : ''}`} aria-label={showMargins ? 'Hide the margins' : 'Show the margins with the notes'}
          onClick={() => { setShowMargins((v) => !v); setZoom(1) }}>{Icon.margins}</button>
        <button className={`icon-btn${boxTool ? ' on' : ''}`} aria-label={boxTool ? 'Stop marking boxes' : 'Mark a region or an equation with a box'}
          onClick={() => { setBoxTool((v) => !v); setSel(null); setActive(null) }}>{Icon.box}</button>
        <button className="icon-btn with-count" aria-label="Notes" onClick={() => setPanel({ tab: 'notes' })}>
          {Icon.notes}{noteCount > 0 && <span className="count">{noteCount}</span>}
        </button>
      </header>
      <div
        ref={scroller}
        className={`pages-scroll${boxTool ? ' boxing' : ''}${penMode ? ' pen-mode' : ''}${penMode && tool === 'eraser' ? ' erasing' : ''}`}
        onScroll={onScroll}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        onTouchCancel={onTouchEnd}
        onMouseDown={onMouseDown}
        onMouseUp={onMouseUp}
        onMouseMove={onMouseMove}
        onPointerMove={onHandleMove}
        onPointerUp={onHandleUp}
        onContextMenu={(e) => e.preventDefault()}
      >
        {error && <div className="error pad">{error}</div>}
        {!doc && !error && <div className="hint pad">Opening…</div>}
        {/* As wide as the widest page when zoomed in: a page centred in a narrower box would spill
            out on the left too, and nothing can be scrolled to there. */}
        <div ref={content} className="pages" style={{ height: tops[tops.length - 1] ?? 0, width: Math.max(viewW, contentW) }}>
          {doc && sizes.map((size, i) => (
            <div key={i} className="page-slot" style={{ top: tops[i] }}>
              <MobilePage
                index={i}
                doc={doc}
                size={size}
                scale={scale}
                margin={showMargins ? marginOf(size) : 0}
                near={i >= near[0] && i <= near[1]}
                layers={layers}
                activeMark={active?.id ?? penTarget}
                flashMark={flash}
                selection={selection?.page === i ? selection.view : null}
                draftBox={draft?.page === i ? draft.rect : null}
                showMargins={showMargins}
                showInk={showMargins || penMode}
                onBadge={(ids) => setPanel({ tab: 'notes', noteIds: ids })}
                onHandle={onHandle}
              />
            </div>
          ))}
          {/* The stroke being written, drawn as the pen moves, before it is saved. */}
          <svg ref={liveSvg} className="live-ink" width={Math.max(viewW, contentW)} height={tops[tops.length - 1] ?? 0}>
            <path ref={livePath} d="" fill="none" stroke={INK_COLOR} strokeWidth={penWidth * scale} strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
      </div>

      {!editor && (
        <div className={`pen-tools${selection || activeTarget ? ' raised' : ''}`} role="toolbar" aria-label="Writing">
          {penMode ? (
            <>
              <button className={`icon-btn${tool === 'eraser' ? ' on' : ''}`} aria-label={tool === 'eraser' ? 'Stop erasing' : 'Eraser'}
                onClick={() => setTool((t) => (t === 'eraser' ? 'pen' : 'eraser'))}>{Icon.eraser}</button>
              <button className="icon-btn" aria-label="Undo" disabled={undoCount === 0} onClick={undoPen}>{Icon.undo}</button>
              <button className="icon-btn" aria-label="Typing mode" onClick={() => switchMode('typing')}>{Icon.keyboard}</button>
            </>
          ) : (
            <button className="icon-btn" aria-label="Pen mode" onClick={() => switchMode('pen')}>{Icon.pen}</button>
          )}
        </div>
      )}

      {boxTool && !draft && (
        <div className="actionbar hint-bar" role="status">
          <span>Drag a box round a figure, a table or an equation</span>
          <button className="act icon" aria-label="Stop marking boxes" onClick={() => setBoxTool(false)}>✕</button>
        </div>
      )}
      {selection && (
        <div className="actionbar" role="toolbar">
          <button className="act" onClick={() => void markSelection()}>Mark</button>
          <button className="act primary" onClick={noteOnSelection}>Note</button>
          <button className="act" onClick={() => void copySelection()}>Copy</button>
          <button className="act icon" aria-label="Cancel" onClick={() => setSel(null)}>✕</button>
        </div>
      )}
      {!selection && activeTarget && active && (
        <div className="actionbar" role="toolbar">
          <button className="act primary" onClick={noteOnMark}>Add note</button>
          {activeNotes.length > 0 && (
            <button className="act" onClick={() => setPanel({ tab: 'notes', noteIds: activeNotes.map((n) => n.id) })}>
              {activeNotes.length} note{activeNotes.length > 1 ? 's' : ''}
            </button>
          )}
          {active.person === library.authorId && <button className="act danger" onClick={deleteMark}>Delete mark</button>}
          <button className="act icon" aria-label="Close" onClick={() => setActive(null)}>✕</button>
        </div>
      )}

      <NotesPanel
        open={!!panel}
        focus={panel}
        library={library}
        entry={entry}
        layers={layers}
        onClose={() => setPanel(null)}
        onFocus={setPanel}
        onGo={goToNote}
        onEdit={(n) => { setPanel(null); setEditor({ kind: 'edit', noteId: n.id, text: n.text, page: n.page, about: myLayer?.annotations.targets.find((t) => n.targetIds.includes(t.id)) }) }}
        onDelete={deleteNote}
        onNewNote={() => { setPanel(null); setEditor({ kind: 'new', page: pageNow, targetIds: [] }) }}
        notify={notify}
      />

      {editor && (
        <NoteEditor
          state={editor}
          onCancel={() => setEditor(null)}
          onSave={async (text) => {
            if (await saveNote(editor, text)) setEditor(null)
          }}
        />
      )}

      <Sheet open={statusOpen} onClose={() => setStatusOpen(false)} title="Reading status">
        <div className="choices">
          {(['reading', 'unread', 'skimmed', 'read'] as ReadStatus[]).map((s) => (
            <button key={s} className={`choice${entry.meta.status === s ? ' on' : ''}`} onClick={() => void setStatus(s)}>{STATUS_LABEL[s]}</button>
          ))}
        </div>
      </Sheet>

      {offerPen && (
        <Confirm text="A pen was used. Write notes with the pen? (Settings or the pen button switch back.)" yes="Pen mode" safe
          onNo={() => setOfferPen(false)} onYes={() => { setOfferPen(false); switchMode('pen') }} />
      )}
      {askDownload && (
        <Confirm text="To read your handwriting, the phone needs Google's handwriting reader for English, about 20 MB, once. Download it now? Until then your writing is kept as ink."
          yes="Download" safe onNo={() => setAskDownload(false)} onYes={async () => {
            setAskDownload(false)
            notify('Downloading the handwriting reader…')
            const ok = await downloadHandwriting()
            notify(ok ? 'Handwriting reader ready.' : 'Could not download the handwriting reader. Your writing is kept, and read once it is there.')
            if (ok) {
              const me = myRef.current
              readNotes((me?.annotations.marginNotes ?? []).filter((n) => !isTyped(n) && !n.engine && n.strokeIds.length).map((n) => n.id))
            }
          }} />
      )}
      {confirm && (
        <Confirm text={confirm.text} yes={confirm.yes} onNo={() => setConfirm(null)} onYes={() => { confirm.run(); setConfirm(null) }} />
      )}
    </div>
  )
}

export type { Rect }
