# 0300 — A reader chooses what a dashboard's dates cover

- Status: Accepted
- Date: 2026-12-30
- Extends: 0035, 0253, 0299

## Context

A chart by month hides the week where the orders stopped. To see it, someone who may arrange
the dashboard changed the chart, for everyone, and changed it back afterwards. Whoever only
reads the dashboard asked them to.

## Decision

- **One choice for the whole dashboard,** beside its filters: "Dates grouped by" a day, a
  week, a month, a quarter, a year, or as each chart is set. It is offered on its own once a
  widget groups dates, with nothing to arrange.
- **It is the reader's, and stands in the page's address** as their filters do (ADR 0253):
  two people read one dashboard two ways, and an address sent shows what its sender saw.
- **A public link does not have it.** It gives the figures its maker published (ADR 0265): a
  mean by the year, asked by the day, would tell what each person earns.
- **Every chart that groups its marks by a date follows,** and every pivot table that groups
  its lines or its columns by one. A pivot table with dates both ways, months across years,
  stays: one is read with the other.
- **A figure of a period does not:** "this month" is what it is of, and a filter on its date
  changes it (ADR 0296).
- **The goal of a month is not drawn over weeks** (ADR 0299).
- **A mark opens the rows of what it shows:** those of the week, and the way back leads to
  the weeks.

## Rejected

- **On a public link, only less detail than is set.** Weeks and months cross: their sums,
  taken one from the other, give the days between.
- **A choice on each chart.** Two charts side by side are read together, over the same
  weeks, and eight lists over eight charts take the room of what they are for.
- **A setting that says which widgets follow.** All of those that can are what a reader
  means; one more thing to arrange would be left as it is found.
- **Dates brought closer by pressing a mark,** a year into its months. A mark opens its rows
  (ADR 0295), and one press cannot do both.

## Consequences

- `dashboards.widgetData` takes `dates`. A widget that groups none
  answers as without it.
- A chart draws as many categories as it is set to, or forty: by the day it says how many earlier
  dates it leaves out.
