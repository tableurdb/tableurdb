# 0284 — An automation goes on after an action that failed

- Status: Accepted
- Date: 2026-12-29
- Relates to: [0268](0268-a-call-nobody-took-is-made-again.md) (which calls are made
  again), [0282](0282-a-calls-answer-goes-to-the-actions-after-it.md) (what a call is
  answered)

## Context

The first action that failed ended the run. A loop that mails a hundred clients
stopped at the first address that was wrong, and the ninety after it had nothing; a
channel that was closed kept the row from being updated. Whoever wrote the automation
had no way to say that one step matters less than those after it.

## Decision

- **Each action says it for itself.** `goOn: true` on the action whose failure is
  passed over; nothing where the run stops, so that what was saved is unchanged. Every
  action may say it but two: a wait, where what follows would then not wait, and an
  answer to the caller, which nothing follows.
- **What goes on is what comes after that action, at its own level.** After an action,
  the next. After a condition one of whose actions failed, what follows the condition,
  not the rest of the branch. For a loop, its next row: the rest of the failed row is
  left undone, since each of its actions leans on the one before.
- **What is passed over is an action, never the question before it.** A condition that
  cannot be read, a loop that cannot read its rows, and a loop none of whose rows could
  be done all stop the run: what is wrong there is no row's, as with a file whose every
  line is refused.
- **Nor is a fault of the instance.** Its database away or full, or a bug, stops the
  run and goes to the log. What may be passed over is a refusal that has words of its
  own, and whatever another server answers, or does not.
- **The run succeeds, and says how many failed.** The history marks it, each failed
  step keeps its reason and its row, and whoever started it by hand or by a button is
  told at once, on one row or on several. A run that waits has answered them before
  what comes after its wait: of that, only its history tells.
- **Its author is not told.** They wrote that it does not matter; a notice a day for a
  failure that was expected teaches people to ignore the others.
- **What failed leaves nothing of the step before in its place.** After a call that was
  refused, `{{http_status}}` and `{{response}}` are the refusal's, so that the next
  action can write a 404 or send it; after one that never left, they are empty. After a
  link that could not be made, `{{form_link}}` is empty: never the address of another
  row's form. After a script that failed, `{{script_result}}` is empty; the names an
  earlier script gave stay, since each is its own.
- **A minute of failures, in all, and the run stops.** Passed over, an address that
  does not answer costs a loop of a hundred rows ten seconds each, on a worker others
  wait for. Only what the failed actions took is counted, not what went well beside
  them. A wait frees the worker, and the count begins again after it.
- **An action given up on is not another's.** Calls made again (0268) are given up for a
  minute by action, no longer by automation: the one passed over does not cost the next
  its own tries.
- **A trial goes past them too,** and tells the last fifty that would fail besides its
  first fifty steps.

## Consequences

- An automation can fail in part for months without a word. The screen's history shows
  it; the list of automations does not.
- An action of another kind chosen in the place of one keeps what was asked, where that
  kind may be passed over.
- A program that calls an automation gets its answer, and not a 500, when what failed
  was passed over.

## Rejected

- **One setting for the whole automation:** the call that must not be missed and the
  message that may would share it.
- **Actions to do when one fails,** a second list under each action. A call's refusal
  written in a field of the row, then a condition that reads that field, say the same in
  one list read from top to bottom; a condition reads the row, not the answer itself.
- **Trying the action again after a while:** 0268 does it for what was not taken, and
  a call that may have been taken is not made twice.
