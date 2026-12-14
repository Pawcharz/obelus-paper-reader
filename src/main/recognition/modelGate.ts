import { freemem } from 'node:os'

/**
 * What the screen needs comes first: the local models (maths, word check) take turns through this
 * gate, one request at a time across all of them, and none starts while the reader is erasing,
 * dragging, scrolling or zooming. On a laptop the models and the screen share the CPU cores and the
 * memory bus, so a model reading in the background made moving ink lag by seconds.
 */

/** How long after the last interaction a model request may start. */
export const QUIET_MS = 1500
/** Below this much free memory, other models are unloaded before one starts. */
export const LOW_MEMORY_BYTES = 3 * 1024 ** 3
/** How many times one request gives way to the reader before it is let finish. */
export const MAX_YIELDS = 6
/** The abort reason when a request gives way to the reader. */
export const YIELD = 'yield to the reader'

/** One model request, for the performance log: how long it waited for its turn and how long it ran. */
export interface ModelSpan {
  model: string
  /** When it started running (ms since 1970). */
  ms: number
  waitedMs: number
  durMs: number
  ok: boolean
  /** It was cancelled because the reader started moving, and runs again later. */
  yielded?: boolean
}

export interface GatedServer {
  /** The model's name, for the performance log. */
  readonly name?: string
  /** Whether its process is running (loaded in memory). */
  loaded(): boolean
  /** Whether a request is running on it. */
  inUse(): boolean
  stop(): void
}

export class ModelGate {
  private lastInteraction = 0
  private queue: (() => void)[] = []
  private running = false
  private readonly servers = new Set<GatedServer>()
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly now: () => number = Date.now,
    private readonly freeMemory: () => number = freemem,
    private readonly quietMs = QUIET_MS
  ) {}

  register(s: GatedServer): void {
    this.servers.add(s)
  }

  /**
   * The reader is doing something that must stay live; model requests wait. A request already
   * running is cancelled and run again once the reader is still (4 Dec log: maths readings of 2-10 s
   * started in a pause between words, and the pen stalled for up to 0.7 s while they ran).
   */
  interacting(): void {
    this.lastInteraction = this.now()
    if (this.current_ && this.current_.yields < MAX_YIELDS) this.current_.controller.abort(YIELD)
  }

  /**
   * Whether `bytes` of memory are free, after stopping the other loaded models that are idle if
   * needed, and waiting up to `waitMs` for their memory to come back. A model running a request is
   * never stopped. The word check uses this: with the maths model loaded, it was skipped for good
   * (8 Dec), though the maths model is cheap to load again when it is next needed.
   */
  async makeRoom(bytes: number, o: { keep?: GatedServer; waitMs?: number; stepMs?: number } = {}): Promise<boolean> {
    if (this.freeMemory() >= bytes) return true
    let stopped = false
    for (const s of this.servers) {
      if (s !== o.keep && s.loaded() && !s.inUse()) { s.stop(); stopped = true }
    }
    if (!stopped) return false
    const until = this.now() + (o.waitMs ?? 3000)
    while (this.freeMemory() < bytes && this.now() < until) {
      await new Promise((r) => setTimeout(r, o.stepMs ?? 200))
    }
    return this.freeMemory() >= bytes
  }

  /** Milliseconds until a request may start (0: now). */
  waitMs(): number {
    return Math.max(0, this.lastInteraction + this.quietMs - this.now())
  }

  /**
   * Runs `fn` when no other model request is running and the reader has been still for a moment.
   * `server` is the one about to be used: when memory is short, the other loaded models are stopped
   * first, so two never sit in memory together. `fn` gets a signal that is aborted when the reader
   * starts moving again; it is then called again later (at most MAX_YIELDS times are given up).
   */
  async run<T>(server: GatedServer | null, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const queued = this.now()
    for (let yields = 0; ; yields++) {
      await new Promise<void>((resolve) => {
        // A request given up for the reader goes first when the reader is still again.
        if (yields > 0) this.queue.unshift(resolve)
        else this.queue.push(resolve)
        this.pump()
      })
      const started = this.now()
      this.runningModel = server?.name ?? 'model'
      const controller = new AbortController()
      this.current_ = { controller, yields }
      let ok = false
      try {
        if (server && this.freeMemory() < LOW_MEMORY_BYTES) {
          for (const s of this.servers) if (s !== server && s.loaded() && !s.inUse()) s.stop()
        }
        const result = await fn(controller.signal)
        ok = true
        return result
      } catch (e) {
        if (controller.signal.reason !== YIELD) throw e
      } finally {
        this.running = false
        this.runningModel = null
        this.current_ = null
        try {
          this.onSpan?.({ model: server?.name ?? 'model', ms: started, waitedMs: started - queued, durMs: this.now() - started, ok, ...(controller.signal.reason === YIELD ? { yielded: true } : {}) })
        } catch {
          /* the log never breaks a request */
        }
        this.pump()
      }
    }
  }

  private current_: { controller: AbortController; yields: number } | null = null

  /** Called after every request, for the performance log. */
  onSpan: ((s: ModelSpan) => void) | null = null
  private runningModel: string | null = null

  /** The model running a request now, or null. */
  current(): string | null {
    return this.runningModel
  }

  private pump(): void {
    if (this.running || this.queue.length === 0 || this.timer) return
    const wait = this.waitMs()
    if (wait > 0) {
      this.timer = setTimeout(() => { this.timer = null; this.pump() }, wait)
      this.timer.unref?.()
      return
    }
    this.running = true
    this.queue.shift()!()
  }
}

/** The app's one gate, shared by every local model. */
export const modelGate = new ModelGate()
