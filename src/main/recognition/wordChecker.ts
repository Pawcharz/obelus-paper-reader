import { createHash } from 'node:crypto'
import { acceptedAnswer, bareWord, DoubtfulWord, matchCapital, wordQuestion } from '../../shared/wordCheck'
import { textLinePng, VlmReading } from './vlmEngine'

export interface WordFix {
  index: number
  from: string
  to: string
  ms: number
}

/** What the checker needs of the handwriting model: one picture, one question. */
export interface WordReader {
  readImage(image: string, keepLines: boolean, ask: { prompt: string; maxTokens?: number }): Promise<VlmReading>
}

/** Height of a typical stroke in a word's picture: larger than in a line's, since it is one word. */
const WORD_STROKE_PX = 32

/**
 * Asks the local handwriting model about words the text reader could not read (see
 * shared/wordCheck.ts). Each word's own strokes are drawn as a small picture; the answer is kept for
 * that picture, so a note read again as more is written into it asks nothing twice.
 */
export class WordChecker {
  private readonly answers = new Map<string, string>()

  constructor(private readonly reader: WordReader, private readonly spell: (words: string[]) => Promise<Set<string>>) {}

  /**
   * `lines` are the note's strokes as given to the text reader (flat x, y, … per stroke), in the
   * units of the words' boxes. `alternatives[i]` are the other readings of words[i].
   * Returns the words to replace; an empty list when the model is missing or says nothing useful.
   */
  async check(lines: number[][][], words: DoubtfulWord[], alternatives: string[][], vocabulary: string[]): Promise<WordFix[]> {
    const strokes = lines.flat().map((s) => {
      const pts: [number, number][] = []
      for (let i = 0; i + 1 < s.length; i += 2) pts.push([s[i], s[i + 1]])
      return pts
    })
    const asked: { w: DoubtfulWord; said: string; ms: number }[] = []
    for (const [k, w] of words.entries()) {
      const [bx, by, bw, bh] = w.box
      const own = strokes.filter((pts) => {
        if (pts.length === 0) return false
        const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1])
        const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2
        return cx >= bx - 1 && cx <= bx + bw + 1 && cy >= by - 1 && cy <= by + bh + 1
      })
      const png = own.length ? textLinePng(own, WORD_STROKE_PX) : null
      if (!png) continue
      // A word with a twin is a choice between the two; any other, among its alternatives.
      const prompt = wordQuestion(w.word, w.twin ? [w.twin] : alternatives[k] ?? [])
      const key = createHash('sha1').update(png).update(prompt).digest('hex')
      const known = this.answers.get(key)
      if (known !== undefined) { asked.push({ w, said: known, ms: 0 }); continue }
      const r = await this.reader.readImage(png, false, { prompt, maxTokens: 12 })
      // The model is not there, or failed: nothing is checked, and nothing is said about it.
      if (!r.ok) return []
      if (this.answers.size > 2000) this.answers.clear()
      this.answers.set(key, r.raw)
      asked.push({ w, said: r.raw, ms: r.ms })
    }
    if (asked.length === 0) return []
    const candidates = [...new Set(asked.flatMap((a) => (a.said.trim().split(/\s+/)[0] ?? '').replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '').split('-')).filter(Boolean))]
    const valid = await this.spell([...candidates, ...candidates.map((c) => c.toLowerCase())]).catch(() => new Set<string>())
    const paper = new Set(vocabulary)
    const isWord = (x: string) => valid.has(x) || paper.has(x.toLowerCase())
    const fixes: WordFix[] = []
    for (const a of asked) {
      // Only its twin may replace a word that has one; any other answer keeps the word.
      const said = bareWord(a.said.trim().split(/\s+/)[0] ?? '')
      const to = a.w.twin
        ? (said.toLowerCase() === a.w.twin.toLowerCase() ? matchCapital(a.w.word, a.w.twin) : null)
        : acceptedAnswer(a.w.word, a.said, isWord)
      if (to) fixes.push({ index: a.w.index, from: a.w.word, to, ms: a.ms })
    }
    return fixes
  }
}
