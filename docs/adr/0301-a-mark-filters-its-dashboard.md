# 0301 — A mark filters its dashboard

- Status: Accepted
- Date: 2026-12-30
- Extends: 0253, 0295

## Context

A bar stands out: North, twice the others. "And for North, which months, which products?"
Its reader went up to the filters, found the one of regions, typed North, and came back down.
The bar already said all of it.

## Decision

- **A mark chooses in the dashboard's filter that reads its field.** Every widget that filter
  stands for follows, in the tables where its field has another name too, and one that cannot
  says so, as for any choice (ADR 0253). Nothing is to be arranged: a dashboard whose filters
  read none of what a figure is grouped by is as it was.
- **It is what its reader would have chosen by hand:** an option, a person, a box, the days a
  week or a month covers. It stands in the filters' bar and in the page's address, and is
  taken off there, or by the same mark.
- **It never keeps more than the figure had drawn.** In a dashboard kept to 10 to 20 March,
  the bar of March stands for those days, and that of a week for the days both have.
- **A bar pressed then says what it can do:** see its rows (ADR 0295), filter by its category,
  filter by its series. With one thing to do, it does it at once: a public link has no rows
  to show, and its marks filter.
- **In a table of groups, the name of a line filters, and its figures open their rows:** the
  table of a chart's values, a pivot table. It is a button, for a keyboard and for a finger,
  which on a drawing still shows the values. The name of a column sorts, as before.
- **A text is chosen whole.** A filter of a text looks for a part of it: "North" would have
  brought "North-East" in with it. Its field says "Whole text" beside it, and is a part again
  once typed in. In a client's database whose texts ignore case, so does the one chosen.
- **The figure pressed follows as the others do.** It shows the one bar, and the filter it
  stands under says why.

## Where a mark does not filter

- What is put together, and the rows that hold nothing: no filter chooses those.
- A list (several choices, several people): its rows are grouped by all they hold, and chosen
  by one of its values.
- A linked row: its group is a name, which two rows may bear.
- A number, and the bin of a histogram: a dashboard has no filter of numbers.
- A step of a funnel: it counts the rows that reached it, those that went further with them,
  and its name would have been read as those that stand there. Its figure opens its rows.

## Rejected

- **A setting for each widget: what a press does.** Someone would have to arrange, one by one,
  what a filter already says.
- **Filtering without a filter of that field.** The choice would have stood nowhere, and nobody
  could have told why the figures had changed.
- **Leaving the figure pressed whole,** its other bars pale. Two figures side by side would then
  count different rows, and one of them without saying so.

## Consequences

- The choice of a text takes `whole` beside `text`, in an address and in what
  `share.dashboardWidget` reads. Addresses made before read as they did.
