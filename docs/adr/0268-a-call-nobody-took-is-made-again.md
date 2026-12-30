# 0268 — A call of an automation nobody took is made again

- Status: Accepted; amended by 0278, 0282
- Date: 2026-12-28
- Amends: 0115 (a burst of automation runs waits its turn)

## Context

A run is a job tried once, since what it did may have left the instance
already. Its calls were tried once too: a service that answered "too many
requests" for a second, a mail server that said "not now", a host restarting
stopped the run, and its author found it out from a notice. A webhook, whose
receiver knows a delivery by its identifier, was sent again for hours.

## Decision

- **A call is made again when it certainly did nothing:** the connection was
  never made, or the answer is 429 or 503. A mail is sent again when the server
  was not reached or answered with a temporary refusal (4xx).
- **Anything else is a failure at once:** a 500, a gateway's 502 or 504, a time
  limit, a connection lost once the call was sent. The order may have been
  placed, and a second one is worse than a run started again by hand.
- **Three tries, and 30 seconds of waiting for one run,** all its steps
  together: 1 second, then 4, or what `Retry-After` asks for when that is
  longer. A wait that does not fit fails the step at once.
- **An automation whose call was given up waits for nothing for a minute.** A
  burst of runs towards an address out of order would hold the workers.
- **The step says how many times it tried,** when more than once.

## Consequences

- A run may hold its worker 30 seconds longer, as a script may hold it 60.
- An automation that answers its caller may answer 504, its wait being over,
  where it answered 500.
- What a script calls is left to the script, which reads the status.

## Rejected

- **Queuing the rest of a run for later.** Its row, its values and its author's
  rights would be read again hours after, or kept: a run would no longer be
  about one moment.
- **A choice beside each action.** Nobody asks for a call to be lost, and what
  may be sent twice is not known to whoever would tick it.
- **Making every failed call again, with an identifier for the receiver to
  compare.** Most receivers of an automation's call read none.
