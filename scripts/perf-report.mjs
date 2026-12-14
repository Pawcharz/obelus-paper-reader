#!/usr/bin/env node
/**
 * Reads the performance log (<userData>/logs/perf-*.jsonl, written by renderer/perf.ts and the
 * main process) and writes perf-report.md next to it: frame rate per activity, slow stretches and
 * what filled them, whether a model was running, and automatic flags for what got slow or slower.
 *
 *   node scripts/perf-report.mjs [--days 7] [--dir <log folder>]
 *
 * The Electron binary works as Node too: set ELECTRON_RUN_AS_NODE=1 and run it with this file.
 */
import { promises as fs } from 'node:fs'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'

const DAY = 86_400_000

export function localDay(ms) {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export async function loadRecords(dir, days, now = Date.now()) {
  const names = (await fs.readdir(dir).catch(() => [])).filter((n) => /^perf-\d{4}-\d{2}-\d{2}\.jsonl$/.test(n))
  const from = localDay(now - (days - 1) * DAY)
  const out = []
  for (const n of names.sort()) {
    if (n.slice(5, 15) < from) continue
    for (const line of (await fs.readFile(join(dir, n), 'utf8')).split('\n')) {
      if (!line.trim()) continue
      try { out.push(JSON.parse(line)) } catch { /* a line cut short by a crash */ }
    }
  }
  return out
}

/** Frame counts per activity, merged over the given 'frames' records. */
export function frameTable(records) {
  const by = new Map()
  for (const r of records) {
    if (r.type !== 'frames') continue
    const a = by.get(r.activity) ?? { activity: r.activity, seconds: 0, frames: 0, dropped: 0, p95s: [], max: 0, refresh: [] }
    a.seconds += r.seconds
    a.frames += r.frames
    a.dropped += r.dropped
    a.p95s.push([r.p95, r.frames])
    a.max = Math.max(a.max, r.max)
    a.refresh.push(r.refreshMs)
    by.set(r.activity, a)
  }
  return [...by.values()].map((a) => {
    // The p95 of the merged minutes, weighted by frames: close enough for a report.
    const sorted = a.p95s.sort((x, y) => x[0] - y[0])
    let acc = 0
    let p95 = 0
    for (const [v, n] of sorted) { acc += n; p95 = v; if (acc >= a.frames / 2) break }
    const refresh = a.refresh.sort((x, y) => x - y)[a.refresh.length >> 1] ?? 16.7
    return {
      activity: a.activity, seconds: Math.round(a.seconds), frames: a.frames,
      fps: a.seconds ? Math.round((a.frames / a.seconds) * 10) / 10 : 0,
      droppedPct: a.frames + a.dropped ? Math.round((a.dropped / (a.frames + a.dropped)) * 1000) / 10 : 0,
      p95, max: a.max, refresh
    }
  }).sort((x, y) => y.seconds - x.seconds)
}

function overlaps(a0, a1, b0, b1) {
  return Math.max(0, Math.min(a1, b1) - Math.max(a0, b0))
}

/** Each jank span with the model requests running during it, and its unexplained time. */
export function janksWithModels(records) {
  const models = records.filter((r) => r.type === 'model')
  return records.filter((r) => r.type === 'jank').map((j) => {
    const end = j.ms + j.durMs
    const during = models.filter((m) => overlaps(j.ms, end, m.ms, m.ms + m.durMs) > 0).map((m) => m.model)
    if (j.model && !during.includes(j.model)) during.push(j.model)
    const named = Object.values(j.sections ?? {}).reduce((a, b) => a + b, 0)
    return { ...j, models: [...new Set(during)], namedMs: named }
  })
}

export function culprits(janks) {
  const sections = new Map()
  const work = { scriptMs: 0, forcedLayoutMs: 0, styleLayoutMs: 0, renderMs: 0 }
  const scripts = new Map()
  let total = 0
  let withModel = 0
  for (const j of janks) {
    total += j.durMs
    if (j.models.length) withModel += j.durMs
    for (const [k, v] of Object.entries(j.sections ?? {})) sections.set(k, (sections.get(k) ?? 0) + v)
    for (const k of Object.keys(work)) work[k] += j.work?.[k] ?? 0
    for (const s of j.work?.topScripts ?? []) scripts.set(s.what, (scripts.get(s.what) ?? 0) + s.ms)
  }
  const top = (m) => [...m].sort((a, b) => b[1] - a[1]).slice(0, 8)
  return { total, withModel, sections: top(sections), work, scripts: top(scripts) }
}

/**
 * Problems worth looking at, found without anyone reporting them: activities that drop frames,
 * activities that got worse than on earlier days, very long stalls, and one cost dominating stalls.
 */
export function findIssues(recent, earlier, janks, c) {
  const issues = []
  const before = new Map(earlier.map((r) => [r.activity, r]))
  for (const r of recent) {
    if (r.seconds < 10) continue
    if (r.droppedPct >= 10) issues.push(`**${r.activity}** drops ${r.droppedPct}% of frames (${r.fps} fps over ${r.seconds} s; p95 frame ${r.p95} ms).`)
    const b = before.get(r.activity)
    if (b && b.seconds >= 10 && r.droppedPct >= b.droppedPct + 5 && r.droppedPct >= b.droppedPct * 1.5) {
      issues.push(`**${r.activity}** got worse: ${b.droppedPct}% → ${r.droppedPct}% dropped frames compared with the earlier days.`)
    }
  }
  for (const j of janks.filter((x) => x.worstMs >= 250).sort((a, b) => b.worstMs - a.worstMs).slice(0, 5)) {
    issues.push(`A ${j.worstMs} ms stall while **${j.activity}** at ${new Date(j.ms).toLocaleTimeString()}${j.models.length ? ` (model running: ${j.models.join(', ')})` : ''}.`)
  }
  if (c.total > 0) {
    for (const [name, ms] of c.sections) if (ms / c.total >= 0.25) issues.push(`\`${name}\` takes ${Math.round((ms / c.total) * 100)}% of all stall time.`)
    if (c.withModel / c.total >= 0.5) issues.push(`${Math.round((c.withModel / c.total) * 100)}% of stall time was while a model was running.`)
  }
  return issues
}

const table = (head, rows) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n')

export function report(records, now = Date.now()) {
  const today = localDay(now)
  const days = [...new Set(records.map((r) => localDay(r.ms)))].sort()
  const last = days.at(-1) ?? today
  const recentRecs = records.filter((r) => localDay(r.ms) === last)
  const earlierRecs = records.filter((r) => localDay(r.ms) < last)
  const recent = frameTable(recentRecs)
  const earlier = frameTable(earlierRecs)
  const janks = janksWithModels(recentRecs)
  const c = culprits(janks)
  const issues = findIssues(recent, earlier, janks, c)
  const out = [`# Obelus performance, ${last}`, '', `Days in the log: ${days.join(', ') || 'none'}. Written ${new Date(now).toLocaleString()}.`, '']
  out.push('## Flags', '', issues.length ? issues.map((i) => `- ${i}`).join('\n') : '- Nothing stands out.', '')
  out.push('## Frame rate by activity', '', 'The whole window shares one frame clock, so these are the app\'s frames while you did each thing. "Dropped" counts frames the screen should have shown but did not.', '')
  out.push(table(['Activity', 'Seconds', 'fps', 'Dropped', 'p95 frame', 'Worst', 'Earlier days: dropped'],
    recent.map((r) => [r.activity, r.seconds, r.fps, `${r.droppedPct}%`, `${r.p95} ms`, `${r.max} ms`,
      (() => { const b = earlier.find((e) => e.activity === r.activity); return b ? `${b.droppedPct}%` : '–' })()])), '')
  out.push('## What filled the slow stretches', '', `${janks.length} stretches, ${Math.round(c.total)} ms in all; ${c.total ? Math.round((c.withModel / c.total) * 100) : 0}% of it while a model was running.`, '')
  const w = c.work
  out.push(table(['Where (Chromium long frames)', 'ms'], [['Scripts', w.scriptMs], ['of which layout forced by scripts', w.forcedLayoutMs], ['Style and layout', w.styleLayoutMs], ['Paint preparation', w.renderMs]]), '')
  out.push(table(['App section', 'ms'], c.sections.map(([k, v]) => [`\`${k}\``, Math.round(v)])), '')
  if (c.scripts.length) out.push(table(['Slowest scripts', 'ms'], c.scripts.map(([k, v]) => [k.replace(/\|/g, '/'), Math.round(v)])), '')
  out.push('## Worst stretches', '')
  out.push(table(['Time', 'Activity', 'Length', 'Worst frame', 'Top section', 'Scripts / layout / paint', 'Model', 'CPU (renderer/gpu)'],
    janks.sort((a, b) => b.worstMs - a.worstMs).slice(0, 12).map((j) => {
      const top = Object.entries(j.sections ?? {})[0]
      return [new Date(j.ms).toLocaleTimeString(), j.activity, `${j.durMs} ms`, `${j.worstMs} ms`, top ? `${top[0]} ${top[1]} ms` : '–',
        j.work ? `${j.work.scriptMs} / ${j.work.styleLayoutMs} / ${j.work.renderMs}` : '–', j.models.join(', ') || '–',
        j.cpu ? `${j.cpu.renderer ?? '?'}% / ${j.cpu.gpu ?? '?'}%` : '–']
    })), '')
  const models = recentRecs.filter((r) => r.type === 'model')
  if (models.length) {
    const by = new Map()
    for (const m of models) {
      const a = by.get(m.model) ?? { n: 0, ms: 0, waited: 0 }
      a.n++; a.ms += m.durMs; a.waited += m.waitedMs
      by.set(m.model, a)
    }
    out.push('## Model requests', '', table(['Model', 'Requests', 'Running, total', 'Average wait for its turn'],
      [...by].map(([k, a]) => [k, a.n, `${Math.round(a.ms / 1000)} s`, `${Math.round(a.waited / a.n)} ms`])), '')
  }
  return { markdown: out.join('\n'), issues, recent, janks }
}

function defaultDir() {
  const base = process.platform === 'win32' ? process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming') : join(homedir(), '.config')
  return join(base, 'Obelus', 'logs')
}

async function main() {
  const args = process.argv.slice(2)
  const get = (flag, dflt) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : dflt }
  const dir = get('--dir', defaultDir())
  const days = Number(get('--days', '8'))
  const records = await loadRecords(dir, days)
  const { markdown } = report(records)
  await fs.writeFile(join(dir, 'perf-report.md'), markdown, 'utf8').catch(() => undefined)
  process.stdout.write(markdown + '\n')
}

// Run directly (not imported by a test). Paths compared resolved and without case, as Windows does.
const self = fileURLToPath(import.meta.url).toLowerCase()
if (process.argv[1] && resolve(process.argv[1]).toLowerCase() === self) await main()
