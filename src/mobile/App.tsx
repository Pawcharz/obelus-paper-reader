import { useCallback, useEffect, useState } from 'react'
import type { PaperEntry } from '../shared/types'
import { MobileLibrary } from './library'
import { hasFileAccess, platformFs } from './platform'
import { loadSettings, MobileSettings, saveSettings } from './settings'
import { applyTheme } from './theme'
import { Setup } from './Setup'
import { LibraryScreen } from './LibraryScreen'
import { ReaderScreen } from './reader/ReaderScreen'
import { SettingsScreen } from './SettingsScreen'
import { MapScreen } from './maps/MapScreen'
import { Confirm, useBack } from './ui'
import type { AccountActions } from './Menu'
import { phoneAccountAuthorId, signInAvailable, signInWithGoogle, signOutOfGoogle } from './googleAccount'
import { AddPapers, type AddRequest } from './AddPapers'
import { ReportScreen } from './ReportScreen'
import { Incoming, isNative } from './platform/native'

type Screen =
  | { name: 'setup' }
  | { name: 'library' }
  | { name: 'reader'; entry: PaperEntry; from: 'library' | 'maps' }
  | { name: 'settings' }
  | { name: 'maps' }
  | { name: 'report'; entry: PaperEntry; from?: 'library' | 'maps' }

export function App() {
  const [settings, setSettings] = useState<MobileSettings>(loadSettings)
  const [library, setLibrary] = useState<MobileLibrary | null>(null)
  const [screen, setScreen] = useState<Screen | null>(null)
  const [toast, setToast] = useState<{ text: string; key: number } | null>(null)
  const [confirm, setConfirm] = useState<{ text: string; yes: string; run: () => void } | null>(null)
  const [canSignIn, setCanSignIn] = useState(false)
  const [addRequest, setAddRequest] = useState<AddRequest | null>(null)
  const [changed, setChanged] = useState(0)
  const [shareWaiting, setShareWaiting] = useState(0)

  // Share → Obelus, or Open with: taken once a library is open (Setup first, on a first start).
  useEffect(() => {
    if (!isNative()) return
    setShareWaiting((n) => n + 1)
    const sub = Incoming.addListener('shared', () => setShareWaiting((n) => n + 1))
    return () => void sub.then((s) => s.remove())
  }, [])
  useEffect(() => {
    if (!shareWaiting || !library || screen?.name === 'setup' || !screen) return
    void Incoming.takeShared().then((s) => {
      if (!('kind' in s)) return
      setScreen({ name: 'library' })
      setAddRequest(s.kind === 'file' ? { kind: 'file', file: s } : { kind: 'text', text: s.text || s.subject || '' })
    }).catch((e) => notify(`Could not take what was shared: ${String(e)}`))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shareWaiting, library, screen?.name === 'setup', !screen])

  useEffect(() => {
    void signInAvailable().then(setCanSignIn)
  }, [])

  const notify = useCallback((text: string) => setToast({ text, key: Date.now() }), [])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 2600)
    return () => clearTimeout(t)
  }, [toast])

  // Opens the library chosen before, or asks for one.
  useEffect(() => {
    void (async () => {
      const fs = platformFs()
      const ready =
        settings.libraryRoot && settings.authorId && (await hasFileAccess()) &&
        (await MobileLibrary.looksLikeLibrary(fs, settings.libraryRoot).catch(() => false))
      if (ready) {
        setLibrary(new MobileLibrary(settings.libraryRoot, fs, settings.authorId))
        setScreen({ name: 'library' })
      } else setScreen({ name: 'setup' })
    })()
    // Only on start; Setup and Settings open the library themselves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const update = (patch: Partial<MobileSettings>) => {
    const next = { ...settings, ...patch }
    setSettings(next)
    saveSettings(next)
    applyTheme(next.theme)
    return next
  }

  const useLibrary = (root: string, authorId: string) => {
    const next = update({ libraryRoot: root, authorId })
    setLibrary(new MobileLibrary(next.libraryRoot, platformFs(), next.authorId))
    setScreen({ name: 'library' })
  }

  /**
   * Signs in with Google and writes as the account from then on, in the library at `root`.
   * Notes this phone made before, under its own identity, can then be moved into the account,
   * as the desktop does when it signs in.
   */
  const signIn = async (root = settings.libraryRoot): Promise<void> => {
    let account
    try {
      account = await signInWithGoogle()
    } catch (e) {
      notify(`Could not sign in: ${e instanceof Error ? e.message : String(e)}`)
      return
    }
    if (!account) return
    const id = phoneAccountAuthorId(account)
    const next = update({ account, authorId: id, libraryRoot: root })
    const lib = new MobileLibrary(next.libraryRoot, platformFs(), id)
    setLibrary(lib)
    setScreen((s) => (s?.name === 'setup' || !s ? { name: 'library' } : s))
    notify(`Signed in as ${account.email || account.name}`)
    // So other phones (and this one, signed out) can name the account too.
    void lib.papers.recordIdentity(id, { name: account.name, email: account.email }).catch(() => undefined)
    const mine = (await lib.owners().catch(() => [])).find((o) => o.authorId === next.phoneId)
    if (mine && mine.papers > 0) {
      setConfirm({
        text: `Notes made on this phone before signing in are on ${mine.papers} paper${mine.papers === 1 ? '' : 's'}. Move them into your account, so your computers show them as yours? Nothing is deleted: where both have something, both are kept.`,
        yes: 'Move notes',
        run: () => {
          void lib.papers
            .mergeLayers(next.phoneId, id)
            .then((n) => notify(`Moved notes on ${n} paper${n === 1 ? '' : 's'} into your account`))
            .catch((e) => notify(`Could not move the notes: ${String(e)}`))
        }
      })
    }
  }

  const signOut = (): void =>
    setConfirm({
      text: "Sign out of Google on this phone? Your account's notes stay in the library. Notes made from now on are kept as this phone's own until you sign in again.",
      yes: 'Sign out',
      run: () => {
        void signOutOfGoogle()
        const next = update({ account: null, authorId: settings.phoneId })
        setLibrary(new MobileLibrary(next.libraryRoot, platformFs(), next.authorId))
      }
    })

  const accountActions: AccountActions = { canSignIn, onSignIn: () => void signIn(), onSignOut: signOut }

  const back = (): void => setScreen((screen?.name === 'reader' || screen?.name === 'report') && screen.from === 'maps' ? { name: 'maps' } : { name: 'library' })
  useBack(screen?.name === 'reader' || screen?.name === 'settings' || screen?.name === 'maps' || screen?.name === 'report' ? back : null)

  let body = null
  if (!screen) body = <div className="splash">Obelus</div>
  else if (screen.name === 'setup' || !library) {
    body = <Setup settings={settings} onDone={useLibrary} canSignIn={canSignIn} onSignIn={(root) => void signIn(root)} />
  } else if (screen.name === 'library') {
    body = (
      <LibraryScreen
        library={library}
        settings={settings}
        account={accountActions}
        changed={changed}
        notify={notify}
        onOpen={(entry) => setScreen({ name: 'reader', entry, from: 'library' })}
        onOpenReport={(entry) => setScreen({ name: 'report', entry })}
        onSettings={() => setScreen({ name: 'settings' })}
        onMaps={() => setScreen({ name: 'maps' })}
        onAdd={() => setAddRequest({ kind: 'menu' })}
      />
    )
  } else if (screen.name === 'reader') {
    body = (
      <ReaderScreen
        key={screen.entry.meta.id}
        library={library}
        entry={screen.entry}
        settings={settings}
        onSettings={update}
        notify={notify}
        onBack={back}
      />
    )
  } else if (screen.name === 'report') {
    body = <ReportScreen library={library} entry={screen.entry} onBack={back} />
  } else if (screen.name === 'maps') {
    body = (
      <MapScreen
        library={library}
        notify={notify}
        onBack={back}
        onOpen={(entry) => setScreen({ name: 'reader', entry, from: 'maps' })}
        onOpenReport={(entry) => setScreen({ name: 'report', entry, from: 'maps' })}
      />
    )
  } else if (screen.name === 'settings') {
    body = (
      <SettingsScreen
        settings={settings}
        library={library}
        account={accountActions}
        onBack={() => setScreen({ name: 'library' })}
        onChange={(patch) => {
          // Writing as another identity leaves the Google account signed in to, if it is not it.
          const keep = patch.authorId && settings.account && phoneAccountAuthorId(settings.account) !== patch.authorId ? { account: null } : {}
          const next = update({ ...patch, ...keep })
          if (patch.authorId || patch.libraryRoot) setLibrary(new MobileLibrary(next.libraryRoot, platformFs(), next.authorId))
        }}
        onChangeLibrary={() => setScreen({ name: 'setup' })}
      />
    )
  }

  return (
    <div className={`app text-${settings.noteTextSize}`}>
      {body}
      {library && (
        <AddPapers library={library} request={addRequest} allTags={[]} notify={notify}
          onClose={() => setAddRequest(null)} onAdded={() => setChanged((n) => n + 1)} />
      )}
      {confirm && (
        <Confirm text={confirm.text} yes={confirm.yes} onNo={() => setConfirm(null)} onYes={() => { confirm.run(); setConfirm(null) }} />
      )}
      {toast && <div key={toast.key} className="toast" role="status">{toast.text}</div>}
    </div>
  )
}
