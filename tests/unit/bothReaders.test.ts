import { describe, expect, it } from 'vitest'
import { mathReadingKind, readingsAgreement, spelledOut } from '../../src/shared/bothReaders'

// Readings the maths model really gave for real handwritten ink.
describe('what the maths model read: words, maths or unclear', () => {
  it('words spelled out letter by letter are words', () => {
    expect(mathReadingKind('G o o d', 'G o o d')).toBe('words')
    expect(mathReadingKind('r e l a t e d', 'r e l a t e d')).toBe('words')
    // The two readings need not agree, as long as both are letters.
    expect(mathReadingKind('k n o w n e w a t e d i t', 'k n o w c r e a t e d i t')).toBe('words')
    expect(mathReadingKind('t h e y g e n m e n t i o n e d i t .', 't h e y w o u l d m e n t i o n e d i t .')).toBe('words')
  })
  it('a lone letter with no script, and a name with digits, are words (issue #10: "C", "d", "A3C")', () => {
    expect(mathReadingKind('c', 'c')).toBe('words')
    expect(mathReadingKind('d', 'd')).toBe('words')
    expect(mathReadingKind('A 3 C', 'A 3 C')).toBe('words')
  })
  it('formulas are maths', () => {
    expect(mathReadingKind('F = m a', 'F = m a')).toBe('maths')
    expect(mathReadingKind('\\ln ( x )', '\\ln ( x )')).toBe('maths')
    expect(mathReadingKind('x ^ { 2 }', 'x ^ { 2 }')).toBe('maths')
    expect(mathReadingKind('n !', 'n !')).toBe('maths')
    expect(mathReadingKind('\\infty', '\\infty')).toBe('maths')
    expect(mathReadingKind('3 2', '3 2')).toBe('maths')
    // The readings differ in places, as they often do in long formulas: still maths.
    expect(mathReadingKind('p _ { d } ( O _ { t : T } | a _ { t : T } )', 'p _ { d } ( o _ { 1 : T } | a _ { 1 : T } )')).toBe('maths')
    expect(mathReadingKind('| ( s _ { t } ; s _ { t - d } ) |', '1 ( s _ { t } ; s _ { t - d } )')).toBe('maths')
  })
  it('one reading in letters and one with a script is still maths when they mostly agree', () => {
    expect(mathReadingKind('x y', 'x _ { y }')).toBe('maths')
  })
  it('two readings with little in common are unclear (garbage: two written lines on each other)', () => {
    expect(mathReadingKind('\\forall x \\in D , \\exists t s', 'i k ( d ) c t s')).toBe('unclear')
    expect(mathReadingKind('\\phi \\psi \\theta \\zeta t', '\\phi _ { \\rho \\sigma \\tau } = 0')).toBe('unclear')
    expect(mathReadingKind('f ( m g )', 'f i n i e w g')).toBe('unclear')
  })
  it('an empty reading is unclear', () => {
    expect(mathReadingKind('', 'x')).toBe('unclear')
    expect(mathReadingKind('x = 1', '')).toBe('unclear')
  })
})

describe('agreement of two readings', () => {
  it('is 1 for the same reading, braces aside, and 0 for nothing shared', () => {
    expect(readingsAgreement('x ^ { 2 }', 'x ^ 2')).toBe(1)
    expect(readingsAgreement('a b', 'c d')).toBe(0)
    expect(readingsAgreement('a b c d', 'a b c e')).toBe(0.75)
  })
})

describe('spelled out', () => {
  it('letters, digits and sentence marks only, with at least one letter', () => {
    expect(spelledOut('E x p l a i n .')).toBe(true)
    expect(spelledOut('8 t h')).toBe(true)
    expect(spelledOut('3 2')).toBe(false)
    expect(spelledOut('x = 1')).toBe(false)
    expect(spelledOut('\\tau')).toBe(false)
    expect(spelledOut('')).toBe(false)
  })
})
