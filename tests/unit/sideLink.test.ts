import { describe, expect, it } from 'vitest'
import { noteUrl, parseSideLink, sideNoteMatches } from '../../src/renderer/reader/noteLinks'

describe('side: links', () => {
  it('reads the side note id and the note or mark to scroll to', () => {
    expect(parseSideLink('side:n-answers-1#m_mwwdho3h2vtmp9p2')).toEqual({ id: 'n-answers-1', anchor: 'm_mwwdho3h2vtmp9p2' })
    expect(parseSideLink('side:n-answers-1#note:m_abc')).toEqual({ id: 'n-answers-1', anchor: 'm_abc' })
    expect(parseSideLink('side:n-answers-1#mark:t_abc')).toEqual({ id: 'n-answers-1', anchor: 't_abc' })
    expect(parseSideLink('SIDE:answers')).toEqual({ id: 'answers', anchor: '' })
  })

  it('refuses a link without an id', () => {
    expect(parseSideLink('side:')).toBeNull()
    expect(parseSideLink('side:#m_abc')).toBeNull()
  })

  it('is kept by the Markdown renderer', () => {
    expect(noteUrl('side:n-answers-1#m_abc')).toBe('side:n-answers-1#m_abc')
  })

  it('matches a side note by its id or its file name', () => {
    const n = { id: 'n-answers-1', path: 'C:\\lib\\papers\\x\\people\\me\\notes\\answers.md' }
    expect(sideNoteMatches(n, 'n-answers-1')).toBe(true)
    expect(sideNoteMatches(n, 'answers')).toBe(true)
    expect(sideNoteMatches(n, 'start-here')).toBe(false)
  })
})
