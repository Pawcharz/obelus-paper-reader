import { FrameTracker, FrameWork, JankSpan, PAUSE_MS, Section, SUMMARY_EVERY_MS, sectionsIn, workIn } from '../shared/perfStats'

/**
 * The performance log: always on, separate from the usage log, written to <userData>/logs (perf-*.jsonl, beside the usage log).
 *
 * - While the reader is interacting (and 3 s after), every frame is timed. Each minute, frame counts
 *   per activity (pen, scroll, erase, moveInk, ...) are written: fps, dropped frames, p95.
 * - Each stretch of slow frames (a "jank span") is written with what filled it: the app's own named
 *   pieces of work (sections, such as "ink.redraw"), Chromium's account of long frames (scripts,
 *   style and layout, rendering), and the main process adds which model was running.
 * - Long frames while nobody is interacting are written too, as activity "background".
 *
 * scripts/perf-report.mjs turns the files into a report.
 */

const ACTIVE_AFTER_INPUT_MS = 3000
const ACTIVITY_HOLD_MS = 600
const KEEP_SECTIONS_MS = 15_000
const BACKGROUND_LONG_FRAME_MS = 100

type PerfRecord = Record<string, unknown> & { ms: number; type: string }

const tracker = new FrameTracker()
let activity = 'input'
let activityUntil = 0
let activeUntil = 0
let running = false
let sections: Section[] = []
let longFrames: FrameWork[] = []
let queue: PerfRecord[] = []
let flushTimer: ReturnType<typeof setTimeout> | null = null
let lastSummary = 0
let lastFrame: number | null = null
let installed = false

const wall = (t: number) => Math.round(performance.timeOrigin + t)

function push(r: PerfRecord): void {
  queue.push(r)
  if (queue.length >= 50) flushPerf()
  else if (!flushTimer) flushTimer = setTimeout(flushPerf, 5000)
}

export function flushPerf(): void {
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null }
  if (queue.length === 0) return
  const batch = queue
  queue = []
  void window.api?.logPerf?.(batch).catch(() => undefined)
}

function currentActivity(now: number): string {
  return now < activityUntil ? activity : 'input'
}

function spanRecord(s: JankSpan): PerfRecord {
  // Long-frame reports arrive a little after the frame, so the span is matched with some slack.
  return {
    ms: wall(s.start), type: 'jank', activity: s.activity, durMs: Math.round(s.end - s.start),
    frames: s.frames, slow: s.slow, janks: s.janks, worstMs: Math.round(s.worstMs), dropped: s.dropped,
    sections: sectionsIn(sections, s.start, s.end),
    work: workIn(longFrames, s.start - 20, s.end + 20)
  }
}

function emitSpan(s: JankSpan | null): void {
  if (!s) return
  // Wait for the long-frame entries of the span's last frames before attributing.
  setTimeout(() => push(spanRecord(s)), 300)
}

/**
 * A long gap between frames: the tracker leaves it out, as the window may simply not have been drawn
 * (covered, minimised, another window in front). Written as a slow stretch only when Chromium's long
 * frames fill at least half of it, which means the app itself was busy.
 */
function checkGap(start: number, end: number, act: string): void {
  setTimeout(() => {
    const busy = longFrames.filter((w) => w.start < end && w.start + w.duration > start)
      .reduce((a, w) => a + Math.min(end, w.start + w.duration) - Math.max(start, w.start), 0)
    if (busy < (end - start) / 2) return
    push({
      ms: wall(start), type: 'jank', activity: act, durMs: Math.round(end - start), frames: 1, slow: 1, janks: 1,
      worstMs: Math.round(end - start), dropped: 0, sections: sectionsIn(sections, start, end), work: workIn(longFrames, start - 20, end + 20)
    })
  }, 300)
}

function summarize(now: number): void {
  lastSummary = now
  for (const f of tracker.summaries()) push({ ms: wall(now), ...f })
}

function loop(t: number): void {
  if (document.hidden || t > activeUntil) {
    running = false
    tracker.reset()
    lastFrame = null
    emitSpan(tracker.close())
    return
  }
  if (lastFrame !== null && t - lastFrame > PAUSE_MS) checkGap(lastFrame, t, currentActivity(t))
  lastFrame = t
  emitSpan(tracker.frame(t, currentActivity(t)))
  if (t - lastSummary > SUMMARY_EVERY_MS) summarize(t)
  requestAnimationFrame(loop)
}

function wake(): void {
  const now = performance.now()
  activeUntil = now + ACTIVE_AFTER_INPUT_MS
  if (!running && !document.hidden) {
    running = true
    tracker.reset()
    lastFrame = null
    requestAnimationFrame(loop)
  }
}

/** The reader is doing `kind` (pen, scroll, erase, moveInk, ...): frames now count under that name. */
export function perfActivity(kind: string): void {
  activity = kind
  activityUntil = performance.now() + ACTIVITY_HOLD_MS
  wake()
}

/** Records a named piece of work that ran from `start` (performance.now()) until now. */
export function perfSection(name: string, start: number): void {
  const end = performance.now()
  if (end - start < 0.5) return
  sections.push({ name, start, end })
  if (sections.length > 4000 || (sections.length % 200 === 0)) sections = sections.filter((s) => s.end > end - KEEP_SECTIONS_MS)
}

/** Runs fn and records it as a section. */
export function timed<T>(name: string, fn: () => T): T {
  const start = performance.now()
  try {
    return fn()
  } finally {
    perfSection(name, start)
  }
}

interface LoafScript {
  duration: number
  forcedStyleAndLayoutDuration?: number
  invoker?: string
  sourceFunctionName?: string
  sourceURL?: string
}
interface LoafEntry extends PerformanceEntry {
  renderStart: number
  styleAndLayoutStart: number
  blockingDuration?: number
  scripts?: LoafScript[]
}

function frameWork(e: LoafEntry): FrameWork {
  const end = e.startTime + e.duration
  const scripts = (e.scripts ?? []).map((s) => ({
    what: [s.invoker, s.sourceFunctionName, s.sourceURL?.split(/[\\/]/).pop()?.split('?')[0]].filter(Boolean).join(' · ') || 'script',
    ms: s.duration
  }))
  return {
    start: e.startTime, duration: e.duration,
    scriptMs: (e.scripts ?? []).reduce((a, s) => a + s.duration, 0),
    forcedLayoutMs: (e.scripts ?? []).reduce((a, s) => a + (s.forcedStyleAndLayoutDuration ?? 0), 0),
    styleLayoutMs: e.styleAndLayoutStart > 0 ? end - e.styleAndLayoutStart : 0,
    renderMs: e.renderStart > 0 && e.styleAndLayoutStart > 0 ? e.styleAndLayoutStart - e.renderStart : 0,
    scripts
  }
}

export function installPerfMonitor(): void {
  if (installed) return
  installed = true
  const opts = { capture: true, passive: true }
  window.addEventListener('pointerdown', wake, opts)
  window.addEventListener('pointermove', (e) => { if (e.buttons !== 0 || e.pointerType === 'touch') wake() }, opts)
  window.addEventListener('wheel', wake, opts)
  window.addEventListener('keydown', wake, opts)
  document.addEventListener('scroll', wake, opts)
  // The window can stop being drawn without being hidden; frames after it start a fresh count.
  window.addEventListener('blur', () => { tracker.reset(); lastFrame = null })
  window.addEventListener('focus', () => { tracker.reset(); lastFrame = null })
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { summarize(performance.now()); flushPerf() }
  })
  window.addEventListener('beforeunload', () => { summarize(performance.now()); flushPerf() })
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as LoafEntry[]) {
        const w = frameWork(entry)
        longFrames.push(w)
        if (longFrames.length > 300) longFrames = longFrames.slice(-200)
        // Nobody interacting: no frames are sampled, so a long frame is written on its own.
        if (!running && entry.duration >= BACKGROUND_LONG_FRAME_MS) {
          push({
            ms: wall(entry.startTime), type: 'jank', activity: 'background', durMs: Math.round(entry.duration),
            frames: 1, slow: 1, janks: 1, worstMs: Math.round(entry.duration), dropped: 0,
            sections: sectionsIn(sections, entry.startTime, entry.startTime + entry.duration),
            work: workIn([w], entry.startTime, entry.startTime + entry.duration)
          })
        }
      }
    }).observe({ type: 'long-animation-frame', buffered: false })
  } catch {
    /* not supported: frames are still timed, without the breakdown */
  }
}
