# Webhooks

A webhook tells another program what changes in a table. Whoever manages a
base adds one under the base's settings, Webhooks, which a table's **Rules**
menu opens too: an HTTPS address, the events it hears, and, if only some rows
matter, a filter. Its secret is shown once, when it is made.

The filter chooses among creations, updates, steps and comments. A deletion is told
whatever it says, since the row is no longer there to be held to it, and so is
an import. A write that leaves every field as it was sends nothing.

A webhook may hear the updates of some fields alone. A formula is one of them when it
reads nothing but the fields of its own row: a change of one of those is told if the
formula gives something else since. What other rows, today's date or the instance change
(a lookup, a rollup, when a row was last changed) is not offered, since no update of the
row tells of it: watch the fields it is made from. On a client's table, which keeps no
former value, a change of a field the formula reads is told whatever the formula gives; one
made in the client's own database is told whatever the field, since which one is not known.

It is changed where it is listed, and keeps its secret and its log. **New
secret**, in its form, makes another, shown once as well. The one before signs
beside it for 24 hours or 7 days, which leaves the time to give the new one to
whoever checks the calls: `webhook-signature` then holds two signatures apart by a
space, and either secret checks the call. **Stop it now** ends it sooner. For a
secret that somebody else has read, choose that it signs nothing more, at once. A
call that waits to be tried again leaves signed as the webhook signs then. A header
the webhook
was given is never shown again, and stays until it is replaced or taken off; a
webhook moved to another host asks for it again, rather than send it there.

It sends what its maker may read and export, and stops when they no longer may:
a call that waits to be tried again, or that somebody sends again, is held to
what its maker may read at that moment.
Where a rule keeps fields from them, it does not name those, and sends nothing
of a change that touched nothing else; where a rule keeps rows from them, it
tells of no deletion.
Whoever changes its address, its events, its condition, or what it sends
becomes its maker.

## What is sent

A POST, its body in JSON:

```json
{
  "id": "0f8a4c52-6d1e-4b7a-9c3f-2b1d5e6f7a80",
  "event": "update",
  "occurredAt": "2026-12-14T09:30:00.000Z",
  "table": { "id": "01a2…", "name": "Orders" },
  "rowId": "01a2…",
  "changed": ["f_status"],
  "source": "web",
  "row": {
    "id": "01a2…",
    "status": "draft",
    "fields": { "f_ref": "ORD-12", "f_status": "paid" }
  }
}
```

| Key          | Holds                                                                                                                     |
| ------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `id`         | This delivery, the same at each attempt                                                                                   |
| `event`      | `insert`, `update`, `delete`, `status` (a step of the circuit), `import`, `comment`, `comment_resolved`, `test`           |
| `occurredAt` | When the change was made, in UTC                                                                                          |
| `table`      | The table's id and name                                                                                                   |
| `rowId`      | The record's id, or a client table's key; null for an import                                                              |
| `changed`    | The fields that changed, by name, the formulas it watches among them; `tableurdb_status` for a step; null when not told   |
| `source`     | What made the change: `web`, `api`, `import`, `automation:<id>`, `restore` for a deleted row put back…; `test` for a test |
| `row`        | The record as it is when the event is prepared, if the webhook sends values; null otherwise, and for a delete             |
| `count`      | For an import: how many records it brought                                                                                |
| `step`       | For a step: the states it went `from` and `to`, and its `transition`, null when no step leads there                       |
| `comment`    | For a comment added, a reply included, or a thread resolved: see below                                                    |

A `comment` says its `id`, the `id` of the thread it answers (`replyTo`, null for
the first one) and the `field` it is about (null when it is on the whole row).
If the webhook sends values, it also has its `text` and `by`, the name of who
wrote it or, for `comment_resolved`, of who resolved the thread, and its `files`
when it carries some: the `key`, `filename`, `mime` and `size` of each, read with
a token at `GET /api/attachments/<key>`. Its `text` may then be empty. A comment on a
row or a field its maker may not read is never told, nor one changed afterwards.

`fields` holds the values the API gives under the same names
(`/api/v1/bases/<base>/openapi.json` describes each). An empty field is `null`;
one its maker may not see is not there. A later version may add keys: pass over
those you do not know.

A webhook sends what the person who made it, or last said what it sends, may read. Once
they no longer have access to the table, or their account is switched off or erased, it
sends nothing but a test without a row, its line says so, and whoever manages the base's
webhooks is told within the hour: saved again, it is theirs.

**A test** (`event` is `test`) looks like the calls that follow: it tells of the first
row the webhook's conditions keep, with its values if the webhook sends them, and names
in `changed` the fields it watches, or the first one. Treat it as one, or pass over it:
nothing changed. `rowId` and `row` are null when the webhook finds no row to tell of, as
when none meets its conditions.

## Check who calls

Every call carries the three headers of
[Standard Webhooks](https://www.standardwebhooks.com/), an open convention with
libraries for most languages:

| Header              | Holds                                                                  |
| ------------------- | ---------------------------------------------------------------------- |
| `webhook-id`        | The delivery's id, the same at each attempt                            |
| `webhook-timestamp` | When this attempt left, in seconds since 1970                          |
| `webhook-signature` | `v1,` and the signature in base64; several, apart by a space, may come |

In Python, with `pip install standardwebhooks`:

```python
from standardwebhooks import Webhook

event = Webhook(secret).verify(request_body, request_headers)  # raises when it is not ours
```

In JavaScript, with `npm install standardwebhooks`:

```js
import { Webhook } from "standardwebhooks";

const event = new Webhook(secret).verify(rawBody, headers); // throws when it is not ours
```

Give them the body as it came, before any parsing. They refuse a call that left
more than five minutes ago, which somebody may have kept to send it again.

Without a library: the signature is the HMAC-SHA256 of
`<webhook-id>.<webhook-timestamp>.<body>`, in base64. The key is what follows
`whsec_` in the secret, decoded from base64.

**A secret that does not start with `whsec_`** (typed by an administrator for a
channel or a collector, or made before 0.29.0) signs with its own characters.
Give a library their base64: `printf %s "$SECRET" | base64`.

The same headers sign a [notification channel](notifications.md)'s calls, and
those of the collector of
[sign-in events](../operations.md#sign-in-events-to-a-collector).

An automation's calls name it in `x-tableurdb-automation`.

## When the other end does not answer

An answer other than a 2xx, or none in time, is a failure. The call is made
again after 1, 5 and 30 minutes, then 2, 5, 10 and 10 hours: eight tries over a
little more than a day. Then it is given up; the webhook's list of deliveries
keeps it, and sends it again when asked. Answer fast and work afterwards. The
same event may come twice, or after a later one: `webhook-id` says which it is,
`occurredAt` when it happened.

**While the address is out of order** (no answer, a 429, a 502, a 503 or a 504)
it is left alone, a minute at first, then as long as it has been failing, an hour
at most. The next call that is due then asks, alone, whether it is back. The others
stand in line meanwhile, without using up their tries. Once a call goes through, the
line leaves in the order things happened, one call after the other and ten a second at
most; after an outage of an hour or more, the calls that had failed and would have been
tried hours later join it. A call that the
address refuses for what it says (a 400, a 500) keeps its own times.

A `Retry-After`, in seconds or as a date, is followed, up to a day. A **410**
says that the address is gone: the webhook is switched off at once.

Its maker is told when nothing has gone through for two hours. After five days,
the webhook switches itself off and tells them. A call that comes due while it is off
is given up, and stays in the list to be sent again. Turning it on again, or giving it
another address or other headers, starts over: what still waits leaves at once. A test
that goes through does the same.

**After an outage that was longer,** the webhook says how many calls it gave up. Its list
of deliveries shows those alone with **Failed only**, and sends them all again, or those
of the last 2 or 7 days: they join the line. What was answered with a 2xx is never among
them; a call that got no answer in time may have arrived, and its `webhook-id` says so.
What happens meanwhile is sent at once, before the end of the line: go by `occurredAt`
to keep the latest. Each says what its maker may read as it leaves, and what the webhook
is told to send then, as any call sent again. Nothing leaves while the table or its base
is in the trash.
