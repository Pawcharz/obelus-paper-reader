/**
 * Splits a pressure stroke into runs of consecutive segments whose widths round to the same step,
 * so each run can be drawn as one path. Segment i runs from point i-1 to point i and takes its width
 * from point i's pressure, as the per-segment drawing did. STEPS levels of pressure are visually
 * indistinguishable from the continuous width at reading zoom.
 */

export const STEPS = 8

export interface StrokeRun {
  /** Index of the run's first point. */
  from: number
  /** Index of the run's last point (inclusive); always > from. */
  to: number
  width: number
}

export function segmentWidth(base: number, pressure: number | undefined): number {
  const p = pressure || 0.5
  const q = Math.round(Math.min(1, Math.max(0, p)) * STEPS) / STEPS
  return base * (0.65 + 0.7 * q)
}

export function strokeRuns(pts: ReadonlyArray<ReadonlyArray<number>>, base: number): StrokeRun[] {
  const runs: StrokeRun[] = []
  for (let i = 1; i < pts.length; i++) {
    const width = segmentWidth(base, pts[i][2])
    const last = runs[runs.length - 1]
    if (last && last.width === width && last.to === i - 1) last.to = i
    else runs.push({ from: i - 1, to: i, width })
  }
  return runs
}
