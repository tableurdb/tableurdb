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

- **An answer begun is kept in the visitor's tab,** always. It is there when the
  page is read again or come back to, and goes with the tab.
- **The form's maker may have it kept on the device instead** ("Keep an answer
  begun on the visitor's device"), for seven days after its last change. It is off
  unless they tick it, and the setting says why.
- **The visitor is told.** A form says that an answer begun is back, and from
  when; one that keeps answers on the device says so before anything is typed.
  "Start over" erases it.
- **Sent, it is erased.** So is one past its days, of any form, when a form is
  opened; and one on the device, once the form no longer keeps it there.
- **The server is told of none of it:** no request, no row, no count of answers
  begun.
- **It belongs to the link it was begun from.** A link that fills fields for
  another person opens on their own answer.
- **It is held to the form as it is now.** A field taken off the form or given
  another type, and an option deleted, are left out.
- **Files are not kept.** A file sent waits a day for its answer (ADR 0062), less
  than the draft: the form asks for it again.
- **A browser that refuses to keep anything** leaves the form as it was before.

## Rejected

- **On the device by default.** The answers of one visitor would show to the next
  on every form already shared, without its maker having chosen it.
- **On the server, under a code to come back with.** It would hold the words of
  people who chose not to send them.
- **Asking before the tab closes.** Browsers ask in their own words, on a phone
  not at all, and the answer is still lost.
