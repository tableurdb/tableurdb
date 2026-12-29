# 0285 — A wait ends when its row meets a condition

- Status: Accepted
- Date: 2026-12-30
- Amends: [0278](0278-an-automation-waits.md) (a wait lasted its time, and a date of
  the row was not waited for)
- Relates to: [0129](0129-taking-data-out-is-a-right.md) (what an author may take out),
  [0267](0267-an-automation-sends-each-row-its-link.md) (a link by which a row is
  completed)

## Context

"Ask the client; once they have answered, tell the person in charge; if they have not in
three days, remind them" took two automations: one that asks and waits three days, one
that starts when the answer comes. Neither knew of the other, and the second also
started for the rows nobody had asked about.

## Decision

- **A wait may have a condition,** a filter on its own row, as a branch has. The run
  goes on as soon as the row meets it, and at the latest once the wait's time is up.
  Only an automation that a row starts may ask it.
- **What follows is done either way.** A branch after the wait, on the same condition,
  tells one from the other. The history says which it was: the row matched, or the time
  was up.
- **A row that meets it already ends the wait as it begins.** The run goes on at once,
  by the same way: what follows reads the row again, as after any wait.
- **Three things look at it.** A change of the row, as it is told to the automations;
  the run itself, once it is kept as waiting, for a change made between its reading of
  the row and then; and the scheduler, a quarter of an hour after the last look. The last
  sees what no event tells: a day that comes, another table's row that a lookup reads, a
  client's own write to its table, and whatever failed to be read. After an import, which
  names none of the rows it wrote, the scheduler looks within the minute.
- **The scheduler looks at one automation's rows after another's, in a queue of its own:**
  a client's database slow to answer holds one worker, not those of the other runs, and
  one that does not answer is left until the next look.
- **So a date of the row can be waited for:** "until the due date is today", at a quarter
  of an hour near. 0278 had left it out because the date changes; the condition reads it
  each time.
- **It is read as the rest of the run will act:** as the automation's author, or whoever
  started it by hand, with their rights as they are at that moment. A row they no longer
  read meets nothing.
- **The condition is the one the automation has now,** as for what follows the wait. It
  is marked when a field it names is deleted and follows an option renamed, as every
  other filter of an automation does.
- **Met once, it is met.** The run is queued once, and goes on even if the row changes
  back before its turn: a condition after the wait reads the row as it is.
- **What another run of the same automation writes counts too.** An automation is not
  started by its own writes, so that it does not run for ever; a wait ends once.

## Consequences

- Each change of a row of a table where such automations wait asks one question more of
  the database, by an index on the row.
- Every quarter of an hour, the rows waited for are read again, 500 at a time: twenty
  readings for the 10,000 runs of an automation that may wait at once.
- A row deleted is waited for until the time is up: it may be put back meanwhile.

## Rejected

- **Two lists of actions under the wait,** one if it was met, one if not: the branch does
  that already, and is read the same way everywhere.
- **A wait without an end.** A run that nothing ends would be found years later.
- **A link that approves, and a run that waits for its click.** The form a row is
  completed by does it, and asks for more than a yes.
