import katex from 'katex'
import { editDistance, tokens } from '../../src/shared/mathInk'
import { mathReadingKind } from '../../src/shared/bothReaders'

/** One piece of ink read by both readers (tests/real/bothReaders.test.ts). */
export interface Unit {
  note: string
  source: 'plain' | 'lab' | 'synthetic' | 'linemix' | 'mixed'
  /** A span today's split calls maths; a doubtful text word; a sure real word (sampled); a whole line. */
  what: 'span' | 'word' | 'sure word' | 'whole'
  today: 'text' | 'math'
  unsure: boolean
  truth: 'text' | 'math' | 'both'
  text: string
  strokes: number
  words: { text: string; real: boolean; score: number; signals: string[]; candidates: string[] }[]
  /** The maths model's reading at the app's first image size, and at its checking size. */
  latex: string
  latexCheck: string
  ms: number
  msCheck: number
}

type Kind = 'text' | 'math'

/** Proxies for how sure each reader is: neither reports a confidence. */
export interface Features {
  // ---- the maths reader
  /** KaTeX can typeset the reading. */
  parses: boolean
  /** Tokens that are not braces. */
  length: number
  /** Share of tokens that are a bare letter or sentence punctuation: the model spelling out a word. */
  letters: number
  /** Something only maths has: a command, a script, an operator, a digit, a bracket. */
  structure: boolean
  /** How alike the readings at the two image sizes are: 1 the same, 0 nothing shared. */
  agreement: number
  /** Tokens per stroke of ink. */
  perStroke: number
  /** How alike the letters of the maths reading and Windows Ink's reading are (1: the same word). */
  sameLetters: number
  // ---- the text reader
  /** Share of its words that are real words. */
  real: number
  /** Quotes or symbols inside a non-word: Windows Ink filling in noise. */
  garbled: boolean
  /** How far its alternatives are from its first reading, on average (0: all alike). */
  spread: number
}

const BRACES = /^[{}]$/
const similar = (a: string[], b: string[]): number => {
  const n = Math.max(a.length, b.length)
  if (n === 0) return 1
  // editDistance works on strings: one character per distinct token.
  const ids = new Map<string, string>()
  const enc = (xs: string[]) => xs.map((x) => { if (!ids.has(x)) ids.set(x, String.fromCharCode(0x100 + ids.size)); return ids.get(x)! }).join('')
  return 1 - editDistance(enc(a), enc(b)) / n
}

export function features(u: Unit): Features {
  const a = tokens(u.latex).filter((t) => !BRACES.test(t)), b = tokens(u.latexCheck).filter((t) => !BRACES.test(t))
  let parses = u.latex.trim().length > 0
  try { katex.renderToString(u.latex, { throwOnError: true, strict: false }) } catch { parses = false }
  const letterish = a.filter((t) => /^[\p{L}.,;:!?'’-]$/u.test(t)).length
  const lettersOf = (s: string) => s.toLowerCase().replace(/[^\p{L}\d]/gu, '')
  const mine = lettersOf(u.latex.replace(/\\[A-Za-z]+/g, '')), theirs = lettersOf(u.text)
  const nonWords = u.words.filter((w) => !w.real)
  const spreads = u.words.map((w) => {
    const alts = w.candidates.slice(1)
    return alts.length ? alts.reduce((s, c) => s + editDistance(c.toLowerCase(), w.text.toLowerCase()) / Math.max(c.length, w.text.length, 1), 0) / alts.length : 0
  })
  return {
    parses,
    length: a.length,
    letters: a.length ? letterish / a.length : 0,
    structure: a.some((t) => /^\\[A-Za-z]+$|^[\^_=+*/<>|()[\]\d]$/.test(t)),
    agreement: similar(a, b),
    perStroke: a.length / Math.max(u.strokes, 1),
    sameLetters: Math.max(mine.length, theirs.length) ? 1 - editDistance(mine, theirs) / Math.max(mine.length, theirs.length) : 0,
    real: u.words.length ? (u.words.length - nonWords.length) / u.words.length : 0,
    garbled: nonWords.some((w) => /["„“”]/.test(w.text) || /\p{L}[^\p{L}\s.,;:!?'’()-]+\p{L}/u.test(w.text)),
    spread: spreads.length ? spreads.reduce((s, x) => s + x, 0) / spreads.length : 0
  }
}

export function caseOf(u: Unit): string {
  if (u.what === 'whole') return u.source === 'lab' ? 'whole lab sample' : 'whole line of a plain note'
  if (u.source === 'linemix') return 'garbage (two lines mixed)'
  const bare = u.text.trim().replace(/^[^\p{L}\d]+|[^\p{L}\d]+$/gu, '')
  if (/^\p{L}$/u.test(bare)) return 'single letter'
  if (u.source === 'plain') return u.words.some((w) => !w.real) ? 'non-word in a plain note' : 'plain text'
  if (u.source === 'lab') return 'pure maths (lab)'
  return u.source === 'synthetic' ? 'mixed (synthetic)' : 'mixed (his notes)'
}

/** What the maths reading says by the rule the app uses (src/shared/bothReaders.ts). */
const verdict = (u: Unit) => mathReadingKind(u.latex, u.latexCheck)
const STRONG = /^\\[A-Za-z]+$|^[\^_=+<>|]$/
const strong = (latex: string) => tokens(latex).some((x) => STRONG.test(x))

/**
 * Pieces of plain notes that are maths after all (written before the app looked for maths, or never
 * corrected), found by reading every span of a plain note that today's split calls maths.
 */
const PLAIN_BUT_MATHS = new Set(['2 = 1 (he-e1Sen,Qere)', '(+-1)', 'hi = RNN(hin, Siecdi-n)', '(sil hi)', '4=1)'])
export const truthOf = (u: Unit): Unit['truth'] => (u.source === 'plain' && PLAIN_BUT_MATHS.has(u.text) ? 'math' : u.truth)

/** The decision rules compared. Each gives the kind of a unit; "today" is judgeWords. */
export const RULES: Record<string, (u: Unit, f: Features) => Kind> = {
  today: (u) => u.today,
  // Wired in: a span today calls maths goes back to text unless the maths reader read maths in it.
  // Costs no time: the app reads every span twice anyway.
  veto: (u) => (u.today === 'math' && u.what === 'span' && verdict(u) !== 'maths' ? 'text' : u.today),
  // A doubtful text word becomes maths when both maths readings have any maths structure.
  'promote (loose)': (u, f) => (u.today === 'text' && u.what === 'word' && f.structure && features({ ...u, latex: u.latexCheck }).structure ? 'math' : u.today),
  // The strictest promotion tried: a command, script or relation; both readings identical; other letters than Windows Ink read.
  'promote (strict)': (u, f) => (u.today === 'text' && u.what === 'word' && strong(u.latex) && f.agreement === 1 && f.sameLetters < 0.6 ? 'math' : u.today),
  // The issue's table on every word, sure real words too: the maths reader decides.
  'every word': (u, f) => {
    if (u.today === 'math') return RULES.veto(u, f)
    return f.structure && features({ ...u, latex: u.latexCheck }).structure ? 'math' : 'text'
  }
}

const pct = (a: number, b: number) => `${a}/${b}${b ? ` (${Math.round((100 * a) / b)}%)` : ''}`
const stats = (xs: number[]) => {
  const s = [...xs].sort((p, q) => p - q)
  const at = (q: number) => s[Math.min(s.length - 1, Math.floor(s.length * q))] ?? 0
  return { median: at(0.5), p90: at(0.9), max: s[s.length - 1] ?? 0, mean: s.length ? Math.round(s.reduce((p, q) => p + q, 0) / s.length) : 0, sum: s.reduce((p, q) => p + q, 0) }
}

export function report(units: Unit[], log: (line: string) => void, notes: { id: string; source: string; words: number }[] = []): void {
  units = units.map((u) => ({ ...u, truth: truthOf(u) }))
  const fs = new Map(units.map((u) => [u, features(u)]))
  const known = units.filter((u) => u.truth !== 'both')
  log(`BR units ${units.length}; cut across text and maths (not scored) ${units.length - known.length}`)

  log('BR --- how each proxy separates true maths from true text (all scored units)')
  const m = known.filter((u) => u.truth === 'math'), t = known.filter((u) => u.truth === 'text')
  const share = (set: Unit[], test: (f: Features) => boolean) => pct(set.filter((u) => test(fs.get(u)!)).length, set.length)
  const proxies: [string, (f: Features) => boolean][] = [
    ['maths reading parses (KaTeX)', (f) => f.parses],
    ['maths reading has structure (command, script, operator, digit, bracket)', (f) => f.structure],
    ['maths reading is letters only', (f) => f.letters === 1],
    ['two maths readings identical', (f) => f.agreement === 1],
    ['two maths readings at least 0.7 alike', (f) => f.agreement >= 0.7],
    ['more than 3 tokens per stroke', (f) => f.perStroke > 3],
    ['maths reading spells what Windows Ink read (0.8 alike)', (f) => f.sameLetters >= 0.8],
    ['Windows Ink: all real words', (f) => f.real === 1],
    ['Windows Ink: garbled (quotes, symbols inside a non-word)', (f) => f.garbled],
    ['Windows Ink: alternatives far from the reading (spread over 0.4)', (f) => f.spread > 0.4]
  ]
  for (const [name, test] of proxies) log(`BR   ${name}: true maths ${share(m, test)} | true text ${share(t, test)}`)

  log('BR --- right decisions per case, by rule (fixed / broke against today)')
  const cases = [...new Set(known.map(caseOf))].sort()
  for (const c of cases) {
    for (const truth of ['text', 'math'] as const) {
      const set = known.filter((u) => caseOf(u) === c && u.truth === truth)
      if (!set.length) continue
      const line = Object.entries(RULES).map(([name, rule]) => {
        const right = set.filter((u) => rule(u, fs.get(u)!) === truth).length
        if (name === 'today') return `today ${pct(right, set.length)}`
        const fixed = set.filter((u) => u.today !== truth && rule(u, fs.get(u)!) === truth).length
        const broke = set.filter((u) => u.today === truth && rule(u, fs.get(u)!) !== truth).length
        return `${name} ${right} (+${fixed} -${broke})`
      }).join(' | ')
      log(`BR   ${c}, truly ${truth}: ${line}`)
    }
  }

  log('BR --- time of the maths reader')
  for (const what of ['span', 'word', 'sure word', 'whole'] as const) {
    const set = units.filter((u) => u.what === what)
    if (!set.length) continue
    const a = stats(set.map((u) => u.ms)), b = stats(set.map((u) => u.msCheck))
    log(`BR   ${what} (${set.length}): first reading median ${a.median} ms, mean ${a.mean}, p90 ${a.p90}, max ${a.max} | checking reading median ${b.median}, mean ${b.mean}`)
  }
  if (notes.length) {
    const perWord = stats(units.filter((u) => u.what === 'word' || u.what === 'sure word').map((u) => u.ms)).mean
    for (const source of ['plain', 'synthetic', 'mixed']) {
      const ns = notes.filter((n) => n.source === source)
      if (!ns.length) continue
      const doubtful = ns.map((n) => units.filter((u) => u.note === n.id && u.what === 'word').reduce((s, u) => s + u.ms, 0))
      const spans = ns.map((n) => units.filter((u) => u.note === n.id && u.what === 'span').reduce((s, u) => s + u.ms + u.msCheck, 0))
      const all = ns.map((n) => n.words * perWord)
      const sec = (x: number) => (x / 1000).toFixed(1)
      const d = stats(doubtful), s = stats(spans), w = stats(all)
      log(`BR   ${source} notes (${ns.length}), seconds per note: spans today reads anyway mean ${sec(s.mean)} (max ${sec(s.max)}) | extra for doubtful words, one reading each: mean ${sec(d.mean)}, median ${sec(d.median)}, p90 ${sec(d.p90)}, max ${sec(d.max)} | extra for every word, one reading each (estimate): mean ${sec(w.mean)}, max ${sec(w.max)}`)
    }
  }

  for (const name of ['veto', 'promote (strict)']) {
    log(`BR --- what "${name}" changes`)
    for (const u of known) {
      const got = RULES[name](u, fs.get(u)!)
      if (got === u.today) continue
      log(`BR   ${got === u.truth ? 'FIXED' : 'BROKE'} ${caseOf(u)} "${u.text.replace(/\n/g, ' / ')}" ${u.today}->${got} (truly ${u.truth}); maths read: ${u.latex} || ${u.latexCheck}`)
    }
  }
  log('BR --- spans still wrongly maths after "veto"')
  for (const u of known.filter((x) => x.what === 'span' && x.truth === 'text')) {
    if (RULES.veto(u, fs.get(u)!) === 'math') log(`BR   ${caseOf(u)} "${u.text.replace(/\n/g, ' / ')}"; maths read: ${u.latex} || ${u.latexCheck}`)
  }
}
