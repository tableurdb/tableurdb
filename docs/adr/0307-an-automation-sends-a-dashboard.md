# 0307 — An automation sends a dashboard's figures

- Status: Accepted
- Date: 2026-12-30
- Extends: [0267](0267-an-automation-sends-each-row-its-link.md) (what a step gives the texts after it)
- Relates to: [0198](0198-changing-a-shared-view-or-webhook.md) (what a link shows is its maker's to give)

## Context

A dashboard was read by whoever thought of opening it. "Every Monday, the week's figures to the
team" was a script that added up again, in its own way, what the dashboard already showed, or
someone who copied it by hand.

## Decision

- **A step, "Read a dashboard",** of a dashboard of the automation's base. It gives the actions
  after it `{{dashboard_text}}`, as "Make a link" gives `{{form_link}}`: when it leaves, to whom and
  with which words are said by the trigger and the steps there already are. It needs no row, so a
  schedule may start it.
- **It is a text:** the dashboard's name and address, then its widgets in the order they are
  read. A figure with its days, the one before and its goal; a chart as a list, its first twelve
  lines, or the last twelve of dates, and how many are left; a pivot table's lines with their
  totals, chosen likewise; a text, a thousand characters of it. The rows of a view and an
  extension are to be seen on the dashboard. Ten thousand characters at most: a widget that has
  no room is left out whole, and the text says that there is more.
- **It is written as the screen writes it,** by the same code, in the language and the time zone
  of the automation's other messages.
- **It is read as the automation runs,** once a run, however many rows a loop goes through, and
  with what its author may see and export then, whoever starts it: "Run now" pressed by someone
  who sees more would send it to those the author chose. A figure they may not read is said not
  shown.
  One that fails, or that a minute did not reach, is said not read, beside the others; when none
  could be read, the step fails, and tells its author why.
- **What is put on it is held to who could have sent it.** Someone who changes a dashboard that
  another person's automation reads would have it send, with that person's rights, what they are
  not shown themselves. What its widgets show and its filters are for whoever sees the whole base
  and may export it; what the views it counts by let through, for whoever sees their table whole
  and may export it; a field their filter reads is held as where a public link shows it
  (ADR 0198). Moving a widget, or taking it away, sends nothing more.

## Consequences

- An automation that is off holds its dashboard just as much: it is switched on without a look at
  what was changed meanwhile.
- A notification holds three hundred characters, and is cut after a line or a word: the address
  comes first, and is kept, and no figure is cut in two.
- A field called `dashboard_text` keeps its name in the texts, as beside what a call answers.

## Rejected

- **A subscription of the dashboard's own,** with its days, its recipients and its history: a
  second schedule beside automations, to pause, hand over and watch.
- **A picture of the page, or a PDF.** It takes a browser on the server, and is read badly on a
  phone and not at all by a screen reader. A dashboard is printed by whoever opens it.
- **An address alone.** Half of those who receive it would not open it.
