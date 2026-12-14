import './polyfills'
import * as pdfjs from 'pdfjs-dist'

/**
 * pdf.js runs its worker from pdfWorker.ts here, so the polyfills are in the worker too. Set before
 * any document is opened; it takes the place of the worker the desktop's pdf.ts names.
 */
pdfjs.GlobalWorkerOptions.workerPort = new Worker(new URL('./pdfWorker.ts', import.meta.url), { type: 'module' })
