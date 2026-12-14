import { useEffect, useState } from 'react'
import type { IdentityInfo } from '../shared/types'
import type { PhoneAccount } from './googleAccount'
import { phoneAccountAuthorId } from './googleAccount'
import { describeIdentity } from './identity'
import type { MobileLibrary } from './library'
import type { MobileSettings } from './settings'
import { Icon, Sheet } from './ui'

/** What the account card can do: sign in and out, when this build of the app can sign in. */
export interface AccountActions {
  canSignIn: boolean
  onSignIn: () => void
  onSignOut: () => void
}

/** Whose notes this phone writes, by name when it is known, with Sign in or Sign out. */
export function AccountCard({ settings, names, actions }: {
  settings: Pick<MobileSettings, 'authorId' | 'phoneId' | 'account'>
  names: Record<string, IdentityInfo>
  actions: AccountActions
}) {
  const { authorId, phoneId, account } = settings
  const signedIn: PhoneAccount | null = account && phoneAccountAuthorId(account) === authorId ? account : null
  const d = signedIn
    ? { title: signedIn.name || signedIn.email, detail: `${signedIn.email} · signed in with Google`, account: true }
    : describeIdentity(authorId, phoneId, names)
  const initial = (d.title.trim()[0] ?? '?').toUpperCase()
  return (
    <div className="account-card">
      <div className={`avatar${d.account ? ' account' : ''}`}>{d.account ? initial : Icon.person}</div>
      <div className="account-text">
        <div className="account-label">Notes saved as</div>
        <div className="account-name">{d.title}</div>
        <div className="hint small">{d.detail}</div>
        <div className="hint small">
          {signedIn
            ? 'Your notes are your account’s: every computer signed in to it shows them after a sync, and theirs show here.'
            : d.account
              ? 'Not signed in on this phone: it writes into this account’s notes without signing in.'
              : authorId === phoneId
                ? 'Not signed in. Your computers show these notes under “Another phone” until you sign in here or move them into your account there.'
                : 'Shared with that device after a sync.'}
        </div>
        <div className="account-actions" onClick={(e) => e.stopPropagation()}>
          {signedIn ? (
            <button className="btn small" onClick={actions.onSignOut}>Sign out</button>
          ) : actions.canSignIn ? (
            <button className="btn small primary" onClick={actions.onSignIn}>Sign in with Google</button>
          ) : (
            <span className="hint small">Google sign-in is not set up in this build (docs/android.md).</span>
          )}
        </div>
      </div>
    </div>
  )
}

/** The main menu, opened from the library's top bar: who you are, and everything that is not the list. */
export function Menu({ open, onClose, library, settings, account, onMaps, onSettings, onReload }: {
  open: boolean
  onClose: () => void
  library: MobileLibrary
  settings: MobileSettings
  account: AccountActions
  onMaps: () => void
  onSettings: () => void
  onReload: () => void
}) {
  const [names, setNames] = useState<Record<string, IdentityInfo>>({})
  useEffect(() => {
    if (open) void library.identities().then(setNames)
  }, [open, library])
  const go = (fn: () => void) => () => { onClose(); fn() }
  return (
    <Sheet open={open} onClose={onClose} title="Obelus">
      <div className="menu">
        <div className="menu-account">
          <AccountCard settings={settings} names={names}
            actions={{ ...account, onSignIn: go(account.onSignIn), onSignOut: go(account.onSignOut) }} />
        </div>
        <button className="menu-item" onClick={go(onMaps)}>{Icon.map}<span>Reading maps</span></button>
        <button className="menu-item" onClick={go(onReload)}>{Icon.refresh}<span>Read the library again</span></button>
        <button className="menu-item" onClick={go(onSettings)}>{Icon.gear}<span>Settings</span></button>
      </div>
    </Sheet>
  )
}
