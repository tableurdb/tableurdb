# 0263 — A base may make its restore points by itself

- Status: Accepted
- Date: 2026-12-28
- Amends: 0077 (who makes a restore point, and how many a base keeps)

## Context

A restore point (ADR 0077) is made by a person who thinks of it, before a
change they know to be risky. The change that does harm is the other one: a
pasted column, an automation gone wrong, noticed days later, when nobody had
made one. The instance's own backups (ADR 0197) hold the whole database: an
operator reads one back beside the instance, not a base's manager, and not for
one base.

## Decision

- **A base may make one each day or each week**, at an hour its manager
  chooses in their own clock, and keeps the last few: 7 unless chosen
  otherwise, 14 at most. Off until someone asks for it: each point takes the
  room of the whole base, files included.
- **The schedule is the base's** (`restore_schedules`, one line a base), not a
  person's: it goes on once whoever set it has left or lost their role. The
  job runs in nobody's name. Nobody reads more by it: a point is listed to
  those who manage the base, and read back by those who may export it too, as
  before. The change trail names whoever set the schedule for each point it
  makes and drops. Many bases are due at the same hour: their points wait for
  the exports and imports people ask for.
- **None is made when nothing has changed.** A point keeps a digest of what its
  archive holds: rows, links, comments, views, dashboards, access, and its
  files by their own digests, the instant it was written left out. The same
  digest as the last point's makes no point. Otherwise a base left alone for a
  week would hold the same thing seven times, and nothing from before the
  mistake.
- **Those made by hand are apart.** The schedule never removes one, nor counts
  it, and the twenty of a base made by hand are its own.
- **A failure is told once,** when the points begin to fail, to whoever set the
  schedule, or to those who manage the base once they no longer do; again only
  after one that went well. How the last one ended is on the base's page. It is
  read from the job, so that one its process left counts as any other.

## Consequences

- The instance's length still holds: a point ends after `restorePointDays`,
  made by hand or not. A weekly schedule on an instance that keeps points for
  less than a week leaves days without any.
- An unchanged base is read whole each time to know it: the cost of a point
  without its place in the store.
- A copy of a base, or a base restored, has no schedule of its own until
  someone sets one.
- A base in the trash makes none; its schedule waits for it.

## Rejected

- **On for every base.** The store would grow by several times the size of
  every base, without anyone having asked.
- **Reading the change trail to know whether something changed.** It leaves out
  what is not a write of the data or of the catalog (a comment, a view's
  settings), and is purged after a time.
- **A run in the name of whoever set it, as an automation's.** It would stop,
  without a word, the day they leave: when it is needed most.
