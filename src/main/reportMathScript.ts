import { cleanTex, looksLikeTex, mathmlToLatex, mathOverlayText, texPieces } from '../shared/reportMath'

/** What the maths pass found in one report. */
export interface ReportMathStats {
  /** Equations given a LaTeX text layer. */
  labelled: number
  /** Where their LaTeX came from: mathjax, mathjax2, mathjax-saved, katex, mathml, attribute, alt. */
  sources: Record<string, number>
  /** Equations drawn as loose symbols (KaTeX, MathML, MathJax's HTML output), printed as a picture instead. */
  pictured: number
  /** Maths found with no LaTeX to recover: printed as it is, with no text, unless a model reads its picture. */
  unresolved: number
  /** Where each of those is drawn, in page pixels, to take its picture for a model to read (see htmlToPdf). */
  unread: UnreadMath[]
  /** Of those, how many a model read from their picture and got a LaTeX text layer. */
  read?: number
}

/** An equation with no LaTeX in the page, marked `data-obelus-unread="id"` for the second pass. */
export interface UnreadMath {
  id: string
  x: number
  y: number
  width: number
  height: number
  display: boolean
}

interface Helpers {
  mathmlToLatex: typeof mathmlToLatex
  cleanTex: typeof cleanTex
  looksLikeTex: typeof looksLikeTex
  mathOverlayText: typeof mathOverlayText
  texPieces: typeof texPieces
}

/**
 * Runs inside the report's page, after MathJax has finished and the page has been expanded.
 * Finds each equation and the LaTeX it was written in, then lays that LaTeX over the equation as
 * transparent text, sized to the equation's box, so the PDF has the LaTeX where the maths is drawn:
 * selecting or extracting the equation gives its LaTeX. The drawing itself is kept. Where the drawing
 * is made of characters (KaTeX, MathML, MathJax's HTML output) it is printed as a picture, so those
 * loose symbols are not read alongside the LaTeX.
 *
 * Where the equation's top-level parts can be told apart in the drawing (MathJax's SVG and HTML
 * output, KaTeX, MathML; see the cut… functions) and are as many as the parts of the TeX, each part
 * gets its own text over its own drawing, so marking part of an equation gives that part.
 *
 * Sources, best first: MathJax's own list of what it typeset (the TeX it was given), MathJax 2's,
 * MathJax output saved without MathJax (data-latex, or the MathML kept beside it), KaTeX's TeX
 * annotation, MathML (its TeX annotation, else converted), data-latex/data-tex attributes, and
 * images or SVGs whose alt text is TeX.
 *
 * Maths with none of these is marked and listed in `unread`, with where it is drawn. Run again with
 * `read` (the LaTeX a model read from each one's picture, by id), only those are labelled, the same way.
 */
function labelReportMaths(h: Helpers, read?: Record<string, string>): ReportMathStats {
  interface Found { el: Element; tex: string; display: boolean; source: string; glyphs: boolean }
  const w = window as unknown as { MathJax?: any }
  const found: Found[] = []
  const claimed: Element[] = []
  const stats: ReportMathStats = { labelled: 0, sources: {}, pictured: 0, unresolved: 0, unread: [] }
  const taken = (el: Element): boolean => claimed.some((c) => c === el || c.contains(el) || el.contains(c))
  /** Maths with no LaTeX: counted, and marked for a model to read its picture. */
  const unread = (el: Element, display: boolean, glyphs: boolean): void => {
    if (!el.isConnected || el.closest('[data-obelus-unread]') || el.querySelector('[data-obelus-unread]')) return
    stats.unresolved++
    const r = el.getBoundingClientRect()
    if (r.width < 2 || r.height < 2) return
    const id = String(stats.unread.length)
    el.setAttribute('data-obelus-unread', id)
    el.setAttribute('data-obelus-display', display ? '1' : '0')
    el.setAttribute('data-obelus-glyphs', glyphs ? '1' : '0')
    stats.unread.push({ id, x: r.left + window.scrollX, y: r.top + window.scrollY, width: r.width, height: r.height, display })
  }
  const add = (el: Element | null, tex: string | null | undefined, display: boolean, source: string, glyphs: boolean): boolean => {
    if (!el || !el.isConnected || taken(el)) return false
    const t = h.cleanTex(tex || '')
    if (!t) return false
    claimed.push(el)
    found.push({ el, tex: t, display, source, glyphs })
    return true
  }
  const fromMathml = (el: Element | null): string => (el ? h.mathmlToLatex(el) : '')
  const parseMathml = (s: string): Element | null => {
    try {
      return new DOMParser().parseFromString(s, 'text/html').querySelector('math')
    } catch {
      return null
    }
  }
  const drawnAsPaths = (el: Element): boolean =>
    el.getAttribute('jax') === 'SVG' || !!el.querySelector(':scope > svg, .MathJax_SVG svg') || el.localName === 'svg'

  const mj = w.MathJax
  if (read) {
    // The second pass: only what the first could not read, with the LaTeX a model read from its picture.
    for (const el of Array.from(document.querySelectorAll('[data-obelus-unread]'))) {
      const tex = read[el.getAttribute('data-obelus-unread') || '']
      if (tex) add(el, tex, el.getAttribute('data-obelus-display') === '1', 'picture', el.getAttribute('data-obelus-glyphs') === '1')
    }
  } else {
  // MathJax 3 and 4: everything it typeset, with the source it was given.
  const items = mj && mj.startup && mj.startup.document && mj.startup.document.math
  if (items && typeof items[Symbol.iterator] === 'function') {
    for (const item of items) {
      const root = item.typesetRoot as Element | null
      if (!root) continue
      let tex = ''
      if (item.inputJax && item.inputJax.name === 'TeX') tex = String(item.math)
      else {
        tex = fromMathml(root.querySelector('math'))
        if (!tex && typeof mj.startup.toMML === 'function') {
          try {
            tex = fromMathml(parseMathml(mj.startup.toMML(item.root)))
          } catch {
            /* no MathML for this one */
          }
        }
      }
      if (!add(root, tex, !!item.display, 'mathjax', !drawnAsPaths(root)) && !tex) unread(root, !!item.display, !drawnAsPaths(root))
    }
  }
  // MathJax 2.
  if (mj && mj.Hub && typeof mj.Hub.getAllJax === 'function') {
    for (const jax of mj.Hub.getAllJax()) {
      const frame = document.getElementById(jax.inputID + '-Frame')
      const script = document.getElementById(jax.inputID)
      const type = (script && script.getAttribute('type')) || ''
      const display = /mode\s*=\s*display/.test(type) || !!(frame && frame.closest('.MathJax_Display, .MathJax_SVG_Display'))
      const tex = /tex/i.test(type) ? jax.originalText : fromMathml(parseMathml(jax.originalText || ''))
      if (frame) add(frame, tex, display, 'mathjax2', !frame.querySelector('svg'))
    }
  }
  // MathJax 3 output saved into the file, with MathJax no longer running.
  for (const c of Array.from(document.querySelectorAll('mjx-container'))) {
    if (taken(c)) continue
    const label = c.getAttribute('aria-label') || ''
    const tex = c.getAttribute('data-latex') || fromMathml(c.querySelector('math')) || (h.looksLikeTex(label) ? label : '')
    const display = c.getAttribute('display') === 'true' || c.getAttribute('display') === 'block'
    if (!add(c, tex, display, 'mathjax-saved', !drawnAsPaths(c))) unread(c, display, !drawnAsPaths(c))
  }
  // MathJax 2 output saved into the file: the drawing sits just before its <script type="math/tex">.
  for (const s of Array.from(document.querySelectorAll('script[type^="math/tex"]'))) {
    let prev = s.previousElementSibling
    while (prev && /MathJax_Preview/.test(prev.className)) prev = prev.previousElementSibling
    if (!prev || !/MathJax/.test(String(prev.className)) || taken(prev)) continue
    add(prev, s.textContent, /display/.test(s.getAttribute('type') || ''), 'mathjax2-saved', !prev.querySelector('svg'))
  }
  // KaTeX keeps the TeX it was given in an annotation.
  for (const k of Array.from(document.querySelectorAll('.katex'))) {
    if (taken(k)) continue
    const ann = k.querySelector('annotation[encoding="application/x-tex"]')
    const tex = ann ? ann.textContent : fromMathml(k.querySelector('math'))
    if (!add(k, tex, !!k.closest('.katex-display'), 'katex', true)) unread(k, !!k.closest('.katex-display'), true)
  }
  // MathML drawn by the browser.
  for (const m of Array.from(document.querySelectorAll('math'))) {
    if (taken(m)) continue
    if (!add(m, fromMathml(m), m.getAttribute('display') === 'block', 'mathml', true)) unread(m, m.getAttribute('display') === 'block', true)
  }
  // Elements that say what TeX they show.
  for (const el of Array.from(document.querySelectorAll('[data-latex], [data-tex]'))) {
    if (taken(el)) continue
    const tex = el.getAttribute('data-latex') || el.getAttribute('data-tex') || ''
    const hasText = !!(el.textContent || '').trim() && !el.querySelector('svg, img, canvas')
    const block = getComputedStyle(el).display === 'block'
    add(el, tex, block || el.classList.contains('display'), 'attribute', hasText && el.localName !== 'svg' && el.localName !== 'img')
  }
  // Pictures of equations whose alt text is their TeX (Wikipedia, CodeCogs, many generators). Pictures
  // that say they are maths (by their class or address) but not which: marked for a model to read.
  for (const el of Array.from(document.querySelectorAll('img, svg'))) {
    if (taken(el) || (el.localName === 'svg' && el.parentElement && el.parentElement.closest('svg'))) continue
    const label = el.getAttribute('alt') || el.getAttribute('aria-label') || el.getAttribute('title') || ''
    const hint = /math|latex|equation|formula|codecogs|(^|[^a-z])tex([^a-z]|$)/i.test(String(el.getAttribute('class') || '') + ' ' + (el.getAttribute('src') || ''))
    const parent = el.parentElement
    const alone = !!parent && parent.children.length === 1 && !(parent.textContent || '').trim()
    const display = getComputedStyle(el).display === 'block' ||
      (alone && !!parent && getComputedStyle(parent).display === 'block')
    if (!h.looksLikeTex(label) && !(hint && /[_^=+]/.test(label))) {
      // A picture drawn with characters (an SVG, inline or as an image) would be read alongside the
      // LaTeX: it is printed as a picture. A raster image prints the same either way.
      if (hint) unread(el, display, el.localName === 'img' || !!el.querySelector('text'))
      continue
    }
    add(el, label, display, 'alt', false)
  }
  }

  if (!found.length) return stats

  // Copies of the maths kept for screen readers are hidden from sight already; make sure they print nothing.
  const HIDDEN = 'mjx-assistive-mml, .katex-mathml, .MJX_Assistive_MathML, .MathJax_Preview, script[type^="math/"]'
  for (const f of found) {
    for (const e of Array.from(f.el.querySelectorAll(HIDDEN))) (e as HTMLElement).style.setProperty('display', 'none', 'important')
  }

  const blockLevel = (el: Element): boolean => !/^(inline|contents|none|math$)/.test(getComputedStyle(el).display)
  /** The elements MathJax drew for the parts of a node, looking through plain grouping elements. */
  const nodeKids = (el: Element): Element[] => {
    const out: Element[] = []
    for (const c of Array.from(el.children)) {
      if (c.getAttribute('data-labels')) continue
      if (c.getAttribute('data-mml-node')) out.push(c)
      else if (c.localName === 'g' || c.localName === 'svg') out.push(...nodeKids(c))
    }
    return out
  }
  /** The element holding the equation's top-level parts: inside its row, and its table cell when it is numbered. */
  const mathBody = (svg: Element): Element | null => {
    let cur = svg.querySelector('g[data-mml-node="math"]')
    while (cur) {
      const kids: Element[] = nodeKids(cur)
      if (kids.length !== 1 || !/^(mrow|inferredMrow|mstyle|mpadded|mtable|mlabeledtr|mtr|mtd)$/.test(kids[0].getAttribute('data-mml-node') || '')) break
      cur = kids[0]
    }
    return cur
  }
  /** Something with a place on the page: an element, or a stretch of text inside one. */
  interface Drawn { getBoundingClientRect(): DOMRect }
  /** One equation cut into parts: the LaTeX of each, where each is drawn, and the line each stands on. */
  interface Cut { texts: string[]; drawn: Drawn[]; rows: Drawn[] }
  const wide = (d: Drawn): boolean => d.getBoundingClientRect().width > 0.5
  /** The cut, when the TeX has as many parts as were drawn; null otherwise, and the equation is kept whole. */
  const cutByTex = (tex: string, drawn: Drawn[], rows: Drawn[]): Cut | null => {
    if (drawn.length < 2) return null
    const texts = h.texPieces(tex)
    return texts && texts.length === drawn.length ? { texts, drawn, rows } : null
  }

  /**
   * MathJax SVG: the parts are the groups MathJax drew for the equation's top-level nodes. Only for
   * maths MathJax typeset in this page, where the TeX is what the drawing was made from.
   */
  const cutSvg = (f: Found, body: Element | null): Cut | null => {
    if (!body || f.source !== 'mathjax') return null
    const drawn = nodeKids(body).filter(wide)
    return cutByTex(f.tex, drawn, drawn.map(() => body))
  }

  /** MathJax's HTML output: custom elements that mirror the MathML, mjx-math holding the top-level ones. */
  const chtmlKids = (el: Element): Element[] =>
    Array.from(el.children).filter((c) => /^mjx-/.test(c.localName) && !/^mjx-(labels|tstrut|strut|spacer|assistive-mml)$/.test(c.localName))
  const cutChtml = (f: Found): Cut | null => {
    if (f.source !== 'mathjax') return null
    let cur = f.el.querySelector(':scope > mjx-math')
    if (!cur) return null
    // Into its row, and its table cell when it is numbered (the number is kept apart, in mjx-labels).
    for (;;) {
      const kids = chtmlKids(cur)
      if (kids.length !== 1 || !/^mjx-(mrow|mstyle|mpadded|mtable|table|itable|mlabeledtr|mtr|mtd)$/.test(kids[0].localName)) break
      cur = kids[0]
    }
    const body = cur
    // A space has a width here, though nothing is drawn in it.
    const drawn = chtmlKids(body).filter((c) => !/^mjx-(mspace|mphantom)$/.test(c.localName) && wide(c))
    return cutByTex(f.tex, drawn, drawn.map(() => body))
  }

  /**
   * KaTeX: the drawing is a run of "base" boxes (it starts a new one after each sign where a line may
   * break), each holding its parts side by side, with struts and spaces between that draw nothing.
   * Plain characters next to each other share one element ("1/" in 1/8, the digits of 1000), and are
   * told apart here the way texPieces does: a number is one part, any other character one each.
   */
  const cutKatex = (f: Found): Cut | null => {
    if (!f.el.querySelector('annotation[encoding="application/x-tex"]')) return null
    const html = f.el.querySelector('.katex-html')
    if (!html) return null
    const bases = Array.from(html.children).filter((c) => c.classList.contains('base') || c.classList.contains('katex-base'))
    // An equation inside a sentence may run on to the next line: each part is as tall as its own line.
    const lines: { top: number; bottom: number }[] = []
    const lineOf = new Map<Element, { top: number; bottom: number }>()
    for (const b of bases) {
      const r = b.getBoundingClientRect()
      let line = lines[lines.length - 1]
      if (!line || r.top >= line.bottom - 1) lines.push((line = { top: r.top, bottom: r.bottom }))
      line.top = Math.min(line.top, r.top)
      line.bottom = Math.max(line.bottom, r.bottom)
      lineOf.set(b, line)
    }
    const drawn: Drawn[] = []
    const rows: Drawn[] = []
    for (const b of bases) {
      const line = lineOf.get(b)!
      const row: Drawn = { getBoundingClientRect: () => new DOMRect(0, line.top, 0, line.bottom - line.top) }
      for (const c of Array.from(b.children)) {
        if (/(^|\s)(katex-)?(strut|mspace)(\s|$)/.test(c.getAttribute('class') || '')) continue
        const node = c.firstChild
        const str = c.children.length === 0 && c.childNodes.length === 1 && node && node.nodeType === 3 ? node.textContent || '' : ''
        const tokens = c.classList.contains('mord') && str ? str.match(/[0-9]+(\.[0-9]+)?|[\s\S]/gu) || [] : []
        if (tokens.length < 2) {
          if (wide(c)) { drawn.push(c); rows.push(row) }
          continue
        }
        let at = 0
        for (const t of tokens) {
          const range = document.createRange()
          range.setStart(node!, at)
          range.setEnd(node!, at + t.length)
          at += t.length
          if (wide(range)) { drawn.push(range); rows.push(row) }
        }
      }
    }
    return cutByTex(f.tex, drawn, rows)
  }

  /**
   * MathML drawn by the browser: the parts are the <math> element's own children. Where the LaTeX
   * was converted from this MathML, each child is converted by itself, so each part has exactly
   * its own LaTeX; where the page gave the TeX (an annotation), the TeX is cut and must match in number.
   */
  const cutMathml = (f: Found): Cut | null => {
    const mmlKids = (el: Element): Element[] =>
      (el.localName === 'semantics' ? Array.from(el.children).slice(0, 1) : Array.from(el.children))
        .filter((c) => !/^annotation/.test(c.localName))
    let body = f.el
    for (;;) {
      const kids = mmlKids(body)
      if (kids.length !== 1 || !/^(mrow|mstyle|semantics)$/.test(kids[0].localName)) break
      body = kids[0]
    }
    const row = f.el
    const kids = mmlKids(body)
    const blank = (c: Element): boolean => /^(mspace|mphantom)$/.test(c.localName) || !wide(c)
    // Converted child by child. What draws nothing (a space) stays with the part before it.
    const texts: string[] = []
    const drawn: Drawn[] = []
    let joined = ''
    let lead = ''
    for (const c of kids) {
      const tex = h.mathmlToLatex(c)
      if (!tex) continue
      // mathmlToLatex puts a space only where a command would run into a letter; elsewhere the parts touch.
      const spaced = /\\[A-Za-z]+$/.test(joined) && /^[A-Za-z0-9]/.test(tex)
      const glue = joined && !spaced ? '¦' : ''
      joined += (spaced ? ' ' : '') + tex
      if (blank(c)) {
        if (texts.length) texts[texts.length - 1] += (spaced ? ' ' : '') + tex
        else lead += (spaced ? ' ' : '') + tex
        continue
      }
      texts.push(texts.length ? glue + tex : lead + (spaced ? ' ' : '') + tex)
      drawn.push(c)
    }
    if (drawn.length > 1 && h.cleanTex(joined) === f.tex) return { texts, drawn, rows: drawn.map(() => row) }
    const shown = kids.filter((c) => !blank(c))
    return cutByTex(f.tex, shown, shown.map(() => row))
  }

  const placed: { f: Found; anchor: HTMLElement; target: Drawn; row?: Drawn; text: string; first: boolean }[] = []
  for (const f of found) {
    // Always wrapped, and the text put before the maths inside the wrapper: the maths may be
    // positioned (MathJax makes its containers so), and anything inside it would then be read last.
    const blockEl = blockLevel(f.el)
    const host = document.createElement(blockEl ? 'div' : 'span')
    host.className = 'obelus-math'
    if (blockEl) {
      // The equation's own top and bottom space moves to the wrapper, so it still merges with the
      // space round the paragraphs next to it and the page keeps its spacing.
      const cs = getComputedStyle(f.el)
      host.style.marginTop = cs.marginTop
      host.style.marginBottom = cs.marginBottom
      ;(f.el as HTMLElement).style.setProperty('margin-top', '0', 'important')
      ;(f.el as HTMLElement).style.setProperty('margin-bottom', '0', 'important')
    }
    f.el.before(host)
    host.appendChild(f.el)
    if (f.glyphs) {
      // A filter makes Chromium print the element as a picture, so its symbols are not text.
      ;(f.el as HTMLElement).style.setProperty('filter', 'opacity(1)', 'important')
      stats.pictured++
    }
    // The text goes in the normal flow, not positioned or transformed: Chromium paints positioned
    // and transformed boxes after everything else, which would put the LaTeX at the end of the page's
    // text instead of where it is read. A box of no size holds it, so the layout is unchanged, and it
    // moves with the equation when the page is split.
    const block = blockLevel(host)
    const holder = (): HTMLElement => {
      const anchor = document.createElement(block ? 'div' : 'span')
      anchor.setAttribute('aria-hidden', 'true')
      anchor.className = 'obelus-math-anchor'
      anchor.style.cssText = (block ? 'display:flow-root;' : 'display:inline-block;vertical-align:top;') +
        'width:0;height:0;margin:0;padding:0;border:0;overflow:visible;line-height:0;font-size:0;float:none;position:static;'
      host.insertBefore(anchor, f.el)
      return anchor
    }
    // Where the equation is drawn. MathJax's SVG for a numbered equation is as wide as the page,
    // with the equation in the middle and its number at the edge; the text belongs over the equation.
    const svg = f.el.localName === 'mjx-container' ? f.el.querySelector(':scope > svg') : null
    const body = svg ? mathBody(svg) : null
    const whole = h.mathOverlayText(f.tex, f.display)
    const open = f.display ? '$$' : '$'
    // Each part of the equation gets its own LaTeX over the place it is drawn, when the TeX cuts
    // into as many parts as were drawn. Marking part of the equation then gives that part.
    let cut: Cut | null = null
    try {
      if (svg) cut = cutSvg(f, body)
      else if (f.el.localName === 'mjx-container') cut = cutChtml(f)
      else if (f.source === 'katex') cut = cutKatex(f)
      else if (f.source === 'mathml' && f.el.localName === 'math') cut = cutMathml(f)
    } catch {
      cut = null // a drawing not built as expected: the equation is kept whole
    }
    if (cut) {
      const { texts, drawn, rows } = cut
      texts.forEach((part, i) => {
        const text = (i === 0 ? open : '') + part + (i === texts.length - 1 ? open : '')
        placed.push({ f, anchor: holder(), target: drawn[i], row: rows[i], text, first: i === 0 })
      })
    } else {
      placed.push({ f, anchor: holder(), target: body || svg || f.el, text: whole, first: true })
    }
  }

  const SVG = 'http://www.w3.org/2000/svg'
  const boxes = placed.map((p) => {
    // A part is as wide as it is drawn, and as tall as the whole equation: the parts then share one line, so
    // one mark runs under "x =" and under a fraction alike, and a thin sign like "=" or "-" is not missed.
    const a = p.anchor.getBoundingClientRect()
    const own = p.target.getBoundingClientRect()
    const row = p.row ? p.row.getBoundingClientRect() : null
    return { a, t: { left: own.left, width: own.width, top: row ? row.top : own.top, height: row ? row.height : own.height } }
  })
  placed.forEach((p, i) => {
    const { a, t } = boxes[i]
    if (t.width < 0.3 || t.height < 1) {
      if (p.first) stats.unresolved++
      return
    }
    // SVG text, because it can be as tall as the drawing and squeezed to its width at once: the
    // reader takes the text's height and width for the place the maths occupies, so an underline
    // just below a fraction, or a loop round one symbol, finds the right LaTeX. (Ordinary text can
    // only be made narrower by making it smaller.) The picture is one pixel in a holder of no size.
    // Every other piece is a touch smaller: a PDF reader joins neighbouring text of one size into one
    // run and then only guesses where each word of it lies, which would undo placing the parts.
    const size = Math.max(4, Math.min(t.height, 60)) * (i % 2 ? 0.94 : 1)
    const pic = document.createElementNS(SVG, 'svg')
    pic.setAttribute('width', '1')
    pic.setAttribute('height', '1')
    pic.setAttribute('class', 'obelus-math-text')
    pic.style.cssText = 'display:block;overflow:visible;position:static;margin:0;padding:0;border:0;float:none;' +
      'opacity:1;filter:none;transform:none;background:none;pointer-events:none;user-select:none'
    const text = document.createElementNS(SVG, 'text')
    text.textContent = p.text
    text.setAttribute('x', String(t.left - a.left))
    text.setAttribute('y', String(t.top - a.top + (t.height - size) / 2 + size * 0.8))
    text.setAttribute('textLength', String(t.width))
    text.setAttribute('lengthAdjust', 'spacingAndGlyphs')
    text.style.cssText = `font:normal normal 400 ${size}px Arial, Helvetica, sans-serif;white-space:pre;fill:transparent;` +
      'stroke:none;letter-spacing:0;word-spacing:0;text-anchor:start'
    pic.appendChild(text)
    p.anchor.appendChild(pic)
    if (p.first) {
      stats.labelled++
      stats.sources[p.f.source] = (stats.sources[p.f.source] || 0) + 1
    }
  })
  return stats
}

/**
 * Waits for MathJax to finish typesetting, if the report uses it (up to 15 s), so the maths is
 * drawn and MathJax's list of it is complete before the page is expanded and labelled.
 */
export const MATHJAX_READY_SCRIPT = String.raw`(async () => {
  const mj = window.MathJax
  const cap = (p) => Promise.race([p, new Promise((r) => setTimeout(r, 15000))])
  try {
    if (mj && mj.startup && mj.startup.promise) { await cap(mj.startup.promise); return 'mathjax' }
    if (mj && mj.Hub && typeof mj.Hub.Queue === 'function') { await cap(new Promise((r) => mj.Hub.Queue([r]))); return 'mathjax2' }
  } catch (e) { return 'error' }
  return 'none'
})()`

const HELPERS = `{
  mathmlToLatex: ${mathmlToLatex.toString()},
  cleanTex: ${cleanTex.toString()},
  looksLikeTex: ${looksLikeTex.toString()},
  mathOverlayText: ${mathOverlayText.toString()},
  texPieces: ${texPieces.toString()}
}`

/** The maths pass, as a script for webContents.executeJavaScript; it returns ReportMathStats. */
export const MATH_LABEL_SCRIPT = `(${labelReportMaths.toString()})(${HELPERS})`

/** The second pass, for the maths the first listed as unread: `read` is the LaTeX read from each one's picture, by id. */
export function mathReadScript(read: Record<string, string>): string {
  return `(${labelReportMaths.toString()})(${HELPERS}, ${JSON.stringify(read)})`
}
