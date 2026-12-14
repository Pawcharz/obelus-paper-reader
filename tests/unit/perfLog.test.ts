import { describe, expect, it } from 'vitest'
import { FrameTracker, JANK_MS, sectionsIn, workIn } from '../../src/shared/perfStats'
// @ts-expect-error a plain .mjs script, without types
import { culprits, findIssues, frameTable, janksWithModels, report } from '../../scripts/perf-report.mjs'

/** Feeds frames at the given intervals, starting at t0; returns the spans that closed. */
function run(tr: FrameTracker, intervals: number[], activity = 'pen', t0 = 1000) {
  let t = t0
  const spans = []
  tr.frame(t, activity)
  for (const dt of intervals) {
    t += dt
    const s = tr.frame(t, activity)
    if (s) spans.push(s)
  }
  return { spans, t }
}

describe('frame tracker', () => {
  it('learns the refresh rate and counts dropped frames', () => {
    const tr = new FrameTracker()
    run(tr, [...Array(60).fill(16.7), 50, ...Array(60).fill(16.7)])
    expect(tr.refreshMs()).toBeCloseTo(16.7, 0)
    const [s] = tr.summaries()
    expect(s.activity).toBe('pen')
    expect(s.frames).toBe(121)
    expect(s.dropped).toBe(2)
    expect(s.fps).toBeGreaterThan(55)
    expect(tr.summaries()).toEqual([])
  })

  it('keeps 120 Hz screens apart from dropped frames', () => {
    const tr = new FrameTracker()
    run(tr, Array(100).fill(8.3))
    expect(tr.summaries()[0].dropped).toBe(0)
  })

  it('groups slow frames into one span that ends after a quiet gap', () => {
    const tr = new FrameTracker()
    const { spans } = run(tr, [...Array(40).fill(16.7), 120, 16.7, 80, ...Array(40).fill(16.7)], 'erase')
    expect(spans).toHaveLength(1)
    expect(spans[0].janks).toBe(2)
    expect(spans[0].worstMs).toBe(120)
    expect(spans[0].activity).toBe('erase')
    expect(spans[0].end - spans[0].start).toBeCloseTo(120 + 16.7 + 80, 0)
  })

  it('does not count the pause before sampling starts again', () => {
    const tr = new FrameTracker()
    run(tr, Array(40).fill(16.7))
    tr.reset()
    const { spans } = run(tr, Array(40).fill(16.7), 'pen', 99_000)
    expect(spans).toEqual([])
    expect(tr.close()).toBeNull()
    expect(tr.summaries()[0].max).toBeLessThan(JANK_MS)
  })

  it('names a span after the activity that took most of its time', () => {
    const tr = new FrameTracker()
    tr.frame(0, 'scroll')
    tr.frame(60, 'scroll')
    tr.frame(260, 'erase')
    expect(tr.close()?.activity).toBe('erase')
  })
})

describe('attribution', () => {
  it('sums only the part of each section inside the span', () => {
    const s = [{ name: 'ink.redraw', start: 0, end: 40 }, { name: 'ink.redraw', start: 90, end: 130 }, { name: 'layer.save', start: 100, end: 110 }]
    expect(sectionsIn(s, 20, 120)).toEqual({ 'ink.redraw': 50, 'layer.save': 10 })
  })

  it('adds up long frames that touch the span', () => {
    const f = [
      { start: 0, duration: 80, scriptMs: 60, forcedLayoutMs: 5, styleLayoutMs: 10, renderMs: 5, scripts: [{ what: 'a', ms: 60 }] },
      { start: 500, duration: 80, scriptMs: 70, forcedLayoutMs: 0, styleLayoutMs: 0, renderMs: 0, scripts: [{ what: 'b', ms: 70 }] }
    ]
    const w = workIn(f, 50, 100)
    expect(w.longFrames).toBe(1)
    expect(w.scriptMs).toBe(60)
    expect(w.topScripts).toEqual([{ what: 'a', ms: 60 }])
  })
})

describe('perf report', () => {
  const day = (d: number, h: number) => new Date(2026, 11, d, h).getTime()
  const frames = (ms: number, activity: string, frames: number, dropped: number) =>
    ({ ms, type: 'frames', activity, seconds: frames / 60, frames, dropped, fps: 60, p50: 17, p95: 20, max: 40, refreshMs: 16.7 })

  it('flags an activity that drops frames and got worse than before', () => {
    const records = [frames(day(3, 10), 'erase', 1200, 30), frames(day(4, 10), 'erase', 1200, 400), frames(day(4, 10), 'pen', 1200, 5)]
    const { issues, recent } = report(records, day(4, 12))
    expect(recent.find((r: { activity: string }) => r.activity === 'erase').droppedPct).toBeCloseTo(25, 0)
    expect(issues.some((i: string) => i.includes('**erase** drops'))).toBe(true)
    expect(issues.some((i: string) => i.includes('**erase** got worse'))).toBe(true)
    expect(issues.some((i: string) => i.includes('**pen**'))).toBe(false)
  })

  it('ties stalls to the model running and to the dominant section', () => {
    const t = day(4, 10)
    const records = [
      { ms: t, type: 'model', model: 'qwen', waitedMs: 0, durMs: 5000, ok: true },
      { ms: t + 1000, type: 'jank', activity: 'erase', durMs: 400, worstMs: 300, sections: { 'layer.save': 200 }, work: { scriptMs: 300, forcedLayoutMs: 0, styleLayoutMs: 50, renderMs: 10, topScripts: [] } },
      { ms: t + 9000, type: 'jank', activity: 'scroll', durMs: 100, worstMs: 60, sections: {}, work: { scriptMs: 10, forcedLayoutMs: 0, styleLayoutMs: 0, renderMs: 0, topScripts: [] } }
    ]
    const janks = janksWithModels(records)
    expect(janks[0].models).toEqual(['qwen'])
    expect(janks[1].models).toEqual([])
    const c = culprits(janks)
    expect(c.withModel).toBe(400)
    const issues = findIssues(frameTable(records), [], janks, c)
    expect(issues.some((i: string) => i.includes('300 ms stall') && i.includes('qwen'))).toBe(true)
    expect(issues.some((i: string) => i.includes('`layer.save`'))).toBe(true)
    expect(issues.some((i: string) => i.includes('while a model was running'))).toBe(true)
  })
})

describe('pauses in drawing', () => {
  it('leaves out a gap of over a second, which is the window not being drawn', async () => {
    const { FrameTracker } = await import('../../src/shared/perfStats')
    const t = new FrameTracker()
    let now = 0
    for (let i = 0; i < 60; i++) t.frame((now += 16.7), 'scroll')
    t.frame((now += 3000), 'scroll')
    for (let i = 0; i < 60; i++) t.frame((now += 16.7), 'scroll')
    expect(t.close()).toBeNull()
    const s = t.summaries().find((x) => x.activity === 'scroll')!
    expect(s.dropped).toBe(0)
    expect(s.max).toBeLessThan(20)
  })
})
