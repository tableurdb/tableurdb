# 0277 — Records are changed or deleted by the filter that matches them, their number given

- Status: Accepted
- Date: 2026-12-29
- Relates to: [0040](0040-mcp-server.md) (REST and MCP share their
  operations), [0079](0079-api-token-allow-delete.md) (a token that may not
  delete), [0112](0112-row-rules-hold-after-writes.md) (what a row becomes
  stays in its writer's rule), [0221](0221-records-written-by-their-key.md)
  (records written by their key), [0255](0255-a-program-undoes-its-own-write.md)
  (a write is taken back by its number)

## Context

"Mark every late invoice as sent", "empty what is older than a year": a
program that wanted this read the rows page by page, kept their ids, and sent
them back by hundreds. A row that changed between the read and the write was
written all the same, though it no longer matched. A failure between two
batches left part of them done. An assistant paid for every row it read only
to name it again.

The danger of the opposite is as plain: a filter that is wrong, or lost on its
way, writes a whole table.

## Decision

- **`POST /api/v1/tables/{table}/records/matching/update` and
  `…/matching/delete`, and the tools `update_matching_records` and
  `delete_matching_records`, take a view, a filter or words, one at least**,
  as a list of records does, and act on every record that matches.
- **The caller gives in `expected` how many they counted.** When another
  number matches, nothing is written, and the refusal (`matches_differ`) says
  how many do. It is required: what an assistant read as three rows never
  becomes three hundred, and a person is told the number before.
- **All the records are written, or none is**, in one transaction, and one
  number takes it back (0255).
- **In TableurDB's own tables the rows are locked, then matched again** before
  any is written: one that another write took out of the filter meanwhile
  refuses the whole.
- **A thousand records a call** (`api.matching_records`), what one read gives.
  More is several calls, each with a filter that names its part.
- **Choosing the records is a read, and asks what a list asks**: the caller's
  rules of rows and fields apply, and a token must be let take rows out
  (`data.export`), since a filter tried again and again, its count answered,
  tells what the rows hold. The write asks what it asked by id.
- **The REST API answers the ids written, as its other writes do; a tool
  answers how many**, since an assistant pays for every id it is made to read.
- **A refusal names the record by its id**, where a batch says which of those
  sent: this caller sent none.

## Consequences

- Sent again after a lost answer, a change that takes its rows out of the
  filter is refused by the count, and a deletion too: nothing is done twice.
- A client's table is written in its own database, in a transaction the
  filter is not asked again in. The fields written are compared there with
  what was read, a link by its key, as for any change; a row deleted there may
  have left the filter in the instant between, and goes for good, as it does by
  its id.
- A record that one other alone may hold (an order of its customer) is not given
  to several records at once: it would go from one to the next, and stay with the
  last, the answer saying that all hold it.
- The words of a search are now looked for in every field the caller reads,
  whichever `fields` a list gives back: its total, and that of a summary,
  are the number to send.
- A whole table is one filter away. The count stands before it, then, for
  TableurDB's own tables, the trash and the undo.
