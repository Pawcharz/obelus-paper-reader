import { logEvent } from '../usageLog'

/**
 * Measures how long the screen takes to answer a drag, an eraser or a scroll: from the input event
 * to the next frame. One "lag" line per gesture goes into the usage log (count, median, 95th
 * percentile, worst, in ms), so a slow gesture can be found in the logs instead of being described.
 */

export interface LagSummary {
  kind: string
  n: number
  p50: number
  p95: number
  max: number
}

export function summarize(kind: string, samples: number[]): LagSummary | null {
  if (samples.length === 0) return null
  const s = [...samples].sort((a, b) => a - b)
  const at = (q: number) => Math.round(s[Math.min(s.length - 1, Math.floor(q * s.length))])
  return { kind, n: s.length, p50: at(0.5), p95: at(0.95), max: Math.round(s[s.length - 1]) }
}

export class LatencyMeter {
  private samples: number[] = []
  private pending = false

  constructor(
    readonly kind: string,
    private readonly now: () => number = () => performance.now(),
    private readonly nextFrame: (cb: () => void) => void = (cb) => { requestAnimationFrame(() => cb()) },
    private readonly log: (s: LagSummary) => void = (s) => logEvent('lag', { ...s })
  ) {}

  /** An input event arrived; eventTime is its timeStamp (same clock as performance.now()). */
  input(eventTime: number): void {
    // Moves that arrive before the frame are coalesced: the frame answers the oldest of them.
    if (this.pending) return
    this.pending = true
    this.nextFrame(() => {
      this.pending = false
      this.samples.push(Math.max(0, this.now() - eventTime))
    })
  }

  /** The gesture ended: logs its summary and starts afresh. */
  end(): LagSummary | null {
    const s = summarize(this.kind, this.samples)
    this.samples = []
    if (s) this.log(s)
    return s
  }
}
