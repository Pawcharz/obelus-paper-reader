import { useState } from 'react'
import { parseAuthors, parseYear } from '../shared/pdfDetails'
import { suggestTags, tagKey } from '../shared/tags'
import type { ManualDetails } from '../shared/api'
import { Sheet } from './ui'

/** The details form, for a paper being added (nothing found online, or a report) or being edited. */
export interface DetailsValues {
  title: string
  short_name: string
  authors: string
  year: string
  url: string
  tags: string[]
}

export function detailsValues(m: { title: string; short_name?: string; authors: string[]; year: number | null; url: string; tags?: string[] }): DetailsValues {
  return { title: m.title, short_name: m.short_name ?? '', authors: m.authors.join(', '), year: m.year ? String(m.year) : '', url: m.url, tags: m.tags ?? [] }
}

export function manualDetails(v: DetailsValues): ManualDetails {
  return { authors: parseAuthors(v.authors), year: parseYear(v.year), url: v.url.trim() }
}

const FIELDS = [
  ['title', 'Title', ''],
  ['short_name', 'Short name', 'What people call it, such as DreamerV3 (optional)'],
  ['authors', 'Authors', 'Separated by commas'],
  ['year', 'Year', 'Such as 2015'],
  ['url', 'Link', 'Where it came from (optional)']
] as const

/** Tags: the paper's as chips (✕ removes), and a field that offers the library's tags while typing. */
export function TagEditor({ tags, allTags, onChange }: { tags: string[]; allTags: string[]; onChange: (tags: string[]) => void }) {
  const [typed, setTyped] = useState('')
  const s = suggestTags(typed, allTags, tags)
  const add = (t: string) => {
    const tag = t.trim()
    if (tag && !tags.some((x) => tagKey(x) === tagKey(tag))) onChange([...tags, tag])
    setTyped('')
  }
  return (
    <div className="tag-editor">
      <div className="tags">
        {tags.map((t) => (
          <button key={t} className="tag removable" aria-label={`Remove tag ${t}`} onClick={() => onChange(tags.filter((x) => x !== t))}>
            {t} <span aria-hidden>✕</span>
          </button>
        ))}
      </div>
      <div className="tag-add">
        <input className="field-input" value={typed} placeholder="Add a tag" enterKeyHint="done"
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(s.complete[0] ?? typed) } }} />
        <button className="btn small" disabled={!typed.trim()} onClick={() => add(typed)}>Add</button>
      </div>
      {(s.complete.length > 0 || s.didYouMean.length > 0) && (
        <div className="chips wrap">
          {s.complete.map((t) => <button key={t} className="chip" onClick={() => add(t)}>{t}</button>)}
          {s.didYouMean.map((t) => <button key={t} className="chip maybe" onClick={() => add(t)}>{t}?</button>)}
        </div>
      )}
    </div>
  )
}

export function DetailsSheet({ open, heading, intro, initial, allTags, withTags, saveLabel, onSave, onClose }: {
  open: boolean
  heading: string
  intro?: string
  initial: DetailsValues
  allTags: string[]
  withTags: boolean
  saveLabel: string
  onSave: (v: DetailsValues) => void
  onClose: () => void
}) {
  const [v, setV] = useState(initial)
  const [missing, setMissing] = useState(false)
  const save = () => {
    if (!v.title.trim()) { setMissing(true); return }
    onSave({ ...v, title: v.title.trim(), short_name: v.short_name.trim() })
  }
  return (
    <Sheet open={open} onClose={onClose} title={heading} tall>
      <div className="form">
        {intro && <p className="hint">{intro}</p>}
        {FIELDS.map(([key, label, hint]) => (
          <label key={key} className="field">
            <span className="field-label">{label}</span>
            <input className={`field-input${key === 'title' && missing ? ' bad' : ''}`} value={v[key]} placeholder={hint}
              inputMode={key === 'year' ? 'numeric' : key === 'url' ? 'url' : 'text'}
              onChange={(e) => { setV({ ...v, [key]: e.target.value }); if (key === 'title') setMissing(false) }} />
            {key === 'title' && missing && <span className="error small">A title is needed.</span>}
          </label>
        ))}
        {withTags && (
          <div className="field">
            <span className="field-label">Tags</span>
            <TagEditor tags={v.tags} allTags={allTags} onChange={(tags) => setV({ ...v, tags })} />
          </div>
        )}
        <div className="dialog-buttons">
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" onClick={save}>{saveLabel}</button>
        </div>
      </div>
    </Sheet>
  )
}
