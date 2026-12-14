/**
 * Tells the main process that the reader is writing, erasing, dragging, scrolling or zooming, so the
 * local models wait and a running one gives way (main/recognition/modelGate.ts). Writing counts too
 * since 4 Dec: maths readings started in pauses between words stalled the pen for up to 0.7 s.
 */

const EVERY_MS = 300
let last = 0

export function noteInteraction(now = Date.now()): void {
  if (now - last < EVERY_MS) return
  last = now
  void window.api?.interacting?.().catch(() => undefined)
}
