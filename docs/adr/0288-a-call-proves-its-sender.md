# 0288 — A call to an automation's address proves who sends it

- Status: Accepted
- Date: 2026-12-30
- Amends: [0101](0101-a-script-calls-an-address.md) (a secret goes to one host, or to none)

## Context

An automation may start when another program posts to its address. That address was all
there was: whoever held it could start the automation, with a body of their choosing. An
address travels. It is pasted into the settings of another service, read by whoever
administers it, written in its logs and in those of the proxies on the way. Changing it
afterwards is easy; knowing that it has to be changed is not.

The services that call know this, and sign what they send, or hold a value to put in a
header. The instance did not look at either, though it signs its own calls (ADR 0207) and
asks its receivers to check them.

## Decision

- **An automation may ask a proof of whoever calls it.** Three are read, which is what
  services send: a signature as Standard Webhooks writes it, over the call's id, time and
  body; the HMAC-SHA256 of the body in a header whose name is chosen; a value in a
  header, `Authorization` first.
- **The secret is one of the automation's own,** sealed with the others, sealed again
  when the instance's key changes, never shown again. It names no host: it goes nowhere,
  and a call or a script that names it is refused. The other way round, a secret kept for
  a host proves nothing: that host knows it.
- **The proof is checked over the bytes received,** before anything is queued or run, and
  compared in the same time whatever was given. A signed call that left more than five
  minutes ago, or that says it will, is refused.
- **Refused, a call is answered 401 with nothing in it.** It leaves no run in the
  history: a stranger who insists would fill it. The automation says when one was last
  refused, noted once a minute at most, until it is saved again.
- **Without its secret, a proof is never given.** An automation cannot be saved with one
  and not the other, and one that lost its secret refuses every call. So does one whose
  secret no longer opens: the operator's log says it, the caller is told nothing more.
- **A secret is taken however it was copied:** with the mark of the convention or without,
  after the version of the signature or not. Once the proof is asked no more, its secret
  goes, whoever saves the automation.
- **Nothing changes for an automation that asks none.** Its address is enough, as before.

## Consequences

- A call that was seen can be sent again as it is, by whoever saw it: for five minutes
  when it is signed over its time, for as long as the secret lives otherwise. The screen
  says it of the first and offers it first.
- The secret is replaced at once: the two sides are changed together, or some calls are
  refused in between.
- A service that signs in a way of its own, such as a time and a digest in one header,
  is not read. It is one more kind of proof the day someone needs it.

## Rejected

- **To ask a proof of every new address.** Many programs that call can only post to an
  address, and a proof they cannot give is an automation nobody finishes.
- **A list of the addresses a call may come from.** Services call from ranges that
  change, and a proxy that is not declared gives its own.
- **To say why a call was refused.** Whoever sets the two sides sees that it was, and
  whoever tries a secret learns nothing.
