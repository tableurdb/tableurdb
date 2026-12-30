# 0308 — An answer is corrected by whoever sent it

- Status: Accepted
- Date: 2026-12-30
- Extends: [0247](0247-a-creation-sent-again.md) (a creation sent again)
- Relates to: [0266](0266-a-link-that-completes-a-row.md) (a link completes a row)

## Context

A date typed wrong, a telephone with a digit missing: whoever had just sent a form could only
send it again, and left two rows, or write to its maker, who corrected by hand. A link to a row
already lets someone complete it; it is made by a member, one row at a time.

## Decision

- **A form may let its answers be corrected, for a number of days:** one to seven, in its
  settings, none by default. The page of thanks then has a button, "Correct your response",
  which opens the form filled in with what the row holds. What is sent there changes that row.
- **It is the form's own link, opened with the key its page sent the answer under** (ADR 0247):
  a random name, which nobody else holds. The page's address then carries it, and may be kept.
  Nothing is made or stored for it.
- **So all that the link asks is asked again, as it is now:** its password, its end, that it was
  not revoked, the time the form takes answers. Where the form is for signed-in people, the key
  is known under the account that answered, and no other opens it.
- **What it shows is what the form names,** and what whoever made its link may give out: it takes
  the rights of a link to a row (reading, writing, publishing, exporting), read again each time.
  A field that the table requires and the form does not name is asked of a new answer, and not
  shown here: whoever may require a field could otherwise show what the team wrote in it.
  The rules, the conflicts and the row's trail are those of an answer that completes a row.
- **It is offered only where it opens:** the server tries, and the page says nothing otherwise.
- **A form that is full takes a correction,** which adds no row. One that has closed does not.
- **Whoever changes such a form, once a link opens it, must be able to give its rows out,** and
  whoever has its link show a field added since: it would be shown, filled in.
- **Its days count from the answer,** and are no more than those a key is kept.
- **An answer in a client's table is not corrected,** and its form does not offer the setting. A
  row there is known by its key alone, which its database may change, free or give again without
  a word to TableurDB: the key of an answer would then open somebody else's row. A link to the
  row, made by a member who sees it (ADR 0266), serves there.
- **What can no longer be written is refused, never dropped:** a field locked, or taken off the
  form, between the page and the sending refuses the whole (`form_field_hidden`), here and by a
  link to a row (ADR 0266), which told its visitor that all was saved.
- **An answer sent again because its reply was lost is taken again:** a field that already holds
  what is sent, compared as its type keeps it, is not written and meets no conflict.

## Rejected

- **A client's row, held to be the answer's by the trail of its writes.** It was written twice. A
  key renumbered, a primary key moved to another column, a row deleted in the client's own tool:
  each time the trail lacked something, and what it lacks shows another person's row.
- **A link to the row, made when it is asked,** with a secret worked out from the key. It was
  written first. It outlived what the form's link asks: revoked, given a password or an end, the
  form's link closed, and those made from it still opened, each to be found on its own row.
- **A mail with the link to whoever answered.** An address typed in a form proves nothing, and
  would have the instance write to anybody. An automation does it where its maker decides so
  ("Make a link to complete the row", ADR 0267).
- **The answers kept in the visitor's browser,** sent again over the row: they would erase what
  the team has changed since. The page shows what the row holds, and says when it has changed.

## Consequences

- Someone who leaves the page of thanks before asking has lost the button, as they lose the
  thanks. A form that leads to another address once sent never shows it.
- A field that no longer shows by its condition is not drawn, but what the row holds in it
  reaches the page, as for a link to a row: a form asks nothing that its visitor must not read.
- A row deleted, a rule that no longer reaches it or a right taken back closes it: the page says
  that the answer can no longer be corrected, not why.
- An automation started by an answer is not started again by its correction, which is a change
  of the row like another.
