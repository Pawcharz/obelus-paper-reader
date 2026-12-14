import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Answer, answerFromData, answerLabel, markBadgePoint, matchAnswers, noteBadgePoint, parseAbout } from '../../src/shared/answers'
import { PaperStore } from '../../src/main/storage/paperStore'
import { parseFrontmatter } from '../../src/main/storage/frontmatter'
import { AGENT_GUIDE } from '../../src/main/agentGuide'
import type { MarginNote, Target } from '../../src/shared/types'

const answer = (over: Partial<Answer>): Answer => ({
  id: 'a1', about: { kind: 'note', id: 'm_1' }, kind: 'answer', generated_by: 'claude', created: '2026-11-29T10:00:00Z', body: 'Because.', path: '/x/a1.md', ...over
})
const note = (id: string): MarginNote => ({
  id, page: 2, box: [-200, 100, 120, 14], strokeIds: [], text: 'Why?', candidates: [], corrected: true, kind: 'question', targetIds: [], createdAt: '', updatedAt: ''
})
const mark = (id: string): Target => ({ id, kind: 'text', page: 2, rects: [[50, 300, 100, 10], [50, 312, 40, 10]], createdAt: '' })

describe('what an answer is about', () => {
  it('reads note:<id> and mark:<id>', () => {
    expect(parseAbout('note:m_abc')).toEqual({ kind: 'note', id: 'm_abc' })
    expect(parseAbout('mark:t_abc')).toEqual({ kind: 'mark', id: 't_abc' })
  })
  it('forgives spaces, capitals, and "target" for a mark', () => {
    expect(parseAbout('  Note: m_abc ')).toEqual({ kind: 'note', id: 'm_abc' })
    expect(parseAbout('target:t_abc')).toEqual({ kind: 'mark', id: 't_abc' })
  })
  it('gives nothing for anything else, rather than guessing', () => {
    for (const bad of ['', 'm_abc', 'page:3', 'note:', 'note:a b', undefined, null, 7, { note: 'm_1' }]) expect(parseAbout(bad)).toBeNull()
  })
})

describe('an answer file', () => {
  const read = (text: string, time = '2026-11-01T00:00:00.000Z') => {
    const { data, body } = parseFrontmatter(text)
    return answerFromData(data, body, 'C:\\lib\\papers\\p\\people\\me\\answers\\q-why.md', time)
  }
  it('is read from its frontmatter and Markdown', () => {
    const a = read('---\nid: a-why\nabout: note:m_1\nkind: answer\ngenerated_by: claude\ncreated: 2026-11-29T10:00:00Z\n---\n\nBecause $x^2$ grows.\n')
    expect(a).toMatchObject({ id: 'a-why', about: { kind: 'note', id: 'm_1' }, kind: 'answer', generated_by: 'claude', body: 'Because $x^2$ grows.' })
    expect(Date.parse(a.created)).toBe(Date.parse('2026-11-29T10:00:00Z'))
  })
  it('takes its id from the file name and its time from the file when it gives none', () => {
    const a = read('---\nabout: mark:t_9\nkind: comment\n---\nA remark.')
    expect(a).toMatchObject({ id: 'q-why', kind: 'comment', generated_by: '', created: '2026-11-01T00:00:00.000Z', about: { kind: 'mark', id: 't_9' } })
  })
  it('uses the file time when the written time is not a time', () => {
    expect(read('---\nabout: note:m_1\ncreated: yesterday\n---\nx').created).toBe('2026-11-01T00:00:00.000Z')
  })
  it('is kept, attached to nothing, when it has no frontmatter or broken frontmatter', () => {
    expect(read('Just text.')).toMatchObject({ about: null, body: 'Just text.', kind: 'answer' })
    expect(read('---\nabout: [note\n---\nStill shown.').about).toBeNull()
  })
})

describe('matching answers to notes and marks', () => {
  const annotations = { marginNotes: [note('m_1'), note('m_2')], targets: [mark('t_1')] }
  it('puts each answer with its note or mark, oldest first', () => {
    const later = answer({ id: 'a2', created: '2026-11-30T10:00:00Z', path: '/x/a2.md' })
    const first = answer({ id: 'a1' })
    const onMark = answer({ id: 'c1', about: { kind: 'mark', id: 't_1' }, kind: 'comment' })
    const m = matchAnswers([later, onMark, first], annotations)
    expect(m.byNote.get('m_1')?.map((a) => a.id)).toEqual(['a1', 'a2'])
    expect(m.byNote.has('m_2')).toBe(false)
    expect(m.byMark.get('t_1')?.map((a) => a.id)).toEqual(['c1'])
    expect(m.loose).toEqual([])
  })
  it('keeps an answer whose note was deleted, as loose', () => {
    const gone = answer({ id: 'a3', about: { kind: 'note', id: 'm_deleted' } })
    const m = matchAnswers([gone, answer({})], annotations)
    expect(m.loose.map((a) => a.id)).toEqual(['a3'])
    expect(m.byNote.get('m_1')).toHaveLength(1)
  })
  it('does not attach a note id to a mark, or the other way round', () => {
    const m = matchAnswers([answer({ about: { kind: 'mark', id: 'm_1' } }), answer({ id: 'b', about: { kind: 'note', id: 't_1' } })], annotations)
    expect(m.byNote.size + m.byMark.size).toBe(0)
    expect(m.loose).toHaveLength(2)
  })
  it('treats an answer about nothing, or a paper with no notes yet, as loose', () => {
    expect(matchAnswers([answer({ about: null })], annotations).loose).toHaveLength(1)
    expect(matchAnswers([answer({})], null).loose).toHaveLength(1)
  })
})

describe('showing an answer', () => {
  it('labels it with its kind, writer and day', () => {
    expect(answerLabel(answer({}))).toMatch(/^Answer · claude · .*2026/)
    expect(answerLabel(answer({ kind: 'comment', generated_by: '', created: '' }))).toBe('Comment')
  })
  it('puts the badge at the top right of a note and after the last line of a mark', () => {
    expect(noteBadgePoint(note('m_1'))).toEqual([-80, 100])
    expect(markBadgePoint(mark('t_1'))).toEqual([90, 312])
    expect(markBadgePoint({ rects: [] })).toBeNull()
  })
})

describe('answers in the library folder', () => {
  let root = ''
  let store: PaperStore
  let dir = ''
  beforeEach(async () => {
    root = await fs.mkdtemp(join(tmpdir(), 'answers-'))
    store = new PaperStore(root)
    await store.ensure('Test', 'ws')
    const entry = await store.add({ meta: { id: 'local:abc', title: 'A paper', authors: [], year: 2020, venue: '', arxiv: '', doi: '', url: '' } })
    dir = join(entry.folder, 'people', 'me', 'answers')
    await fs.mkdir(dir, { recursive: true })
  })
  afterEach(async () => { await fs.rm(root, { recursive: true, force: true }) })

  it('lists the Markdown files of the person, and only theirs', async () => {
    await fs.writeFile(join(dir, 'one.md'), '---\nabout: note:m_1\ngenerated_by: claude\n---\n\nFirst.\n')
    await fs.writeFile(join(dir, 'two.md'), 'No frontmatter.')
    await fs.writeFile(join(dir, 'notes.txt'), 'not an answer')
    const list = await store.listAnswers('local:abc', 'me')
    expect(list.map((a) => [a.id, a.about?.id ?? null, a.body])).toEqual([['one', 'm_1', 'First.'], ['two', null, 'No frontmatter.']])
    expect(list[0].path).toBe(join(dir, 'one.md'))
    expect(Number.isNaN(Date.parse(list[0].created))).toBe(false)
    expect(await store.listAnswers('local:abc', 'someone-else')).toEqual([])
  })

  it('never touches the notes file: answers are files of their own', async () => {
    await store.saveLayer('local:abc', 'me', {
      annotations: { schema: 1, paperId: 'local:abc', authorId: 'me', targets: [], marginNotes: [note('m_1')] },
      ink: { schema: 1, paperId: 'local:abc', authorId: 'me', strokes: [] }
    })
    const file = join(dir, '..', 'annotations.json')
    const before = await fs.readFile(file, 'utf8')
    await fs.writeFile(join(dir, 'one.md'), '---\nabout: note:m_1\n---\nFirst.')
    await store.listAnswers('local:abc', 'me')
    expect(await fs.readFile(file, 'utf8')).toBe(before)
  })

  it('finds a paper by words in an answer', async () => {
    await fs.writeFile(join(dir, 'one.md'), '---\nabout: note:m_1\n---\nThe zygomorphic reason.')
    expect(await store.search('zygomorphic', 'me')).toEqual(['local:abc'])
  })

  it('lets only an answer file inside the library be deleted', () => {
    const ok = join(dir, 'one.md')
    expect(store.answerPath(ok)).toBe(ok)
    expect(() => store.answerPath(join(dir, '..', 'annotations.json'))).toThrow()
    expect(() => store.answerPath(join(dir, '..', 'notes', 'n.md'))).toThrow()
    expect(() => store.answerPath(join(tmpdir(), 'people', 'me', 'answers', 'x.md'))).toThrow()
  })
})

describe('note text fixes in the library folder', () => {
  let root = ''
  let store: PaperStore
  let dir = ''
  beforeEach(async () => {
    root = await fs.mkdtemp(join(tmpdir(), 'fixes-'))
    store = new PaperStore(root)
    await store.ensure('Test', 'ws')
    const entry = await store.add({ meta: { id: 'local:abc', title: 'A paper', authors: [], year: 2020, venue: '', arxiv: '', doi: '', url: '' } })
    dir = join(entry.folder, 'people', 'me', 'fixes')
    await fs.mkdir(dir, { recursive: true })
  })
  afterEach(async () => { await fs.rm(root, { recursive: true, force: true }) })

  it('reads the note id and the whole body, lines and maths kept', async () => {
    await fs.writeFile(join(dir, 'm_1.md'), '---\nabout: note:m_1\n---\n\nPolicy network $q_\\phi(a_t | s_t)$\nsecond line\n\n')
    await fs.writeFile(join(dir, 'bad.md'), '---\nabout: mark:t_1\n---\nnot a note')
    await fs.writeFile(join(dir, 'empty.md'), '---\nabout: note:m_2\n---\n  \n')
    await fs.writeFile(join(dir, 'x.txt'), 'ignored')
    expect(await store.listNoteFixes('local:abc', 'me')).toEqual([
      { path: join(dir, 'm_1.md'), noteId: 'm_1', text: 'Policy network $q_\\phi(a_t | s_t)$\nsecond line' }
    ])
    expect(await store.listNoteFixes('local:abc', 'someone-else')).toEqual([])
  })

  it('deletes only a fix file inside the library', async () => {
    const ok = join(dir, 'm_1.md')
    await fs.writeFile(ok, '---\nabout: note:m_1\n---\nx')
    await expect(store.removeNoteFix(join(dir, '..', 'annotations.json'))).rejects.toThrow()
    await expect(store.removeNoteFix(join(tmpdir(), 'people', 'me', 'fixes', 'x.md'))).rejects.toThrow()
    await store.removeNoteFix(ok)
    expect(await store.listNoteFixes('local:abc', 'me')).toEqual([])
  })
})

describe('the agent guide', () => {
  it('says where answers go and how to attach them', () => {
    for (const part of ['people/<author-id>/answers/', 'about: note:<', 'about: mark:<']) expect(AGENT_GUIDE).toContain(part)
  })
  it('says how to correct a note text without touching annotations.json', () => {
    for (const part of ['people/<author-id>/fixes/', 'about: note:m_abc123', 'safe while the app is open']) expect(AGENT_GUIDE).toContain(part)
  })
})
