import { ReactNode, useEffect, useRef } from 'react'
import { App as CapApp } from '@capacitor/app'
import { isNative } from './platform'

/**
 * Android's back button and gesture: the newest handler that is still mounted gets it (a sheet
 * before the reader, the reader before the library). With none left the app closes.
 */
const backStack: { current: () => void }[] = []
let backInstalled = false

function installBack(): void {
  if (backInstalled || !isNative()) return
  backInstalled = true
  void CapApp.addListener('backButton', () => {
    const top = backStack[backStack.length - 1]
    if (top) top.current()
    else void CapApp.exitApp()
  })
}

export function useBack(handler: (() => void) | null): void {
  const ref = useRef(handler ?? (() => undefined))
  ref.current = handler ?? (() => undefined)
  const active = handler !== null
  useEffect(() => {
    if (!active) return
    installBack()
    const entry = { current: () => ref.current() }
    backStack.push(entry)
    return () => {
      const i = backStack.indexOf(entry)
      if (i >= 0) backStack.splice(i, 1)
    }
  }, [active])
}

/** Runs `fn` whenever the app comes back to the front, when FolderSync may have changed files. */
export function useResume(fn: () => void): void {
  const ref = useRef(fn)
  ref.current = fn
  useEffect(() => {
    if (isNative()) {
      const h = CapApp.addListener('resume', () => ref.current())
      return () => void h.then((x) => x.remove())
    }
    const onVis = () => document.visibilityState === 'visible' && ref.current()
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [])
}

/** A panel that slides up from the bottom, closed by its handle, the dimmed page or Back. */
export function Sheet({ open, onClose, title, children, tall, actions }: {
  open: boolean
  onClose: () => void
  title?: ReactNode
  children: ReactNode
  tall?: boolean
  actions?: ReactNode
}) {
  useBack(open ? onClose : null)
  if (!open) return null
  return (
    <div className="sheet-wrap" onClick={onClose}>
      <div className={`sheet${tall ? ' tall' : ''}`} onClick={(e) => e.stopPropagation()} role="dialog">
        <div className="sheet-head">
          <button className="sheet-grip" aria-label="Close" onClick={onClose} />
          <div className="sheet-title">{title}</div>
          {actions}
          <button className="icon-btn" aria-label="Close" onClick={onClose}>✕</button>
        </div>
        <div className="sheet-body">{children}</div>
      </div>
    </div>
  )
}

/** Asks before something that cannot be undone. */
/** A yes/no question. `safe`: the yes is not destructive, so it is the blue button and no is "Not now". */
export function Confirm({ text, yes, onYes, onNo, safe }: { text: string; yes: string; onYes: () => void; onNo: () => void; safe?: boolean }) {
  useBack(onNo)
  return (
    <div className="sheet-wrap center" onClick={onNo}>
      <div className="dialog" onClick={(e) => e.stopPropagation()} role="alertdialog">
        <p>{text}</p>
        <div className="dialog-buttons">
          <button className="btn" onClick={onNo}>{safe ? 'Not now' : 'Cancel'}</button>
          <button className={`btn ${safe ? 'primary' : 'danger'}`} onClick={onYes}>{yes}</button>
        </div>
      </div>
    </div>
  )
}

export const Icon = {
  back: <svg viewBox="0 0 24 24" width="24" height="24"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" /></svg>,
  gear: <svg viewBox="0 0 24 24" width="22" height="22"><path d="M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58a.49.49 0 0 0 .12-.61l-1.92-3.32a.49.49 0 0 0-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54a.48.48 0 0 0-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96a.48.48 0 0 0-.59.22L2.74 8.87a.47.47 0 0 0 .12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58a.49.49 0 0 0-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32a.47.47 0 0 0-.12-.61z" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" /><circle cx="12" cy="12" r="3.2" fill="none" stroke="currentColor" strokeWidth="1.7" /></svg>,
  search: <svg viewBox="0 0 24 24" width="20" height="20"><circle cx="10.5" cy="10.5" r="6" fill="none" stroke="currentColor" strokeWidth="2" /><path d="M15 15l5 5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>,
  notes: <svg viewBox="0 0 24 24" width="22" height="22"><path d="M5 4h14v12l-4 4H5z" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" /><path d="M8 9h8M8 13h5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>,
  margins: <svg viewBox="0 0 24 24" width="22" height="22"><rect x="7" y="3" width="10" height="18" fill="none" stroke="currentColor" strokeWidth="2" /><path d="M2 8h3M2 12h3M19 10h3M19 14h3" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>,
  plus: <svg viewBox="0 0 24 24" width="22" height="22"><path d="M12 5v14M5 12h14" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" /></svg>,
  refresh: <svg viewBox="0 0 24 24" width="22" height="22"><path d="M20 12a8 8 0 1 1-2.3-5.6M20 4v5h-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>,
  minus: <svg viewBox="0 0 24 24" width="22" height="22"><path d="M5 12h14" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" /></svg>,
  fit: <svg viewBox="0 0 24 24" width="22" height="22"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>,
  menu: <svg viewBox="0 0 24 24" width="24" height="24"><path d="M4 7h16M4 12h16M4 17h16" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" /></svg>,
  map: <svg viewBox="0 0 24 24" width="22" height="22"><rect x="3" y="3" width="7" height="5" rx="1.2" fill="none" stroke="currentColor" strokeWidth="2" /><rect x="14" y="16" width="7" height="5" rx="1.2" fill="none" stroke="currentColor" strokeWidth="2" /><rect x="3" y="16" width="7" height="5" rx="1.2" fill="none" stroke="currentColor" strokeWidth="2" /><path d="M6.5 8v8M8 8l9 8" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>,
  person: <svg viewBox="0 0 24 24" width="22" height="22"><circle cx="12" cy="8" r="4" fill="none" stroke="currentColor" strokeWidth="2" /><path d="M4 21c1-4.5 4.5-6.5 8-6.5s7 2 8 6.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>,
  box: <svg viewBox="0 0 24 24" width="22" height="22"><rect x="4" y="5" width="16" height="14" rx="1" fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray="3 2.5" /><path d="M8 12h8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>,
  undo: <svg viewBox="0 0 24 24" width="22" height="22"><path d="M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>,
  more: <svg viewBox="0 0 24 24" width="22" height="22"><circle cx="12" cy="5" r="1.8" fill="currentColor" /><circle cx="12" cy="12" r="1.8" fill="currentColor" /><circle cx="12" cy="19" r="1.8" fill="currentColor" /></svg>,
  trash: <svg viewBox="0 0 24 24" width="22" height="22"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>,
  download: <svg viewBox="0 0 24 24" width="22" height="22"><path d="M12 4v11M7 10l5 5 5-5M5 20h14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>,
  edit: <svg viewBox="0 0 24 24" width="22" height="22"><path d="M4 20h4L19 9l-4-4L4 16z" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" /></svg>,
  pen: <svg viewBox="0 0 24 24" width="22" height="22"><path d="M15.5 4.5l4 4L9 19l-5 1 1-5z" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" /><path d="M13 7l4 4" stroke="currentColor" strokeWidth="2" /></svg>,
  eraser: <svg viewBox="0 0 24 24" width="22" height="22"><path d="M8 20h12M4.5 14.5l9-9a2 2 0 0 1 2.8 0l3.2 3.2a2 2 0 0 1 0 2.8L12 19H8.5z" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" /><path d="M9 10l5 5" stroke="currentColor" strokeWidth="2" /></svg>,
  keyboard: <svg viewBox="0 0 24 24" width="22" height="22"><rect x="2.5" y="6" width="19" height="12" rx="2" fill="none" stroke="currentColor" strokeWidth="2" /><path d="M6 10h1M9.5 10h1M13 10h1M16.5 10h1M7 14h10" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>,
  folder: <svg viewBox="0 0 24 24" width="22" height="22"><path d="M3 6h7l2 2h9v11H3z" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" /></svg>
}
