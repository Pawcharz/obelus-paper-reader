import { useEffect, useState } from 'react'
import type { IdentityInfo, LayerOwner } from '../shared/types'
import type { MobileLibrary } from './library'
import type { MobileSettings } from './settings'
import { IdentityChooser } from './IdentityChooser'
import { AccountCard, type AccountActions } from './Menu'
import { Icon, Sheet } from './ui'
import { BUILD_LABEL } from '../shared/build'
import { PenTest } from './PenTest'

export function SettingsScreen({ settings, library, account, onBack, onChange, onChangeLibrary }: {
  settings: MobileSettings
  library: MobileLibrary
  account: AccountActions
  onBack: () => void
  onChange: (patch: Partial<MobileSettings>) => void
  onChangeLibrary: () => void
}) {
  const [owners, setOwners] = useState<LayerOwner[] | null>(null)
  const [names, setNames] = useState<Record<string, IdentityInfo>>({})
  const [choosing, setChoosing] = useState(false)

  useEffect(() => {
    void library.identities().then(setNames)
  }, [library])
  useEffect(() => {
    if (choosing) void library.owners().then(setOwners).catch(() => setOwners([]))
  }, [choosing, library])

  return (
    <div className="screen settings">
      <header className="topbar">
        <button className="icon-btn" aria-label="Back" onClick={onBack}>{Icon.back}</button>
        <div className="topbar-title"><div className="app-name">Settings</div></div>
      </header>
      <div className="list">
        <section className="setting">
          <div className="setting-label">Account</div>
          <AccountCard settings={settings} names={names} actions={account} />
          <button className="btn link" onClick={() => setChoosing(true)}>Write as someone else without signing in</button>
        </section>
        <section className="setting">
          <div className="setting-label">Library</div>
          <div className="setting-value">{settings.libraryRoot}</div>
          <button className="btn" onClick={onChangeLibrary}>Choose another folder</button>
        </section>
        <section className="setting">
          <label className="toggle">
            <input type="checkbox" checked={settings.showOthers} onChange={(e) => onChange({ showOthers: e.target.checked })} />
            <span>Show notes from the other identities (computers, other phones), read only</span>
          </label>
        </section>
        <section className="setting">
          <div className="setting-label">Writing notes</div>
          <div className="chips">
            {([['pen', 'With a pen'], ['typing', 'By typing']] as const).map(([m, label]) => (
              <button key={m} className={`chip${settings.inputMode === m ? ' on' : ''}`} onClick={() => onChange({ inputMode: m })}>
                {label}
              </button>
            ))}
          </div>
          <p className="hint">With a pen, the pen writes in the margins and underlines or circles text; a finger scrolls. The pen's side button held down (or its eraser end) erases. The pen button on a paper switches too.</p>
          <details className="pen-test-wrap">
            <summary className="hint">Test the pen</summary>
            <PenTest />
          </details>
        </section>
        <section className="setting">
          <div className="setting-label">Colours</div>
          <div className="chips">
            {([['light', 'Light'], ['dark', 'Dark'], ['system', 'Same as phone']] as const).map(([t, label]) => (
              <button key={t} className={`chip${settings.theme === t ? ' on' : ''}`} onClick={() => onChange({ theme: t })}>
                {label}
              </button>
            ))}
          </div>
        </section>
        <section className="setting">
          <div className="setting-label">Text size of notes</div>
          <div className="chips">
            {(['S', 'M', 'L'] as const).map((s) => (
              <button key={s} className={`chip${settings.noteTextSize === s ? ' on' : ''}`} onClick={() => onChange({ noteTextSize: s })}>
                {s === 'S' ? 'Small' : s === 'M' ? 'Medium' : 'Large'}
              </button>
            ))}
          </div>
        </section>
        <section className="setting">
          <div className="setting-label">Syncing with FolderSync</div>
          <p className="hint">
            Obelus reads the library again whenever it comes back to the front. In FolderSync, sync the library folder
            both ways, and add a filter that skips files whose names contain <code>.tmp-</code> (half-written files the
            computer renames when done).
          </p>
        </section>
        <section className="setting">
          <div className="setting-label">About</div>
          <p className="hint">This phone&apos;s id: <code>{settings.phoneId}</code></p>
          {BUILD_LABEL && <p className="hint">Build: <code>{BUILD_LABEL}</code></p>}
        </section>
      </div>
      <Sheet open={choosing} onClose={() => setChoosing(false)} title="Whose notes?" tall>
        {owners === null ? <p className="hint pad">Reading the library…</p> : (
          <IdentityChooser owners={owners} names={names} phoneId={settings.phoneId} current={settings.authorId}
            onChoose={(id) => { onChange({ authorId: id }); setChoosing(false) }} />
        )}
      </Sheet>
    </div>
  )
}
