import { useEffect, useRef, useState } from 'react'
import type { Target } from '../../shared/types'
import { targetLabel } from '../../shared/inkLogic'
import { MathText } from '../../renderer/MathText'
import { useBack } from '../ui'

export type EditorState =
  | { kind: 'new'; page: number; targetIds: string[]; newTarget?: Target; about?: Target }
  | { kind: 'edit'; noteId: string; text: string; page: number; about?: Target }

/**
 * Typing a margin note, full screen so the keyboard leaves room. Maths between $ signs is shown
 * typeset below as it is typed, as the computer shows it in the margin.
 */
export function NoteEditor({ state, onSave, onCancel }: { state: EditorState; onSave: (text: string) => Promise<void>; onCancel: () => void }) {
  const [text, setText] = useState(state.kind === 'edit' ? state.text : '')
  const [saving, setSaving] = useState(false)
  const area = useRef<HTMLTextAreaElement>(null)
  const original = state.kind === 'edit' ? state.text : ''

  useBack(onCancel)
  useEffect(() => {
    // Focus after the editor is in place, so the keyboard opens on it.
    const t = setTimeout(() => {
      area.current?.focus()
      const n = area.current?.value.length ?? 0
      area.current?.setSelectionRange(n, n)
    }, 60)
    return () => clearTimeout(t)
  }, [])

  const save = async () => {
    setSaving(true)
    await onSave(text)
    setSaving(false)
  }

  const about = state.about ? targetLabel(state.about) : ''
  return (
    <div className="editor" role="dialog" aria-label="Note">
      <header className="topbar">
        <button className="btn link" onClick={onCancel}>Cancel</button>
        <div className="topbar-title center">
          <div className="paper-name">{state.kind === 'edit' ? 'Edit note' : 'New note'}</div>
          <div className="hint small">p. {state.page + 1}</div>
        </div>
        <button className="btn primary" disabled={saving || text === original} onClick={() => void save()}>
          {state.kind === 'edit' && !text.trim() ? 'Delete' : 'Save'}
        </button>
      </header>
      {about && (
        <div className="editor-about">
          <MathText text={about.length > 400 ? `${about.slice(0, 400)}…` : about} />
        </div>
      )}
      <textarea
        ref={area}
        className="editor-text"
        value={text}
        placeholder="Your note. Maths between $ signs, like $x^2$."
        onChange={(e) => setText(e.target.value)}
        autoCapitalize="sentences"
        spellCheck
      />
      {text.includes('$') && (
        <div className="editor-preview">
          <div className="hint small">As it will show</div>
          <MathText text={text} pandoc />
        </div>
      )}
    </div>
  )
}
