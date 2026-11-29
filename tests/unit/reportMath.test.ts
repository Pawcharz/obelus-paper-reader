import { describe, expect, it } from 'vitest'
import { cleanPrintedLatex, cleanTex, looksLikeTex, MathNodeLike, mathmlToLatex, mathOverlayText, TEX_GLUE, texPieces } from '../../src/shared/reportMath'
import { mathjaxSvgUrl } from '../../src/shared/htmlReport'
import { MATH_LABEL_SCRIPT, MATHJAX_READY_SCRIPT, mathReadScript } from '../../src/main/reportMathScript'

/** A tiny XML reader for MathML in tests: elements, attributes and text, nothing else. */
function xml(src: string): MathNodeLike {
  interface N extends MathNodeLike { kids: (N | string)[]; attrs: Record<string, string> }
  const make = (name: string, attrs: Record<string, string>): N => {
    const n: N = {
      localName: name, attrs, kids: [],
      get children() { return n.kids.filter((k): k is N => typeof k !== 'string') },
      get textContent() { return n.kids.map((k) => (typeof k === 'string' ? k : k.textContent)).join('') },
      getAttribute: (a: string) => (a in attrs ? attrs[a] : null)
    }
    return n
  }
  const root = make('#root', {})
  const stack: N[] = [root]
  const re = /<(\/?)([\w:-]+)([^>]*?)(\/?)>|([^<]+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(src))) {
    if (m[5] !== undefined) {
      if (m[5].trim()) stack[stack.length - 1].kids.push(m[5])
      continue
    }
    if (m[1]) { stack.pop(); continue }
    const attrs: Record<string, string> = {}
    for (const a of m[3].matchAll(/([\w:-]+)="([^"]*)"/g)) attrs[a[1]] = a[2]
    const n = make(m[2], attrs)
    stack[stack.length - 1].kids.push(n)
    if (!m[4]) stack.push(n)
  }
  return root.children[0] as MathNodeLike
}

describe('mathmlToLatex', () => {
  it('uses a TeX annotation when there is one', () => {
    expect(mathmlToLatex(xml('<math><semantics><mi>x</mi><annotation encoding="application/x-tex">x^{2}</annotation></semantics></math>'))).toBe('x^{2}')
  })
  it('converts scripts, fractions and roots', () => {
    expect(mathmlToLatex(xml('<math><msub><mi>p</mi><mi>k</mi></msub><mo>=</mo><mfrac><mn>1</mn><mi>n</mi></mfrac></math>'))).toBe('p_k=\\frac{1}{n}')
    expect(mathmlToLatex(xml('<math><msubsup><mi>x</mi><mrow><mi>i</mi><mo>+</mo><mn>1</mn></mrow><mn>2</mn></msubsup></math>'))).toBe('x_{i+1}^2')
    expect(mathmlToLatex(xml('<math><msqrt><mi>a</mi><mo>+</mo><mi>b</mi></msqrt><mroot><mi>x</mi><mn>3</mn></mroot></math>'))).toBe('\\sqrt{a+b}\\sqrt[3]{x}')
  })
  it('writes Greek, symbols and math-alphabet letters as LaTeX', () => {
    expect(mathmlToLatex(xml('<math><mi>α</mi><mo>≤</mo><mi>𝑥</mi><mo>×</mo><mi mathvariant="normal">Δ</mi><mi>t</mi></math>'))).toBe('\\alpha\\le x\\times\\Delta t')
    expect(mathmlToLatex(xml('<math><mi mathvariant="script">L</mi><mo>∈</mo><mi>ℝ</mi></math>'))).toBe('\\mathcal{L}\\in\\mathbb{R}')
  })
  it('handles function names, accents, limits, text and tables', () => {
    expect(mathmlToLatex(xml('<math><mi>sin</mi><mi>x</mi><mo>+</mo><mi>MLP</mi></math>'))).toBe('\\sin x+\\operatorname{MLP}')
    expect(mathmlToLatex(xml('<math><mover><mi>x</mi><mo>^</mo></mover></math>'))).toBe('\\hat{x}')
    expect(mathmlToLatex(xml('<math><munderover><mo>∑</mo><mrow><mi>i</mi><mo>=</mo><mn>1</mn></mrow><mi>n</mi></munderover></math>'))).toBe('\\sum_{i=1}^n')
    expect(mathmlToLatex(xml('<math><mtext>if </mtext><mi>x</mi></math>'))).toBe('\\text{if }x')
    expect(mathmlToLatex(xml('<math><mtable><mtr><mtd><mn>1</mn></mtd><mtd><mn>0</mn></mtd></mtr><mtr><mtd><mn>0</mn></mtd><mtd><mn>1</mn></mtd></mtr></mtable></math>')))
      .toBe('\\begin{matrix}1 & 0 \\\\ 0 & 1\\end{matrix}')
  })
  it('converts MathJax 3 assistive MathML for \\Delta x_t', () => {
    expect(mathmlToLatex(xml('<math><mi mathvariant="normal">Δ</mi><msub><mi>x</mi><mi>t</mi></msub></math>'))).toBe('\\Delta x_t')
  })
})

describe('cleanTex', () => {
  it('puts the TeX on one line and drops comments', () => {
    expect(cleanTex('  a + b % note\n  = c\n')).toBe('a + b = c')
    expect(cleanTex('50\\% of x')).toBe('50\\% of x')
  })
  it('takes off delimiters and Wikipedia\'s displaystyle wrapper', () => {
    expect(cleanTex('{\\displaystyle E=mc^{2}}')).toBe('E=mc^{2}')
    expect(cleanTex('$x_t$')).toBe('x_t')
    expect(cleanTex('\\[ a = b \\]')).toBe('a = b')
  })
})

describe('looksLikeTex', () => {
  it('accepts TeX and refuses words', () => {
    expect(looksLikeTex('\\frac{a}{b}')).toBe(true)
    expect(looksLikeTex('x_{t}')).toBe(true)
    expect(looksLikeTex('$x$')).toBe(true)
    expect(looksLikeTex('Loss curve for run 3')).toBe(false)
    expect(looksLikeTex('file_name.png')).toBe(false)
    expect(looksLikeTex('')).toBe(false)
  })
})

describe('mathOverlayText', () => {
  it('wraps inline maths in $ and display maths in $$', () => {
    expect(mathOverlayText('x_t', false)).toBe('$x_t$')
    expect(mathOverlayText('a=b', true)).toBe('$$a=b$$')
  })
})

describe('mathjaxSvgUrl', () => {
  it('swaps MathJax HTML-output builds for their SVG builds', () => {
    expect(mathjaxSvgUrl('https://cdn.jsdelivr.net/npm/mathjax@3.2.2/es5/tex-chtml.js')).toBe('https://cdn.jsdelivr.net/npm/mathjax@3.2.2/es5/tex-svg.js')
    expect(mathjaxSvgUrl('https://cdn.jsdelivr.net/npm/mathjax@3/es5/tex-mml-chtml.js?config=x')).toBe('https://cdn.jsdelivr.net/npm/mathjax@3/es5/tex-mml-svg.js?config=x')
    expect(mathjaxSvgUrl('https://cdnjs.cloudflare.com/ajax/libs/mathjax/3.2.2/es5/tex-chtml-full.js')).toBe('https://cdnjs.cloudflare.com/ajax/libs/mathjax/3.2.2/es5/tex-svg-full.js')
  })
  it('leaves everything else alone', () => {
    expect(mathjaxSvgUrl('https://cdn.jsdelivr.net/npm/mathjax@3/es5/tex-svg.js')).toBeNull()
    expect(mathjaxSvgUrl('https://example.com/tex-chtml.js')).toBeNull()
    expect(mathjaxSvgUrl('file:///C:/r/mathjax/es5/tex-chtml.js')).toBeNull()
  })
})

describe('TeX cut into the parts drawn side by side', () => {
  // A part written right against the one before it is marked, so it can be joined back without a space.
  const G = TEX_GLUE
  it('keeps scripts and arguments with their part, and what draws nothing with the part before', () => {
    expect(texPieces('x_{t+\\Delta} = x_t + \\Delta\\,\\frac{\\hat{x} - x_t}{1 - t} \\tag{6}')).toEqual(
      ['x_{t+\\Delta}', '=', 'x_t', '+', '\\Delta\\,', G + '\\frac{\\hat{x} - x_t}{1 - t} \\tag{6}'])
    expect(texPieces('w = \\min(1000,\\ 1/\\sigma)')).toEqual(['w', '=', '\\min', G + '(', G + '1000', G + ',\\', '1', G + '/', G + '\\sigma', G + ')'])
    expect(texPieces('\\Delta = 1/8')).toEqual(['\\Delta', '=', '1', G + '/', G + '8'])
    expect(texPieces('\\mathcal{L}_{FK}')).toEqual(['\\mathcal{L}_{FK}'])
    expect(texPieces('x_t')).toEqual(['x_t'])
  })
  it('reads scripts, primes, roots, brackets that grow, and environments as one part each', () => {
    expect(texPieces('\\sum_{i=1}^n a_i^2')).toEqual(['\\sum_{i=1}^n', 'a_i^2'])
    expect(texPieces('\\sum\\limits_{i} f\'(x)')).toEqual(['\\sum\\limits_{i}', "f'", G + '(', G + 'x', G + ')'])
    expect(texPieces('x^10')).toEqual(['x^1', G + '0'])
    expect(texPieces('\\sqrt[3]{x} + \\frac12')).toEqual(['\\sqrt[3]{x}', '+', '\\frac12'])
    expect(texPieces('\\left( \\frac{a}{b} \\right)^2 - \\hat x')).toEqual(['\\left( \\frac{a}{b} \\right)^2', '-', '\\hat x'])
    expect(texPieces('A = \\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}')).toEqual(['A', '=', '\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}'])
    expect(texPieces('\\displaystyle \\bigl( a \\bigr)')).toEqual(['\\displaystyle \\bigl(', 'a', '\\bigr)'])
    expect(texPieces('1.5 \\text{ m/s}')).toEqual(['1.5', '\\text{ m/s}'])
  })
  it('gives up on what it cannot cut safely', () => {
    expect(texPieces('a &= b \\\\ c &= d')).toBeNull()
    expect(texPieces('\\frac{a}{b')).toBeNull()
    expect(texPieces('a \\right)')).toBeNull()
    expect(texPieces('')).toBeNull()
  })
  it('every part is well-formed on its own', () => {
    for (const tex of ['x_{t+\\Delta} = x_t + \\Delta\\,\\frac{\\hat{x} - x_t}{1 - t}', '\\left\\{ a \\right\\} \\cup \\{b\\}', 'e^{-\\frac{x^2}{2}}']) {
      for (const p of texPieces(tex)!) {
        expect(p.replace(G, '')).not.toBe('')
        let depth = 0
        for (const m of p.matchAll(/\\.|[{}]/g)) depth += m[0] === '{' ? 1 : m[0] === '}' ? -1 : 0
        expect(depth, p).toBe(0)
      }
    }
  })
})

describe('page scripts', () => {
  it('are valid JavaScript with every helper inlined', () => {
    expect(() => new Function(`return ${MATH_LABEL_SCRIPT}`)).not.toThrow()
    expect(() => new Function(`return ${MATHJAX_READY_SCRIPT}`)).not.toThrow()
    for (const name of ['mathmlToLatex', 'cleanTex', 'looksLikeTex', 'mathOverlayText', 'texPieces']) expect(MATH_LABEL_SCRIPT).toContain(`${name}:`)
    const second = mathReadScript({ '0': 'x^2', '1': 'a\u2028"b"</script>' })
    expect(() => new Function(`return ${second}`)).not.toThrow()
    expect(second).toContain('"0":"x^2"')
  })
})

describe('LaTeX read from the picture of an equation', () => {
  it('drops delimiters, fences and the equation number', () => {
    expect(cleanPrintedLatex('$$E = mc^2$$')).toBe('E = mc^2')
    expect(cleanPrintedLatex('```latex\n\\[ x^2 + y^2 = 1 \\]\n```')).toBe('x^2 + y^2 = 1')
    expect(cleanPrintedLatex('L = \\sum_i w_i \\tag{2}')).toBe('L = \\sum_i w_i')
    expect(cleanPrintedLatex('x = \\Big[ a, b \\Big] \\qquad (1)')).toBe('x = \\Big[ a, b \\Big]')
    expect(cleanPrintedLatex('\\frac{a}{b} (3)')).toBe('\\frac{a}{b}')
  })
  it('keeps a bracketed number that belongs to the maths', () => {
    expect(cleanPrintedLatex('f(1)')).toBe('f(1)')
    expect(cleanPrintedLatex('y = g (2)')).toBe('y = g (2)')
  })
  it('takes off the styling Qwen adds to plain letters, and keeps arguments', () => {
    expect(cleanPrintedLatex('{\\boldsymbol{E}}=mc^{2}')).toBe('E=mc^{2}')
    expect(cleanPrintedLatex('\\frac{a}{b} + x^{2} + \\sqrt{y} + \\mathbf{v}')).toBe('\\frac{a}{b} + x^{2} + \\sqrt{y} + \\mathbf{v}')
  })
  it('joins spelled-out names, numbers and scripts', () => {
    expect(cleanPrintedLatex('h _ { t - 1 } + \\mathrm { s i n } x')).toBe('h_{t - 1} + \\mathrm{sin} x')
    expect(cleanPrintedLatex('w = \\operatorname* { \\max } ( 2 5 0 , 0 . 5 )')).toBe('w = \\max ( 250 , 0.5 )')
    expect(cleanPrintedLatex('v \\leftarrow \\operatorname { \\operatorname{GELU} } ( a )')).toBe('v \\leftarrow \\operatorname{GELU} ( a )')
    expect(cleanPrintedLatex('\\operatorname { E m b } ( y )')).toBe('\\operatorname{Emb} ( y )')
    expect(cleanPrintedLatex('d \\; {\\mathrm {~ i n ~ s e c o n d s}}')).toBe('d \\; \\text{ in seconds}')
  })
  it('reads a Fraktur lowercase letter as the italic one, and drops size switches and one-column arrays', () => {
    expect(cleanPrintedLatex('{ \\mathfrak q } _ j')).toBe('q_j')
    expect(cleanPrintedLatex('\\scriptstyle s \\; = \\; 0')).toBe('s \\; = \\; 0')
    expect(cleanPrintedLatex('y = \\left[ \\begin{array} l { a , b } \\end{array} \\right]')).toBe('y = \\left[ {a , b} \\right]')
    expect(cleanPrintedLatex('\\begin{array}{l} a \\\\ b \\end{array}')).toBe('\\begin{array}{l} a \\\\ b \\end{array}')
  })
  it('gives nothing for an answer that is not LaTeX', () => {
    expect(cleanPrintedLatex('')).toBe('')
    expect(cleanPrintedLatex('The image shows a blank white rectangle with nothing on it.')).toBe('')
    expect(cleanPrintedLatex('Sorry, I cannot read this picture at all.')).toBe('')
    expect(cleanPrintedLatex('x'.repeat(2000))).toBe('')
  })
})
