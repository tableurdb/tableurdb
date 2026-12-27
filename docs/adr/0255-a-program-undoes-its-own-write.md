# 0255 — A program undoes a write it made

- Status: Accepted
- Date: 2026-12-27
- Relates to: 0040 (the MCP server), 0079 (a token that may not delete), 0089
  (an earlier value put back), 0103 (a write compared with what its author
  saw), 0221 (records written by their key), 0246 (a creation is one write)

## Context

A write by the API or by an assistant holds up to 100 records. When it was
wrong, the person who had asked for it could only put the rows back one by one,
from the history of each, and the assistant could only write again what it
remembered of the values from before: often not all of them, and over whatever
someone had changed meanwhile.

The change trail holds each row before and after, and every row of one call was
already written in one transaction.

## Decision

`POST /api/v1/tables/{tableId}/changes/{change}/undo`, and the tool
`undo_change`.

- **A write says what to undo it by.** Creating, updating, saving by key and
  deleting answer `change`, the number the trail knows the call's transaction
  by. Nothing is stored for it. A creation sent again under its key (ADR 0247)
  answers the number of the first time, whose answer may have been lost.
  A store restored in another cluster is given again numbers its trail already
  holds: one names the last write of the table that had it, and an earlier
  write of that number is no longer undone.
- **Whole, or not at all.** Records it changed take their values back, those it
  created go to the trash, those it deleted come back with their links. A write
  by key may have done the first two: they are undone in one transaction, the
  deletions first and the rows last changed first, so that a unique value goes
  back to the row that had it.
- **Never over someone's work.** A field is put back only if it still holds what
  the call left there (`row_conflict`, which names it); a field the call did not
  write is not looked at. A record it created or deleted, only if nothing has
  written it since (`revert_stale`); what a restore notes of the links of a row
  still in the trash is not a write, so deletions are undone in any order. In a
  list of links, what the call put in and took out is undone, and the links
  others made stay. Where a row is in one list at most, it goes back to the one
  it was taken from only from where the call left it (`row_conflict`).
- **One's own writes alone, and by the API alone.** The number is not a secret:
  another account's, a change made in the application, an automation's, or one
  of another table is unknown (404).
- **An ordinary write.** It asks for the same rights, the same reason where a
  field wants one, and leaves its own lines on the trail, said to be put back.
  A token that may not delete does not undo a creation. A locked row stays as
  it is.
- **Not a step of a circuit,** which another step takes back, and may have been
  signed for.

## Consequences

- An assistant asked to take back what it did does so in one call, and is told
  when a person has worked on it since.
- An undo is not undone in turn: the same write is sent again.
- What a write set off (a webhook, an automation, a mail) is not taken back.

## Alternatives

- **On a client's tables:** its rows are written in its own database, and each
  has its own line on the trail: there is no transaction to take back whole.
  They answer no `change`. The history of a row still puts it back.
- **The last write, without a number:** two assistants of one person would undo
  each other's.
- **Forcing it over what changed since:** the caller may still write the values
  it wants, having read what is there.
