# 0267 — An automation makes the link that completes its row

- Status: Accepted; amended by [0278](0278-an-automation-waits.md) (its address
  is kept, sealed, while a run waits)
- Date: 2026-12-28
- Extends: 0198 (who changes a view that has a link), 0266 (a link that
  completes a row)

## Context

A link has one row completed by whoever receives it, and was made by hand, from
that row's panel. Forty suppliers to ask took forty links, copied one after the
other into forty mails. The day an answer came, nothing could be started from
it: an automation knew an answer that adds a row, and no other.

## Decision

- **An action, "Make a link to complete the row",** makes the link of ADR 0266
  for the row the automation is about, or for each row of a loop. The actions
  after it write its address as `{{form_link}}`: in a mail, a message, a call.
- **It is made as whoever last saved the automation,** and asks of them what a
  link made by hand asks: `rows.write`, `publish` and `data.export` on the
  row's table, when the automation is saved and at each run. A row they may not
  complete fails that step, and says so.
- **The instance's rule for links holds it.** Where links are off, or all ask a
  password, which a run has none to give, the automation is not saved and a run
  fails. Where people must be signed in, the link asks it whatever the step
  says. A life longer than the instance allows is refused when saved, and
  shortened to it by a run that comes after the rule changed.
- **Its address is given once and kept nowhere:** the run says that a link was
  made, never which. The row's panel lists it, revokes it, and says when it was
  answered, as any other.
- **A trial makes none.** It names the form, and writes an address that leads
  nowhere in the texts after it.
- **An automation starts on an answer that completes a row,** through one form
  or any: a choice of the trigger "A form is submitted", which goes on starting
  on the answers that add one. It is about the row the link leads to, not one an
  answer links to.
- **Its form names its fields.** One that asks every field would ask the next
  one added to the table too, in each link made after it: it is refused when the
  automation is saved, and at a run.
- **An automation that makes links holds its form as a link does** (ADR 0198),
  switched off or with its table in the trash too: whoever manages automations
  switches it on again, and it runs as its author. The form is changed by
  someone who could have made the link.
- **A link to a row leaves the list 90 days after it ended or was revoked.** One
  a row and a run would pile up on it. The change trail keeps that it was made.

## Rejected

- **`{{form_link}}` in any text, with no action.** The form, the life of the
  link and who may open it would have no place, and a preview of the text would
  make a link.
- **One link a row, given again by each run.** Its address is kept as a hash:
  the instance could not write it a second time. An address made anew would
  close the one already sent.
- **A trigger of its own.** Two entries of the list for one event, a form
  submitted, told apart by what the answer does.
- **An answer that completes a row starting the automations already there.**
  Those that welcome a new row would have run on an old one.

- **The fields the table had when the automation was saved.** What a later link
  leaves out would be said nowhere, until someone wonders why a field is missing.

## Consequences

- No migration: the action and the trigger's choice are in the automation.
- Each run makes new links. An automation that starts on every change of a row
  makes one a change: narrow it with a filter, or start it on a schedule.
