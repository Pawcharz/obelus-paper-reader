import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { exists, writeAtomic } from './storage/atomic'

/** The first line of every guide file the app writes. Without it, the file is the reader's own. */
export const GUIDE_MARKER =
  '<!-- Written by Paper Reader, which replaces this file when it changes. Delete this line to keep your own version. -->'

/**
 * Instructions for coding agents (Claude Code and others) working in the library folder:
 * where things are, and how to write side notes the app understands.
 */
export const AGENT_GUIDE = `${GUIDE_MARKER}
# Working with this Paper Library

This folder is the library of the Obelus app. The reader reads papers with a pen; you can read
their notes, answer them on the page, and write side notes that the app shows next to the paper.

## Where things are

Each paper is a folder: \`papers/<id>--<title>/\`.

| File | Contents |
|---|---|
| \`paper.pdf\` | The paper. Never modify it. |
| \`original.html\` | Only for papers added from an HTML report: the report itself. \`paper.pdf\` was made from it with scroll boxes, tabs and collapsed parts opened; \`original\` in \`paper.md\` names it |
| \`paper.md\` | Metadata and tags, in the frontmatter. \`short_name\` is what the paper is usually called (such as DreamerV3), shown instead of its title; refer to papers by it when it is set |
| \`people/<author-id>/annotations.json\` | Marks (\`targets\`) and handwritten margin notes (\`marginNotes\`) with their text |
| \`people/<author-id>/ink.json\` | Raw pen strokes. Rarely needed, and never edit it. |
| \`people/<author-id>/regions/*.png\` | Pictures of figures, tables and equations the reader marked |
| \`people/<author-id>/answers/*.md\` | Your answers and comments, each attached to one handwritten note or mark and shown on the page beside it |
| \`people/<author-id>/notes/*.md\` | Side notes, shown in the app's right pane |
| \`people/<author-id>/fixes/*.md\` | Corrected texts for handwritten notes the app read wrongly. The app applies each, then deletes the file |
| \`backups/<date> …/\` | Only after a report was rebuilt from its HTML: the PDF and the notes as they were before. Old page numbers and positions; never read notes from here, and never edit or delete it |

Do not edit \`annotations.json\` or \`ink.json\`: the app owns them, and while the paper is open its next
save would undo your edit. To correct what a handwritten note says, write a fix instead (below).

\`<author-id>\` is the reader's own folder. When the reader is signed in to the app with Google it is
the one whose name starts with \`google-\`; otherwise each computer has its own. If there is a
\`google-\` folder, read and write there.

## Reading the notes

- \`marginNotes[].id\` identifies a handwritten note, \`page\` is its page counted from 0, and \`text\` is the handwriting as text.
- \`kind\` is \`note\`, \`question\` or \`drawing\`.
- \`marginNotes[].targetIds\` points to entries in \`targets\`. A text target has \`quote.exact\`, and a region target has \`image\`.
- \`corrected: false\` means the text came straight from handwriting recognition and may contain mistakes. \`candidates\` holds the alternatives for each word, and \`alternatives\` holds what other languages' recognizers read. If the text looks wrong, check \`alternatives\` before guessing.

### Correcting a note's text

When \`text\` does not match the handwriting (read the ink, or ask the reader), write one file per note
in \`people/<author-id>/fixes/\` (make the folder if it is not there), named \`<note id>.md\`:

\`\`\`markdown
---
about: note:m_abc123
---
The whole corrected text, maths in $…$, lines as the reader wrote them
\`\`\`

The body replaces the note's whole text and marks it as corrected. This is safe while the app is open:
the app applies the fix as an ordinary edit (the reader can undo it), saves, and then deletes the file.
A fix for a note that no longer exists is deleted too. A file still there means the paper has not been
opened since; it is applied when it is.

### When a note has no target

If \`targetIds\` is empty, the note says nothing about what it refers to. **Do not guess from position or page. Ask the reader what it refers to.**

## Answering on the page

To answer a question the reader wrote in the margin, or to comment on something they marked, write one
Markdown file per answer in \`people/<author-id>/answers/\` (make the folder if it is not there). The
reader then sees a ✦ on that note or mark and opens your answer right there, without a restart.

**This is the default.** Every answer or remark about one of the reader's handwritten notes or marks
goes on the page, so the reader sees it while scrolling the paper, even when you also write a side
note. When the full answer is long, put a short version on the page (a few sentences that answer the
question) and end it with a link to the full answer, \`[Longer answer in the side note “<its title>”](side:<side note id>#<note or mark id>)\`,
such as \`[Longer answer in the side note “Answers”](side:n-answers-1#m_mwcd6elsyc6grn82)\`. Tapping
it opens that side note in the pane, at the heading or item that links to the same note or mark, so
start that part of the side note with such a link (see "Links in side notes"). A note you only agree
with gets "Agreed." and at most one sentence.

\`\`\`markdown
---
about: note:m_mwcd6elsyc6grn82
kind: answer
generated_by: claude
created: 2026-11-29T10:15:00Z
---

Because the controller only sees the latent state $z_t$, so it can be trained inside the model:

$$
a_t = W_c [z_t, h_t] + b_c
$$
\`\`\`

- \`about\` (required) is \`about: note:<marginNotes[].id>\` or \`about: mark:<targets[].id>\`, the id copied exactly from \`annotations.json\`. One file is about one note or one mark.
- \`kind\` is \`answer\` (to a question) or \`comment\` (a remark nobody asked for). \`generated_by\` is your name, and \`created\` the time now, in ISO form.
- The text is Markdown with \`$…$\` and \`$$…$$\` maths, and the same links as side notes (below). Keep it short: a few sentences that answer the question. Longer write-ups belong in a side note.
- Name the file as you like, ending in \`.md\`, such as \`m_mwcd6elsyc6grn82.md\`. To change an answer, rewrite its file. A second file about the same note is shown as a second answer.
- Never write answers into \`annotations.json\`. Answer only what you can attach: for a note with no target that you cannot understand, ask the reader (see above) rather than guess.
- If the reader later deletes the note, your file stays and the app lists it as an answer with no note. The reader deletes answers in the app; do not delete files they have not asked you to.

## Writing a side note

Create a Markdown file in \`people/<author-id>/notes/\`. It appears in the app without a restart.

\`\`\`markdown
---
id: n-summary-1
author: <author-id>
generated_by: claude
kind: summary
title: Summary
targets: []
---

Text, with $math$ if needed.
\`\`\`

## Links in side notes (required)

The reader taps these links in the app, so **whenever a side note quotes, answers or refers to one of
the reader's handwritten notes, link to it**. The same goes for marks and pages.

| Link | Tapping it | Example |
|---|---|---|
| \`[text](note:<marginNotes[].id>)\` | Scrolls to that handwritten note and selects it | \`[p. 9, “Why?”](note:m_mwcd6elsyc6grn82)\` |
| \`[text](mark:<targets[].id>)\` | Scrolls to that underline, circle or region and flashes it | \`[the circled sentence](mark:t_mwcd5k2a1b2c3d4e)\` |
| \`[text](page:<n>)\` | Scrolls to page n, **counted from 1** as the app shows it | \`[p. 9](page:9)\` |
| \`[text](<text:N:words>)\` | Scrolls to those words on page N (counted from 1) and flashes them; if they are not there, the page top | \`[Eq. 3](<text:4:Training objective>)\` |
| \`[text](side:<id>#<note or mark id>)\` | Opens the side note with that \`id\` (its frontmatter \`id\`, or its file name without \`.md\`) in the pane, at the part that links to that note or mark; without \`#…\`, at its top | \`[Longer answer](side:n-answers-1#m_mwcd6elsyc6grn82)\` |
| \`[text](https://…)\` | Opens a menu: preview the paper, add it to a reading map as a suggestion, or open the link | \`[MuZero (Schrittwieser et al., 2019)](https://arxiv.org/abs/1911.08265)\` |

- For a paper, link straight to its PDF or its arXiv page (\`https://arxiv.org/abs/…\`), so the app can open it, and put the year in the link text, such as "(Hafner et al., 2023)": the app uses the year to place the paper before or after this one on a reading map.
- To point at a page of another paper, add \`#page=N\` to the address (N counted from 1), such as \`[World Models, p. 10](https://arxiv.org/abs/1803.10122#page=10)\`. The app opens that paper at that page, from the library when it is there.
- To point at an equation, a figure, a table or a sentence, use a \`text:\` link rather than \`page:\`: copy a few distinctive words (4–8) exactly from the paper's text on that page, such as the sentence just before an equation or the start of a caption (\`<text:5:Figure 2: Latent dynamics>\`). Case, spacing, punctuation and hyphenation at line ends do not matter, but the words must be the PDF's own, not a paraphrase or LaTeX. Keep the angle brackets: without them a link with spaces is not a link. Leave out \`(\`, \`)\`, \`<\` and \`>\` from the words.
- Copy ids exactly from \`annotations.json\`; never invent one. A link to an id that does not exist shows as broken.
- \`page\` in \`annotations.json\` counts from 0, so the page to show the reader is \`page + 1\`.
- Answer every question on the page (see "Answering on the page"), also those a side note goes through at length. In a longer write-up that goes through several of the reader's questions, start each item with a link to the question:

\`\`\`markdown
### [p. 9: “Why do they train the controller in the dream?”](note:m_mwcd6elsyc6grn82)
Because…
\`\`\`

- For papers, write the link text as \`Title or short name (Authors, Year)\` and link to arXiv (\`https://arxiv.org/abs/<id>\`) or the DOI (\`https://doi.org/<doi>\`) when there is one. The preview finds the paper from the arXiv id or DOI in the link, and otherwise from the link text.

## Reading maps

A map is \`maps/<name>.json\`. Papers not yet in the library only need their full \`title\`. Put what people call a paper (such as Transformer) in \`short_name\`, never in \`title\`: the box shows it, and it becomes the paper's short name when the paper is added to the library.

\`\`\`json
{
  "name": "My map",
  "nodes": [{ "paperId": "arxiv:1706.03762", "title": "Attention Is All You Need", "short_name": "Transformer", "group": "g1" }],
  "groups": [{ "id": "g1", "title": "Foundations", "collapsed": false }],
  "edges": [{ "from": "arxiv:1706.03762", "to": "arxiv:2006.11239", "status": "confirmed" }]
}
\`\`\`

An arrow means "read \`from\` before \`to\`". Loops are not allowed.
`

/** Claude Code reads CLAUDE.md, which only pulls in the shared guide. */
export const CLAUDE_POINTER = `${GUIDE_MARKER}
@AGENTS.md
`

/**
 * Puts the guide in the library root. A file the reader made or changed (no marker on its first
 * line) is never touched.
 */
export async function writeAgentGuide(root: string): Promise<void> {
  for (const [name, text] of [['AGENTS.md', AGENT_GUIDE], ['CLAUDE.md', CLAUDE_POINTER]] as const) {
    const path = join(root, name)
    if (await exists(path)) {
      const current = (await fs.readFile(path, 'utf8')).replace(/\r\n/g, '\n')
      if (!current.startsWith(GUIDE_MARKER) || current === text) continue
    }
    await writeAtomic(path, text)
  }
}
