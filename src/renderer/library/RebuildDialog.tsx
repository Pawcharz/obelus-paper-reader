import { RebuildEntry, countEntries, summaryLine } from '../../shared/reportRebuild'
import type { RebuildOutcome } from './rebuildReport'

const KIND: Record<RebuildEntry['type'], string> = { mark: 'Mark', equation: 'Equation', region: 'Region', note: 'Note', ink: 'Drawing' }

function where(e: RebuildEntry): string {
  return e.from.page === e.to.page ? `p. ${e.to.page + 1}` : `p. ${e.from.page + 1} → p. ${e.to.page + 1}`
}

/** What a rebuild did: how much was carried over, and everything that needs a look, with its page. */
export function RebuildDialog({ outcome, onOpen, onRestore, onClose }: {
  outcome: RebuildOutcome
  onOpen: () => void
  onRestore: () => void
  onClose: () => void
}) {
  const mine = outcome.people.filter((p) => p.mine).flatMap((p) => p.entries)
  const others = outcome.people.filter((p) => !p.mine)
  const all = outcome.people.flatMap((p) => p.entries)
  const unplaced = all.filter((e) => e.status === 'unplaced')
  const rough = all.filter((e) => e.status === 'rough')
  const item = (e: RebuildEntry) => (
    <li key={`${e.type}-${e.id}`} data-testid={`rebuild-${e.status}`}>
      <b>{where(e)}</b> · {KIND[e.type]} “{e.label}”{e.reason ? `: ${e.reason}` : ''}
    </li>
  )
  return (
    <div className="modal-back" data-testid="rebuild-result">
      <div className="modal rebuild-result">
        <h3>The report was rebuilt</h3>
        <p data-testid="rebuild-summary">
          {summaryLine(mine)} The PDF had {outcome.pagesBefore} {outcome.pagesBefore === 1 ? 'page' : 'pages'} and has {outcome.pagesAfter} now.
        </p>
        {others.length > 0 && (
          <p data-testid="rebuild-others">
            {others.length === 1 ? 'One other person has' : `${others.length} other people have`} notes on this paper. They were moved the same way: {(() => {
              const c = countEntries(others.flatMap((p) => p.entries))
              return `${c.placed} placed, ${c.rough} roughly, ${c.unplaced} not placed.`
            })()}
          </p>
        )}
        {unplaced.length > 0 && (
          <>
            <p className="rebuild-head" data-testid="rebuild-unplaced-head">
              {unplaced.length} could not be placed. {unplaced.length === 1 ? 'It is' : 'They are'} kept where {unplaced.length === 1 ? 'it was' : 'they were'} on the page:
            </p>
            <ul className="rebuild-list">{unplaced.map(item)}</ul>
          </>
        )}
        {rough.length > 0 && (
          <>
            <p className="rebuild-head" data-testid="rebuild-rough-head">{rough.length} placed roughly, worth a look:</p>
            <ul className="rebuild-list">{rough.map(item)}</ul>
          </>
        )}
        {outcome.linksChanged > 0 && (
          <p>{outcome.linksChanged} {outcome.linksChanged === 1 ? 'link' : 'links'} in the side notes now {outcome.linksChanged === 1 ? 'points' : 'point'} to the new page.</p>
        )}
        {outcome.linksLost.length > 0 && (
          <p>{outcome.linksLost.length === 1 ? 'One link' : `${outcome.linksLost.length} links`} in the side notes could not be followed to the new PDF: {outcome.linksLost.map((q) => `“${q}”`).join(', ')}.</p>
        )}
        <p className="hint" data-testid="rebuild-backup">
          The PDF and notes as they were are kept in the paper's folder, in {outcome.backup}. "Restore the previous version" puts them back.
        </p>
        <div className="row">
          <button data-testid="rebuild-restore" onClick={onRestore}>Restore the previous version</button>
          <button data-testid="rebuild-open" onClick={onOpen}>Open the report</button>
          <button className="primary" data-testid="rebuild-done" autoFocus onClick={onClose}>Done</button>
        </div>
      </div>
    </div>
  )
}
