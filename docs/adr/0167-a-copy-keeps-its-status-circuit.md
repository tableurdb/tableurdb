# 0167 — A copy keeps its table's status circuit

- Status: Accepted
- Date: 2026-12-01
- Amends: 0117 (how a copied row takes its status back), 0124 (four eyes
  on a copied row)
- Relates to: 0065, 0076, 0077 (what a copy is made of), 0166 (which
  circuit a row follows)

## Context

ADR 0117 gives a copied row its status back by the steps of the one path
every table had: submit, then lock. ADR 0124 then let each table have its
own circuit, and the copies did not follow:

- a restore point, or a copy of a base, failed as soon as one row was in
  a state the shipped compliance circuit does not have;
- a table copied with its rows followed the compliance circuit, and its
  rows in any other state were drafts. An approved row, sealed in its
  table, could be written in the copy.

A circuit may begin with a state that cannot be written, hold rows in a
state no step leads to any more, or ask for a signature before any sealed
state. Taking a row through its circuit's steps cannot serve them all. It
would also say, in the copy's history, that whoever made the copy took
each of them.

## Decision

1. **A copy has its table's circuit**, with or without its rows: a copy of
   a table, a copy of a base, and a restore point. Version 4 of a snapshot
   carries it, its made roles by their ids. A file that is downloaded
   carries none, and one that claims a circuit is refused: its steps name
   this instance's roles. A role deleted since is left out of the steps
   that named it.
2. **A row goes straight to its state, in one event.** While its rows and
   links are written, the copy has an opened circuit: its first state can
   be written, and one step leads from there to each other state. These
   steps name no role, so nobody but the copy takes them. The row trigger
   holds each move to them and records it as a transition, its source
   `snapshot` or `duplicate`. The circuit the copy keeps is saved last,
   and both are on the trail.
3. **A copied row is as closed as it was, and comes without its
   signature.** A state says a row was signed when every step into it asks
   for a signature. Such a row goes back to the nearest state before it
   that says no such thing and allows nothing more: signed to locked, in
   the compliance circuit. When there is none, it keeps its state. The
   report counts both.
4. **Four eyes do not pass through a copy.** The last step of a copied row
   names whoever made the copy, not who took it in the table copied. A
   step that asks for someone else is refused there to everyone
   (`four_eyes_copied`), until a step has been taken in the copy.
5. **A copy that could not be read back is not written.** A row in a state
   its table's circuit lacks, changed while the copy was made, stops it
   (`circuit_changed`). Where the table's own circuit lacks it too, an
   earlier version having left the row there, the refusal names the table
   (`state_gone`): saved, its circuit asks where such rows go.
6. **A table's copy gives a state to the values it was given with.** A row
   written in the source after it was copied stays in the first state of
   the copy.

## Consequences

- No migration, and no new function of the owner: the circuit is saved by
  `ag_save_status_circuit`, as its editor does.
- A copied row's history has one transition where it had a submission and
  a lock.
- A restore point made before this version is read as it was: it holds
  only rows of the compliance circuit's states, or it could not have been
  made. Its tables follow that circuit, whichever they had.
- A version before this one cannot read a restore point that holds a
  circuit. One whose tables all follow the compliance circuit as shipped
  holds none, and is still read.
- A row waiting for a second approval has to be taken back and approved
  again in the copy.

## Rejected

- **Taking each row through its circuit's steps.** Some states have no
  step that leads to them, and the steps would be said to be taken again.
- **A function of the owner that puts a row in any state.** It is one
  more way to move a row, for whoever has the application's account.
- **Carrying who took the last step.** The copy's trail would name someone
  for what they did not do there.
- **A signed row back as a draft.** It would open what was sealed.
