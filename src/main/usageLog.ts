import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import type { UsageEvent } from '../shared/types'

/**
 * Moves the files of older log folders (usage-logs, perf-logs) into the one log folder, so a person
 * asked for their logs sends a single folder. A file already there with the same name gets the old
 * lines added at its start. Old folders are removed once empty.
 */
export async function gatherLogs(oldDirs: string[], into: string): Promise<void> {
  for (const old of oldDirs) {
    const names = await fs.readdir(old).catch(() => null)
    if (!names) continue
    await fs.mkdir(into, { recursive: true })
    for (const n of names) {
      const from = join(old, n)
      const to = join(into, n)
      const there = await fs.readFile(to).catch(() => null)
      if (!there) await fs.rename(from, to).catch(() => undefined)
      else {
        await fs.writeFile(to, Buffer.concat([await fs.readFile(from), there]))
        await fs.unlink(from).catch(() => undefined)
      }
    }
    await fs.rmdir(old).catch(() => undefined)
  }
}

/** How long log files are kept, and how much space all logs together may take. */
export const LOG_KEEP_DAYS = 180
export const LOG_MAX_BYTES = 1024 ** 3

/**
 * Deletes old log files: any day older than `days`, then the oldest days, whichever log they belong
 * to, until all logs together fit in `maxBytes`. Only `<prefix>-YYYY-MM-DD.jsonl` files are touched,
 * and today's never is, so a running log is not cut off.
 */
export async function pruneLogs(
  logs: Array<{ dir: string; prefix: string }>,
  { days = LOG_KEEP_DAYS, maxBytes = LOG_MAX_BYTES, now = Date.now() } = {}
): Promise<string[]> {
  const day = (ms: number) => {
    const d = new Date(ms)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  }
  const cutoff = day(now - days * 86_400_000)
  const today = day(now)
  const files: { path: string; day: string; size: number }[] = []
  for (const { dir, prefix } of logs) {
    for (const name of await fs.readdir(dir).catch(() => [] as string[])) {
      const m = new RegExp(`^${prefix}-(\\d{4}-\\d{2}-\\d{2})\\.jsonl$`).exec(name)
      if (!m) continue
      const path = join(dir, name)
      const size = (await fs.stat(path).catch(() => null))?.size
      if (size !== undefined) files.push({ path, day: m[1], size })
    }
  }
  files.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0))
  let total = files.reduce((s, f) => s + f.size, 0)
  const gone: string[] = []
  for (const f of files) {
    if (f.day === today || (f.day >= cutoff && total <= maxBytes)) continue
    if (await fs.unlink(f.path).then(() => true, () => false)) {
      total -= f.size
      gone.push(f.path)
    }
  }
  return gone
}

/**
 * Writes usage events, one JSON object per line, to a file per local day, to find out which actions
 * follow which when reading real papers. On by default; only development builds can switch it off.
 * Kept on this computer only; pruneLogs keeps it to 180 days and 1 GB together with the performance log.
 */
export class UsageLog {
  private chain: Promise<void> = Promise.resolve()

  /** prefix names the files: `<prefix>-<day>.jsonl` (the performance log uses "perf"). */
  constructor(readonly dir: string, private readonly prefix = 'usage') {}

  fileFor(ms: number): string {
    const d = new Date(ms)
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    return join(this.dir, `${this.prefix}-${day}.jsonl`)
  }

  /** Where pruneLogs looks for this log's files. */
  get files(): { dir: string; prefix: string } {
    return { dir: this.dir, prefix: this.prefix }
  }

  append(events: Array<Pick<UsageEvent, 'ms'> & Record<string, unknown>>): Promise<void> {
    if (events.length === 0) return this.chain
    // Writes happen one after another so lines from two batches never interleave.
    this.chain = this.chain
      .then(async () => {
        await fs.mkdir(this.dir, { recursive: true })
        const byFile = new Map<string, string[]>()
        for (const e of events) {
          const file = this.fileFor(e.ms)
          const list = byFile.get(file) ?? []
          list.push(JSON.stringify(e))
          byFile.set(file, list)
        }
        for (const [file, lines] of byFile) await fs.appendFile(file, lines.join('\n') + '\n', 'utf8')
      })
      .catch(() => undefined)
    return this.chain
  }
}
