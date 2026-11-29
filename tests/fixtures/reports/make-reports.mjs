// Writes the report fixtures whose maths is drawn ahead of time: katex.html (KaTeX's HTML, as a
// static site would ship it) and mathjax-saved.html (MathJax SVG output saved into the file, with
// MathJax no longer loaded). Run from the repo root: node tests/fixtures/reports/make-reports.mjs
import { writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)
const katex = require('katex')

const page = (title, head, body) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>${head}</head><body>\n${body}\n</body></html>\n`

const k = (tex, displayMode = false) => katex.renderToString(tex, { displayMode, output: 'htmlAndMathml' })
writeFileSync(join(here, 'katex.html'), page('KaTeX report',
  '<link rel="stylesheet" href="../../../node_modules/katex/dist/katex.min.css">',
  `<h1>KaTeX report</h1>
<p>The loss ${k(String.raw`\mathcal{L}_{FK}`)} is weighted by ${k(String.raw`\lambda = 0.3`)} here.</p>
${k(String.raw`\hat{x} = \frac{\sum_i \omega_i e_i}{\sum_i \omega_i}`, true)}
<p>The weighted error, a sum with limits and a fraction inside brackets:</p>
${k(String.raw`L(\theta) = \sum_{i=1}^{n} w_i \left( \frac{y_i - f_\theta(x_i)}{\sigma_i} \right)^2 \tag{3}`, true)}
<p>The weight is ${k(String.raw`w = \min(1000,\ 1/\sigma)`)} at most.</p>
<p>Plain text after the equation.</p>`))

const MathJax = await require('mathjax').init({
  loader: { load: ['input/tex', 'output/svg', 'a11y/assistive-mml'] },
  svg: { fontCache: 'local' }
})
const adaptor = MathJax.startup.adaptor
const mj = (tex, display = false) => adaptor.outerHTML(MathJax.tex2svg(tex, { display }))
writeFileSync(join(here, 'mathjax-saved.html'), page('Saved MathJax report',
  `<style>${adaptor.textContent(MathJax.svgStylesheet())}</style>`,
  `<h1>Saved MathJax report</h1>
<p>Each step adds ${mj(String.raw`\Delta x_t`)} to the state.</p>
${mj('E = m c^2', true)}
<p>Plain text after the equation.</p>`))
console.log('wrote katex.html, mathjax-saved.html')
