# 0296 — A figure beside the one before

- Status: Accepted
- Date: 2026-12-30
- Extends: 0035, 0253, 0295

## Context

"48,000 euros": is that good? A number alone does not say. Whoever made a dashboard kept two
widgets side by side, one for each month, each with a view of its own, and did the sum in
their head. Most tools that compare set the month begun beside the whole one before: a fall,
every first of the month, that nobody had.

## Decision

- **A figure may be of a period:** today, this week, this month, this quarter or this year,
  by the date its widget names. It says its days, what the figure was in the period before,
  and how far it is from it.
- **Both stop at the same day.** The present period goes as far as today, and the other as
  far as the same day of its own: 1 to 18 March beside 1 to 18 February. Past the end of a
  shorter month, its last day. Where the dates have an hour, both stop at this hour, by the
  clock on the wall: a Monday morning is set beside a Monday morning.
- **The one before, or the same one a year before,** for what follows the seasons. A day and
  a week are then compared 364 days back, on the same days of the week.
- **What is chosen of that date in the dashboard's filters is the period.** "Last month"
  gives last month whole, beside the month before it, whole; days chosen by hand are set
  beside as many just before them. Chosen with a last day alone, nothing says how long the
  one before is: there is none.
- **How far is said in words,** with an arrow: "12 % less". Two percentages are compared in
  points. Whoever makes the widget may say whether going up is good news; the figure then
  says "better" or "worse", and its colour says no more than that.
- **Nothing is said of a change from nothing.** A figure of zero or none before has no
  percentage: what it was is written, and that is all.
- **Either figure opens the rows it is worked out from** (ADR 0295), which the page works out
  by the same rule as the server.

## Rejected

- **The whole period before, beside the one begun.** It is what the reader would take for a
  fall. Whoever wants last month whole chooses it in the filters.
- **Keeping rows dated later in the period.** An order due on the 30th would count on the
  18th on one side, and not on the other.
- **A filter "this month" and a second figure asked by the page.** Two readings that a write
  parts, and a rule of days written twice.
- **A last value beside another.** It is of one row, and that row's date is not that of a
  period.
- **A value typed to compare with.** That is a goal, which has a name and a place of its own.

## Consequences

- A figure's widget takes `datedBy`, `period`, `against` and `rise`. One without them is as it
  was.
- `dashboards.widgetData` takes `chosen`, what is chosen of that date; the condition is left
  out of `filter`, or the period before would be held to it as well. A condition on that date is refused there, and `chosen` for a widget of no period: a page
  left open since the widget changed is told so, and reads its dashboard again.
- A figure is withheld from whoever is not shown the date it is told by (ADR 0294).
