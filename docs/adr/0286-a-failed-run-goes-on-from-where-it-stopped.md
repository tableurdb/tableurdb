# 0286 — A run that failed goes on from where it stopped

- Status: Accepted
- Date: 2026-12-30
- Relates to: [0278](0278-an-automation-waits.md) (what a run that waits keeps),
  [0284](0284-an-automation-goes-on-after-a-failure.md) (an action whose failure is
  passed over), [0268](0268-a-call-nobody-took-is-made-again.md) (which calls are made
  again by themselves)

## Context

"Run again", under a run that failed, started it from its first action: the client was
mailed a second time and the order placed once more, to reach the action that had
failed. Nothing at all could be done for a run started by a call, a comment or a row
deleted: what had started it was not kept. After an hour's outage in the night, each run
was looked for and started by hand.

## Decision

- **A run that fails keeps where it stopped, and what it had been given:** the body of
  the call that started it, what its calls were answered, what its scripts returned, a
  link's address. It is sealed, as what a run that waits keeps, for 14 days, for the
  last 1,000 of an automation. The values of its row are not kept: they are read again.
- **"Go on" does that action once more, then those after it.** What was done before is
  not done again. In a branch, the side taken is taken still. In a loop, the row that
  failed goes on from its own action, whatever the filter says of it since, then the rows
  after it whose turn had not come, if the filter still keeps them: the history says how
  many it lets go. When none of the rows had been done, each that failed goes on from
  where it did, whether they all did or the loop was stopped before its end. A row whose
  turn had come and that has gone since is said not to be done.
- **What the action that failed had been told is what the ones before it gave.** A call
  that was refused was answered too, and its answer took the place of the one before: the
  call is made again with what it was made with.
- **With the automation as it is now**, so that what stopped it can be put right first.
  The place is found by what is before it: a fingerprint of the actions already done.
  Whatever is corrected, removed or added from there on, the run may go on; once an
  action already done has changed, it no longer may. Put back as it was, it may again.
- **What its steps gave stays its author's.** What a script read, a link made, or a call
  was answered with the author's secrets, is handed to nobody else: once somebody else
  has saved the automation, such a run may go on only when its author has saved it again.
- **It acts as it did:** as the automation's author, with their rights as they are then,
  or as whoever started it by hand, who alone may then ask it, and with the actions they
  find as they ask: changed by somebody else before its turn, it stops again (0278).
  Anyone who manages the table's automations may ask it of the others, for a row they
  read, if it has not been deleted since.
- **All that may go on, in one gesture,** each in its turn and at its automation's pace.
  One that is stopped, switched off or dropped before its turn may be asked for again.
- **One whose row the automation has run on since is left out of them all:** a button
  pressed again, a row changed again, "Run again". That run held, or waits, or did the
  action this one goes on from before it failed further on, or may go on itself, being
  the last on that row: doing both would send it twice. Each run notes how far it got,
  which says so whatever became of the rest of it. It may also have done something else,
  taken the other side of a branch, or found its loop's rows gone: nothing is forgotten.
  The history shows those that may go on alone, says how many are left out, and whoever
  has looked has each go on by itself. What a call, a comment or a deletion started is
  about something of its own, and no other run tells of it.
- **It is held back at its turn, too:** a run on the same row whose line was written
  since somebody asked, and that held, waits or did that action, ends it before any of
  its own, an outage's thousand still leaving one by one. It may be asked for again.
- **One at a time on a row:** a run notes its row before its first action, until its line
  is written. One that had failed there waits while another is under way, gives its turn
  back and is looked at again within a minute: what the other did is then known. Two
  whose turns come together are told apart so. A note older than an hour is no longer
  believed: its process stopped.
- **What could not begin is kept as it was.** Its row in the trash, its automation
  changed: the run says why, and what it holds is kept no longer than it was to be. A
  new failure, once it did go on, keeps it 14 days more.
- **Nothing is kept where a caller waits for the answer:** it was told of the failure,
  and calls again.
- **It stays one line of the history,** which says where and when it was taken up again,
  and by whom.
- **"Run again" remains,** from the first action, as whoever asks.

## Consequences

- A person decides. An action whose outcome nobody knows, a mail relay that stopped
  answering once it had the message, may be done twice; so may the part of a script that
  came before its fault. The confirmation says so.
- A run whose process stopped keeps nothing: nobody knows which of its actions were done.
  It counts for the others of its row as one that did them all, and they are left out:
  whoever has looked has them go on alone. One whose process stopped before its turn was
  taken had done nothing: it waits still, and has another.
- A run started anew never waits: the row changed, or somebody pressed, and it does what
  it has to beside one that goes on.
- What more than a million characters would hold is not kept, and the run may only be
  started again.
- An action that names the answer of a call it follows is known by that answer alone: a
  correction that reads another field of it finds it empty, as after a wait.

## Rejected

- **To forget what a later run on the row had covered.** Which work is the same is a
  guess: a rule that deletes on a guess lost the work of a schedule's runs, which have no
  row, and of a loop whose filter had let go of the row that failed.

- **To go on with the automation as it was then:** what stopped it is most often in the
  automation, and would stop it again.
- **To find the place by a name each action bears.** An action moved before the place
  would be done by none, and one moved after it, twice.
- **To go on by itself after a while.** What nobody took is already tried again (0268);
  anything else needs somebody to look.
