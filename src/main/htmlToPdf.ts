import { BrowserWindow, nativeImage, session } from 'electron'
import { promises as fs } from 'fs'
import { pathToFileURL } from 'url'
import { mathjaxSvgUrl, pageSizeInches, titleFromHtml, CONTENT_WIDTH_PX, PAGE_MARGIN_IN } from '../shared/htmlReport'
import { MATHJAX_READY_SCRIPT, MATH_LABEL_SCRIPT, mathReadScript, ReportMathStats } from './reportMathScript'

/**
 * Runs inside the report's page before it is printed. Printing an HTML report as it is loses
 * whatever sits inside a scroll box, a closed <details>, a hidden tab or a collapsed section,
 * so this opens all of them and lets each box grow to its full content. It returns the width
 * the content now needs, so the page can be made that wide.
 */
const EXPAND_SCRIPT = String.raw`(() => {
  const css = document.createElement('style')
  css.textContent = [
    'html, body { height: auto !important; max-height: none !important; overflow: visible !important; }',
    'img, svg, canvas, figure, pre, tr, .plotly, .js-plotly-plot, .vega-embed, blockquote { break-inside: avoid; }',
    'h1, h2, h3, h4, h5, h6 { break-after: avoid; }',
    // MathJax's SVG output outlines every glyph with a line far thinner than a pixel. On screen it
    // is invisible; in a PDF such a line is drawn a full pixel wide, which makes the maths look bold.
    'mjx-container[jax="SVG"] path[data-c], mjx-container[jax="SVG"] use[data-c] { stroke: none !important; stroke-width: 0 !important; }'
  ].join('\n')
  document.head.appendChild(css)

  for (const d of document.querySelectorAll('details')) d.open = true

  // Tabs: show every panel, one after another, with its tab's name above it.
  for (const p of document.querySelectorAll('[role="tabpanel"], .tab-pane')) {
    const was = p.hidden || getComputedStyle(p).display === 'none'
    p.hidden = false
    p.classList.add('active', 'show')
    p.style.setProperty('display', 'block', 'important')
    const id = p.id
    const tab = id ? document.querySelector('[aria-controls="' + CSS.escape(id) + '"], [href="#' + CSS.escape(id) + '"], [data-bs-target="#' + CSS.escape(id) + '"]') : null
    if (was && tab && tab.textContent.trim()) {
      const h = document.createElement('div')
      h.textContent = tab.textContent.trim()
      h.style.cssText = 'font-weight:600;margin:1em 0 0.4em;border-bottom:1px solid #8884;'
      p.before(h)
    }
  }
  // Collapsed sections (Bootstrap and similar).
  for (const c of document.querySelectorAll('.collapse:not(.show), [aria-expanded="false"] + .collapse')) {
    c.classList.add('show')
    c.style.setProperty('display', 'block', 'important')
  }

  // Elements pinned to the screen would repeat on every printed page or cover text.
  for (const el of document.querySelectorAll('body *')) {
    const s = getComputedStyle(el)
    if (s.position === 'fixed') el.style.setProperty('position', 'absolute', 'important')
    else if (s.position === 'sticky') el.style.setProperty('position', 'relative', 'important')
  }

  // Scroll boxes grow to their content. Repeated, since opening an outer box can reveal inner ones.
  for (let pass = 0; pass < 4; pass++) {
    let changed = 0
    for (const el of document.querySelectorAll('body, body *')) {
      const s = getComputedStyle(el)
      const scrollY = /(auto|scroll)/.test(s.overflowY) && el.scrollHeight > el.clientHeight + 1
      const scrollX = /(auto|scroll)/.test(s.overflowX) && el.scrollWidth > el.clientWidth + 1
      if (!scrollY && !scrollX) continue
      el.style.setProperty('overflow', 'visible', 'important')
      if (scrollY) {
        el.style.setProperty('max-height', 'none', 'important')
        el.style.setProperty('height', 'auto', 'important')
      }
      if (scrollX) {
        el.style.setProperty('max-width', 'none', 'important')
        el.style.setProperty('width', 'max-content', 'important')
        el.style.setProperty('min-width', '100%', 'important')
      }
      changed++
    }
    if (!changed) break
  }

  // Let plots that size themselves to their box redraw at the new size.
  window.dispatchEvent(new Event('resize'))
  return Math.ceil(Math.max(document.documentElement.scrollWidth, document.body ? document.body.scrollWidth : 0))
})()`

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** Reads the LaTeX of one equation from its picture (a PNG data: URL); empty when it cannot. */
export type ReadMathPicture = (png: string, display: boolean) => Promise<string>

export interface HtmlToPdfOptions {
  /** For maths with no LaTeX in the page: a local model reads its picture (see reportMathScript.ts). */
  readMaths?: ReadMathPicture
  /** At most this many pictures are read, and for at most this long (ms): a model takes seconds each. */
  maxPictures?: number
  pictureBudgetMs?: number
}

/** Whether a picture has anything drawn in it: one of a single colour (an empty placeholder) is not read. */
function hasInk(png: Buffer): boolean {
  const img = nativeImage.createFromBuffer(png)
  const { width, height } = img.getSize()
  const px = img.toBitmap()
  if (!width || !height || px.length < 4) return false
  let lo = 255, hi = 0
  for (let i = 0; i < px.length; i += 4) {
    const v = (px[i] + px[i + 1] + px[i + 2]) / 3
    if (v < lo) lo = v
    if (v > hi) hi = v
    if (hi - lo > 60) return true
  }
  return false
}

/**
 * Takes the picture of each equation the maths pass could not read and has the model read it; then
 * labels those it read (mathReadScript). Updates `maths` with how many were read.
 */
async function readUnreadMaths(wc: Electron.WebContents, maths: ReportMathStats, o: HtmlToPdfOptions): Promise<void> {
  const readMaths = o.readMaths
  if (!readMaths || !maths.unread?.length) return
  const started = Date.now()
  const read: Record<string, string> = {}
  for (const u of maths.unread.slice(0, o.maxPictures ?? 150)) {
    if (Date.now() - started > (o.pictureBudgetMs ?? 480000)) break
    // A little room round it, and small maths enlarged: the model reads a few dozen pixels' height poorly.
    const pad = 3
    const scale = Math.min(3, Math.max(1, 48 / Math.max(u.height, 1)))
    let shot: { data: string }
    try {
      shot = (await wc.debugger.sendCommand('Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: true,
        clip: { x: Math.max(0, u.x - pad), y: Math.max(0, u.y - pad), width: u.width + 2 * pad, height: u.height + 2 * pad, scale }
      })) as { data: string }
    } catch {
      continue
    }
    if (!shot?.data || !hasInk(Buffer.from(shot.data, 'base64'))) continue
    const tex = await readMaths(`data:image/png;base64,${shot.data}`, u.display).catch(() => '')
    if (tex) read[u.id] = tex
  }
  if (!Object.keys(read).length) return
  const second = (await wc.executeJavaScript(mathReadScript(read)).catch(() => null)) as ReportMathStats | null
  if (!second) return
  maths.read = second.labelled
  maths.labelled += second.labelled
  maths.unresolved = Math.max(0, maths.unresolved - second.labelled)
  maths.pictured += second.pictured
  for (const [k, v] of Object.entries(second.sources)) maths.sources[k] = (maths.sources[k] || 0) + v
}

/**
 * Turns an HTML report into a PDF the reader can annotate. The page is loaded in a hidden,
 * sandboxed window with no access to the app, given time for its scripts to draw charts,
 * expanded (see EXPAND_SCRIPT), its maths given a LaTeX text layer (see reportMathScript.ts) and
 * printed with screen styles, on pages as wide as its content.
 */
export async function htmlToPdf(htmlPath: string, pdfPath: string, opts: HtmlToPdfOptions = {}): Promise<{ title: string; maths: ReportMathStats | null }> {
  const html = await fs.readFile(htmlPath, 'utf8')
  const win = new BrowserWindow({
    show: false,
    width: CONTENT_WIDTH_PX,
    height: 1200,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      // Its own session, so a report never sees the app's cookies or storage.
      session: session.fromPartition(`html-report-${Date.now()}`),
      offscreen: false
    }
  })
  const wc = win.webContents
  wc.setWindowOpenHandler(() => ({ action: 'deny' }))
  wc.on('will-navigate', (e) => e.preventDefault())
  wc.session.setPermissionRequestHandler((_wc, _perm, cb) => cb(false))
  // MathJax drawing maths as HTML text is swapped for the same MathJax drawing SVG (see mathjaxSvgUrl).
  wc.session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (details, cb) => {
    const svg = mathjaxSvgUrl(details.url)
    cb(svg ? { redirectURL: svg } : {})
  })
  try {
    // A report that never finishes loading (a stuck network request) is printed as far as it got.
    await Promise.race([win.loadURL(pathToFileURL(htmlPath).href), wait(20000)])
    await Promise.race([wc.executeJavaScript('document.fonts ? document.fonts.ready.then(() => true) : true'), wait(5000)])
    await wait(1500) // charts drawn by scripts after load
    await wc.executeJavaScript(MATHJAX_READY_SCRIPT).catch(() => undefined)
    // Print with the styles shown on screen: many reports hide parts of themselves in print styles.
    wc.debugger.attach('1.3')
    await wc.debugger.sendCommand('Emulation.setEmulatedMedia', { media: 'screen' })
    const width = Number(await wc.executeJavaScript(EXPAND_SCRIPT)) || CONTENT_WIDTH_PX
    win.setContentSize(Math.max(CONTENT_WIDTH_PX, width), 1200)
    await wait(800) // redraw after the resize
    const finalWidth = Number(await wc.executeJavaScript(
      'Math.ceil(Math.max(document.documentElement.scrollWidth, document.body ? document.body.scrollWidth : 0))'
    )) || width
    // Last, once the layout is final: the text layer is placed over each equation where it is drawn.
    const maths = (await wc.executeJavaScript(MATH_LABEL_SCRIPT).catch(() => null)) as ReportMathStats | null
    if (maths) await readUnreadMaths(wc, maths, opts)
    const size = pageSizeInches(finalWidth)
    const pdf = await wc.printToPDF({
      printBackground: true,
      pageSize: size,
      margins: { top: PAGE_MARGIN_IN, bottom: PAGE_MARGIN_IN, left: PAGE_MARGIN_IN, right: PAGE_MARGIN_IN },
      preferCSSPageSize: false
    })
    await fs.writeFile(pdfPath, pdf)
    return { title: titleFromHtml(html), maths }
  } finally {
    if (wc.debugger.isAttached()) wc.debugger.detach()
    win.destroy()
  }
}
