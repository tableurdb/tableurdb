# 0207 — One signature for what the instance sends

- Status: Accepted; amended by 0222, [0287](0287-a-former-secret-signs-a-while.md)
- Date: 2026-12-14
- Amends: 0056 (the collector's header)
- Relates to: 0092 (notification channels), 0125 (one outbound service), 0200
  (what 1.0 holds still)

## Context

Four kinds of call leave an instance for a program of someone else's: a
table's webhooks, a notification channel, the collector of sign-in events, and
an automation's calls. The first three were signed, each its own way: a
header in `x-anygrid-`, another in `x-anygriddb-`, one with the name of its
algorithm before the digest and one without. Only the channel's was written
down.

None of them covered the time. Whoever got hold of one call could send it
again a month later, and it verified.

From 1.0 on, the payloads of webhooks and their signature change in a major
version only (ADR 0200). What they are when it comes out is what they stay.

## Decision

- **Every signed call carries the headers of Standard Webhooks**, an open
  convention: `webhook-id`, `webhook-timestamp`, `webhook-signature`. The
  signature covers the three of them, the body included. Its libraries, MIT,
  exist for most languages; the instance needs none, the signature being one
  HMAC (`apps/api/src/outbound/signed.ts`).
- **The id is what is sent, not the attempt**: a delivery's, an event's, a
  batch's. A receiver that keeps the ids it took takes each thing once. The
  time is the attempt's, or the last one would come too old to be taken.
- **A secret made here is written as the convention writes one** (`whsec_` and
  32 random bytes). One that an administrator typed, or that was made before,
  stays as it is and signs with its own characters: nobody has to change it.
- **The headers of before are sent beside them until 1.0.0**, which leaves them
  out. A receiver is changed at any time in between.
- **The payloads stay as they are**, and are written down
  (`docs/integrations/webhooks.md`).

## Consequences

- A receiver verifies a call with a library and three lines, whichever of the
  three it comes from.
- What a custom header of a webhook may not be named grows by the convention's
  three names and by `x-anygriddb-`.
- A secret can be replaced later without a break: the header takes several
  signatures.

## Rejected

- **Our own header with the time in it.** The same protection, and a check for
  every receiver to write.
- **A key pair** (the convention's `v2a`). A receiver would hold no secret, but a
  public key has to be published and followed; nobody has asked for it.
- **Changing the headers at once.** A receiver that refuses what it cannot
  verify would lose events between the upgrade and its own change.
