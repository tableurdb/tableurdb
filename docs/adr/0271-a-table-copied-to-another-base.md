# 0271 — A table is copied into another base

- Status: Accepted; amended by 0280
- Date: 2026-12-29
- Amends: 0065 (a copy lands in its table's base, or in another)
- Relates to: 0017 (no link between bases), 0117 (a copy keeps its rows' state),
  0127 (who may do what), 0167 (a copy comes without its signatures)

## Context

A table outgrows its base, a finished year is put aside, a team starts from the
register of another. The ways were to copy the whole base and delete the rest, or
to export a file and import it: the choices, the statuses, the comments, the
dates and the authors were lost, and the views made again by hand.

## Decision

- **The same copy, into a base one chooses.** It is the job that duplicates a
  table, with a destination: rows go in SQL, with their dates, authors, statuses
  and comments, without their signatures or their files, as in a copy beside its
  table. The table copied stays as it is.
- **A link to another table becomes a text field** of the same name, which holds
  the names the link showed, as a list an import reads back. Bases hold no link to
  one another, and the rows it led to are not there. A link from the table to
  itself goes as it is.
- **Whoever copies may take those names out,** or they do not go: they are read
  through the roles that export (ADR 0129), as in a file. A link to a table no
  such role reaches is left out, as is one made from the other table, and what
  reads through a link that did not go. The job names every field left out, and
  counts the cells whose names a text could not hold.
- **A field of people holds those with a role on the base of arrival.** The others
  are left out and counted: such a field names who is asked for something, and
  they cannot open the row. The authors of rows and comments keep their names, as
  a record of what was done.
- **The view it opens on is the first that is everyone's,** never someone's own.
  A filter on a field the copy lacks is left out: it would show none of the rows.
- **It takes the right to change the structure of both bases,** and with rows the
  right to export the first. Rows that leave a base are read by whoever reads the
  other: the trail says so, as of an export, with the number of rows and the base
  they went to, even when the copy stopped on its way. Both rights are asked again
  when the job runs.
- **It holds the rows there were when it began.** One the table gains meanwhile
  stays there alone, and one written in the copy takes a number past them.
- **It keeps its name** where no table there has it, and takes a copy's else.
- **A table or a base that lives in an external source is refused,** as before.

## Consequences

- To move a table is to copy it, look, then delete the first: nothing is lost
  between the two, and the trash keeps the first.
- What named the table by its address still names the first: its automations, its
  public links, its webhooks, the tokens given to it alone.
- The people left out come back into no field when they are given a role later.

## Rejected

- **Moving the table itself.** Its links, the roles given on it, its automations
  and its trail belong to its base; undoing it would need all of them back.
- **Copying the tables it links to as well.** One link leads to the next, and
  soon to the whole base, which has a copy of its own.
- **Keeping the identifiers of the rows linked.** They would name nothing there.
