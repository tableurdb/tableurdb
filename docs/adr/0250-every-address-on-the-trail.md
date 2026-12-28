# 0250 — The change trail keeps no address whole

- Status: Accepted
- Date: 2026-12-27
- Amends: 0244

## Context

The change trail keeps an address up to its `?` (ADR 0244), for a webhook and
for an automation's call. An automation holds two other kinds of address. The
one a file is read from may carry a key after its `?` as a call's does. A
chat's is a key by itself: whoever has it writes in the channel, and what
makes it so stands after the `?` for one service and in the path for another.
The trail kept both whole.

## Decision

- **A file's address is kept as a call's:** up to its `?`, and `?…` after it.
- **A chat's keeps its host alone:** `https://chat.example.org/…`.
- **Whatever holds the step:** a branch, a loop, and any action that holds
  steps under one of the same names later.
- **Put back as before:** an automation's actions take what is left out from
  the automation as it stands, for the same kind of step and the same kept
  address; when it cannot be told, nothing is offered.
- The entries written before stay as they are.

## Consequences

- A step moved from one channel to another of the same service is on the
  trail, by who and when, with the same address before and after.
- An automation that writes in two channels of one service cannot have its
  earlier actions put back when they name a chat: the trail does not say which
  of the two it was.

## Rejected

- **The host alone for every address.** A call's path says which of a
  service's doors is used, which is what the trail is read for. A service
  whose path is a key has the headers of a call to hold it instead.
