# 0257 — Someone follows what is said of a row

- Status: Accepted
- Date: 2026-12-28
- Extends: 0123 (how a person is told), 0248 (what is said of a cell)

## Context

A comment told the people it named and those who had spoken in its thread.
Whoever answers for a file, and wants to hear what is said of it, had to be
named each time, or to write something in every thread.

## Decision

- **Whoever reads a row may follow it.** They are then told of each comment on
  it, a new thread or an answer, until they stop. It asks no right to comment.
- **What they are told is what they may read.** The rules are asked when the
  comment is made, not when they began to follow: a comment on a field, or a
  row, kept from them is not told. Following gives nothing.
- **Once each.** Named, one is told so; one of the thread, as one of the
  thread; otherwise, as following. Nobody is told of their own comment.
- **The same choice of channels as an answer** (`reply`). Following is already
  a choice, made row by row, and stopped the same way: one more line in the
  notifications' settings would ask it twice.
- **Theirs alone.** It is not on the trail, as a pin is not, nobody else is
  shown who follows, and it is in the file of an account's data.
- **A hundred people a row** (`row.followers`); one more is refused, rather
  than left untold.

## Alternatives

- **Following the row's changes too.** An automation, a webhook and a view's
  filter already say when a value changes, and to whom; a row changed all day
  would bury what is said of it.
- **Following by oneself the rows one is given.** Whoever is assigned forty
  rows would hear of all of them without having asked.

## Consequences

- One migration: a table of who follows which row.
- It goes with the account, with the table, and with the row once nothing can
  bring the row back. A copy of a base or of a table does not carry it, nor
  does a restore point.
