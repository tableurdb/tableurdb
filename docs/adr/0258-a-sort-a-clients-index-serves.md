# 0258 — A sort the client's own index serves

- Status: Accepted (extends 0195 to a client's tables)
- Date: 2026-12-28
- Relates to: 0195 (a view's sort is read by an index), 0187 (a clock of any
  year in its zone), 0184 (a day kept with its time)

## Context

TableurDB makes an index for the sorts of its own tables, and none on a
client's (0195). A client's table often has the index already, and a sort did
not use it: it put empty cells last by a term of its own, and broke ties by
the key, always from the least to the greatest. No index is laid out that
way, so each page sorted the whole table.

On 200,000 generated rows with an index on each column, a page of 50 rows
sorted by a date, a number or a date and time took 1 ms on PostgreSQL from
the least, and 16 ms from the greatest; 1 ms and 27 to 37 ms on MySQL; 16 ms
both ways on MariaDB; 38 to 49 ms on SQL Server; 26 to 50 ms on Oracle. The
time grows with the table, and is spent on the client's server at each page.

## Decision

- **TableurDB keeps whether a client's column holds a value on every row**
  (`data_columns.external_never_empty`): declared `NOT NULL`, and not a MySQL
  date that is `0000-00-00` until someone gives one. It is read when the table
  is exposed and at each "Refresh fields". A change of it alone is not told as
  a field that changed.
- **A sort by such a column asks nothing of empty cells,** and the rows that
  hold the same value follow their key in the direction of the sort. A key's
  column already sorted by is not named again.
- **A sort reads the column as it is stored where the read writes it
  otherwise in the same order:** a clock without a zone, PostgreSQL's whole
  numbers, SQL Server's money. A float is not one of them (one that is no
  number reads empty), nor is Oracle's `DATE`, sorted by its day.
- **A reader who sees the field on some rows only** has empty cells: their
  sort is as before. So is a sort by a text, a choice or a link, a group's
  order, a copy kept in TableurDB, and TableurDB's own tables.

The same pages now take 1 to 3 ms on PostgreSQL, MySQL, MariaDB and SQL
Server, both ways. Oracle still sorts the table, but by its key (2 ms).

## Consequences

- Rows of one value come in the other order than before when such a column is
  sorted from the greatest.
- A column that loses its `NOT NULL` and holds empty cells before the fields
  are read again shows them where its database puts them, until then.
- A clock written in the hour its zone skips in spring is sorted as it was
  written, and shown as the instant it stands for.

## Rejected

- **Leaving it to the engine to see that a column is never empty.** MySQL
  does; MariaDB and SQL Server sort the table for the term all the same, and
  PostgreSQL for `desc nulls last`.
- **Asking the server at each read.** The catalog of a client's server is read
  when an administrator asks, not at each page.
- **Naming the index in the statement (a hint).** It ties the read to a name
  the DBA may change.
