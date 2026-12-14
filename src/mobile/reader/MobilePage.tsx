import { memo, useEffect, useRef, useState } from 'react'
import type { MarginNote, Rect } from '../../shared/types'
import { isTyped } from '../../shared/types'
import { TYPED_LINE } from '../../shared/typedNotes'
import type { PdfDoc, PageSize } from '../../renderer/reader/pdf'
import { MathText } from '../../renderer/MathText'
import { badgeGroups, markRects, noteSnippet, notesOnPage, ShownLayer } from './marks'

export interface PageSelection {
  rects: Rect[]
  /** Where the two handles sit: the bottom-left of the first word and the bottom-right of the last. */
  start: [number, number]
  end: [number, number]
}

interface Props {
  index: number
  doc: PdfDoc
  size: PageSize
  /** CSS pixels per page unit. */
  scale: number
  /** Writing space drawn on each side, in page units: 0 when the margins are hidden. */
  margin: number
  near: boolean
  layers: ShownLayer[]
  activeMark: string
  flashMark: string
  selection: PageSelection | null
  /** The box being drawn with the box tool, in page units. */
  draftBox?: Rect | null
  /** Notes are drawn in the margins (with `margin` > 0) instead of as markers on the page edge. */
  showMargins: boolean
  /** Ink is drawn: with the margins, and always in pen mode. */
  showInk?: boolean
  onBadge: (noteIds: string[]) => void
  onHandle: (which: 'start' | 'end', e: React.PointerEvent) => void
}

function strokePath(points: [number, number, ...number[]][]): string {
  if (points.length === 0) return ''
  let d = `M${points[0][0].toFixed(1)} ${points[0][1].toFixed(1)}`
  if (points.length === 1) return `${d}l0.1 0`
  for (let i = 1; i < points.length; i++) d += `L${points[i][0].toFixed(1)} ${points[i][1].toFixed(1)}`
  return d
}

/** One page: the PDF drawn on a canvas, with marks, notes and the text selection over it. */
export const MobilePage = memo(function MobilePage(p: Props) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [drawn, setDrawn] = useState(0)
  const { size, scale, margin } = p
  const w = size.width * scale
  const h = size.height * scale
  const outerW = (size.width + 2 * margin) * scale

  // Drawn when near the screen, at the current zoom; let go of when far, so memory stays small.
  useEffect(() => {
    const c = canvas.current
    if (!c) return
    if (!p.near) {
      c.width = 0
      c.height = 0
      setDrawn(0)
      return
    }
    let cancelled = false
    let task: { cancel(): void; promise: Promise<void> } | null = null
    const t = setTimeout(async () => {
      try {
        const page = await p.doc.getPage(p.index + 1)
        if (cancelled) return
        const dpr = Math.min(window.devicePixelRatio || 1, 3)
        // Big pages at high zoom would need huge canvases: kept under about 16 million pixels.
        const k = Math.min(scale * dpr, Math.sqrt(16e6 / (size.width * size.height)))
        const vp = page.getViewport({ scale: k })
        const off = document.createElement('canvas')
        off.width = Math.ceil(vp.width)
        off.height = Math.ceil(vp.height)
        task = page.render({ canvas: off, viewport: vp }) as unknown as { cancel(): void; promise: Promise<void> }
        await task.promise
        if (cancelled) return
        c.width = off.width
        c.height = off.height
        c.getContext('2d')?.drawImage(off, 0, 0)
        setDrawn(k)
      } catch {
        /* cancelled, or a broken page */
      }
    }, drawn ? 120 : 0)
    return () => {
      cancelled = true
      clearTimeout(t)
      task?.cancel()
    }
    // `drawn` only decides the delay; a new zoom or nearness draws again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.near, scale, p.doc, p.index])

  const onPage = notesOnPage(p.layers, p.index)
  const groups = p.showMargins ? [] : badgeGroups(onPage, scale)

  return (
    <div className="page" data-page={p.index} style={{ width: outerW, height: h }}>
      {p.showMargins && <div className="margin-paper" style={{ width: outerW, height: h }} />}
      <div className="page-paper" style={{ left: margin * scale, width: w, height: h }}>
        <canvas ref={canvas} style={{ width: w, height: h }} />
        {!drawn && <div className="page-loading">{p.index + 1}</div>}
      </div>
      <svg className="page-marks" width={outerW} height={h} viewBox={`${-margin} 0 ${size.width + 2 * margin} ${size.height}`}>
        {p.layers.map((l) =>
          l.annotations.targets.filter((t) => t.page === p.index).map((t) => {
            const active = t.id === p.activeMark || t.id === p.flashMark
            const cls = `mark${l.mine ? ' mine' : ' other'}${active ? ' active' : ''} style-${t.style ?? 'selection'}`
            return markRects(t).map((r, i) =>
              t.style === 'underline' ? (
                <g key={`${t.id}-${i}`} className={cls}>
                  {active && <rect x={r[0]} y={r[1]} width={r[2]} height={r[3]} className="fill" />}
                  <line x1={r[0]} x2={r[0] + r[2]} y1={r[1] + r[3] + 0.5} y2={r[1] + r[3] + 0.5} />
                </g>
              ) : (
                <rect key={`${t.id}-${i}`} className={cls} x={r[0] - (t.style === 'circle' ? 2 : 0)} y={r[1] - (t.style === 'circle' ? 1 : 0)}
                  width={r[2] + (t.style === 'circle' ? 4 : 0)} height={r[3] + (t.style === 'circle' ? 2 : 0)} rx={t.style === 'circle' ? 4 : t.style === 'equation' ? 5 : 0} />
              )
            )
          })
        )}
        {(p.showInk ?? p.showMargins) && p.layers.map((l) =>
          l.strokes.filter((s) => s.page === p.index).map((s) => (
            <path key={s.id} d={strokePath(s.points)} className={`ink${l.mine ? '' : ' other'}`} stroke={s.color} strokeWidth={s.width} />
          ))
        )}
        {p.selection?.rects.map((r, i) => <rect key={`sel-${i}`} className="selection" x={r[0]} y={r[1]} width={r[2]} height={r[3]} />)}
        {p.draftBox && <rect className="draft-box" x={p.draftBox[0]} y={p.draftBox[1]} width={p.draftBox[2]} height={p.draftBox[3]} />}
      </svg>
      {p.showMargins && onPage.filter(({ note }) => isTyped(note)).map(({ note, layer }) => (
        <TypedNote key={`${layer.person}-${note.id}`} note={note} scale={scale} margin={margin} mine={layer.mine}
          onTap={() => p.onBadge([note.id])} />
      ))}
      {p.showMargins && onPage.filter(({ note }) => !isTyped(note)).map(({ note, layer }) => (
        <button key={`hit-${layer.person}-${note.id}`} className="ink-hit" aria-label="Handwritten note"
          style={{ left: (note.box[0] + margin) * scale, top: note.box[1] * scale, width: note.box[2] * scale, height: note.box[3] * scale }}
          onClick={() => p.onBadge([note.id])} />
      ))}
      {groups.map((g, i) => {
        const mine = g.items.some((it) => it.layer.mine)
        const more = g.items.length - 1
        return (
          <button key={i} className={`note-chip ${g.side}${mine ? ' mine' : ''}`}
            style={{ top: Math.max(0, Math.min(h - 26, g.y)), maxWidth: Math.max(90, Math.min(220, w * 0.42)) }}
            aria-label={`${g.items.length} note${g.items.length > 1 ? 's' : ''}`}
            onClick={(e) => { e.stopPropagation(); p.onBadge(g.items.map((it) => it.note.id)) }}>
            <span className="note-chip-text">{noteSnippet(g.items[0].note)}</span>
            {more > 0 && <span className="note-chip-more">+{more}</span>}
          </button>
        )
      })}
      {p.selection && (['start', 'end'] as const).map((which) => {
        const [x, y] = p.selection![which]
        return (
          <div key={which} className={`handle ${which}`} style={{ left: (x + margin) * scale, top: y * scale }}
            onPointerDown={(e) => p.onHandle(which, e)} />
        )
      })}
    </div>
  )
})

function TypedNote({ note, scale, margin, mine, onTap }: { note: MarginNote; scale: number; margin: number; mine: boolean; onTap: () => void }) {
  const fs = (note.fontSize ?? 11) * scale
  return (
    <button className={`typed-note${mine ? ' mine' : ''}`} onClick={onTap}
      style={{ left: (note.box[0] + margin) * scale, top: note.box[1] * scale, width: note.box[2] * scale, fontSize: fs, lineHeight: TYPED_LINE }}>
      <MathText text={note.text} pandoc />
    </button>
  )
}
