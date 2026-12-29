# 0282 — What a call is answered goes to the actions after it

- Status: Accepted
- Date: 2026-12-29
- Amends: [0268](0268-a-call-nobody-took-is-made-again.md) (which calls are made
  again), [0278](0278-an-automation-waits.md) (what a waiting run keeps)
- Relates to: [0101](0101-a-script-calls-an-address.md) (a script calls outside),
  [0223](0223-a-call-carries-a-secret.md) (a call's secrets)

## Context

An automation could tell another service that a row changed, by POST, and read
nothing back. To look a price up, or to keep the number of the order it had just
placed, its author wrote a script, which an administrator must first allow.

## Decision

- **A call has a method:** GET, POST, PUT, PATCH or DELETE; POST where nothing is
  said, so that what was saved is unchanged. A GET has no body, a DELETE one only
  when it is written, the others the row as JSON when none is.
- **A body may be a form's.** Its values are encoded, so that what a row holds adds
  no field.
- **The actions after it write what it was answered:** `http_status`, `response`,
  and `response_<field>` when it is JSON, four levels down, the first ten of a list
  by their place. A webhook's body is read the same way.
- **A field of the row comes first,** as it does before any other key. A text that
  wrote `{{response}}` where no field had that name wrote nothing; it writes the
  answer now.
- **An answer is read up to 256 kB,** cut there and not refused: most calls that write
  are answered more than their author reads. What is cut is no JSON, so an action
  that writes a field of it fails, where it would have emptied a cell. The fields give
  100,000 characters at most, the nearest the top first. The next call's answer takes
  its place, whole: what the second lacks is empty, never the first's.
- **What one address answered goes to another only where its author wrote it.** The
  summary of the row sent by a call without a body leaves it out.
- **The secrets of the automation are taken out of an answer.** A service that says
  back what it received would show, in a row or a trial, a value nobody is shown
  again. They are looked for once the answer is read, so that the way it is spelt hides
  none, as they are or as an address writes them; one shorter than eight characters,
  where it is all a text holds. It is a guard against a service that repeats, not one
  that would deceive: that one was sent the secret.
- **A trial makes the calls that only read,** five at most, once each, and sixty a
  minute for whoever tries. Its author sees the keys it gives, which no documentation
  spells as we do. Any other call is not made, and what would come of it is shown by
  its key.
- **A GET is made again when its answer may have been lost:** a 502, a 504, a time
  limit, a connection cut. 0268 refused it for what a second order would do; a GET
  orders nothing.
- **A waiting run keeps the keys its texts write,** and everything only where a script
  may read it. It holds what a call was answered for whoever it ran as, as it does
  what a script read.

## Consequences

- A service whose GET changes something is changed by a trial. The screen says so
  beside the method.
- An automation reads outside without an administrator's word, as it did by the file
  it imports (0227): the switch on scripts holds scripts alone. Whoever manages a
  table's automations sees what its secrets open, at the host each is kept for.
- A trial keeps no run, so its calls are in no history.
- An answer that is not a success still stops the run. Going on after a failure is
  another decision, for every action and not for calls alone (0284).
- Of two fields of a body that come out under one name, the one nearer the top is
  given, where it was the last read.

## Rejected

- **A path language to pick a value** (`$.items[0].price`): a second way to write a
  value in a text, for what a name says.
- **The headers of an answer.** Nobody asked for one yet, and they carry sessions.
- **Following a list page after page:** a file read from an address (0227) and a
  script do it.
