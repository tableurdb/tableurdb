# 0305 — An automation starts as a figure passes a value

- Status: Accepted
- Date: 2026-12-30
- Extends: [0278](0278-an-automation-waits.md) (what an automation waits for was a row's)
- Relates to: [0299](0299-a-figure-has-a-goal.md) (a value typed in a figure's own unit)

## Context

An automation started on something that happens to one row. "Tell me when the stock falls
below a thousand", "when ten requests are open", "when the month's hours pass 150" are of no
row: the row that makes the sum pass is not the one to act on, and may be in another table or a
client's own database. The way round was a schedule and a script that kept nothing of the time
before, and so said the same thing every morning.

## Decision

- **A trigger, "A figure passes a value":** a figure of the table's fields, as a grid's footer
  gives them (a count, a sum, a mean, a share filled…), of all its rows or those of a filter; a
  comparison (`lt`, `lte`, `gte`, `gt`); a value, typed in the figure's own unit as a goal is
  (ADR 0299) and kept as an exact decimal. The earliest and the latest are dates, and pass
  nothing.
- **It starts once, as the figure passes,** and again only after it has come back. Which side it
  was on is kept (`automation_figures`, migration 0046). A figure already past its value as the
  automation is saved or switched on starts nothing: it starts at the next passage, as a row that
  already meets a filter does.
- **It is read within a minute of a change of a row of its table,** and every 15 minutes
  otherwise: a day that comes, a row of another table that a formula reads, a client's own write
  move it too. One that is slow to read is left alone 20 times as long as its reading took, so
  that a table written all day is not read all day. One worker reads them, one after another,
  the longest due first, for a minute at a time: past what it can read in one, they wait their
  turn.
- **It is read as the automation's author reads it:** their rows, and no field they are not
  shown. A figure of a field hidden from them is refused, not read as empty: it would pass its
  value for want of being seen. So is one of a formula, a lookup or a rollup that reads such a
  field, or a table that is not theirs. Handed to someone else, it is noted anew, on the side
  they read; one read before that, and not yet delivered, is dropped.
- **A sum of no row is zero;** any other figure of nothing (a mean, a smallest) is past nothing.
- **It gives no row:** the actions that act on "the row" are refused, as after a schedule. Its
  texts take `{{figure}}`: as its field is written, in a message; exact, in a field or a call. A
  figure its field's decimals would round to the very value it has passed is written with all of
  them.
- **One that cannot be read says so.** The list says since when; after an hour the history keeps
  one failed run, which tells its author as any other and cannot be gone on with: nothing has
  passed. It is still tried, and starts from the side it was on. A sum past what the database
  computes is one of those, and not the zero of an empty table.
- **Tried or run by hand,** it reads the figure as it is now, and says whether it is past.

## Consequences

- Two automations that each undo what the other watches start each other for as long as they are
  on, once a minute at most: each one's limit of runs (ADR 0115) and its history are what shows
  it, as with two schedules.

## Rejected

- **At each change, in the write itself.** A sum of a million rows would be paid by whoever
  types in a cell, and a client's database says nothing of its writes.
- **Each time it is read past its value.** A stock low for a week would mail every quarter of an
  hour. A daily reminder is a schedule's.
- **A margin to come back by** (below 1,000, and again only above 1,100). A figure that wavers
  around its value may tell twice; a second setting for all, for the few it would spare.
- **A widget's own alert.** A dashboard is read by several people, each with their own rows: the
  figure would be somebody's, and nothing would say whose. An automation says it.
