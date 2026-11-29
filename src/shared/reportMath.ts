/**
 * Maths in HTML reports, as LaTeX. A report's maths is drawn by MathJax, KaTeX or the browser's
 * own MathML, and printing it to PDF keeps only the drawing: MathJax's SVG output becomes vector
 * outlines with no characters, and the others become loose symbols. The LaTeX is recovered from the
 * page itself (the TeX MathJax or KaTeX was given, or the MathML they keep beside the drawing) and
 * written into the PDF as invisible text over each equation.
 *
 * The functions here also run inside the report's page (see src/main/reportMathScript.ts), passed
 * in as source text, so each one must be self-contained: no imports, no outside helpers.
 * (cleanPrintedLatex runs in the main process only.)
 */
import { cleanMathLatex } from './mathInk'

/** The parts of a DOM element that mathmlToLatex reads, so tests can pass plain objects. */
export interface MathNodeLike {
  localName?: string
  nodeName?: string
  textContent: string | null
  children: ArrayLike<MathNodeLike>
  getAttribute(name: string): string | null
}

/** LaTeX for a MathML element (`<math>` or any part of one). Unknown elements keep their content. */
export function mathmlToLatex(root: MathNodeLike): string {
  const GREEK: Record<string, string> = {
    α: 'alpha', β: 'beta', γ: 'gamma', δ: 'delta', ε: 'varepsilon', ϵ: 'epsilon', ζ: 'zeta', η: 'eta', θ: 'theta',
    ϑ: 'vartheta', ι: 'iota', κ: 'kappa', λ: 'lambda', μ: 'mu', ν: 'nu', ξ: 'xi', π: 'pi', ϖ: 'varpi', ρ: 'rho',
    ϱ: 'varrho', σ: 'sigma', ς: 'varsigma', τ: 'tau', υ: 'upsilon', φ: 'varphi', ϕ: 'phi', χ: 'chi', ψ: 'psi',
    ω: 'omega', Γ: 'Gamma', Δ: 'Delta', Θ: 'Theta', Λ: 'Lambda', Ξ: 'Xi', Π: 'Pi', Σ: 'Sigma', Υ: 'Upsilon',
    Φ: 'Phi', Ψ: 'Psi', Ω: 'Omega'
  }
  const SYMBOLS: Record<string, string> = {
    '−': '-', '∗': '*', '×': '\\times', '·': '\\cdot', '⋅': '\\cdot', '÷': '\\div', '±': '\\pm', '∓': '\\mp',
    '≤': '\\le', '≥': '\\ge', '≠': '\\ne', '≈': '\\approx', '≡': '\\equiv', '∼': '\\sim', '≃': '\\simeq', '∝': '\\propto',
    '≪': '\\ll', '≫': '\\gg', '∈': '\\in', '∉': '\\notin', '∋': '\\ni', '⊂': '\\subset', '⊆': '\\subseteq', '⊃': '\\supset',
    '⊇': '\\supseteq', '∪': '\\cup', '∩': '\\cap', '∅': '\\emptyset', '∞': '\\infty', '∂': '\\partial', '∇': '\\nabla',
    '∀': '\\forall', '∃': '\\exists', '¬': '\\neg', '∧': '\\wedge', '∨': '\\vee', '→': '\\to', '←': '\\leftarrow',
    '↦': '\\mapsto', '⇒': '\\Rightarrow', '⇐': '\\Leftarrow', '⇔': '\\Leftrightarrow', '↔': '\\leftrightarrow',
    '∘': '\\circ', '⊙': '\\odot', '⊗': '\\otimes', '⊕': '\\oplus', '†': '\\dagger', '′': "'", '″': "''", '…': '\\ldots',
    '⋯': '\\cdots', '⋮': '\\vdots', '⋱': '\\ddots', '‖': '\\|', '∥': '\\parallel', '∣': '\\mid', '⟨': '\\langle', '⟩': '\\rangle',
    '∑': '\\sum', '∏': '\\prod', '∫': '\\int', '∬': '\\iint', '∮': '\\oint', '⋃': '\\bigcup', '⋂': '\\bigcap', '{': '\\{',
    '}': '\\}', '%': '\\%', '#': '\\#', '&': '\\&', '$': '\\$', 'ℓ': '\\ell', 'ℏ': '\\hbar', '⊤': '\\top', '⊥': '\\perp',
    '⌊': '\\lfloor', '⌋': '\\rfloor', '⌈': '\\lceil', '⌉': '\\rceil', '∖': '\\setminus', '≔': ':=', '⊢': '\\vdash',
    '\u2061': '', '\u2062': '', '\u2063': ',', '\u2064': '+', '\u00a0': '~'
  }
  const BLACKBOARD: Record<string, string> = { ℝ: 'R', ℕ: 'N', ℤ: 'Z', ℚ: 'Q', ℂ: 'C', ℙ: 'P', '𝔼': 'E' }
  const FUNCTIONS = new Set(['sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'arcsin', 'arccos', 'arctan', 'sinh', 'cosh', 'tanh',
    'log', 'ln', 'lg', 'exp', 'min', 'max', 'sup', 'inf', 'lim', 'liminf', 'limsup', 'arg', 'det', 'dim', 'ker', 'deg',
    'gcd', 'hom', 'Pr'])
  const ACCENTS: Record<string, string> = {
    '^': 'hat', 'ˆ': 'hat', '̂': 'hat', '~': 'tilde', '˜': 'tilde', '̃': 'tilde', '¯': 'bar', '‾': 'overline', '̄': 'bar',
    '→': 'vec', '⃗': 'vec', '˙': 'dot', '̇': 'dot', '¨': 'ddot', '̈': 'ddot', '⏞': 'overbrace', '⏟': 'underbrace',
    '_': 'underline'
  }
  const VARIANTS: Record<string, string> = {
    bold: 'mathbf', 'double-struck': 'mathbb', script: 'mathcal', 'bold-script': 'mathcal', fraktur: 'mathfrak',
    'sans-serif': 'mathsf', monospace: 'mathtt', 'bold-italic': 'boldsymbol'
  }

  const tag = (n: MathNodeLike): string => (n.localName || n.nodeName || '').toLowerCase().replace(/^m:/, '')
  const kids = (n: MathNodeLike): MathNodeLike[] => Array.from(n.children)
  const text = (n: MathNodeLike): string => (n.textContent || '').replace(/\s+/g, ' ').trim()

  /** One character: plain letters stay, math-alphabet letters become plain, others become commands. */
  const char = (ch: string): string => {
    const cp = ch.codePointAt(0) || 0
    if (cp >= 0x1d400 && cp <= 0x1d6a3) {
      // Mathematical Alphanumeric Symbols: 13 alphabets of 52 letters (A–Z, a–z).
      const i = (cp - 0x1d400) % 52
      return String.fromCharCode(i < 26 ? 65 + i : 97 + i - 26)
    }
    if (cp >= 0x1d7ce && cp <= 0x1d7ff) return String((cp - 0x1d7ce) % 10)
    if (GREEK[ch]) return '\\' + GREEK[ch]
    if (BLACKBOARD[ch]) return '\\mathbb{' + BLACKBOARD[ch] + '}'
    if (ch in SYMBOLS) return SYMBOLS[ch]
    return ch
  }
  const chars = (s: string): string => Array.from(s).map(char).join('')

  /** Joins pieces, putting a space only where a command would otherwise run into a letter. */
  const join = (parts: string[]): string => {
    let out = ''
    for (const p of parts) {
      if (!p) continue
      if (/\\[A-Za-z]+$/.test(out) && /^[A-Za-z0-9]/.test(p)) out += ' '
      out += p
    }
    return out
  }
  /** Braces round anything longer than one symbol, for use as a script or argument. */
  const group = (s: string): string => (/^([A-Za-z0-9]|\\[A-Za-z]+)$/.test(s) ? s : '{' + s + '}')
  const base = (s: string): string => (/^([A-Za-z0-9]|\\[A-Za-z]+|\\[A-Za-z]+\{[^{}]*\}|\{.*\})$/.test(s) ? s : '{' + s + '}')

  const conv = (n: MathNodeLike): string => {
    const t = tag(n)
    const c = kids(n)
    switch (t) {
      case 'semantics': {
        const tex = c.find((k) => tag(k) === 'annotation' && /tex/i.test(k.getAttribute('encoding') || ''))
        if (tex && text(tex)) return text(tex)
        return c.length ? conv(c[0]) : ''
      }
      case 'annotation':
      case 'annotation-xml':
      case 'mphantom':
      case 'none':
      case 'mprescripts':
        return ''
      case 'mi': {
        const s = text(n)
        const variant = n.getAttribute('mathvariant') || ''
        if (s.length > 1 && !/^[\uD835][\uDC00-\uDFFF]$/.test(s)) {
          if (FUNCTIONS.has(s)) return '\\' + s
          if (/^[A-Za-z]+$/.test(s)) return '\\operatorname{' + s + '}'
          return chars(s)
        }
        const ch = chars(s)
        if (VARIANTS[variant]) return '\\' + VARIANTS[variant] + '{' + ch + '}'
        if (variant === 'normal' && /^[A-Za-z]$/.test(ch)) return '\\mathrm{' + ch + '}'
        return ch
      }
      case 'mn':
        return chars(text(n))
      case 'mo': {
        const s = text(n)
        if (FUNCTIONS.has(s)) return '\\' + s
        return chars(s)
      }
      case 'mtext':
      case 'ms': {
        const s = (n.textContent || '').replace(/\s+/g, ' ')
        if (!s.trim()) return s ? '\\ ' : ''
        return '\\text{' + s.replace(/([{}\\])/g, '\\$1') + '}'
      }
      case 'mspace': {
        const w = parseFloat(n.getAttribute('width') || '0')
        return w >= 1 ? '\\quad ' : w > 0.2 ? '\\;' : w > 0 ? '\\,' : ''
      }
      case 'msub':
        return base(conv(c[0])) + '_' + group(conv(c[1]))
      case 'msup':
        return base(conv(c[0])) + '^' + group(conv(c[1]))
      case 'msubsup':
        return base(conv(c[0])) + '_' + group(conv(c[1])) + '^' + group(conv(c[2]))
      case 'munder':
      case 'mover':
      case 'munderover': {
        const b = conv(c[0])
        const marks = t === 'munderover' ? [c[1], c[2]] : [c[1]]
        if (t !== 'munderover') {
          const mark = text(c[1])
          const accent = ACCENTS[mark]
          if (accent && tag(c[1]) === 'mo') {
            if (t === 'mover' && accent !== 'underline' && accent !== 'underbrace') return '\\' + accent + '{' + b + '}'
            if (t === 'munder' && (accent === 'underline' || accent === 'underbrace' || mark === '¯')) {
              return '\\' + (accent === 'underbrace' ? 'underbrace' : 'underline') + '{' + b + '}'
            }
          }
        }
        if (t === 'munder') return base(b) + '_' + group(conv(marks[0]))
        if (t === 'mover') return base(b) + '^' + group(conv(marks[0]))
        return base(b) + '_' + group(conv(marks[0])) + '^' + group(conv(marks[1]))
      }
      case 'mfrac': {
        const thin = n.getAttribute('linethickness')
        const cmd = thin !== null && parseFloat(thin) === 0 ? '\\binom' : '\\frac'
        return cmd + '{' + conv(c[0]) + '}{' + conv(c[1]) + '}'
      }
      case 'msqrt':
        return '\\sqrt{' + join(c.map(conv)) + '}'
      case 'mroot':
        return '\\sqrt[' + conv(c[1]) + ']{' + conv(c[0]) + '}'
      case 'mfenced': {
        const open = n.getAttribute('open') ?? '('
        const close = n.getAttribute('close') ?? ')'
        const sep = n.getAttribute('separators') ?? ','
        const body = c.map(conv).join(sep.trim().charAt(0) || ',')
        return '\\left' + (chars(open) || '.') + body + '\\right' + (chars(close) || '.')
      }
      case 'menclose':
        return /box|roundedbox/.test(n.getAttribute('notation') || '') ? '\\boxed{' + join(c.map(conv)) + '}' : join(c.map(conv))
      case 'mtable': {
        const rows = c.filter((r) => /^m(labeled)?tr$/.test(tag(r))).map((r) => {
          const cells = kids(r).filter((d) => tag(d) === 'mtd')
          return (tag(r) === 'mlabeledtr' ? cells.slice(1) : cells).map((d) => join(kids(d).map(conv))).join(' & ')
        })
        return '\\begin{matrix}' + rows.join(' \\\\ ') + '\\end{matrix}'
      }
      case 'mmultiscripts': {
        let out = base(conv(c[0]))
        for (let i = 1; i + 1 < c.length && tag(c[i]) !== 'mprescripts'; i += 2) {
          const sub = conv(c[i])
          const sup = conv(c[i + 1])
          if (sub) out += '_' + group(sub)
          if (sup) out += '^' + group(sup)
        }
        return out
      }
      default:
        // math, mrow, mstyle, mpadded, merror, mtd and anything unknown: their content in order.
        return c.length ? join(c.map(conv)) : chars(text(n))
    }
  }

  return conv(root).replace(/\s+/g, ' ').trim()
}

/** What a local model is asked when shown the picture of an equation that came with no TeX. */
export const PRINTED_MATH_PROMPT =
  'This picture shows one typeset mathematical expression from a document. Write it in LaTeX exactly as shown. ' +
  'Leave out any equation number such as (3) at its right edge. Output only the LaTeX, with no $ signs and no explanation.'

/**
 * The LaTeX a model read from the picture of an equation, made fit to be laid over it: no fences,
 * delimiters, equation number or spelled-out spacing (see cleanMathLatex). Empty when the answer is
 * not LaTeX (an apology, a description of the picture) or is far too long to be one equation.
 */
export function cleanPrintedLatex(raw: string): string {
  let t = raw.replace(/<think>[\s\S]*?<\/think>/g, '').trim()
  t = t.replace(/^```[a-z]*\s*|\s*```$/g, '').trim()
  t = cleanTex(t)
  if (!t || t.length > 1500) return ''
  // A sentence about the picture, not the maths in it.
  if (/^(the|this|it|i|sorry|here)\b/i.test(t) && /\s[a-z]{3,}\s[a-z]{3,}\s/i.test(t)) return ''
  t = t.replace(/\s*\\(tag|label)\s*\{[^{}]*\}\s*$/, '')
  // A number in brackets at the end, after the maths has closed or after a space: the equation's number.
  t = t.replace(/(\\q?quad|[}\])]|\\right[)\]]?)\s*\(\s*\d+(\s*\.\s*\d+)?\s*\)\s*$/, '$1').replace(/(\\q?quad\s*)+$/, '')
  t = t.replace(/\\(displaystyle|textstyle|scriptstyle|scriptscriptstyle)\b\s*/g, '')
  // Spelled out, CROHME style: "T o k" in a name, "1 0 0 0", "0 . 3", "e _ i".
  // Words in text are split by ~ ("~ i n ~ m e t r e s" is " in metres").
  t = t.replace(/\\(mathrm|text|operatorname\*?)\s*\{([~\sA-Za-z]*)\}/g, (m, cmd: string, body: string) => {
    if (!/(^|[\s~])[A-Za-z]\s+[A-Za-z]($|[\s~])/.test(body)) return m
    const words = body.replace(/\s+/g, '').replace(/~+/g, ' ')
    return /\s/.test(words.trim()) || /^\s|\s$/.test(words) ? `\\text{${words}}` : `\\${cmd}{${words}}`
  })
  t = t.replace(/\\operatorname\*?\s*\{\s*(\\operatorname\{[^{}]*\}|\\[A-Za-z]+)\s*\}/g, '$1').replace(/\\operatorname\*?\{(min|max|sin|cos|log|exp)\}/g, '\\$1')
  // A one-column array round the whole of a single line draws nothing of its own.
  t = t.replace(/\\begin\{array\}\s*(?:\{\s*[lcr]\s*\}|[lcr])\s*([\s\S]*?)\s*\\end\{array\}/g, (m, body: string) => (/\\\\|&/.test(body) ? m : body))
  for (let was = ''; was !== t;) {
    was = t
    t = t.replace(/(\d)\s+(?=[\d.])|(\d)\s*\.\s*(?=\d)/g, (_m, a?: string, b?: string) => (a ?? `${b}.`))
  }
  t = t.replace(/\s*([_^])\s*/g, '$1').replace(/(?<!\\text)\{\s+/g, '{').replace(/(?<!\\text\{[^{}]*)\s+\}/g, '}')
  // Qwen styles letters that are plainly typeset (\boldsymbol{E} for an italic E, a Fraktur p for an
  // italic one): taken off, with the braces round a lone letter or number left behind (not an
  // argument's: those follow ^, _ or }).
  t = t.replace(/\\(boldsymbol|mathit|mathnormal|bm)\s*\{([^{}]*)\}/g, '{$2}').replace(/\\mathfrak\s*(?:\{\s*([a-z])\s*\}|([a-z])(?![A-Za-z]))/g, '{$1$2}')
  for (let was = ''; was !== t;) {
    was = t
    t = t.replace(/(^|[\s=+\-*/,(\[<>|{])\{\s*([A-Za-z0-9]+|\\[A-Za-z]+(?:\{[^{}]*\})?)\s*\}/g, '$1$2')
  }
  return cleanMathLatex(t).replace(/\s+/g, ' ').trim()
}

/**
 * TeX as found in a page, made fit to be written out: comments dropped, all on one line, and
 * Wikipedia's `{\displaystyle …}` wrapper taken off.
 */
export function cleanTex(tex: string): string {
  let s = tex.replace(/(^|[^\\])%[^\n]*/g, '$1').replace(/\s+/g, ' ').trim()
  // Delimiters round the whole of it: $…$, $$…$$, \(…\), \[…\].
  const d = /^(\$\$?|\\\(|\\\[)([\s\S]*?)(\$\$?|\\\)|\\\])$/.exec(s)
  if (d) s = d[2].trim()
  const m = /^\{\s*\\(displaystyle|textstyle)\s*([\s\S]*)\}$/.exec(s)
  if (m) s = m[2].trim()
  return s
}

/** Whether a label (an image's alt text, an aria-label) is TeX rather than words. */
export function looksLikeTex(s: string): boolean {
  const t = s.trim()
  if (!t || t.length > 4000) return false
  // Plain `a_b` is left out: file names and identifiers look like that too.
  return /\\[A-Za-z]+/.test(t) || /[_^]\{/.test(t) || /^\$[^$]+\$$/.test(t)
}

/**
 * Cuts TeX into the parts that are drawn side by side at its top level: `x_{t+1} = a + \frac{b}{c}`
 * gives `x_{t+1}`, `=`, `a`, `+`, `\frac{b}{c}`. Each part keeps its scripts and arguments, so each
 * is well-formed by itself. Things that draw nothing (spacing, `\tag{…}`, style switches) stay with
 * the part before them. The parts joined with spaces (none before a part marked as glued, see the
 * end of the function) read as the TeX did.
 *
 * Used to lay each part's LaTeX over the place it is drawn. Returns null for TeX it cannot cut
 * safely (several lines, alignment marks, unbalanced braces); the equation is then kept whole.
 */
export function texPieces(tex: string): string[] | null {
  const s = tex
  const n = s.length
  const ZERO = new Set(['displaystyle', 'textstyle', 'scriptstyle', 'scriptscriptstyle', 'limits', 'nolimits', 'nonumber',
    'notag', 'quad', 'qquad', 'enspace', 'thinspace', 'medspace', 'thickspace', 'negthinspace', 'allowbreak', 'nobreak',
    'mathstrut', 'strut'])
  const ZERO_ARG = new Set(['tag', 'label', 'hspace', 'phantom', 'hphantom', 'vphantom'])
  const TWO = new Set(['frac', 'dfrac', 'tfrac', 'cfrac', 'binom', 'dbinom', 'tbinom', 'overset', 'underset', 'stackrel'])
  const ONE = new Set(['hat', 'widehat', 'bar', 'overline', 'underline', 'vec', 'tilde', 'widetilde', 'dot', 'ddot', 'check',
    'breve', 'acute', 'grave', 'mathring', 'overbrace', 'underbrace', 'overrightarrow', 'overleftarrow', 'mathbf', 'mathrm',
    'mathcal', 'mathbb', 'mathit', 'mathsf', 'mathtt', 'mathfrak', 'mathscr', 'boldsymbol', 'bm', 'text', 'textbf', 'textit',
    'textrm', 'textsf', 'texttt', 'mbox', 'operatorname', 'mathop', 'mathbin', 'mathrel', 'mathord', 'boxed', 'cancel'])
  const BIG = /^(big|Big|bigg|Bigg)[lrm]?$/
  const letter = (i: number): boolean => i < n && /[A-Za-z]/.test(s[i])
  const ws = (i: number): number => {
    while (i < n && /\s/.test(s[i])) i++
    return i
  }
  /** The end of the control word at i (after its backslash and letters), or of the control symbol. */
  const control = (i: number): number => {
    if (!letter(i + 1)) return Math.min(n, i + 2)
    let e = i + 1
    while (letter(e)) e++
    return e
  }
  const word = (i: number): string => (s[i] === '\\' && letter(i + 1) ? s.slice(i + 1, control(i)) : '')
  /** The end of the {…} group opening at i, or -1. */
  const group = (i: number): number => {
    let depth = 0
    for (let e = i; e < n; e++) {
      if (s[e] === '\\') { e++; continue }
      if (s[e] === '{') depth++
      else if (s[e] === '}' && --depth === 0) return e + 1
    }
    return -1
  }
  /** One argument: a group, or a single symbol or command. */
  const arg = (i: number): number => {
    i = ws(i)
    if (i >= n) return -1
    if (s[i] === '{') return group(i)
    if (s[i] === '\\') return unit(i)
    return s[i] === '}' || s[i] === '&' ? -1 : i + 1
  }
  /** The end of what closes the \left or \begin{env} opening at i. */
  const closing = (i: number, open: string, close: string, env: string): number => {
    let depth = 0
    for (let e = i; e < n;) {
      if (s[e] !== '\\') { e++; continue }
      const w = word(e)
      const after = control(e)
      const same = !env || s.slice(after).replace(/^\s*/, '').startsWith('{' + env + '}')
      if (w === open && same) depth++
      else if (w === close && same && --depth === 0) {
        if (env) return group(ws(after))
        const d = ws(after)
        return d >= n ? -1 : s[d] === '\\' ? control(d) : d + 1
      }
      e = after
    }
    return -1
  }
  /** One drawn thing starting at i, without the scripts after it. */
  function unit(i: number): number {
    const c = s[i]
    if (c === '{') return group(i)
    if (c === '}' || c === '&' || c === '_' || c === '^' || c === "'") return -1
    if (c === '\\') {
      const w = word(i)
      let e = control(i)
      if (!w) return s[i + 1] === '\\' ? -1 : e
      if (w === 'operatorname' && s[e] === '*') e++
      if (w === 'left') return closing(i, 'left', 'right', '')
      if (w === 'begin') {
        const name = /^\s*\{([^{}]*)\}/.exec(s.slice(e))
        return name ? closing(i, 'begin', 'end', name[1]) : -1
      }
      if (w === 'right' || w === 'end') return -1
      if (TWO.has(w)) {
        e = arg(e)
        return e < 0 ? -1 : arg(e)
      }
      if (w === 'sqrt') {
        const o = ws(e)
        if (s[o] === '[') {
          const close = s.indexOf(']', o)
          if (close < 0) return -1
          e = close + 1
        }
        return arg(e)
      }
      if (ONE.has(w)) return arg(e)
      if (BIG.test(w)) {
        const d = ws(e)
        return d >= n ? -1 : s[d] === '\\' ? control(d) : d + 1
      }
      while (s[e] === '{') {
        e = group(e)
        if (e < 0) return -1
      }
      return e
    }
    if (/[0-9]/.test(c)) {
      const m = /^[0-9]+(\.[0-9]+)?/.exec(s.slice(i))
      return i + (m ? m[0].length : 1)
    }
    const cp = s.codePointAt(i) || 0
    return i + (cp > 0xffff ? 2 : 1)
  }
  /** The scripts and primes after a drawn thing. */
  const scripts = (i: number): number => {
    for (;;) {
      const j = ws(i)
      const w = j < n ? word(j) : ''
      if (w === 'limits' || w === 'nolimits') { i = control(j); continue }
      if (s[j] === "'") { i = j + 1; continue }
      if (s[j] !== '_' && s[j] !== '^') return i
      const a = ws(j + 1)
      // A script without braces is one symbol: x^10 is x to the 1, then 0.
      const e = a < n && /[0-9]/.test(s[a]) ? a + 1 : arg(a)
      if (e < 0) return -1
      i = e
    }
  }
  /** The end of something at i that draws nothing, or -1. */
  const nothing = (i: number): number => {
    if (s[i] === '~') return i + 1
    if (s[i] !== '\\') return -1
    const w = word(i)
    if (!w) return /[,;:!> ]/.test(s[i + 1] || '') ? i + 2 : -1
    let e = control(i)
    if (ZERO.has(w)) return e
    if (!ZERO_ARG.has(w)) return -1
    if (s[e] === '*') e++
    e = ws(e)
    return s[e] === '{' ? group(e) : -1
  }

  const starts: number[] = []
  for (let i = ws(0); i < n;) {
    const z = nothing(i)
    if (z >= 0) {
      i = ws(z)
      continue
    }
    starts.push(starts.length ? i : 0)
    let e = unit(i)
    if (e >= 0) e = scripts(e)
    if (e < 0 || e <= i) return null
    i = ws(e)
  }
  if (!starts.length) return null
  // A part written right against the one before it ("1/8", "\Delta\,\frac…") starts with a broken bar,
  // which the reader takes to mean "no space here", so quotes read as the TeX was written. The text is never seen; a zero-width character would be neater, but does not survive into the PDF.
  return starts.map((from, k) =>
    (k > 0 && !/\s/.test(s[from - 1]) ? '\u00a6' : '') + s.slice(from, k + 1 < starts.length ? starts[k + 1] : n).trim())
}

/** The mark texPieces puts at the start of a part that had no space before it. */
export const TEX_GLUE = '\u00a6'

/** The text written into the PDF for one equation (cleaned TeX): `$…$` inline, `$$…$$` on its own line. */
export function mathOverlayText(tex: string, display: boolean): string {
  return display ? `$$${tex}$$` : `$${tex}$`
}
