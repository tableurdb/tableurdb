# 0290 — An absent author is told to whoever may take over

- Status: Accepted
- Date: 2026-12-30
- Extends: [0075](0075-handing-over.md) (handing a leaving person's work to someone who
  stays)

## Context

An automation and a webhook act with the rights of whoever made them. That is what keeps
anybody from reading, through them, what they may not. It also means that they stop with
that person: a directory switches the account off, a role ends, and the orders no longer
reach the warehouse. Nobody was told. The failure went to the author, who no longer reads
it; the lists showed the automation as switched on; an administrator could hand the work
over, once somebody had thought of it.

## Decision

- **Every hour, what is switched on is held to its author's rights,** by the rule its runs
  are held to: writing rows for an automation, reading them and taking them out for a
  webhook. An account switched off or erased has none.
- **Whoever may take them over is told,** in the app and by mail as they chose: one notice
  for each absent author of a base, with how many, in which tables, and only of those the
  reader may take over: a person, no program, who reads all that one names and holds what
  saving it asks. Once, until somebody has or the author is back. What nobody may take over
  is looked at again an hour later.
- **That it was told is written with the notice,** or neither is: one that could not be
  written is told the next hour, and two sweeps at once tell it once. Whoever takes one
  over is watched in their turn, from that minute.
- **The lists say it at once,** on each line, without waiting for the hour.
- **Saving one again takes it over,** as it always did: it acts with the rights of whoever
  saved it last. A webhook saved without a change does so too.
- **Nothing is taken over by itself, nor several at once.** What an automation does was
  written by somebody else, and will be done in the name of whoever takes it: they read it
  first.
- **They stay switched on.** When the author is back, they act again.

## Consequences

- An automation somebody starts by hand goes on acting as them, whoever made it.
- One whose author may still write rows and lost another right fails, and says so to them.
- The notice names the person who left. Their name is taken out of it when their account
  is erased.

## Alternatives considered

- **Running as the base rather than as a person.** Its rights would be nobody's: a member
  who may not read the salaries would have an automation read them.
- **Handing over to an owner without asking.** An automation left on purpose by somebody
  who goes would act with an owner's rights.
- **Telling at the moment the account or the role goes.** A role ends in a dozen ways: a
  date, a group, a directory, a base handed over. One forgotten would say nothing.
