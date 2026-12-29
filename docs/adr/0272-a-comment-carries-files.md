# 0272 — A comment carries files

- Status: Accepted; amended by 0280
- Date: 2026-12-29
- Extends: 0122 (a copy keeps its rows' comments), 0136 (a file no cell holds is
  released), 0248 (what is said of a cell), 0264 (comments for programs)
- Relates to: 0127 (who may do what)

## Context

"The total is wrong, look" needs the picture. A comment held words alone, so
the capture of a screen went into a field of files when the table had one and
the reader could write, or by mail when not. The discussion and what it was
about were in two places, and a field meant for contracts held screenshots.

## Decision

- **A comment names files as a cell does:** by their keys, in `comments.files`,
  ten at most. It may hold them without a word.
- **They are read by whoever reads the comment:** a comment on a field is read
  by those who read that field of that row, and so are its files. A key alone
  opens nothing.
- **Sending one takes the right to comment, not to write.** With `for=comment`,
  `POST /api/attachments` asks `rows.comment`; without it, `rows.write` as
  before.
- **A comment carries what its author sent, to that table.** Naming a file
  someone else sent is refused as one that does not exist, unless the comment
  already carried it: a key overheard gives no way to read what it names.
- **It is a file like the others:** checked and shrunk to a thumbnail the same
  way, counted in the quotas, held while its comment is, and released once the
  comment is deleted or corrected without it. A row in the trash lets go of its
  comments' files as of its cells' (ADR 0136), and holds them again once it is
  restored. A client's rows are in their database, where TableurDB does not look
  which are gone: there a file is held as long as its comment.
- **A restore point and a copy of a base bring them;** a copy of a table leaves
  them, as it leaves the files of its cells.
- **Programs carry them too:** `files` over REST, and in the event of a webhook
  that sends values. The MCP server names them and sends none: it has no way to
  send a file. An automation that writes `{{comment_text}}` gives the files'
  names when the comment holds nothing else.

## Consequences

- `text` may be left out of a comment written by REST when `files` is there, and
  an event may bring an empty `text`: a program that shows one looks at `files`.
- A restore point or a copy of a base may bring a comment without a file it
  carried: one the store lost, or of a kind or a size the instance no longer
  takes. A comment that held nothing else says that its file is no longer here;
  one that has words says nothing of it.

## Rejected

- **Files in the words,** as a link the reader's page would draw: a file must be
  known to be held, and words are not read for that.
- **A field of files made for the discussion.** Every table would need one, its
  readers would have to write, and nothing would say which file answers what.
