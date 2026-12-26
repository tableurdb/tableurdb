# 0242 — An interrupted job goes on by itself

- Status: Accepted
- Date: 2026-12-26
- Amends: 0168 (a job's run holds what it makes)
- Relates to: 0008 (the queue), 0149 (an import taken up where it stopped),
  0236 (imports into a client's database)

## Context

An instance that restarts, for an upgrade most often, stops the jobs under
way. Each was said to have failed, "interrupted by a restart, start it
again", and its author was notified of it: at once when the process stopped
in order, two minutes later when it was killed. The operator who upgrades
at noon made everyone's exports, copies and imports fail, and each had to
come back and ask again for the very same thing.

Nothing required it. What a job makes goes when its run is cut (0168), an
import notes where it stands with each batch (0149), and a run that lost
its job can neither write nor end it. Its author's "Retry" ran the same job
from the queue with the same end.

## Decision

1. **A job cut by the stop of its process goes back on the queue by
   itself**, in one transaction with the queue's new entry: when the process
   stops in order, or when its lease has lapsed. Its author sees it wait,
   then run, and is told once, of its end.
2. **Only what its author could start again**: an export, a base's file, a
   restore point, a copy, a restore, and an import that noted that it can be
   taken up. The others fail as before, and say so.
3. **A field's conversion waits for its author.** They agreed to what it
   would lose of the values there were then, and the table takes writes
   again once it is cut.
4. **Three runs in all** (`JOB_RUNS`). A job that ends its own process, for
   want of memory, stops ending it: it then fails as interrupted, and its
   author may still ask for it.
5. **A job its author asked to stop does not go on.** Rights are read again
   when each run starts, as ever.

## Consequences

- An upgrade in the middle of the day costs a job its time, not its author's.
- What a cut run was making goes when the next one starts, a moment later,
  rather than at once; when none starts, as before.
- An import by key begins again from the start of its file: the rows its
  cut run had added are found by their key, and told as changed.

## Rejected

- **Letting the queue run it again** (its own retries). The queue knows
  neither what a kind may do twice nor who holds the job.
- **Waiting for jobs to end before the process stops.** A copy of a large
  base takes longer than any orchestrator waits.
