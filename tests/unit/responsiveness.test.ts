import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GatedServer, LOW_MEMORY_BYTES, MAX_YIELDS, ModelGate } from '../../src/main/recognition/modelGate'
import { segmentWidth, strokeRuns } from '../../src/shared/strokeRuns'
import { LatencyMeter, summarize } from '../../src/renderer/reader/latency'

vi.mock('../../src/renderer/usageLog', () => ({ logEvent: () => undefined }))

function fakeServer(loaded = true): GatedServer & { stopped: number } {
  const s = { stopped: 0, loaded: () => loaded, inUse: () => false, stop: () => { s.stopped++ } }
  return s
}

describe('model gate', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('runs one request at a time, in order', async () => {
    const gate = new ModelGate(() => Date.now(), () => 8 * 1024 ** 3, 0)
    const order: string[] = []
    let release!: () => void
    const first = gate.run(null, () => new Promise<void>((r) => { order.push('a start'); release = () => { order.push('a end'); r() } }))
    const second = gate.run(null, async () => { order.push('b') })
    await vi.advanceTimersByTimeAsync(10)
    expect(order).toEqual(['a start'])
    release()
    await first
    await second
    expect(order).toEqual(['a start', 'a end', 'b'])
  })

  it('waits until the reader has been still for the quiet time', async () => {
    const gate = new ModelGate(() => Date.now(), () => 8 * 1024 ** 3, 1500)
    gate.interacting()
    let ran = false
    const done = gate.run(null, async () => { ran = true })
    await vi.advanceTimersByTimeAsync(1000)
    gate.interacting()
    await vi.advanceTimersByTimeAsync(1000)
    expect(ran).toBe(false)
    await vi.advanceTimersByTimeAsync(600)
    await done
    expect(ran).toBe(true)
  })

  it('unloads the other idle models only when memory is short', async () => {
    let free = 8 * 1024 ** 3
    const gate = new ModelGate(() => Date.now(), () => free, 0)
    const a = fakeServer()
    const b = fakeServer()
    gate.register(a)
    gate.register(b)
    await gate.run(a, async () => undefined)
    expect(b.stopped).toBe(0)
    free = LOW_MEMORY_BYTES - 1
    await gate.run(a, async () => undefined)
    expect(a.stopped).toBe(0)
    expect(b.stopped).toBe(1)
  })

  it('makes room for a model by stopping the idle ones, never one that is busy', async () => {
    const need = 5 * 1024 ** 3
    let free = need - 1
    const gate = new ModelGate(() => Date.now(), () => free, 0)
    const idle = { ...fakeServer(), stop: () => { idle.stopped++; free += 2 * 1024 ** 3 } }
    const busy = { ...fakeServer(), inUse: () => true }
    const unloaded = fakeServer(false)
    for (const s of [idle, busy, unloaded]) gate.register(s)
    const room = gate.makeRoom(need)
    await vi.advanceTimersByTimeAsync(0)
    expect(await room).toBe(true)
    expect([idle.stopped, busy.stopped, unloaded.stopped]).toEqual([1, 0, 0])
    // Enough free already: nothing is stopped.
    expect(await gate.makeRoom(need)).toBe(true)
    expect(idle.stopped).toBe(1)
  })

  it('gives up making room when nothing idle can be stopped, or the memory does not come back', async () => {
    const need = 5 * 1024 ** 3
    const gate = new ModelGate(() => Date.now(), () => need - 1, 0)
    const busy = { ...fakeServer(), inUse: () => true }
    gate.register(busy)
    expect(await gate.makeRoom(need)).toBe(false)
    expect(busy.stopped).toBe(0)
    const idle = fakeServer()
    gate.register(idle)
    const room = gate.makeRoom(need, { waitMs: 1000 })
    await vi.advanceTimersByTimeAsync(1200)
    expect(await room).toBe(false)
    expect(idle.stopped).toBe(1)
  })

  it('cancels a running request when the reader moves, and runs it again once still', async () => {
    const gate = new ModelGate(() => Date.now(), () => 8 * 1024 ** 3, 1500)
    let calls = 0
    const spans: boolean[] = []
    gate.onSpan = (s) => { spans.push(!!s.yielded) }
    const done = gate.run(null, (signal) => new Promise<string>((resolve, reject) => {
      calls++
      const t = setTimeout(() => resolve('read'), 3000)
      signal.addEventListener('abort', () => { clearTimeout(t); reject(signal.reason) })
    }))
    await vi.advanceTimersByTimeAsync(1000)
    expect(calls).toBe(1)
    gate.interacting()
    await vi.advanceTimersByTimeAsync(1000)
    expect(calls).toBe(1)
    await vi.advanceTimersByTimeAsync(600)
    expect(calls).toBe(2)
    await vi.advanceTimersByTimeAsync(3000)
    await expect(done).resolves.toBe('read')
    expect(spans).toEqual([true, false])
  })

  it('lets a request finish after it has given way MAX_YIELDS times', async () => {
    const gate = new ModelGate(() => Date.now(), () => 8 * 1024 ** 3, 0)
    let calls = 0
    const done = gate.run(null, (signal) => new Promise<number>((resolve, reject) => {
      calls++
      const t = setTimeout(() => resolve(calls), 100)
      signal.addEventListener('abort', () => { clearTimeout(t); reject(signal.reason) })
    }))
    for (let i = 0; i < MAX_YIELDS + 3; i++) {
      await vi.advanceTimersByTimeAsync(10)
      gate.interacting()
    }
    await vi.advanceTimersByTimeAsync(200)
    await expect(done).resolves.toBe(MAX_YIELDS + 1)
  })

  it('passes on a real failure even after giving way', async () => {
    const gate = new ModelGate(() => Date.now(), () => 8 * 1024 ** 3, 0)
    let calls = 0
    const done = gate.run(null, async () => { calls++; throw new Error('boom') })
    await expect(done).rejects.toThrow('boom')
    expect(calls).toBe(1)
  })

  it('keeps going after a request fails', async () => {
    const gate = new ModelGate(() => Date.now(), () => 8 * 1024 ** 3, 0)
    await expect(gate.run(null, async () => { throw new Error('boom') })).rejects.toThrow('boom')
    await expect(gate.run(null, async () => 7)).resolves.toBe(7)
  })
})

describe('stroke runs', () => {
  it('covers every segment once, with the width of its end point', () => {
    const pts = [[0, 0, 0.5], [1, 0, 0.5], [2, 0, 0.5], [3, 0, 0.9], [4, 0, 0.9], [5, 0, 0.5]]
    const runs = strokeRuns(pts, 1)
    expect(runs.map((r) => [r.from, r.to])).toEqual([[0, 2], [2, 4], [4, 5]])
    for (const r of runs) for (let i = r.from + 1; i <= r.to; i++) expect(r.width).toBe(segmentWidth(1, pts[i][2]))
  })

  it('draws a steady-pressure stroke as one path', () => {
    const pts = Array.from({ length: 200 }, (_, i) => [i, Math.sin(i), 0.5 + 0.01 * Math.sin(i)])
    expect(strokeRuns(pts, 1.1)).toHaveLength(1)
  })

  it('stays within a step of the exact width', () => {
    for (const p of [0, 0.13, 0.5, 0.77, 1]) {
      expect(Math.abs(segmentWidth(2, p) - 2 * (0.65 + 0.7 * (p || 0.5)))).toBeLessThanOrEqual(2 * 0.7 / 16 + 1e-9)
    }
  })
})

describe('latency meter', () => {
  it('summarizes a gesture', () => {
    expect(summarize('drag', [])).toBeNull()
    expect(summarize('drag', [10, 20, 30, 40, 1000])).toEqual({ kind: 'drag', n: 5, p50: 30, p95: 1000, max: 1000 })
  })

  it('measures from the input to the next frame, one sample per frame', () => {
    let t = 0
    const frames: (() => void)[] = []
    const logged: unknown[] = []
    const m = new LatencyMeter('erase', () => t, (cb) => { frames.push(cb) }, (s) => logged.push(s))
    m.input(0)
    m.input(5)
    t = 40
    frames.shift()!()
    expect(frames).toHaveLength(0)
    m.input(50)
    t = 66
    frames.shift()!()
    expect(m.end()).toEqual({ kind: 'erase', n: 2, p50: 40, p95: 40, max: 40 })
    expect(logged).toHaveLength(1)
  })
})
