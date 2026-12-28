# 0266 — A link opens one row in a form, and its answer completes it

- Status: Accepted
- Date: 2026-12-28
- Extends: 0043 (what a public link lets out), 0062 (files on public forms),
  0103 (a write compared with what was seen), 0198 (who changes a view that has
  a link), 0262 (a form asks for rows of another table)

## Context

A form added rows, and only that. When a supplier's telephone number was
missing, or a candidate had one paper left to send, someone wrote to them, read
the answer and typed it in. Or they were sent the form again, and the table
held two rows of one person, to be put together by hand.

## Decision

- **A link may lead to one row, through a form of its table.** Whoever opens it
  finds the form filled in with what the row holds, and what they send changes
  that row. It adds none. It is made from the row's own panel, and has what the
  other links have: a password, an end, signed-in people only, a change without
  another address, a revocation. No site embeds it: it is sent to someone.
- **It shows the fields the form asks, and nothing else of the row,** less those
  its maker does not read or may not change there: a field kept from them, one a
  rule hides or locks on this row, one the row's state holds. A field that holds
  people is asked of nobody, as on every public form. A field the table requires
  is not added, as it is for a new row: this one holds it already. A question
  asked on a condition comes with its value: its visitor's own answers show it.
- **Making one asks `rows.write`, `publish` and `data.export`,** at each opening
  as on the first day: it changes a row and gives its values out. A form's other
  link gives nothing out, and asks `publish` alone.
- **What is sent is what was changed, with what it was changed from.** A field
  someone else wrote meanwhile is not written over: the visitor is told which
  one and what it holds now, keeps what they typed, and sends again if they mean
  it. A link to other rows is added to and taken from, never replaced.
- **Files are added, never taken away or opened.** Those already there are named,
  and a required field that has one asks for no other.
- **The same link serves until it ends or is revoked.** Its answer can be
  corrected, unless the form takes one answer only per visit. The row's panel
  says when each link was last answered.
- **While such a link lives, its form is changed by someone who could have made
  it:** a field added to the form is a value given out.
- **A row in the trash, or out of its maker's reach, closes its links.** They
  open again if it comes back.

## Rejected

- **Editing by a view's public link.** It opens every row it shows to anyone who
  has the address. One link for one row says who was asked what.
- **An answer kept as a proposal** (ADR 0237) for someone to accept: every
  answer would wait, when the row's history already keeps what it held before.
- **A link that ends with its first answer.** People send, then see their own
  mistake. An end and a revocation are there for whoever wants it closed.
- **Remembering nothing of the first version sent, and writing over.** A form
  stays open for hours: it would undo in silence what was corrected meanwhile.

## Consequences

- One migration: a column on the links, for the row one leads to.
- The answer goes through the rows' own service, as any change does: rules,
  history, automations and webhooks see a change of a row, not a new one.
- Values leave by it, so the export right governs it, and Administration lists
  it among a base's ways out, as completing one row.
