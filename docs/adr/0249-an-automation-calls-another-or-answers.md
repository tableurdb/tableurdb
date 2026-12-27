# 0249 — An automation calls another, or answers whoever called it

- Status: Accepted
- Date: 2026-12-27
- Amends: 0115 (a burst of runs waits its turn)

## Context

What several automations had in common was written in each of them. One could
set another off only by changing a row the other watched, so a base held
fields that existed for that alone.

A program that posts to an automation's address was answered 202, whatever
the run did next. It could not learn whether its order was taken, nor under
which number.

## Decision

- **An automation may be made to be called:** the trigger "Another automation
  calls it" starts it for nothing else. The action "Call another automation"
  names one of the table its row is on: the row that started the caller, or
  the row a loop is at.
- **The one called runs as its own author, in its own turn.** The caller lends
  it no right, waits for nothing and reads nothing of it. Whoever saves the
  call, and whoever the caller runs as when it does, must manage the automations
  of that table.
- **A call is one level deeper** than its caller, as a change of a row is: two
  that call each other stop at the same limit.
- **A call that would do nothing fails, and says so:** the one named is deleted,
  switched off, or no longer made to be called. The list shows it before a run
  does, and a deletion says how many call it.
- **An automation started by its address may end with an answer:** a status and
  a text, which take the values its steps may use. It then runs while its caller
  waits, 30 seconds at most, and is not queued.
- **What it answers when it cannot:** 500 when a step fails, 504 past the wait,
  429 with a `Retry-After` past the automation's runs in a minute or the calls
  answered at once (5 for one automation, 20 for a process). Each says a word
  and no more: the reason is in the automation's runs, for its author.
- **An answer sends rows out** as a call to an address does: it asks the
  permission to export.

## Consequences

- An address without an answer says 202 as before, and queues its run.
- A run whose caller stopped waiting goes on to its end, and its answer fails.
- A file is never imported by an automation that answers: an import lasts longer
  than a caller waits.
- A status that redirects, or that carries no text, is refused: 200 to 299
  without 204 and 205, and 400 to 599.

## Rejected

- **Waiting for the one called, and reading what it gives.** A chain would
  hold a worker for each of its levels, and the rights of one author would
  reach the text of another.
- **Calling any automation, whatever starts it.** One written for a row that
  was just created would run on others, which its author never meant.
- **Answering from the queue.** A burst would keep callers waiting for runs
  that are not theirs.
