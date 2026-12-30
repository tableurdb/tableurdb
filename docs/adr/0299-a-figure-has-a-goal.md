# 0299 — A figure has a goal

- Status: Accepted
- Date: 2026-12-30
- Extends: 0035, 0296

## Context

A figure beside the one before (ADR 0296) says whether things go up. It does not say whether
that is enough: the 50,000 euros of the month were in the title of the widget, in a text
beside it, or in someone's head.

## Decision

- **A number, and what it is called.** "Goal" unless said: a budget, a ceiling, a quota. It is
  typed as the figure is written, in its reader's language and its unit, `7:30` for a duration,
  and the form says how it was read.
- **On a figure, how much of it is reached,** in words: "Goal: 82 % of €50,000", with a bar.
  The part is cut, not rounded: 99.9 % is not reached, however long the numbers. Past it, it goes on: 112 %.
- **A percentage is read beside its goal,** and no part of it is worked out: 40 % for a goal of
  80 % would read "50 %". Nor is one from below zero, or to a goal of zero.
- **On a chart, a broken line across the values:** columns, bars, lines, areas. The axis goes
  as far as it. It is named under the drawing, where a narrow chart does not cut it. It
  stands beside each stack where series are stacked, and is of the first figure where there
  are two.
- **A goal of a period is for that period.** Its reader chooses the year, or some days: the
  goal of the month says nothing of those, and is not shown. Last month has the same.

## Rejected

- **A goal read from a field or another figure.** It would be a second read, with rights of its
  own. To open again the day someone keeps their goals in a table.
- **A goal shared out by the day,** so that the 10th of the month has a third of it. Sales do
  not come by equal days, and the reader would look for a number nobody typed.
- **Green past it, red under it.** A budget is not to be passed. What is good news is said by
  the change (ADR 0296).
- **A gauge.** A half circle takes the room of the figure to say what a bar does.
- **A goal on shares, a histogram or a funnel.** None has a scale of the figure it is for.

## Consequences

- A figure's and a chart's widget take `goal`, a decimal as a text, a duration's in seconds,
  and `goalName`. One without them is as it was. A base's snapshot carries both; one that
  holds a goal is refused by a version before this.
- `dashboards.widgetData` says of a compared figure whether its days are of the widget's own
  period (`compared.own`).
