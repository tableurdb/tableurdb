# 0168 — A job's run holds what it makes

- Status: Accepted; amended by 0242
- Date: 2026-12-01
- Amends: 0149 (how an import notes where it stands)
- Relates to: 0008 (the queue), 0065, 0076, 0077, 0078 (what copies,
  restores and imports make)

## Context

A copy, a restore, or an import that makes a base makes it in many
transactions. When one failed, its runner took away what it had made. A
process that was killed ran none of that: the job was said to have been
interrupted once its lease had lapsed, and what it had made stayed, with
part of its tables or rows. Nothing told it from a finished one. Trying
again made another beside it.

A lease lapses, too, for a process that is only slow: one that waited
two minutes for a disk or a database. When it woke up, it went on. It
had the job's id, as the run that replaced it had, so it renewed that
run's lease, ended its job with its own result, and an import added its
lines again beside those of the other.

## Decision

1. **A run has the job's id and its number** (`attempts`, which each
   claim raises). Renewing the lease, noting where the job stands and
   ending it hold only for the run that has the job. A run that has lost
   it stops at its next progress, and ends nothing.
2. **An import checks in each write.** Its note is written in the
   transaction of each batch, by key or not, and fails for a run that has
   lost the job, which takes the batch back. A client's table is not
   written in AnyGridDB's transaction: there it is checked before each
   batch, and the batch under way may still end.
3. **What a job makes whole or not at all is noted on it**, with the run
   that makes it, in the transaction that makes the base or the table:
   there is no moment when one exists and is not noted.
4. **One place takes it away**: when a run fails or is cancelled, before
   its end is told; when its lease lapses; and before another run of it
   starts. A run never takes what a later one makes. What cannot be
   removed at once, because something else of the database's reads it,
   is tried again every minute. The note goes with the thing, or when the
   job ends well: what a finished job made is its author's.
5. **A token a job carries leaves it when its lease lapses** too, as when
   it ends by itself.

## Consequences

- No migration: the note is in the job's checkpoint (ADR 0149).
- An instance that stops while it copies or restores a base leaves
  nothing of it once it has started again and the lease has lapsed (two
  minutes). Someone who had begun to work in it loses that.
- What an earlier version left half made is not noted, and stays.

## Rejected

- **Making it under a name that says it is not finished.** Its owner
  would still have to find it and delete it.
- **One transaction for the whole.** It would hold the rows of a whole
  base, and its locks, until the end.
- **A longer lease.** It makes the two runs rarer, and an interrupted
  job longer to say so.
