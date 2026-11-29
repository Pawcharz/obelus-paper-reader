import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { afterAll, it } from 'vitest'
import { textLinePng, VlmEngine } from '../../src/main/recognition/vlmEngine'
import { WindowsInkEngine } from '../../src/main/recognition/windowsInk'
import { boxOf, clusterBox, toRecognitionLines } from '../../src/shared/inkLogic'
import { editDistance } from '../../src/shared/mathInk'
import type { MarginNote, Stroke } from '../../src/shared/types'

/**
 * A second opinion on the words Windows Ink is likely to have misread: would the local handwriting
 * model (the Linux reader), shown only that word and the candidates, pick better? Windows Ink gives
 * no confidence, so a word is "doubtful" when
 * - it is not a real word (not in the dictionary), or
 * - one of its alternatives is its f/t twin ("it"/"if", "of"/"ot"), the writer's known confusion.
 * Not a pass/fail test: it prints numbers and writes lab/text-recognition/runs/second-opinion-*.json.
 *
 *   SECOND_OPINION=1 npx vitest run --config vitest.real.config.ts tests/real/secondOpinion.test.ts
 *
 * SO_LIMIT: at most this many notes. SO_THREADS: threads for the model (default 6).
 */
const RUN = process.env.SECOND_OPINION === '1'
const ROOT = join(__dirname, '..', '..')
const LIB = join(process.env.USERPROFILE ?? homedir(), 'OneDrive', 'Paper Library', 'papers')
const ENGLISH = 'Microsoft English (US) Handwriting Recognizer'
const LIMIT = Number(process.env.SO_LIMIT ?? 1e9)

interface Item { id: string; strokes: Stroke[]; truth: string; sure: boolean }

function notes(): Item[] {
  const out: Item[] = []
  if (existsSync(LIB)) {
    for (const paper of readdirSync(LIB)) {
      const people = join(LIB, paper, 'people')
      if (!existsSync(people)) continue
      for (const who of readdirSync(people)) {
        const dir = join(people, who)
        if (!existsSync(join(dir, 'annotations.json')) || !existsSync(join(dir, 'ink.json'))) continue
        const byId = new Map<string, Stroke>((JSON.parse(readFileSync(join(dir, 'ink.json'), 'utf8')).strokes as Stroke[]).map((s) => [s.id, s]))
        for (const n of JSON.parse(readFileSync(join(dir, 'annotations.json'), 'utf8')).marginNotes as MarginNote[]) {
          if (n.kind !== 'note' || n.input === 'typed' || n.math || !n.text.trim()) continue
          const strokes = n.strokeIds.map((id) => byId.get(id)).filter((s): s is Stroke => !!s)
          // Text typed over by hand is the truth; text left as read is taken as right, which it mostly is.
          if (strokes.length) out.push({ id: `${paper.slice(0, 24)}/${n.id}`, strokes, truth: n.text, sure: n.corrected })
        }
      }
    }
  }
  const fixture = join(ROOT, 'tests', 'fixtures', 'real-notes-grouping.json')
  if (existsSync(fixture)) {
    for (const e of JSON.parse(readFileSync(fixture, 'utf8')) as { note: string; lines?: string[]; strokes: Stroke[] }[]) {
      if (e.lines?.length) out.push({ id: `26nov/${e.note}`, strokes: e.strokes.map((s) => ({ ...s, color: '', width: 1 })), truth: e.lines.join('\n'), sure: true })
    }
  }
  return out
}

const bare = (w: string): string => w.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '')
const isTwin = (a: string, b: string): boolean => {
  const [x, y] = [a.toLowerCase(), b.toLowerCase()]
  return x !== y && x.length === y.length && x.replace(/[tf]/g, '#') === y.replace(/[tf]/g, '#')
}

/** Pairs each read word with the true word it stands for, by the cheapest alignment of the two word lists. */
function align(read: string[], truth: string[]): (string | null)[] {
  const cost = (a: string, b: string) => editDistance(a.toLowerCase(), b.toLowerCase()) / Math.max(a.length, b.length, 1)
  const d = Array.from({ length: read.length + 1 }, (_, i) => Array.from({ length: truth.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)))
  for (let i = 1; i <= read.length; i++) for (let j = 1; j <= truth.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost(read[i - 1], truth[j - 1]))
  const out: (string | null)[] = new Array(read.length).fill(null)
  for (let i = read.length, j = truth.length; i > 0 && j > 0;) {
    const c = cost(read[i - 1], truth[j - 1])
    if (d[i][j] === d[i - 1][j - 1] + c) { if (c <= 0.5) out[i - 1] = truth[j - 1]; i--; j-- } else if (d[i][j] === d[i - 1][j] + 1) i--
    else j--
  }
  return out
}

const ink = new WindowsInkEngine(join(ROOT, 'resources', 'ink-sidecar.ps1'))
const vlm = new VlmEngine({ port: 18092, threads: Number(process.env.SO_THREADS ?? 6) })
afterAll(() => { ink.dispose(); vlm.dispose() })

it.skipIf(!RUN || !vlm.available())('second opinion on doubtful words', async () => {
  const items = notes().slice(0, LIMIT)
  const rows: Record<string, unknown>[] = []
  let words = 0, twins = 0, nonWords = 0, both = 0
  const ms: number[] = []
  for (const item of items) {
    const b = clusterBox(item.strokes)
    const r = await ink.recognize({ lines: toRecognitionLines(item.strokes), recognizer: ENGLISH })
    if (!r.ok || !r.words?.length) continue
    const read = r.words.map((w) => w.text)
    const truth = align(read.map(bare), item.truth.replace(/\$[^$]*\$/g, ' ').split(/\s+/).map(bare).filter(Boolean))
    for (const [k, w] of r.words.entries()) {
      const top = bare(w.text)
      if (!/^\p{L}[\p{L}'’-]*$/u.test(top) || top.length < 2) continue
      words++
      const alts = (r.candidates[k] ?? []).map(bare).filter((a) => a && a !== top)
      const twin = alts.filter((a) => isTwin(a, top))
      const nonWord = !w.real
      if (twin.length) twins++
      if (nonWord) nonWords++
      if (twin.length && nonWord) both++
      if (!twin.length && !nonWord) continue
      // The choice put to the model: the word read and its twins, or for a non-word its first alternatives.
      const choices = [...new Set([top, ...twin, ...(nonWord ? alts.filter((a) => /^\p{L}[\p{L}'’-]*$/u.test(a)).slice(0, 4) : [])])]
      if (choices.length < 2 || !w.box) continue
      const [bx, by, bw, bh] = w.box
      const own = item.strokes.filter((s) => {
        const sb = boxOf(s.points)
        const cx = (sb.x0 + sb.x1) / 2 - b.x0, cy = (sb.y0 + sb.y1) / 2 - b.y0
        return cx >= bx - 1 && cx <= bx + bw + 1 && cy >= by - 1 && cy <= by + bh + 1
      })
      const png = own.length ? textLinePng(own.map((s) => s.points), 32) : null
      if (!png) continue
      const list = choices.map((c) => `"${c}"`).join(', ')
      const line = r.words.filter((x) => x.line === w.line).map((x) => (x === w ? '____' : x.text)).join(' ')
      const prompts = {
        word: `This is one handwritten English word. It is one of: ${list}. Which one is written? Answer with that word only.`,
        context: `This is one handwritten English word, the missing word in: "${line}". It is one of: ${list}. Which one is written? Answer with that word only.`
      }
      const pick: Record<string, string> = {}
      for (const [name, prompt] of Object.entries(prompts)) {
        const a = await vlm.readImage(png, false, { prompt, maxTokens: 12 })
        if (!a.ok) throw new Error(a.error)
        ms.push(a.ms)
        const said = bare(a.raw.split(/\s+/)[0] ?? '').toLowerCase()
        pick[name] = choices.find((c) => c.toLowerCase() === said) ?? `?${a.raw.slice(0, 20)}`
      }
      const t = truth[k]
      rows.push({ note: item.id, sure: item.sure, read: top, truth: t, rule: twin.length ? (nonWord ? 'twin+nonword' : 'twin') : 'nonword', choices, ...pick })
    }
  }
  const eq = (a: unknown, b: unknown) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase()
  const score = (set: Record<string, unknown>[], who: 'read' | 'word' | 'context') => set.filter((x) => eq(x[who], x.truth)).length
  const report = (name: string, set: Record<string, unknown>[]) => {
    const known = set.filter((x) => typeof x.truth === 'string')
    const fixes = (who: 'word' | 'context') => known.filter((x) => !eq(x.read, x.truth) && eq(x[who], x.truth)).length
    const harms = (who: 'word' | 'context') => known.filter((x) => eq(x.read, x.truth) && !eq(x[who], x.truth)).length
    console.log(`SO ${name}: asked ${set.length}, truth known ${known.length} | right: Windows Ink ${score(known, 'read')}, model (word only) ${score(known, 'word')}, model (with sentence) ${score(known, 'context')} | word only: fixed ${fixes('word')}, broke ${harms('word')} | with sentence: fixed ${fixes('context')}, broke ${harms('context')}`)
  }
  ms.sort((p, q) => p - q)
  console.log(`SO notes ${items.length}, words ${words}; doubtful: f/t twin ${twins}, not a word ${nonWords}, both ${both}, either ${twins + nonWords - both} (${(((twins + nonWords - both) / Math.max(words, 1)) * 100).toFixed(1)} %)`)
  console.log(`SO time per question: median ${ms[Math.floor(ms.length / 2)]} ms, mean ${Math.round(ms.reduce((p, q) => p + q, 0) / Math.max(ms.length, 1))} ms, max ${ms[ms.length - 1]} ms`)
  report('all', rows)
  report('typed-over notes (true text)', rows.filter((x) => x.sure))
  report('notes left as read', rows.filter((x) => !x.sure))
  report('f/t twins only', rows.filter((x) => String(x.rule).startsWith('twin')))
  report('non-words only', rows.filter((x) => x.rule === 'nonword'))
  for (const x of rows.filter((x) => !eq(x.read, x.truth) || !eq(x.word, x.truth) || !eq(x.context, x.truth))) {
    console.log(`SO   ${x.sure ? 'T' : ' '} ${x.rule}: Ink "${x.read}" | word "${x.word}" | sentence "${x.context}" | truth "${x.truth}"`)
  }
  const dir = join(ROOT, 'lab', 'text-recognition', 'runs')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, `second-opinion-${new Date().toISOString().replace(/[:.]/g, '-')}.json`), JSON.stringify({ words, twins, nonWords, both, ms, rows }, null, 1))
}, 3600000)
