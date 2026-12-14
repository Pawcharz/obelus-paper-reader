import { useEffect, useState } from 'react'
import type { AddOutcome } from '../shared/api'
import type { PaperEntry } from '../shared/types'
import { addByText, addFile, addFileWithDetails, lookupTextFrom, type FileCheck } from './adding'
import type { MobileLibrary } from './library'
import { DetailsSheet, detailsValues, manualDetails } from './PaperDetails'
import { Incoming, isNative, type IncomingFile } from './platform/native'
import { Sheet } from './ui'

/** What asked to add papers: the + button, a file shared to the app, or a link shared to it. */
export type AddRequest = { kind: 'menu' } | { kind: 'file'; file: IncomingFile } | { kind: 'text'; text: string }

type NeedsDetails = Extract<FileCheck, { needs: 'details' }>

/**
 * Adding papers: an arXiv link or ID, a DOI or a title is looked up and its open PDF downloaded;
 * a PDF file is looked up from its first page, and its details asked for when nothing is found;
 * an HTML report is kept as it is, and the computer makes its PDF.
 */
export function AddPapers({ library, request, allTags, notify, onClose, onAdded }: {
  library: MobileLibrary
  request: AddRequest | null
  allTags: string[]
  notify: (text: string) => void
  onClose: () => void
  onAdded: (entry: PaperEntry) => void
}) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState('')
  const [details, setDetails] = useState<NeedsDetails | null>(null)

  const finish = (r: AddOutcome) => {
    if (r.ok) {
      const what = r.entry.meta.title
      notify(r.existed ? `Already in the library: ${what}`
        : r.entry.meta.todo?.length ? `Added: ${what}. Its PDF is made when the computer next opens the library.`
          : r.entry.meta.has_pdf ? `Added: ${what}` : `Added by title only (no open PDF found): ${what}`)
      onAdded(r.entry)
      onClose()
    } else notify(r.reason)
  }

  const lookUp = async (t: string) => {
    const q = lookupTextFrom(t)
    if (!q) return
    setBusy(`Looking up ${q.length > 60 ? `${q.slice(0, 60)}…` : q}`)
    try {
      finish(await addByText(library, q))
    } catch (e) {
      notify(`Could not add it: ${String(e)}`)
    } finally {
      setBusy('')
    }
  }

  const takeFile = async (file: IncomingFile) => {
    setBusy(`Reading ${file.name}`)
    try {
      const c = await addFile(library, file)
      if ('done' in c) finish(c.done)
      else setDetails(c)
    } catch (e) {
      notify(`This file could not be added: ${String(e)}`)
    } finally {
      setBusy('')
    }
  }

  // A shared file or link starts at once.
  useEffect(() => {
    if (request?.kind === 'file') void takeFile(request.file)
    else if (request?.kind === 'text') void lookUp(request.text)
    else setText('')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request])

  const pick = async () => {
    if (!isNative()) { notify('Choosing files works in the app on the phone.'); return }
    const r = await Incoming.pickFile().catch((e) => { notify(`Could not open the file picker: ${String(e)}`); return null })
    if (r && !('cancelled' in r)) await takeFile(r)
  }

  if (details) {
    const init = detailsValues({ title: details.title, authors: details.authors, year: details.year, url: '' })
    return (
      <DetailsSheet key={details.file.path} open heading={details.report ? 'Add an HTML report' : 'What is this paper?'}
        intro={details.report
          ? 'Reports are not looked up online. The phone keeps the report as it is; the computer makes its PDF the next time it opens the library (it needs its maths reader), and then it can be read and written on here too.'
          : 'No details were found online. Check these, read from the PDF, and fill in what is missing.'}
        initial={init} allTags={allTags} withTags={false} saveLabel="Add"
        onClose={() => { setDetails(null); onClose() }}
        onSave={(v) => {
          const d = details
          setDetails(null)
          setBusy('Adding')
          void addFileWithDetails(library, d, v.title, manualDetails(v), v.short_name)
            .then(finish)
            .catch((e) => notify(`Could not add it: ${String(e)}`))
            .finally(() => setBusy(''))
        }} />
    )
  }

  return (
    <>
      <Sheet open={request?.kind === 'menu' && !busy} onClose={onClose} title="Add a paper">
        <div className="form">
          <label className="field">
            <span className="field-label">arXiv link or ID, DOI, or title</span>
            <input className="field-input" value={text} placeholder="2301.04104, 10.1145/…, or the title" enterKeyHint="search"
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void lookUp(text) }} />
          </label>
          <button className="btn primary wide" disabled={!text.trim()} onClick={() => void lookUp(text)}>Look up and add</button>
          <div className="identity-sep">or</div>
          <button className="btn wide" onClick={() => void pick()}>Choose a PDF or an HTML report</button>
          <p className="hint small">
            From another app, Share a PDF, a report or a link to a paper to <b>Obelus</b>. Its open PDF is downloaded
            when there is one; otherwise it is listed by title, as on the computer.
          </p>
        </div>
      </Sheet>
      {busy && (
        <div className="sheet-wrap center">
          <div className="dialog"><p>{busy}…</p></div>
        </div>
      )}
    </>
  )
}
