# 0287 — A webhook's former secret signs a while beside the new one

- Status: Accepted
- Date: 2026-12-30
- Amends: [0207](0207-one-signature-for-what-leaves.md) (one signature)

## Context

A webhook given a new secret signed with it alone, at once. Whoever checks its calls
is somebody else, often with a deployment of their own to wait for: every call between
the two changes was refused, tried again, and after some days the webhook was switched
off. So a secret was not changed, though it had been in a file, a chat, or the hands of
someone who has left.

ADR 0207 had left room for it: the header takes several signatures, and the libraries
of Standard Webhooks take a call when one of them is theirs.

## Decision

- **Whoever asks for a new secret says for how long the one it replaces still signs:** a
  day, as the screen offers first, a week, or not at all. Until then each call carries
  both signatures, the new one first, and either secret checks it.
- **"Not at all" stops every former one, at once.** It is for a secret that somebody else
  has read. It is what the API does unless it is told otherwise: a program written before
  meant that.
- **The webhook says until when, and stops it sooner in one gesture,** once whoever
  checks the calls has been given the new one.
- **Five former ones sign at most,** each to its own time. A sixth takes the place of the
  oldest.
- **They are sealed as the secret in use,** sealed again when the instance's key changes,
  and deleted once their time is up. The trail says who asked, and whether the one before
  was kept; never a secret.

## Consequences

- A receiver that compares the whole header with one signature refuses a call that
  carries two. The convention has always written it as a list, and the guide says so.
- Somebody who has read the former secret can sign a call of their own for as long as it
  is kept. The screen says which choice is for them.
- The secret of a notification channel, and the collector's, are typed by an
  administrator and are still replaced at once.

## Rejected

- **To tell the receiver of the change by a call.** It would have to be written for it,
  and a list of signatures asks nothing of anyone.
- **To keep the former one until the first call that the new one checks.** The instance
  is told that a call was taken, never by which secret.
