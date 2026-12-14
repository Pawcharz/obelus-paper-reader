import type { EngineInfo, Stroke } from '../../shared/types'
import { Handwriting, isNative } from '../platform/native'
import { readingOf } from './penLogic'

/** Notes are read as English, as on the computer. */
export const HANDWRITING_LANGUAGE = 'en-US'
export const HANDWRITING_ENGINE: EngineInfo = { name: 'ML Kit (phone)', recognizer: HANDWRITING_LANGUAGE }

export type ReaderState = 'ready' | 'missing' | 'downloading' | 'unavailable'

let state: ReaderState | null = null

/** Whether the phone can read handwriting now, or needs its reader downloaded first. */
export async function handwritingState(): Promise<ReaderState> {
  if (state === 'ready' || state === 'downloading') return state
  if (!isNative()) return (state = 'unavailable')
  try {
    const { downloaded } = await Handwriting.status({ language: HANDWRITING_LANGUAGE })
    return (state = downloaded ? 'ready' : 'missing')
  } catch {
    return (state = 'unavailable')
  }
}

/** Downloads the reader (about 20 MB, once). */
export async function downloadHandwriting(): Promise<boolean> {
  state = 'downloading'
  try {
    await Handwriting.download({ language: HANDWRITING_LANGUAGE })
    state = 'ready'
    return true
  } catch {
    state = 'missing'
    return false
  }
}

/** Reads a note's strokes; null when the reader is not there or failed. */
export async function readHandwriting(strokes: Stroke[]): Promise<{ text: string; candidates: string[][] } | null> {
  if ((await handwritingState()) !== 'ready' || strokes.length === 0) return null
  const ordered = [...strokes].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
  let x0 = Infinity, y0 = Infinity
  for (const s of ordered) for (const [x, y] of s.points) {
    x0 = Math.min(x0, x); y0 = Math.min(y0, y)
  }
  // From the note's corner, so the reader sees the writing the same wherever it is on the page.
  const lines = ordered.map((s) => {
    const t0 = Date.parse(s.createdAt) || 0
    return s.points.map(([x, y, , t]) => [x - x0, y - y0, t0 + Math.round(t)])
  })
  try {
    const { candidates } = await Handwriting.recognize({
      language: HANDWRITING_LANGUAGE, strokes: lines
    })
    return readingOf(candidates.map((c) => c.text))
  } catch {
    return null
  }
}
