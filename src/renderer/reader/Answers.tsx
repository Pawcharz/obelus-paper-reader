import { ReactNode, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import 'katex/dist/katex.min.css'
import { Answer, answerLabel } from '../../shared/answers'
import { MathLayout, PaperEntry } from '../../shared/types'
import { askConfirm } from '../confirm'
import { TRASH } from '../keys'
import { rehypeMathLayout } from './mathLayout'
import { LinkProps, NoteLink, noteUrl } from './noteLinks'

/**
 * The answers an agent wrote for a paper, read again whenever one of their files is added, changed
 * or removed on disk.
 */
export function useAnswers(entry: PaperEntry | null): { answers: Answer[]; reload: () => Promise<void> } {
  const paperId = entry?.meta.id ?? null
  const folder = entry?.folder ?? ''
  const [answers, setAnswers] = useState<Answer[]>([])
  const reload = useCallback(async () => {
    if (!paperId) { setAnswers([]); return }
    const list = await window.api.listAnswers(paperId).catch(() => [] as Answer[])
    setAnswers(list)
  }, [paperId])
  useEffect(() => {
    setAnswers([])
    void reload()
    if (!folder) return
    const norm = folder.replace(/\\/g, '/')
    return window.api.onChange((e) => {
      if (e.kind === 'notes' && e.folder === norm) void reload()
    })
  }, [reload, folder])
  return { answers, reload }
}

interface ViewProps {
  links: LinkProps
  mathLayout?: MathLayout
  /** Called after an answer's file went to the Recycle Bin. */
  onDeleted: () => void
}

/** Asks, then moves the answer's file to the Recycle Bin, where it can be restored. */
async function deleteAnswer(a: Answer, onDeleted: () => void): Promise<void> {
  const ok = await askConfirm({
    title: `Delete this ${a.kind}?`,
    body: `Its file goes to the ${TRASH}, where it can be restored. Your own note stays as it is.`,
    action: `Delete ${a.kind}`
  })
  if (!ok) return
  await window.api.deleteAnswer(a.path)
  onDeleted()
}

/** The reader's notes, when the text links to one of them (so a broken link shows as broken); else nothing to wait on. */
function notesFor(body: string, links: LinkProps): LinkProps['annotations'] {
  return /\]\(<?(note|mark):/i.test(body) ? links.annotations : null
}

/**
 * One answer: who wrote it and when, a way to delete it, and its text typeset. The reader renders
 * often (every pen stroke), so this renders again only when the answer or the notes it links to
 * change; `live` always holds the latest handlers, so a skipped render never leaves an old one behind.
 */
const AnswerView = memo(function AnswerView({ answer, live, mathLayout, notes }: {
  answer: Answer; live: { current: ViewProps }; mathLayout: MathLayout; notes: LinkProps['annotations']
}) {
  const body = useMemo(() => {
    const links: LinkProps = {
      annotations: notes,
      onJumpNote: (n) => live.current.links.onJumpNote(n),
      onJumpTarget: (id) => live.current.links.onJumpTarget(id),
      onJumpPage: (page) => live.current.links.onJumpPage(page),
      onJumpText: (page, quote) => live.current.links.onJumpText(page, quote),
      onWebLink: (...a) => live.current.links.onWebLink(...a),
      onSideNote: (id, anchor) => live.current.links.onSideNote?.(id, anchor)
    }
    const components = {
      a: ({ href, children }: { href?: string; children?: ReactNode }) => <NoteLink href={href} {...links}>{children}</NoteLink>
    }
    const rehypePlugins = [[rehypeMathLayout, { mode: mathLayout }], rehypeKatex] as never
    return <Markdown remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={rehypePlugins} urlTransform={noteUrl} components={components}>{answer.body}</Markdown>
  }, [answer.body, mathLayout, notes, live])
  return (
    <div className="answer" data-testid="answer" data-answer={answer.id}>
      <div className="answer-head">
        <span className="answer-by" data-testid="answer-by">✦ {answerLabel(answer)}</span>
        <button className="danger" data-testid="answer-delete" title={`Move this ${answer.kind} to the ${TRASH}`}
          onClick={() => void deleteAnswer(answer, () => live.current.onDeleted())}>Delete…</button>
      </div>
      <div className="markdown answer-body" data-testid="answer-body">
        {body}
      </div>
    </div>
  )
})

/** The answers of one note or mark, oldest first. */
export function AnswerList({ answers, ...rest }: ViewProps & { answers: Answer[] }) {
  const live = useRef(rest)
  live.current = rest
  return <>{answers.map((a) => <AnswerView key={a.path} answer={a} live={live} mathLayout={rest.mathLayout ?? 'wrap'} notes={notesFor(a.body, rest.links)} />)}</>
}
