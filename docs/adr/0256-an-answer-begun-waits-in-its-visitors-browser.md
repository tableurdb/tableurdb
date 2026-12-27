# 0256 — An answer begun on a public form waits in its visitor's browser

- Status: Accepted
- Date: 2026-12-27

## Context

Someone who fills a public form has no account and nothing of theirs is written
before they send it. A page read again, a link followed by mistake, a phone that
drops the tab to free its memory: ten minutes of answers were lost, and most
people do not begin again.

What they typed may be personal, and the device may not be theirs: a tablet at a
desk, a library's computer. An answer kept there is read by the next person.

## Decision

- **An answer begun is kept in the visitor's tab,** always, and comes back for
  thirty minutes after its last change: long enough for a page read again or left
  by mistake, short for a tab the next person finds open. Closing the tab takes it
  away, unless the browser is asked to open that tab again.
- **The form's maker may have it kept on the device instead** ("Keep an answer
  begun on the visitor's device"), for seven days after its last change. It is off
  unless they tick it, and the setting says why.
- **The visitor is told.** A form says that an answer begun is back, and from
  when. It says where answers are kept, and for how long they come back, as soon
  as something is answered; before anything is typed when that is the device.
  "Start over" erases them.
- **Sent, it is erased,** from the tab and from the device. So is one past its
  time, of any form, when a form is opened, one on the device, once the form no
  longer keeps it there, and one begun on a form that has closed. Until a form is
  opened again, a text past its time is still in the browser: no page runs to
  take it away.
- **The server is told of none of it:** no request, no row, no count of answers
  begun.
- **It belongs to the link it was begun from.** A link that fills fields for
  another person opens on their own answer.
- **It is held to the form as it is now.** A field taken off the form or given
  another type, and an option deleted, are left out.
- **Files are not kept.** A file sent waits a day for its answer (ADR 0062), less
  than a draft on the device: the form asks for it again, each time it is opened,
  until one is chosen.
- **A browser that refuses to keep anything** leaves the form as it was before.

## Rejected

- **On the device by default.** The answers of one visitor would show to the next
  on every form already shared, without its maker having chosen it.
- **On the server, under a code to come back with.** It would hold the words of
  people who chose not to send them.
- **Asking before the tab closes.** Browsers ask in their own words, on a phone
  not at all, and the answer is still lost.
