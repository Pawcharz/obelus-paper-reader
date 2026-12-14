import type { IdentityInfo, LayerOwner } from '../shared/types'
import { describeIdentity } from './identity'

function when(iso: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
}

/**
 * Whose notes the phone writes. Writing as your account's identity shares the notes with every
 * computer signed in to it, but the same file is then changed on two devices between syncs.
 * The phone's own identity cannot clash; its notes can be merged into the account later on the
 * computer (Settings → Account).
 *
 * Choosing the account here writes into its folder of the library without signing in (Sign in
 * with Google does the same, checked by Google).
 */
export function IdentityChooser({ owners, names, phoneId, current, onChoose }: {
  owners: LayerOwner[]
  names: Record<string, IdentityInfo>
  phoneId: string
  current: string
  onChoose: (authorId: string) => void
}) {
  const others = owners.filter((o) => o.authorId !== phoneId)
  // Accounts first: they are what most people want to write as.
  others.sort((a, b) => Number(describeIdentity(b.authorId, phoneId, names).account) - Number(describeIdentity(a.authorId, phoneId, names).account))
  const mine = owners.find((o) => o.authorId === phoneId)
  return (
    <div className="identity">
      <button className={`identity-row${current === phoneId ? ' current' : ''}`} onClick={() => onChoose(phoneId)}>
        <div className="identity-name">This phone&apos;s own notes <span className="badge">safe with sync</span></div>
        <div className="hint">
          Kept apart from your computers&apos; notes, so a sync can never overwrite them. Their notes still show here.
          Merge them into your account on the computer later (Settings → Account).
          {mine ? ` Notes on ${mine.papers} paper${mine.papers === 1 ? '' : 's'} so far.` : ''}
        </div>
      </button>
      {others.length > 0 && <div className="identity-sep">Or write as one of the identities in this library:</div>}
      {others.map((o) => {
        const d = describeIdentity(o.authorId, phoneId, names)
        return (
          <button key={o.authorId} className={`identity-row${current === o.authorId ? ' current' : ''}`} onClick={() => onChoose(o.authorId)}>
            <div className="identity-name">{d.title}</div>
            <div className="hint">{d.detail}</div>
            <div className="hint">
              Notes on {o.papers} paper{o.papers === 1 ? '' : 's'}, last changed {when(o.lastChanged)}.
              {d.account
                ? ' Without signing in: the phone writes into this account’s notes, which every computer signed in to it shows. Sync before and after reading, or edits made on both between syncs can be lost.'
                : ' Shares notes with that device; sync before and after reading, or edits made on both between syncs can be lost.'}
            </div>
          </button>
        )
      })}
    </div>
  )
}
