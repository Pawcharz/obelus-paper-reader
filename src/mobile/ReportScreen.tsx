import { useEffect, useState } from 'react'
import { paperLabel, type PaperEntry } from '../shared/types'
import type { MobileLibrary } from './library'
import { Icon } from './ui'

/**
 * An HTML report added on the phone, before the computer has made its PDF: shown as the web page
 * it is, read only. Marks and notes need the PDF, which fixes where everything is on a page.
 */
export function ReportScreen({ library, entry, onBack }: { library: MobileLibrary; entry: PaperEntry; onBack: () => void }) {
  const [html, setHtml] = useState<string | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!entry.meta.original) return
    library.fs.readText(library.fs.join(entry.folder, entry.meta.original)).then(setHtml, (e) => setError(String(e)))
  }, [library, entry])
  return (
    <div className="screen report">
      <header className="topbar">
        <button className="icon-btn" aria-label="Back" onClick={onBack}>{Icon.back}</button>
        <div className="topbar-title">
          <div className="app-name small">{paperLabel(entry.meta)}</div>
          <div className="hint small">Read only until the computer makes its PDF</div>
        </div>
      </header>
      <p className="hint pad banner">
        The computer turns this report into a PDF the next time it opens the library (it needs its maths reader). After
        a sync it opens here as a paper you can mark and write notes on.
      </p>
      {error && <div className="error pad">Could not read the report: {error}</div>}
      {html !== null && <iframe className="report-frame" title={entry.meta.title} sandbox="allow-scripts" srcDoc={html} />}
    </div>
  )
}
