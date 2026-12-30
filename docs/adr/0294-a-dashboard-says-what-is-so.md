# 0294 — A dashboard says what is so

- Status: Accepted
- Date: 2026-12-30
- Amends: 0035

## Context

A chart drew the groups its rows gave and nothing else. June stood beside September when
nothing was sold in between, and a line went straight down over two months nobody saw were
missing. A figure worked out from a field hidden from its reader was a zero, as true to them
as any other. A mean could be asked for as shares of a total. A dashboard left open on a
screen kept its figures of the morning.

## Decision

- **Where no row stands, what adds up is zero and the rest is nothing.** No order in July is
  0 orders and 0 euros; it has no mean, no greatest amount. The same holds for a series
  without a row in a category.
- **Dates in their order hold those without a row,** between the first and the last drawn,
  up to 366. Past that, the chart draws the dates it has and says that others are left out.
  Nothing is added before the first or after the last: only rows say where a chart begins.
- **A widget that reads a field hidden from its reader is withheld,** and says so. A public
  link left it out already (ADR 0265). A count of rows, which reads no field, is answered.
- **Shares are of what adds up.** The form offers a count or a sum. A chart saved before with
  another measure, or whose figures go below zero, is drawn as bars of the figures
  themselves, with the reason under it.
- **Figures are read again every five minutes while the page is shown,** and when its reader
  comes back to it after a minute: a client's own database tells nothing of its changes, nor
  does midnight of what "today" is. A public link that cannot read them says since when. As
  any read a page makes alone, it does not keep a session open.
- **A group is written as its field writes it:** a currency, a percentage, a duration, Yes
  or No. The bins of a histogram too.

## Rejected

- **A setting for what a missing date is:** zero, empty, or joined over. The measure already
  answers, and a line joined over a gap hides what is looked for.
- **Zero for a mean without a row.** It would pull a line of prices to the ground.
- **Leaving a withheld widget out.** The dashboard's author, asked "where is it?", could not
  tell what the reader sees.

## Consequences

- A program that reads a widget's figures through the app's own calls finds more categories
  than there are groups, zeros where it had nothing, and a new kind, `withheld`.
- A chart of days reads as many rows as before: the dates are added once they are read.
