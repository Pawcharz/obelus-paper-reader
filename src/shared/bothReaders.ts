/**
 * What the maths model's two readings of a span say about the ink itself (issue #11). The model
 * gives no confidence, but measured on 973 pieces of real ink (tests/real/bothReaders.test.ts,
 * 29 Nov 2026):
 * - shown handwritten words it spells them out letter by letter ("G o o d", "r e l a t e d"):
 *   78% of sure real words came back as bare letters at both image sizes, and no true formula did;
 * - shown garbage (two written lines on top of each other) its readings at the two image sizes have
 *   little in common: under half the tokens shared for 9 of 13 such spans, against 5 of 241 true ones;
 * - it is no judge the other way: it wrote scripts, commands or operators for a third of plain text,
 *   so a word is never made maths on its say-so.
 * So a span the split called maths goes back to text when the reading is "words" or "unclear".
 */
import { tokens } from './mathInk'

export type MathReadingKind = 'maths' | 'words' | 'unclear'

const BRACE = /^[{}]$/
/** A bare letter or digit, or punctuation a sentence has. Not "!": after a letter it is a factorial. */
const SPELLED = /^[\p{L}\d.,;:?'’-]$/u
/** Under this share of tokens in common, the two readings are of something the model cannot read. */
export const MIN_AGREEMENT = 0.5

const parts = (latex: string): string[] => tokens(latex).filter((t) => !BRACE.test(t))

/** How alike two readings are, token by token: 1 the same, 0 nothing in common. Braces are ignored. */
export function readingsAgreement(first: string, check: string): number {
  const a = parts(first), b = parts(check)
  const n = Math.max(a.length, b.length)
  if (n === 0) return 1
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    prev = row
  }
  return 1 - prev[b.length] / n
}

/** Letters (and digits, sentence punctuation) only, with no script, command or operator: a word spelled out. */
export function spelledOut(latex: string): boolean {
  const p = parts(latex)
  return p.length > 0 && p.every((t) => SPELLED.test(t)) && p.some((t) => /\p{L}/u.test(t))
}

/**
 * `first` and `check` are the model's readings at the app's two image sizes.
 * - "words": both spell out letters, so the ink is writing, not a formula;
 * - "unclear": a reading is empty, or the two have under half their tokens in common;
 * - "maths": anything else.
 */
export function mathReadingKind(first: string, check: string): MathReadingKind {
  if (parts(first).length === 0 || parts(check).length === 0) return 'unclear'
  if (spelledOut(first) && spelledOut(check)) return 'words'
  return readingsAgreement(first, check) < MIN_AGREEMENT ? 'unclear' : 'maths'
}
