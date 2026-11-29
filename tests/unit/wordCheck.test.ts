import { describe, expect, it } from 'vitest'
import { acceptedAnswer, applyWordFixes, bareWord, doubtfulWords, isFtTwin, wordQuestion } from '../../src/shared/wordCheck'
import { WordChecker } from '../../src/main/recognition/wordChecker'
import type { NotePiece, RecognizedWord } from '../../src/shared/types'

const w = (text: string, real: boolean, x = 0): RecognizedWord => ({ line: 0, text, real, box: [x, 0, 40, 12] })
const DICTIONARY = new Set(['After', 'after', 'random', 'efficient', 'committed', 'the', 'density', 'fitted', 'defines', 'Exactly', 'exactly', 'thinking'])
const isWord = (x: string) => DICTIONARY.has(x)

describe('which words get a second opinion', () => {
  it('words read as letters that are not real words, four letters or more', () => {
    const words = [w('Atter', false), w('8th', false), w('steps,', true), w('(rendom)', false), w('te', false), w('A3C', false), w('p(x)=1', false), w('elticient.', false), w("I'm", false)]
    expect(doubtfulWords(words).map((d) => [d.index, d.word])).toEqual([[0, 'Atter'], [3, 'rendom'], [7, 'elticient']])
  })
  it('also a real word the paper never uses, when the paper uses its f/t twin', () => {
    // Windows knows "atter" and "trames" as words; the paper says "after" and "frames".
    const paper = new Set(['after', 'frames', 'it', 'if', 'of'])
    const words = [w('Atter', true), w('trames', true), w('it', true), w('After', true), w('ot', true), w('tuck', true)]
    const alts = [['Atter', 'Alter', 'After'], ['trames', 'frames'], ['it', 'if'], ['After', 'Atter'], ['ot', 'of'], ['tuck', 'fuck']]
    expect(doubtfulWords(words, alts, (x) => paper.has(x))).toEqual([
      { index: 0, word: 'Atter', box: [0, 0, 40, 12], twin: 'After' },
      { index: 1, word: 'trames', box: [0, 0, 40, 12], twin: 'frames' },
      // "it"/"if" are both the paper's words, and "After" is one: left alone. "ot" is short, but has a twin.
      { index: 4, word: 'ot', box: [0, 0, 40, 12], twin: 'of' }
    ])
    expect(isFtTwin('it', 'if')).toBe(true)
    expect(isFtTwin('of', 'or')).toBe(false)
  })
  it('asks about a few words of a note at most, and needs to know where the word is', () => {
    expect(doubtfulWords(Array.from({ length: 20 }, () => w('rendom', false)))).toHaveLength(8)
    expect(doubtfulWords([{ line: 0, text: 'rendom', real: false }])).toEqual([])
  })
  it('puts the word and its alternatives to the model', () => {
    expect(wordQuestion('Atter', ['Atter', 'After', 'Alter', '4tter', 'Otter', 'Utter', 'Atte'])).toContain('"Atter", "After", "Alter", "Otter", "Utter"')
  })
})

describe('which answers are taken', () => {
  it('a real word close to what was read, with the capital it was written with', () => {
    expect(acceptedAnswer('Atter', 'After', isWord)).toBe('After')
    expect(acceptedAnswer('rendom', 'random.', isWord)).toBe('random')
    expect(acceptedAnswer('elticient', '"efficient"', isWord)).toBe('efficient')
    expect(acceptedAnswer('Exectly', 'exactly', isWord)).toBe('Exactly')
    expect(acceptedAnswer('thinking-vandom', 'thinking-random', isWord)).toBe('thinking-random')
  })
  it('not a non-word, the same word, a far guess, or more than a word', () => {
    expect(acceptedAnswer('metwon', 'networ', isWord)).toBeNull()
    expect(acceptedAnswer('tited', 'lited', isWord)).toBeNull()
    expect(acceptedAnswer('Atter', 'atter', isWord)).toBeNull()
    expect(acceptedAnswer('gaassicn', 'density', isWord)).toBeNull()
    expect(acceptedAnswer('rendom', '', isWord)).toBeNull()
    expect(acceptedAnswer('rendom', 'x^2', isWord)).toBeNull()
  })
})

describe('putting checked words into a note', () => {
  it('replaces the word where it stands, punctuation and line breaks kept', () => {
    const note = { text: 'cached.\nAtter 8th steps, (rendom) pose', candidates: [['cached.'], ['Atter', 'After'], ['8th'], ['steps,'], ['(rendom)'], ['pose']] }
    const out = applyWordFixes(note, [{ from: 'Atter', to: 'After' }, { from: 'rendom', to: 'random' }])
    expect(out.text).toBe('cached.\nAfter 8th steps, (random) pose')
    expect(out.applied).toBe(2)
    // What Windows read stays among the alternatives.
    expect(out.candidates[1]).toEqual(['After', 'Atter', 'After'])
    expect(out.candidates[4]).toEqual(['(random)', '(rendom)'])
  })
  it('changes the text pieces of a note with maths too, never its maths', () => {
    const pieces: NotePiece[] = [{ kind: 'text', text: 'Atter', strokeIds: ['a'] }, { kind: 'math', text: 'x^2', strokeIds: ['b'] }]
    const out = applyWordFixes({ text: 'Atter $x^2$', candidates: [], pieces }, [{ from: 'Atter', to: 'After' }])
    expect(out.text).toBe('After $x^2$')
    expect(out.pieces).toEqual([{ kind: 'text', text: 'After', strokeIds: ['a'] }, { kind: 'math', text: 'x^2', strokeIds: ['b'] }])
  })
  it('skips a word that is no longer in the text', () => {
    const out = applyWordFixes({ text: 'After all', candidates: [] }, [{ from: 'Atter', to: 'After' }])
    expect(out).toMatchObject({ text: 'After all', applied: 0 })
    expect(bareWord('(rendom).')).toBe('rendom')
  })
})

describe('the checker', () => {
  // One stroke inside each word's box; the "model" answers by which picture it is shown.
  const lines = [[[5, 2, 30, 10], [105, 2, 130, 10]]]
  const words = [{ index: 0, word: 'Atter', box: [0, 0, 40, 12] as [number, number, number, number] }, { index: 3, word: 'metwon', box: [100, 0, 40, 12] as [number, number, number, number] }]
  const reader = (answers: string[], calls: string[] = []) => ({
    calls,
    readImage: async (_png: string, _keep: boolean, ask: { prompt: string }) => {
      calls.push(ask.prompt)
      return { ok: true, text: '', raw: answers[(calls.length - 1) % answers.length], ms: 5 }
    }
  })
  const spell = async (list: string[]) => new Set(list.filter(isWord))
  it('asks about each word and keeps the answers that are real words', async () => {
    const r = reader(['After', 'networ'])
    const fixes = await new WordChecker(r, spell).check(lines, words, [['Atter', 'After'], ['metwon']], [])
    expect(fixes.map((f) => [f.index, f.from, f.to])).toEqual([[0, 'Atter', 'After']])
    expect(r.calls).toHaveLength(2)
    expect(r.calls[0]).toContain('"Atter", "After"')
  })
  it('takes a word found in the paper for a real word', async () => {
    const fixes = await new WordChecker(reader(['After', 'meteor']), spell).check(lines, words, [[], []], ['meteor'])
    expect(fixes.map((f) => f.to)).toEqual(['After', 'meteor'])
    // "network" is three letters from "metwon": too far to take on the model's word alone.
    expect(await new WordChecker(reader(['After', 'network']), spell).check(lines, words, [[], []], ['network'])).toHaveLength(1)
  })
  it('a word with a twin is a choice between the two, and only the twin can replace it', async () => {
    const twin = [{ ...words[0], twin: 'after' }]
    const r = reader(['after'])
    expect((await new WordChecker(r, spell).check(lines, twin, [['Atter', 'Alter', 'After']], [])).map((f) => f.to)).toEqual(['After'])
    expect(r.calls[0]).toContain('It is one of: "Atter", "after".')
    // The model keeps the word, or says something else: the word stays.
    expect(await new WordChecker(reader(['Atter']), spell).check(lines, twin, [[]], [])).toEqual([])
    expect(await new WordChecker(reader(['Alter']), spell).check(lines, twin, [[]], [])).toEqual([])
  })
  it('asks about the same picture only once', async () => {
    const r = reader(['After', 'networ'])
    const checker = new WordChecker(r, spell)
    await checker.check(lines, words, [[], []], [])
    await checker.check(lines, words, [[], []], [])
    expect(r.calls).toHaveLength(2)
  })
  it('gives nothing when the model is not there', async () => {
    const missing = { readImage: async () => ({ ok: false, text: '', raw: '', ms: 0, missing: true }) }
    expect(await new WordChecker(missing, spell).check(lines, words, [[], []], [])).toEqual([])
  })
})
