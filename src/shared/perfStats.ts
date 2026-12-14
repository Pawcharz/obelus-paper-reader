/**
 * Frame statistics for the performance log (renderer/perf.ts). The whole window shares one frame
 * clock: a dragged box cannot run at a lower frame rate than the rest of the app, because every
 * change on screen waits for the same frame. So what is measured is the window's frames, and what is
 * worth knowing is which work filled a slow one. That is attached to each slow stretch ("jank span")
 * by the caller.
 */

/** A frame this long or longer is a visible hitch. */
export const JANK_MS = 50
/** A jank span ends after this long without another slow frame. */
export const SPAN_GAP_MS = 500
/**
 * A gap between frames longer than this is a pause in drawing (the window covered, minimised or
 * left alone), not slowness, unless Chromium reports a long frame filling it: renderer/perf.ts checks.
 */
export const PAUSE_MS = 1000
/** How often per-activity frame counts are written. */
export const SUMMARY_EVERY_MS = 60_000

export interface FrameSummary {
  type: 'frames'
  activity: string
  /** Seconds of sampled frames in this activity. */
  seconds: number
  frames: number
  /** Frames the screen should have shown but did not (an interval of 3 refreshes drops 2). */
  dropped: number
  fps: number
  p50: number
  p95: number
  max: number
  /** The display's refresh interval as measured, in ms. */
  refreshMs: number
}

export interface JankSpan {
  /** performance.now() times of the span's start and end. */
  start: number
  end: number
  frames: number
  /** Slow frames (over 1.5 refreshes) and those of JANK_MS or more. */
  slow: number
  janks: number
  worstMs: number
  dropped: number
  /** What the reader was doing: the activity seen most during the span. */
  activity: string
}

function percentile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]
}

export class FrameTracker {
  private last: number | null = null
  private recent: number[] = []
  private refresh = 1000 / 60
  private buckets = new Map<string, { intervals: number[]; dropped: number }>()
  private span: (JankSpan & { acts: Map<string, number> }) | null = null

  /** Forget the last frame time, after a pause in sampling or while hidden. */
  reset(): void {
    this.last = null
  }

  refreshMs(): number {
    return this.refresh
  }

  /**
   * One animation frame at time t (performance.now()) while the reader was doing `activity`.
   * Returns a jank span when one has just ended.
   */
  frame(t: number, activity: string): JankSpan | null {
    const prev = this.last
    this.last = t
    let closed: JankSpan | null = null
    if (this.span && t - this.span.end > SPAN_GAP_MS) closed = this.close()
    if (prev === null) return closed
    const dt = t - prev
    if (dt <= 0) return closed
    if (dt > PAUSE_MS) return closed
    this.recent.push(dt)
    if (this.recent.length > 120) this.recent.shift()
    if (this.recent.length >= 30) {
      // The refresh interval is what most frames take when nothing is slow: a low percentile.
      const s = [...this.recent].sort((a, b) => a - b)
      this.refresh = Math.min(34, Math.max(4, percentile(s, 0.25)))
    }
    const dropped = Math.max(0, Math.round(dt / this.refresh) - 1)
    const b = this.buckets.get(activity) ?? { intervals: [], dropped: 0 }
    b.intervals.push(dt)
    b.dropped += dropped
    this.buckets.set(activity, b)
    const slow = dt > this.refresh * 1.5
    if (dt >= JANK_MS) {
      if (!this.span) this.span = { start: prev, end: t, frames: 0, slow: 0, janks: 0, worstMs: 0, dropped: 0, activity, acts: new Map() }
    }
    if (this.span) {
      const s = this.span
      s.end = Math.max(s.end, slow ? t : s.end)
      s.frames++
      if (slow) s.slow++
      if (dt >= JANK_MS) { s.janks++; s.end = t }
      s.worstMs = Math.max(s.worstMs, dt)
      s.dropped += dropped
      s.acts.set(activity, (s.acts.get(activity) ?? 0) + dt)
    }
    return closed
  }

  /** Ends the open span, if any (at a flush, or when sampling stops). */
  close(): JankSpan | null {
    const s = this.span
    if (!s) return null
    this.span = null
    let best = s.activity
    let most = -1
    for (const [a, ms] of s.acts) if (ms > most) { most = ms; best = a }
    const { acts: _acts, ...rest } = s
    return { ...rest, activity: best }
  }

  /** Per-activity summaries of the frames since the last call; then starts afresh. */
  summaries(): FrameSummary[] {
    const out: FrameSummary[] = []
    for (const [activity, b] of this.buckets) {
      if (b.intervals.length === 0) continue
      const s = [...b.intervals].sort((x, y) => x - y)
      const ms = s.reduce((x, y) => x + y, 0)
      out.push({
        type: 'frames', activity, seconds: Math.round(ms / 100) / 10, frames: s.length, dropped: b.dropped,
        fps: Math.round((s.length / ms) * 1000 * 10) / 10,
        p50: Math.round(percentile(s, 0.5)), p95: Math.round(percentile(s, 0.95)), max: Math.round(s[s.length - 1]),
        refreshMs: Math.round(this.refresh * 10) / 10
      })
    }
    this.buckets.clear()
    return out
  }
}

/** A named piece of work, timed with performance.now(). */
export interface Section {
  name: string
  start: number
  end: number
}

/** Total ms per section name within [start, end], counting only the overlapping part; largest first. */
export function sectionsIn(sections: readonly Section[], start: number, end: number): Record<string, number> {
  const sums = new Map<string, number>()
  for (const s of sections) {
    const a = Math.max(s.start, start)
    const b = Math.min(s.end, end)
    if (b > a) sums.set(s.name, (sums.get(s.name) ?? 0) + (b - a))
  }
  return Object.fromEntries([...sums].sort((x, y) => y[1] - x[1]).map(([k, v]) => [k, Math.round(v)]))
}

/** What a long animation frame (Chromium's long-animation-frame entry) spent its time on. */
export interface FrameWork {
  start: number
  duration: number
  /** Time running scripts, and of that, layout forced by scripts. */
  scriptMs: number
  forcedLayoutMs: number
  /** Style and layout, then paint preparation, at the frame's end. */
  styleLayoutMs: number
  renderMs: number
  scripts: { what: string; ms: number }[]
}

/** Sums the long frames within [start, end]: where the time went, and the slowest scripts. */
export function workIn(frames: readonly FrameWork[], start: number, end: number) {
  let scriptMs = 0
  let forcedLayoutMs = 0
  let styleLayoutMs = 0
  let renderMs = 0
  let longFrames = 0
  const scripts = new Map<string, number>()
  for (const f of frames) {
    if (f.start + f.duration < start || f.start > end) continue
    longFrames++
    scriptMs += f.scriptMs
    forcedLayoutMs += f.forcedLayoutMs
    styleLayoutMs += f.styleLayoutMs
    renderMs += f.renderMs
    for (const s of f.scripts) scripts.set(s.what, (scripts.get(s.what) ?? 0) + s.ms)
  }
  const top = [...scripts].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([what, ms]) => ({ what, ms: Math.round(ms) }))
  return {
    longFrames, scriptMs: Math.round(scriptMs), forcedLayoutMs: Math.round(forcedLayoutMs),
    styleLayoutMs: Math.round(styleLayoutMs), renderMs: Math.round(renderMs), topScripts: top
  }
}
