import { useEffect, useState } from 'react'
import type { IdentityInfo, LayerOwner } from '../shared/types'
import { MobileLibrary } from './library'
import { askFileAccess, hasFileAccess, isNative, platformFs } from './platform'
import type { MobileSettings } from './settings'
import { FolderPicker } from './FolderPicker'
import { IdentityChooser } from './IdentityChooser'

type Step = 'checking' | 'access' | 'folder' | 'identity'

/** First start, or a new library: file access, then the folder, then whose notes this phone writes. */
export function Setup({ settings, onDone, canSignIn, onSignIn }: {
  settings: MobileSettings
  onDone: (root: string, authorId: string) => void
  canSignIn: boolean
  onSignIn: (root: string) => void
}) {
  const [step, setStep] = useState<Step>('checking')
  const [root, setRoot] = useState(settings.libraryRoot)
  const [owners, setOwners] = useState<LayerOwner[] | null>(null)
  const [names, setNames] = useState<Record<string, IdentityInfo>>({})
  const [error, setError] = useState('')

  useEffect(() => {
    void (async () => setStep((await hasFileAccess()) ? 'folder' : 'access'))()
  }, [])

  const chooseFolder = async (path: string) => {
    setError('')
    const fs = platformFs()
    if (!(await MobileLibrary.looksLikeLibrary(fs, path))) {
      setError('This folder has no papers/ folder or workspace.json. Choose the folder FolderSync keeps your library in.')
      return
    }
    setRoot(path)
    setStep('identity')
    setOwners(null)
    try {
      const lib = new MobileLibrary(path, fs, settings.phoneId)
      setNames(await lib.identities())
      setOwners(await lib.owners())
    } catch (e) {
      setError(`Could not read the library: ${String(e)}`)
      setOwners([])
    }
  }

  if (step === 'checking') return <div className="splash">Obelus</div>

  if (step === 'access') {
    return (
      <div className="setup">
        <h1>Obelus</h1>
        <p>
          Obelus reads and writes your library as plain files, in the folder FolderSync keeps in step with your computer.
          For that Android needs <b>All files access</b>.
        </p>
        <p className="hint">The next screen is Android&apos;s. Turn on &ldquo;Allow access to manage all files&rdquo;, then come back.</p>
        <button className="btn primary big" onClick={async () => setStep((await askFileAccess()) ? 'folder' : 'access')}>
          Allow file access
        </button>
      </div>
    )
  }

  if (step === 'folder') {
    return (
      <div className="setup fill">
        <div className="setup-head">
          <h1>Choose your library</h1>
          <p className="hint">The folder with <code>papers/</code> in it, as FolderSync keeps it on this phone.</p>
          {error && <p className="error">{error}</p>}
        </div>
        <FolderPicker start={settings.libraryRoot || null} onChoose={chooseFolder} />
      </div>
    )
  }

  return (
    <div className="setup">
      <h1>Whose notes?</h1>
      <p className="hint">{root}</p>
      {error && <p className="error">{error}</p>}
      {canSignIn && (
        <div className="signin-first">
          <button className="btn primary big" onClick={() => onSignIn(root)}>Sign in with Google</button>
          <p className="hint">Your notes are then your account&apos;s, shared with every computer signed in to it. Or choose below.</p>
        </div>
      )}
      {owners === null ? (
        <p>Reading the library…</p>
      ) : (
        <IdentityChooser owners={owners} names={names} phoneId={settings.phoneId} current={settings.authorId} onChoose={(id) => onDone(root, id)} />
      )}
      <button className="btn link" onClick={() => setStep('folder')}>Choose another folder</button>
      {!isNative() && <p className="hint">Browser preview: the library is the dev server&apos;s folder.</p>}
    </div>
  )
}
