# 0247 — A creation sent again under its key makes nothing twice

- Status: Accepted
- Date: 2026-12-27
- Relates to: [0221](0221-records-written-by-their-key.md) (records written by
  a key field), [0236](0236-an-import-into-a-clients-table-taken-up.md) (what
  became of a client's transaction),
  [0246](0246-a-creation-is-one-write.md) (a creation is one write)

## Context

A program that creates records and gets no answer, because the network or the
instance stopped, does not know whether they were created. Sent again, the
request makes them twice; not sent again, they may be missing. Records saved
by a key field (0221) do not have this fault, but a table does not always hold
such a field. The other writes may be repeated as they are.

## Decision

- **`POST …/records` takes an `Idempotency-Key` header**, 1 to 255 visible
  ASCII characters the program chooses. The same request sent again under it
  creates nothing and is answered the records of the first, with
  `Idempotency-Replayed: true`.
- **So does `POST …/records/{recordId}/comments`** (2027-01-01): the comment is the one of the
  first request, and whom it names is told of it once.
- **The key belongs to the account**, not to the token, which may be renewed
  between the two calls. The caller's rights are asked again before anything is
  answered.
- **Another request under the same key is refused** (422
  `idempotency_key_reused`): the table and the body are compared, whatever the
  order of the body's keys.
- **A refused creation leaves its key free.** It wrote nothing, and is
  corrected and sent under the same one.
- **The key is noted in the transaction that writes the rows.** Both are there,
  or neither is, and a second request sent meanwhile waits for the first and
  is given its rows. Nothing says "being written", so nothing stays so after a
  failure.
- **In a client's table, it is noted just before the client's database
  commits,** with the writes of the trail, which say later whether it did
  (0236). While nothing says, the request is refused (409
  `creation_unsettled`) rather than written a second time.
- **A key is remembered for seven days,** as long as a form keeps an answer its
  visitor began (0256): one that got no reply is sent again under its key, however
  late they come back. It was 24 hours until 0.43.0. The key and the request are
  kept as digests, beside the ids of the rows.

## Consequences

- A creation in a client's table whose end is never told answers 409 for
  that time. Its author looks in the table, as for an import.
- Sent on another write, the header changes nothing: those are repeated as
  they are.

## Rejected

- **Keeping the whole answer, refusals included.** A refusal would be repeated
  for days to a program that has corrected its request.
- **A key taken first, in a transaction of its own.** It needs an end for a
  request that died, and a guess at when it did.
- **Requiring a key.** Every program written so far would be refused.
