# 0278 — An automation leaves the rest of its run for later

- Status: Accepted; amended by 0282 and 0285
- Date: 2026-12-29
- Amends: [0115](0115-a-burst-of-runs-waits-its-turn.md) (a run waits for its
  turn), [0267](0267-an-automation-sends-each-row-its-link.md) (a link's
  address was kept nowhere),
  [0268](0268-a-call-nobody-took-is-made-again.md) (which set aside queuing the
  rest of a run)
- Relates to: [0170](0170-a-stopped-process-lets-go-of-its-jobs.md) (a run is
  not repeated), [0249](0249-an-automation-calls-another-or-answers.md) (an
  answer to a caller)

## Context

"Three days after the request, remind whoever has not answered" took a second
automation on a schedule, a date field filled by the first, a filter on it, and
a box to tick so that nobody is reminded twice. It ran once a day, for every
row, and said nothing of which request it was about.

0268 set aside leaving the rest of a run for later, for calls nobody took: a run
would no longer be about one moment, and nobody had asked for it. Here someone
does ask: the author, who writes what comes after the wait knowing it does.

## Decision

- **An action, "Wait", of minutes, hours or days, a year at most.** It stands
  among the automation's own actions, before others: not in a branch, not in a
  loop, not last, and not before an answer to a caller.
- **What comes after reads everything again:** the row, the automation's
  actions, its author's roles and rules. Only what cannot be read again is kept
  with the run: what a call's body, a script or a link step gave, and which
  comment or deletion it is about. It is sealed with the instance's key, as the
  secrets are, and goes once the rest of the run has ended.
- **What a script read and a link made are for whoever the run acted as.** Once
  someone else has saved the automation, a run that holds any fails, and says
  why: they would be handed what their own roles and rules may keep from them.
  A run that holds none goes on as whoever saved it last.
- **The wait has a name of its own**, given when it is added. The run finds its
  place by it: an action put before it is not done, a text corrected after it is
  the one sent. A wait taken out ends its runs, which say so.
- **One run, one line of the history.** It reads "Waiting" until its time, then
  gains the steps that follow. The purge of old runs leaves those that wait, and
  counts the others from their end.
- **The wait is a row of `automation_waits`, not a job of the queue**, whose
  length tells an operator how far behind the instance is. The minute that starts
  the schedules queues what is over before the next one, each run for its own
  moment. Whoever takes that row has the run: the worker, once it has its place
  in the automation's pace, or a person who stops it. So a run goes on once, or
  not at all, and one whose process stops is not repeated. One that never said
  how it ended is ended a day later by the purge.
- **The runs of a table in the trash wait for it to come back,** as its schedules
  do: thrown away by mistake, a table loses none.
- **Switched off when the wait ends, the automation does nothing more**, and the
  run says so. Switched off and on again before, it loses nothing.
- **A run started by hand goes on as whoever started it.** Once they are gone,
  or may no longer write, it is refused: never done as the author instead.
  It is done with the actions they saw: changed since by somebody else, it ends
  there, for the change would be done in their name.
- **The list of automations tells of the run that ended last.** Runs no longer end
  in the order they start, so how the last one went is kept beside its date.
- **A day is the same hour the next day**, in the automation's time zone.
- **10,000 runs of one automation wait at once**, then the wait fails. An import
  that starts a hundred thousand is said on the spot, not a month later.

## Consequences

- What comes after a wait is done at its moment, or later when the automation's
  runs a minute are all taken.
- A call's body may be kept as long as a wait, a year at most, sealed, in the
  instance's database and its backups, where it was kept no longer than its run.
- A backup put back does again what the runs waiting in it had done since.
- Failures are counted by when a run ended: one that waited a month began long
  before the day an administrator reads.
- A schedule's monitor is told of the part before the wait. What fails after it
  is told to the automation's author, as for any run.

## Rejected

- **A copy of the actions kept with each run.** A mistake in a text would be
  sent for weeks after its author corrected it.
- **Holding the runs of an automation switched off, until it is on again.** A
  month of reminders would leave at once.
- **A wait in a branch or a loop.** The place to go back to would be a row of a
  list read long ago. A branch after the wait says the same.
- **Waiting until a date of the row.** The date changes; a schedule with a
  filter on it reads it each time.
