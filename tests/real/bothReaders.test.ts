import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { afterAll, it } from 'vitest'
import { labMathFiles, MathEngine } from '../../src/main/recognition/mathEngine'
import { WindowsInkEngine } from '../../src/main/recognition/windowsInk'
import { boxOf, splitLines, toRecognitionLines } from '../../src/shared/inkLogic'
import { MATH_GLYPH_PX, MATH_GLYPH_PX_CHECK, splitMathLines } from '../../src/shared/mathInk'
import { judgeWords, planPieces, type WordJudgement } from '../../src/shared/mixedNote'
import type { InkPoint, MarginNote, NotePiece, Stroke } from '../../src/shared/types'
import { report, type Unit } from './bothReadersScore'
import { inkPng } from './raster'

/**
 * Issue #11: decide text or maths by running both readers on the same ink and comparing how sure
 * each is. This collects, for pieces of real ink whose true kind is known, what Windows Ink read
 * (with alternatives and real-word flags) and what the maths model read (at the app's two image
 * sizes), so decision rules can be compared with today's judgeWords (tests/real/bothReadersScore.ts).
 *
 * Ink and where its truth comes from:
 * - plain:     real margin notes with no maths in them: every piece is text;
 * - lab:       the equation lab's samples: every piece is maths;
 * - synthetic: the mixed synthetic set (his words and his equations placed together): by stroke;
 * - linemix:   two written lines of a plain note pushed onto each other, the garbage of issue #10: text;
 * - mixed:     his real notes with maths in them, as the app left them (weak truth: the app's own split,
 *              with his corrections).
 * Pieces ("units") read by both: every span today's split calls maths; every text word it is unsure of,
 * every single letter, every non-word; a sample of sure real words (to see what asking about them
 * would break); the first line of some plain notes and every lab sample as a whole.
 *
 *   BOTH_READERS=1 npx vitest run --config vitest.real.config.ts tests/real/bothReaders.test.ts
 *
 * Not a pass/fail test. Writes lab/equation-recognition/benchmark/runs/both-readers-<time>.json and
 * prints the tables. BR_RESCORE=<run file> prints the tables of an earlier run without any model.
 * BR_LIMIT: at most this many notes per source. BR_THREADS: threads for the maths model (default 5).
 * Readings are kept in runs/both-readers-partial.json as they come, so a stopped run goes on.
 */
const RUN = process.env.BOTH_READERS === '1'
const RESCORE = process.env.BR_RESCORE
const ROOT = join(__dirname, '..', '..')
const LIB = join(process.env.USERPROFILE ?? homedir(), 'OneDrive', 'Paper Library', 'papers')
const LAB = join(ROOT, 'lab', 'equation-recognition', 'benchmark')
const RUNS = join(LAB, 'runs')
const PARTIAL = join(RUNS, 'both-readers-partial.json')
const LIMIT = Number(process.env.BR_LIMIT ?? 1e9)

type Kind = 'text' | 'math'
interface Note { id: string; source: Unit['source']; strokes: Stroke[]; truth: (strokeId: string) => Kind }

const asStroke = (pts: number[][], id: string): Stroke => ({
  id, page: 0, color: '#000', width: 1, createdAt: '', points: pts.map((p) => [p[0], p[1], p[2] ?? 0.5, p[3] ?? 0] as InkPoint)
})

function libraryNotes(): { plain: Note[]; mixed: Note[] } {
  const plain: Note[] = [], mixed: Note[] = []
  if (!existsSync(LIB)) return { plain, mixed }
  for (const paper of readdirSync(LIB)) {
    const people = join(LIB, paper, 'people')
    if (!existsSync(people)) continue
    for (const who of readdirSync(people)) {
      const dir = join(people, who)
      if (!existsSync(join(dir, 'annotations.json')) || !existsSync(join(dir, 'ink.json'))) continue
      const byId = new Map<string, Stroke>((JSON.parse(readFileSync(join(dir, 'ink.json'), 'utf8')).strokes as Stroke[]).map((s) => [s.id, s]))
      for (const n of JSON.parse(readFileSync(join(dir, 'annotations.json'), 'utf8')).marginNotes as MarginNote[]) {
        if (n.kind !== 'note' || n.input === 'typed' || n.engine?.name === 'math') continue
        const strokes = n.strokeIds.map((id) => byId.get(id)).filter((s): s is Stroke => !!s)
        if (strokes.length < 3) continue
        const id = `${paper.slice(0, 16)}/${n.id}`
        if (n.pieces?.some((p) => p.kind === 'math')) {
          const maths = new Set(n.pieces.filter((p) => p.kind === 'math').flatMap((p) => p.strokeIds))
          mixed.push({ id, source: 'mixed', strokes, truth: (s) => (maths.has(s) ? 'math' : 'text') })
        } else if (!n.text.includes('$')) plain.push({ id, source: 'plain', strokes, truth: () => 'text' })
      }
    }
  }
  return { plain, mixed }
}

function labNotes(): Note[] {
  const dir = join(LAB, 'samples')
  if (!existsSync(dir)) return []
  return readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => {
    const s = JSON.parse(readFileSync(join(dir, f), 'utf8'))
    return { id: `lab/${f.replace('.json', '')}`, source: 'lab' as const, strokes: (s.strokes as number[][][]).map((p, i) => asStroke(p, `s${i}`)), truth: () => 'math' as const }
  })
}

function syntheticNotes(): Note[] {
  const set = join(LAB, 'mixed-synthetic.json')
  if (!existsSync(set)) return []
  return (JSON.parse(readFileSync(set, 'utf8')) as { id: string; strokes: Stroke[]; kinds: Record<string, Kind> }[])
    .map((n) => ({ id: n.id, source: 'synthetic' as const, strokes: n.strokes, truth: (s: string) => n.kinds[s] ?? 'text' }))
}

/** Two written lines of a plain note, the second pushed up onto the first: what issue #9's line mixing gave Windows Ink. */
function lineMixNotes(plain: Note[]): Note[] {
  const out: Note[] = []
  for (const n of plain) {
    const lines = splitLines(n.strokes)
    if (lines.length < 2 || lines[0].length < 5 || lines[1].length < 5) continue
    const a = boxOf(lines[0].flatMap((s) => s.points)), b = boxOf(lines[1].flatMap((s) => s.points))
    const dy = (a.y0 + a.y1) / 2 + (a.y1 - a.y0) * 0.4 - (b.y0 + b.y1) / 2
    const strokes = [...lines[0], ...lines[1].map((s) => ({ ...s, points: s.points.map(([x, y, p, t]) => [x, y + dy, p, t] as InkPoint) }))]
    if (splitLines(strokes).length !== 1) continue
    out.push({ id: `mix:${n.id}`, source: 'linemix', strokes, truth: () => 'text' })
    if (out.length >= 30) break
  }
  return out
}

/** Prints the tables and writes them beside the run file, as <run>.txt. */
function tables(runFile: string, units: Unit[], notes: { id: string; source: string; words: number }[]): void {
  const lines: string[] = []
  report(units, (l) => { lines.push(l); console.log(l) }, notes)
  writeFileSync(runFile.replace(/\.json$/, '.txt'), lines.join('\n') + '\n')
}

const ink = new WindowsInkEngine(join(ROOT, 'resources', 'ink-sidecar.ps1'))
const maths = new MathEngine(labMathFiles, { port: 18097, threads: Number(process.env.BR_THREADS ?? 5) })
afterAll(() => { ink.dispose(); maths.dispose() })

it.skipIf(!RESCORE)('both readers: tables of an earlier run', () => {
  const run = JSON.parse(readFileSync(RESCORE!, 'utf8')) as { units: Unit[]; notes: { id: string; source: string; words: number }[] }
  tables(RESCORE!, run.units, run.notes)
})

it.skipIf(!RUN || !!RESCORE || process.platform !== 'win32')('both readers on real ink', async () => {
  const only = (await ink.listRecognizers()).filter((r) => /English \(United States\)|English \(US\)|Polsk|Polish/i.test(r))
  const lib = libraryNotes()
  const sources = [lib.plain, labNotes(), syntheticNotes(), lineMixNotes(lib.plain), lib.mixed].map((s) => s.slice(0, LIMIT))
  // Round robin over the sources, so a run stopped early still has some of each.
  const notes: Note[] = []
  for (let k = 0; sources.some((s) => k < s.length); k++) for (const s of sources) if (k < s.length) notes.push(s[k])

  mkdirSync(RUNS, { recursive: true })
  const cache: Record<string, { latex: string; raw: string; ms: number }> = existsSync(PARTIAL) ? JSON.parse(readFileSync(PARTIAL, 'utf8')) : {}
  let fresh = 0
  const readMaths = async (note: Note, ids: string[], glyph: number) => {
    const key = `${note.id}|${[...ids].sort().join(',')}|${glyph}`
    if (cache[key]) return cache[key]
    const byId = new Map(note.strokes.map((s) => [s.id, s]))
    const strokes = ids.map((id) => byId.get(id)).filter((s): s is Stroke => !!s)
    // As the app does: each written line of the span is read on its own.
    const lines = splitMathLines(strokes.map((s) => s.points)).map((idx) => idx.map((i) => strokes[i]))
    const out = { latex: [] as string[], raw: [] as string[], ms: 0 }
    for (const line of lines) {
      const png = inkPng(line.map((s) => s.points), glyph)
      if (!png) continue
      const r = await maths.recognize(png)
      if (!r.ok) throw new Error(r.error)
      out.latex.push(r.latex); out.raw.push(r.raw); out.ms += r.ms
    }
    cache[key] = { latex: out.latex.join(' \\\\ '), raw: out.raw.join('\n'), ms: out.ms }
    if (++fresh % 20 === 0) writeFileSync(PARTIAL, JSON.stringify(cache))
    return cache[key]
  }

  const units: Unit[] = []
  let sampled = 0, wordsTotal = 0
  const perNote: { id: string; source: string; words: number; strokes: number; inkMs: number }[] = []
  for (const [n, note] of notes.entries()) {
    const t0 = Date.now()
    const r = await ink.recognize({ lines: toRecognitionLines(note.strokes), recognizer: '', only })
    const inkMs = Date.now() - t0
    if (!r.ok || !r.words?.length) continue
    const judged = judgeWords(note.strokes, r.words)
    const plan: NotePiece[] = planPieces(judged, note.strokes) ?? []
    const flat = judged.flat()
    wordsTotal += flat.length
    perNote.push({ id: note.id, source: note.source, words: flat.length, strokes: note.strokes.length, inkMs })
    const candidatesOf = (j: WordJudgement) => { const k = r.words!.indexOf(j.word); return k >= 0 ? r.candidates[k] ?? [] : [] }
    const add = async (what: Unit['what'], today: Kind, ids: string[], words: WordJudgement[], unsure: boolean, text: string) => {
      if (ids.length === 0) return
      const share = ids.filter((id) => note.truth(id) === 'math').length / ids.length
      const first = await readMaths(note, ids, MATH_GLYPH_PX), second = await readMaths(note, ids, MATH_GLYPH_PX_CHECK)
      units.push({
        note: note.id, source: note.source, what, today, unsure, text, strokes: ids.length,
        truth: share >= 0.8 ? 'math' : share <= 0.2 ? 'text' : 'both',
        words: words.map((j) => ({ text: j.word.text, real: !!j.word.real, score: Math.round(j.score * 100) / 100, signals: j.signals, candidates: candidatesOf(j).slice(0, 5) })),
        latex: first.latex, latexCheck: second.latex, ms: first.ms, msCheck: second.ms
      })
    }
    for (const p of plan.filter((x) => x.kind === 'math')) {
      const ids = new Set(p.strokeIds)
      await add('span', 'math', p.strokeIds, flat.filter((j) => j.kind === 'math' && j.strokeIds.some((id) => ids.has(id))), !!p.unsure, p.text)
    }
    for (const j of flat.filter((x) => x.kind === 'text')) {
      const t = j.word.text.trim()
      const bare = t.replace(/^[^\p{L}\d]+|[^\p{L}\d]+$/gu, '')
      if (!bare) continue // punctuation on its own
      const letter = /^\p{L}$/u.test(bare)
      const doubtful = j.unsure || letter || !j.word.real
      // Every 8th sure real word: what asking about words that are already right would do.
      if (!doubtful && sampled++ % 8 !== 0) continue
      await add(doubtful ? 'word' : 'sure word', 'text', j.strokeIds, [j], !!j.unsure, t)
    }
    // Whole lines: every lab sample, and the first line of every 4th plain note.
    if (note.source === 'lab') await add('whole', plan.length ? 'math' : 'text', note.strokes.map((s) => s.id), flat, false, r.text)
    if (note.source === 'plain' && n % 4 === 0 && judged[0]?.length >= 3) {
      await add('whole', judged[0].some((j) => j.kind === 'math') ? 'math' : 'text', judged[0].flatMap((j) => j.strokeIds), judged[0], false, judged[0].map((j) => j.word.text).join(' '))
    }
    if (n % 10 === 0) console.log(`BR ${n + 1}/${notes.length} notes, ${units.length} units`)
  }
  writeFileSync(PARTIAL, JSON.stringify(cache))
  const file = join(RUNS, `both-readers-${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
  writeFileSync(file, JSON.stringify({ threads: Number(process.env.BR_THREADS ?? 5), notes: perNote, wordsTotal, units }, null, 1))
  console.log(`BR wrote ${file}`)
  tables(file, units, perNote)
}, 6 * 3600000)
