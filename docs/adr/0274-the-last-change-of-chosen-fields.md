# 0274 — The last change of chosen fields

- Status: Accepted
- Date: 2026-12-29
- Relates to: 0065 (a table copied in the database), 0117 (what a copy keeps of a
  row), 0131 (rules on fields), 0144 (a field shown on some rows),
  0195 (indexes a view's sort is read by)

## Context

"Last modified time" tells when a row last changed, whatever changed in it. It does
not answer what is asked most: since when has this order been waiting, when did
its price last move, who took it over. A comment corrected the day before made an
order that had waited three weeks look fresh. The trail knows, one row at a time:
no view can sort or filter by it.

## Decision

- **The two types there are take a list, `watch`:** "Last modified time" and "Last
  modified by" name the fields they follow. With none, they stay the row's own.
- **The database keeps it, in a column of the table** that a trigger writes, so
  that every way in moves it: a cell, an import, the API, an automation, a row
  deleted at the other end of a link. Read from the trail, a page of rows would
  search it once for each. A view sorted by it takes an index, as by any date (0195). One
  JSON value for all of them would have asked for no column, but could take no
  index, and half as much room again.
- **The column's name is TableurDB's,** `tableurdb_at_…` or `tableurdb_by_…`, out
  of what a field may be called: the trail does not count it as a change, and a
  locked row stays as it was.
- **A field the row holds may be followed,** a link to one row included. What a
  formula, a lookup or a rollup shows changes with other rows, and a link to
  several rows is kept beside them: `field_not_followed`.
- **The same value written again is no change,** nor is one empty value for
  another, nor an option's new name: the field says the same otherwise.
- **It is told to who reads the fields it follows,** on the rows they read them.
  To anyone else it is empty: it would tell them that a hidden price moved. They
  cannot follow a field hidden from them, nor stop following it unseen. A row's
  history and the feed of changes leave the columns out, for everyone.
- **A field followed is not deleted,** as one a formula reads is not. One that
  follows others goes on being kept while it is in the trash.
- **A link goes with the table it leads to,** followed or not. What followed it
  goes on with the others and keeps its dates, told to whoever no rule keeps from
  a field: nothing says any more whether the link was. Deleted for good, it is
  marked in the list, so that a field made later under its name is another.
- **A copy keeps the dates** where it keeps the row's: a table's copy, a restore
  point, a deleted row put back. A table copied to another base follows what goes
  with it, and leaves a field behind that would follow nothing.

## Consequences

- The rows there are when the field is made have no date: TableurDB says nothing
  rather than give the row's. Each takes one at its next change.
- Choosing other fields keeps the dates known until then. Choosing none drops
  the column, and its dates with it, those of locked rows too.
- Making, changing or removing such a field alters the table, for the time of
  adding an empty column, which rewrites no row. Two such changes of one table
  are made one after the other.
- Each write of a table that has one compares the fields followed: 13
  microseconds a row for one such field, 25 for five, on rows of twenty texts.
- A client's own table has none: TableurDB adds no trigger to a database that is
  not its own.
