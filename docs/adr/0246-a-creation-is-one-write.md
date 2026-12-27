# 0246 — A new row and its links are one write

- Status: Accepted
- Date: 2026-12-27
- Amends: 0112 (a row rule holds for what a row becomes)

## Context

A new row was committed first, and its links in a second transaction. When a
link could not be written, or the writer's rule did not keep the row once
linked, the row was sent to the trash (ADR 0112).

The first commit had already been told. A webhook heard of a row its writer
was refused, an automation ran on it, the change trail held its creation and
its deletion, and the table's trash a row nobody had deleted. A creation that
was accepted was told twice, first without its links. A change to a row, and
records saved by their key, wrote both together.

## Decision

- **On a table of TableurDB's own, the rows and their links are written in one
  transaction,** and the rules, the checks and the fields' limits are asked of
  the rows with their links, before it commits.
- **A refused creation leaves nothing:** no row, no entry in the trail, no
  event, nothing in the trash.

## Consequences

- A webhook or an automation reads a new row with its links the first time.
- The rows linked to are locked while the new rows are written, as for a
  change.
- Rows that a version up to 0.37.0 sent to the trash this way stay there,
  where their table's owner finds them and their writer does not.

## Rejected

- **Holding the events until the links are written.** The trail would still
  tell of a row that was never there.
