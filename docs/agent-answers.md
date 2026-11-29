# Answers on the page: the file format for agents

An agent working in the library folder (Claude Code, say) can answer a question the reader wrote in the
margin, or comment on something they marked. Each answer is one Markdown file. The app shows a ✦ on the
note or mark, and a tap opens the answer right there. The same text is in the library's `AGENTS.md`, which
the app writes from `src/main/agentGuide.ts`.

## Where

```
papers/<id>--<title>/people/<author-id>/answers/<any-name>.md
```

`<author-id>` is the reader's own folder, the one that holds their `annotations.json` (the `google-…`
folder when they are signed in). Make `answers/` if it is not there. The app notices a new, changed or
removed file within a second; no restart.

## The file

```markdown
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

See [Eq. 3](<text:4:Training objective>).
```

| Field | Meaning |
|---|---|
| `about` | Required. `note:<id>` for a margin note (`marginNotes[].id` in `annotations.json`) or `mark:<id>` for a mark (`targets[].id`). Copy the id exactly. |
| `kind` | `answer` (the default) or `comment`, for a remark nobody asked for. Only the label changes. |
| `generated_by` | Who wrote it, such as `claude`. Shown over the answer. |
| `created` | ISO time. When missing or unreadable, the file's modified time is used. |
| `id` | Optional. The file name without `.md` when missing. |

The body is Markdown (GitHub flavour) with `$…$` and `$$…$$` maths, and the links side notes understand:
`note:<id>`, `mark:<id>`, `page:<n>`, `<text:N:words>` and web links.

## Rules

- One file is about one note or one mark. Several files about the same one are all shown, oldest first.
- To change an answer, rewrite its file. To withdraw one, delete the file.
- Never write to `annotations.json` or `ink.json`. Answers are separate files so that nothing an agent
  writes can damage the reader's own notes.
- Keep answers short. A long write-up belongs in a side note (`people/<author-id>/notes/`).

## What the app does with odd files

- A file whose note or mark was deleted, or with no readable `about`, is not lost: it is listed at the end
  of the Margin notes list as an "answer with no note", where the reader can delete it.
- Broken frontmatter: the whole file is shown as text, attached to nothing.
- A file that is not `.md`, or sits anywhere else, is ignored.

## In the app

- **On the page:** a ✦ at the top right corner of an answered note, or after the last line of a marked
  passage (with a count when there are several). A tap with pen or finger opens the answers in a card under
  it; × on the card, the ✦ again, or a pen tap on blank paper closes it. Tapping the note or mark itself shows the
  same answers at the end of its menu.
- **Notes pane:** each answer sits under its note in the Margin notes list; a mark with a comment gets its
  own row.
- **Find:** a match in an answer is a stop among the margin notes; going to it opens the answer.
- **Delete…** on an answer asks first, then moves its file to the Recycle Bin.

Code: `src/shared/answers.ts` (format and matching), `PaperStore.listAnswers` (reading),
`src/renderer/reader/Answers.tsx` (showing).
