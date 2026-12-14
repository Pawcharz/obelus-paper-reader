/**
 * Built-ins pdf.js 6 uses that a phone's WebView may not have yet (the emulator's is Chrome 124;
 * Map.getOrInsertComputed came in Chrome 145, Promise.try in 128). Loaded before pdf.js, on the
 * page and in its worker (pdfWorker.ts). Each is added only where it is missing.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

function define(target: any, name: string, value: unknown): void {
  if (target && typeof target[name] !== 'function') {
    Object.defineProperty(target, name, { value, writable: true, configurable: true, enumerable: false })
  }
}

for (const C of [Map, WeakMap] as any[]) {
  define(C.prototype, 'getOrInsert', function (this: any, key: unknown, value: unknown) {
    if (!this.has(key)) this.set(key, value)
    return this.get(key)
  })
  define(C.prototype, 'getOrInsertComputed', function (this: any, key: unknown, fn: (k: unknown) => unknown) {
    if (!this.has(key)) this.set(key, fn(key))
    return this.get(key)
  })
}

define(URL, 'parse', function (url: string | URL, base?: string | URL) {
  try {
    return new URL(url, base)
  } catch {
    return null
  }
})

define(URL, 'canParse', function (url: string | URL, base?: string | URL) {
  try {
    new URL(url, base)
    return true
  } catch {
    return false
  }
})

define(Promise, 'withResolvers', function () {
  let resolve!: (v: unknown) => void
  let reject!: (e: unknown) => void
  const promise = new Promise((a, b) => {
    resolve = a
    reject = b
  })
  return { promise, resolve, reject }
})

define(Promise, 'try', function (fn: (...a: unknown[]) => unknown, ...args: unknown[]) {
  return new Promise((resolve) => resolve(fn(...args)))
})

define(Math, 'sumPrecise', function (items: Iterable<number>) {
  // Neumaier's compensated sum: close enough to exact for pdf.js's sizes and offsets.
  let sum = 0
  let c = 0
  let any = false
  for (const x of items) {
    any = true
    const t = sum + x
    c += Math.abs(sum) >= Math.abs(x) ? sum - t + x : x - t + sum
    sum = t
  }
  return any ? sum + c : -0
})

define(Uint8Array, 'fromBase64', function (s: string) {
  const bin = atob(s.replace(/\s+/g, ''))
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
})

define(Uint8Array.prototype, 'toBase64', function (this: Uint8Array) {
  let s = ''
  for (let i = 0; i < this.length; i += 0x8000) s += String.fromCharCode(...this.subarray(i, i + 0x8000))
  return btoa(s)
})

define(Uint8Array.prototype, 'toHex', function (this: Uint8Array) {
  let s = ''
  for (const b of this) s += b.toString(16).padStart(2, '0')
  return s
})

export {}
