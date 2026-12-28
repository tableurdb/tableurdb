# 0262 — A form asks for rows of another table

- Status: Accepted
- Date: 2026-12-28
- Extends: 0043 (what a public link lets out), 0198 (who changes a view that
  has a link), 0211 (a link field's selection)

## Context

A form asked everything of a row but its links. "Which client?", "which slot?",
"which product?" had to be typed as text and linked by hand afterwards, or kept
as a list of options copied from the table that holds them. The reason was
sound: to choose a row, someone has to read the names of the others, and a
public form is answered by strangers.

## Decision

- **A form asks for a link where its author lists it**, and nowhere else: never
  because it asks for every field, nor for a field its author hid. The form's
  settings say beside the field that whoever opens the link can search the names
  of its rows.
- **Only a link the new row holds itself**: one row, or several. A link shown
  from its other side would take a row from the one that has it.
- **A visitor reads names, and nothing else.** In the application the list shows
  a few other fields to tell two namesakes apart, and searches them; here it
  does neither. A table named by a person is never offered.
- **The rows offered are those the link's author may let out**: read under their
  rules, among those the field's selection keeps, for as long as their role on
  the linked table lets them read, publish and take rows out of it. When it no
  longer does, the form goes on without the question.
- **An answer is held to the same list.** It names rows by their ids, each
  looked for again among those offered, and is refused as a whole, naming the
  field, when one is not there.
- **Whoever changes a form that has an open link** has it offer rows only if they
  read the whole of the linked table and may let it out themselves: the link
  opens with its author's rights, not theirs. It is the rule of ADR 0198, asked
  of the other table, and it holds whatever says which rows are offered: the
  choice kept with the link field, the view that choice names, and a field its
  filter reads.

## Rejected

- **Offering every link by default**, as the other fields are: forms already
  shared would have started to give names nobody had said they gave.
- **Showing the details to strangers too**, chosen by the form's author: a field
  that names the rows better (a formula, for one) does it for everyone, and
  keeps one list of what leaves.
- **Creating the linked row from the form.** It writes in another table, whose
  own form is the place to ask for it.

## Consequences

- One public call more, `share.linkRows`, within the limits of the others.
- One control answers a link everywhere a row is filled before it is written:
  the public form, the form's view, a new row, a change to several rows. A new
  row of TableurDB's own tables asks for its links too, as a client's did.
- An address can fill a link by a row's id (`?prefill_client=<id>`): a form sent
  about one client asks nothing more of them.
