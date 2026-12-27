# 0248 — What is said of a cell, and what it held

- Status: Accepted
- Date: 2026-12-27
- Extends: 0016 (field and row rules), 0122 (a copy keeps its rows' comments)

## Context

A comment was on a row. In a table of twenty fields, "is this right?" did not
say which value it asked about, and nothing in the grid led to it but the
row's count. A row's history likewise told every change of the row: finding
what one price had been meant reading all of them.

A comment on a row is read by whoever reads the row. One that speaks of a
salary says something of that salary, and a field rule may keep it from some
of the row's readers.

## Decision

- **A comment may name one field of its row.** It is then on that cell. A
  reply is on the field of what it answers, and names none itself. A comment
  that names no field is on the row, as before.
- **It follows its field.** Whoever is not shown the field on that row (a
  field rule, a condition on rows, a view they are kept to) is not shown the
  comment nor its replies, does not count them, cannot answer, resolve or
  change them, and is told nothing of them, though a comment names them.
- **In the trash with its field, and gone with it.** While the field is in the
  trash its comments are out of sight; put back, they come back. Deleted for
  good, it takes them with it, as it takes its values. They are never put on
  the row instead: whoever the field was hidden from would read them.
- **A cell is marked while a thread on it is open.** A resolved thread leaves
  the mark, and stays in the row's comments. The row's own count is of all its
  comments, as before.
- **A copy keeps the field, by its name** (0122): a restore point, a copy of a
  base or of a table with its rows. A comment on a field in the trash stays
  behind with it.
- **A row's history can be asked for one field.** It gives the events that
  changed that field, from the value the row was made with, and only to
  whoever is shown the field on that row: when a value changed, and by whom,
  says something of it too.
- **The row's panel keeps one choice for both**, "About": the whole row, or
  one field. A cell's menu and Shift F2 open it on the cell's.

## Alternatives

- **A thread floating over the cell.** A second place to read, answer and
  resolve, with its own keyboard and its own width on a phone. The panel does
  all of it already.
- **The field kept by its name, as the trail does.** A field made again under
  the name of one deleted would take over what was said of the other.
- **Comments of a deleted field moved to the row, saying so.** Their readers
  would change without anyone deciding it.

## Consequences

- One migration: a comment's field, empty for those already there.
- A restore point of a base with comments on cells is not read by the version
  before.
- Shift F2 opened the row, as Space and Shift Enter do: it now comments on the
  cell.
- A field worked out by TableurDB (a formula, a lookup, a rollup) has no
  history of its own: the panel says so. It can be commented.
- A field's history opens each event of the row to find those that touch it: a
  row changed thousands of times is read whole, once, within the time a read
  is given.
