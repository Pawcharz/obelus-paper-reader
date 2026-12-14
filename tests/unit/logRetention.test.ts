import { describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gatherLogs, pruneLogs } from '../../src/main/usageLog'

const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const now = new Date(2026, 11, 4, 12).getTime()
const ago = (n: number) => day(new Date(now - n * 86_400_000))

describe('keeping the logs to 180 days and 1 GB', () => {
  it('deletes days older than the limit, from both logs, and nothing else', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'logs-'))
    for (const n of [0, 10, 179, 181, 400]) {
      writeFileSync(join(dir, `usage-${ago(n)}.jsonl`), 'x')
      writeFileSync(join(dir, `perf-${ago(n)}.jsonl`), 'x')
    }
    writeFileSync(join(dir, 'perf-report.md'), 'x')
    await pruneLogs([{ dir, prefix: 'usage' }, { dir, prefix: 'perf' }], { now })
    const left = readdirSync(dir).sort()
    expect(left).toContain('perf-report.md')
    for (const n of [0, 10, 179]) expect(left).toContain(`usage-${ago(n)}.jsonl`)
    for (const n of [181, 400]) expect(left).not.toContain(`perf-${ago(n)}.jsonl`)
    expect(left).toHaveLength(7)
  })

  it('over the size limit, deletes the oldest days until it fits, never today', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'logs-'))
    // Five days of 100 bytes each, in two logs; limit 250 bytes.
    for (const n of [0, 1, 2]) writeFileSync(join(dir, `usage-${ago(n)}.jsonl`), 'u'.repeat(100))
    for (const n of [3, 4]) writeFileSync(join(dir, `perf-${ago(n)}.jsonl`), 'p'.repeat(100))
    await pruneLogs([{ dir, prefix: 'usage' }, { dir, prefix: 'perf' }], { now, maxBytes: 250 })
    expect(readdirSync(dir).sort()).toEqual([`usage-${ago(1)}.jsonl`, `usage-${ago(0)}.jsonl`].sort())

    // Even today alone over the limit is kept: it is the log being written.
    await pruneLogs([{ dir, prefix: 'usage' }], { now, maxBytes: 10 })
    expect(readdirSync(dir)).toEqual([`usage-${ago(0)}.jsonl`])
  })
})

describe('one folder for all logs', () => {
  it('moves the old usage and performance folders into it, joining a day written in both places', async () => {
    const base = mkdtempSync(join(tmpdir(), 'userdata-'))
    const usage = join(base, 'usage-logs'), perf = join(base, 'perf-logs'), into = join(base, 'logs')
    mkdirSync(usage); mkdirSync(perf); mkdirSync(into)
    writeFileSync(join(usage, 'usage-2026-12-03.jsonl'), 'a\n')
    writeFileSync(join(usage, 'usage-2026-12-04.jsonl'), 'old\n')
    writeFileSync(join(perf, 'perf-2026-12-04.jsonl'), 'p\n')
    writeFileSync(join(into, 'usage-2026-12-04.jsonl'), 'new\n')
    await gatherLogs([usage, perf], into)
    expect(existsSync(usage) || existsSync(perf)).toBe(false)
    expect(readdirSync(into).sort()).toEqual(['perf-2026-12-04.jsonl', 'usage-2026-12-03.jsonl', 'usage-2026-12-04.jsonl'])
    expect(readFileSync(join(into, 'usage-2026-12-04.jsonl'), 'utf8')).toBe('old\nnew\n')
  })
})
