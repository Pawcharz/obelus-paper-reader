import { editDistance } from './mathInk'
import type { NotePiece, RecognizedWord, Rect } from './types'

/**
 * A second opinion on words the text reader could not read. Windows Ink gives no confidence, but a
 * word that is not in the dictionary (nor in the paper) is almost surely misread: "Atter", "rendom",
 * "elticient". Those words alone are shown to the local handwriting model, one small picture each,
 * and its answer is taken only when it is a real word close to what was read.
 *
 * Measured on 136 notes (27 Nov 2026, lab/text-recognition): 5 % of words are such non-words, a
 * check takes about 1.5 s on a laptop CPU, and most answers that are real words are right. Words
 * that are real but wrong ("it" for "if") are left alone: asked about those, the model did more harm
 * than good.
 */

export interface DoubtfulWord {
  /** Position among the recognized words. */
  index: number
  /** The word without the punctuation round it. */
  word: string
  box: Rect
  /** Set for a real word the paper never uses whose f/t twin it does use: the only word that may replace it. */
  twin?: string
}

/** The word inside a token: no brackets, quotes or sentence marks round it. */
export function bareWord(token: string): string {
  return token.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '')
}

const LETTERS = /^\p{L}[\p{L}'’-]*$/u

/** Whether two words differ only in "f" written for "t" or "t" for "f": "Atter"/"After", "it"/"if". */
export function isFtTwin(a: string, b: string): boolean {
  const [x, y] = [a.toLowerCase(), b.toLowerCase()]
  return x !== y && x.length === y.length && x.replace(/[tf]/g, '#') === y.replace(/[tf]/g, '#')
}

/**
 * The words worth a second opinion, at most `max`: read as letters, and
 * - not a real word, four letters or more; or
 * - a real word that the paper never uses, while its f/t twin among the alternatives
 *   (`alternatives[i]` for words[i]) is a word of the paper: "Atter" where the paper says "after",
 *   "trames" where it says "frames". The spell checker cannot tell these: it knows "atter" and
 *   "trames" as words. Such a word carries `twin`, and only that twin can take its place.
 *   Two words the paper both uses ("it"/"if") are left alone.
 */
export function doubtfulWords(words: RecognizedWord[], alternatives: string[][] = [], inPaper: (w: string) => boolean = () => false, max = 8): DoubtfulWord[] {
  const out: DoubtfulWord[] = []
  for (const [index, w] of words.entries()) {
    const word = bareWord(w.text)
    // A token with digits or symbols inside is maths or a name ("A3C", "p(x)"), not a misread word.
    if (!w.box || word.length < 2 || !LETTERS.test(word) || !LETTERS.test(w.text.replace(/^[("'“‘]+|[)"'”’.,;:!?]+$/gu, ''))) continue
    const twin = inPaper(word.toLowerCase())
      ? undefined
      : (alternatives[index] ?? []).map(bareWord).find((a) => isFtTwin(a, word) && inPaper(a.toLowerCase()))
    if (twin) out.push({ index, word, box: w.box, twin })
    else if (!w.real && word.length >= 4) out.push({ index, word, box: w.box })
    if (out.length >= max) break
  }
  return out
}

/** The question put to the model with the word's picture: the measured wording. */
export function wordQuestion(word: string, alternatives: string[]): string {
  // Alternatives with digits or symbols in them ("4tter") are not words to choose from.
  const plain = alternatives.map((a) => a.replace(/^[("'“‘]+|[)"'”’.,;:!?]+$/gu, '')).filter((a) => LETTERS.test(a))
  const choices = [...new Set([word, ...plain])].slice(0, 5)
  return `This is one handwritten English word. It is one of: ${choices.map((c) => `"${c}"`).join(', ')}. Which one is written? Answer with that word only.`
}

/**
 * The model's answer as a replacement for the word read, or null to keep the word. Taken only when
 * it is one word, different from what was read, a real word, and close to the reading: a model
 * asked about a scrawl must not put a word of its own there.
 */
export function acceptedAnswer(read: string, answer: string, isWord: (w: string) => boolean): string | null {
  const said = bareWord(answer.trim().split(/\s+/)[0] ?? '')
  if (!said || !LETTERS.test(said) || said.toLowerCase() === read.toLowerCase()) return null
  if (editDistance(said.toLowerCase(), read.toLowerCase()) > Math.max(2, Math.round(read.length * 0.4))) return null
  if (!said.split(/[-]/).every((part) => part.length > 0 && (isWord(part) || isWord(part.toLowerCase())))) return null
  return matchCapital(read, said)
}

/** The word with the capital it was written with: "after" for "Atter" is "After". */
export function matchCapital(read: string, word: string): string {
  return /^\p{Lu}/u.test(read) && !/^\p{Lu}/u.test(word) ? word[0].toUpperCase() + word.slice(1) : word
}

/** Puts `to` in place of the word `from` inside a token, keeping the punctuation round it. */
function swapIn(token: string, from: string, to: string): string | null {
  if (bareWord(token) !== from) return null
  const at = token.indexOf(from)
  return at < 0 ? null : token.slice(0, at) + to + token.slice(at + from.length)
}

/**
 * A note's text, word alternatives and pieces with the checked words put in. Each word is replaced
 * once, where it stands as a word; the reading it replaces stays first among its alternatives. Words
 * that are no longer in the text (it was read again, or the word became part of a formula) are skipped.
 */
export function applyWordFixes<T extends { text: string; candidates: string[][]; pieces?: NotePiece[] }>(
  note: T,
  fixes: { from: string; to: string }[]
): { text: string; candidates: string[][]; pieces?: NotePiece[]; applied: number } {
  let text = note.text
  let candidates = note.candidates
  let pieces = note.pieces
  let applied = 0
  for (const { from, to } of fixes) {
    // Tokens are told apart by spaces and line breaks, which stay as they are.
    const parts = text.split(/(\s+)/)
    const k = parts.findIndex((p) => swapIn(p, from, to) !== null)
    if (k < 0) continue
    parts[k] = swapIn(parts[k], from, to)!
    text = parts.join('')
    applied++
    const c = candidates.findIndex((alts) => alts.length > 0 && bareWord(alts[0]) === from)
    if (c >= 0) candidates = candidates.map((alts, i) => (i === c ? [swapIn(alts[0], from, to)!, ...alts] : alts))
    if (pieces) {
      const p = pieces.findIndex((x) => x.kind === 'text' && swapIn(x.text, from, to) !== null)
      if (p >= 0) pieces = pieces.map((x, i) => (i === p ? { ...x, text: swapIn(x.text, from, to)! } : x))
    }
  }
  return { text, candidates, ...(pieces ? { pieces } : {}), applied }
}
