# 0279 — A program reads the first records of each group

- Status: Accepted
- Date: 2026-12-29
- Relates to: [0040](0040-mcp-server.md) (REST and MCP share their
  operations), [0099](0099-scripts-in-automations.md) (a script reads what the
  public API does), [0208](0208-a-list-goes-on-from-its-last-record.md) (a list
  goes on from its last record), [0218](0218-a-list-counts-its-records-once.md) (a
  list counts its records once), [0243](0243-figures-by-group-for-a-program.md)
  (counts, sums and means by group)

## Context

"The last order of every client", "the three latest notes of each case", "the
dearest offer of each supplier": a summary (0243) says how many, how much, and
the latest day, never which record it was. A program read the table whole to
keep one record in fifty, or asked once for each client. An assistant paid for
every row it threw away.

## Decision

- **A list of records takes `groupBy` and `perGroup`**, by REST, by the tool
  `list_records` and in a script's `records.list`. Of each group it gives the
  first `perGroup` records, a thousand at most, in the order `sort` asks:
  `groupBy=client&perGroup=1&sort=-date`.
- **`groupBy` is written as a summary's is:** one or two fields, a date by its day,
  or by its week, month, quarter or year. Records that name no client are a group
  too. The groups come one after the other, in their fields' own order.
- **The one without the other is refused,** and the refusal says what is missing:
  `groupBy` alone would change nothing to the list, and whoever wrote it wanted
  either this or a summary.
- **The groups are those a summary counts,** and the read takes them for its order
  too: a number its engine rounds before it groups it, a text its collation calls
  the same as another, are placed by what the group is. One group is never in two
  places.
- **The records are chosen first, then numbered:** by the view, the filter, the
  words, and the rows and fields the caller may read. A record kept from them is
  not the first of its group, and nothing says that there was one before.
- **`total` counts the records given in all.** It is never taken from the table's
  statistics, which say the whole table; a count its time limit stopped says so by
  `totalEstimated`, as for any list. The first page counts, and its total goes on
  in `next` (0218).
- **The pages follow each other by `next`** as those of a sorted list do. A page's
  place is refused under other groups, another time zone or another first day of the
  week, which make other groups of the same dates.
- **It is the database that numbers them** (`row_number()`), in the instance's own
  tables and on the five engines of a client's.

## Consequences

- Every record that is kept is read and sorted by its group, at each page. On a
  million rows in 20,000 groups a page takes 1.1 s, and the first, with its total,
  2.2 s, where a sorted page takes 0.06 s. A filter makes it shorter. The limits of a
  read hold as for any other.
- On a client's table the ids are found first, then the fields of those rows
  alone: numbering the rows whole would carry every field of the table.

## Rejected

- **A field "latest order" on the client's table.** It is there already, as a
  lookup or a rollup, for a table one may change. This is for a program that
  reads, on tables it was not asked to change.
- **Three fields or more.** The statement that groups takes two, for a summary too.
- **Groups in the order of their first record,** the client of the latest order
  first. A program sorts what it was given, and the pages would follow an order
  that moves with each new record.
