# 0283 — A webhook outlives an outage of its address

- Status: Accepted
- Date: 2026-12-29
- Amends: [0125](0125-one-outbound-service.md) (one schedule of tries for every
  origin, a webhook switched off after a number of failures)
- Relates to: [0207](0207-one-signature-for-what-leaves.md) (what is sent),
  [0268](0268-a-call-nobody-took-is-made-again.md) (an automation's calls)

## Context

A delivery was tried four times over 36 minutes, and ten given up in a row switched
the webhook off. An address down for an hour lost whatever changed meanwhile; if ten
rows had, nothing more was sent once it was back, until somebody noticed.

Trying for longer is not enough. A call to an address that does not answer holds a
worker for ten seconds, an instance has four by default, and automations and
notifications wait for the same ones. A thousand rows changed during an outage
already kept them busy for forty minutes a round.

## Decision

- **A webhook's delivery is tried eight times over a little more than a day:** after
  1, 5 and 30 minutes, then 2, 5, 10 and 10 hours, each a little spread so that those
  that failed together do not come back together. A notification channel keeps its four
  tries, spread alike: an alert a day late misleads.
- **An address out of order is left alone.** No answer, a 429, a 502, a 503 and a 504
  speak of the address, not of what it was sent: the others would fail too. The webhook
  is quiet for as long as it has been failing, a minute at least, an hour at most.
  Then **one** delivery is let through to ask; it holds one worker, whatever waits.
- **What waits spends no attempt, and stands in line** (migration 0038). A webhook has
  one line. One job at a time takes from it what is left, in the order things happened,
  ten a second at most, once the quiet is over: an address that has just come back is not
  put down again, and however many wait, they hold one worker, ten seconds at a time.
- **One that cannot be prepared holds up no other.** A fault met before the call, a rule
  of rows that no longer reads for one, is not the address's: that delivery says so and
  goes to its own tries, and the line goes on with the next.
- **What has failed joins the line too, after an hour of silence,** and not
  otherwise: its next try may be ten hours away. A delivery refused on its own account
  while the others go through would else be tried again at each of them, and be given
  up in minutes.
- **What a call says is held to the webhook that made it.** One that ends after
  another went through, or after the webhook was given another address, says nothing of
  it.
- **`Retry-After` is followed,** up to a day, for the delivery and for the webhook.
- **A webhook is switched off by time, not by count:** five days without a call that
  goes through, asked when a delivery older than a day fails, so that a first failure
  after a quiet week is not taken for the last of a series. A **410** switches it off
  at once: it is how an address says that it is gone.
- **Its maker is told after two hours,** once until a call goes through: before
  anything is lost, and not for a restart. It is an event of its own, that a person
  chooses to hear or not.
- **A test that goes through, another address, other headers, or a delivery sent again
  by hand** end the quiet: somebody has just said that the address is back. A webhook
  changed or switched on again sends what waits at once.

- **What was given up is sent again in one gesture:** all that a webhook gave up, or
  what is of the last 2 or 7 days, by whoever may send one again. It joins the line,
  however much it is, and the webhook starts over: it had perhaps been failing for five
  days, and the first refusal would have switched it off with the others still to leave. It
  is refused while the webhook is off, for one delivery too, which was given up again
  without a word.
- **What was kept is held to the webhook as it is when it leaves:** no value when it was
  told since to send none, and nothing while its table or its base is in the trash.

## Consequences

- Nothing asks by itself: the next delivery that is due does, an hour later at most
  where one was put off, and as late as its own next try where each has failed. "Send a
  test" asks at once.
- A delivery that comes due while the webhook is off is given up, as before, and may be
  sent again by hand.
- Events may arrive after later ones, as before: what happens while a line empties is
  sent at once, before what is left of it. `occurredAt` orders them.
- How many deliveries were given up in a row is no longer kept (migration 0035): a
  webhook says since when nothing has gone through.
- A webhook that writes to an address by mail follows the same rules when the relay is
  away.

## Rejected

- **A job for each delivery sent again, ten a second:** once a call takes half a second,
  ten thousand of them hold every worker for an hour, in no order, and those that come
  due while the address is away all come back at the same minute.
- **Holding what happens now behind the line:** in order, and an hour late for a line of
  old events.
- **A quiet for every address, shared by the webhooks that call it:** two tables would
  tell each other of a third party's state, and a wrong secret on one would hold the
  other.
- **Trying every failure alike:** a 400 or a 500 may be about one row. The next goes on.
- **Settings for the number of tries and the days:** nobody has asked; the values are in
  "Limits and usage".
