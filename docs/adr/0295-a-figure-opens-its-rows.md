# 0295 — A figure opens its rows

- Status: Accepted
- Date: 2026-12-30
- Extends: 0035, 0152, 0253

## Context

"North sold 12 in March": which ones? Whoever read a dashboard had to open the table, find
the view the widget reads, and write by hand the filter that a bar already is. What they
wrote was often near the figure and not it: a filter by text ignores case and accents where
groups do not, a week begins on the day the instance says, a step of a funnel counts the rows
past it too.

## Decision

- **A figure is a link to its rows:** a number, a cell of a pivot table and its totals, a
  step of a funnel, a value of a chart's table. On the drawing itself, a bar is pressed, and
  the plot of a curve anywhere above or below its line. A finger is left what it does today:
  it shows the values.
- **The address names the figure, not the rows:** the dashboard, the widget, the place in
  it, and what was chosen in the dashboard's filters. The widget is read when the table
  opens, so a link kept or sent follows the widget as it is. One whose figure is gone, whose
  dashboard its reader may not read, or that was cut short on its way, shows the view as it
  is and says so.
- **The rows are kept by the very groups the figure is worked out by.** A read takes, beside
  its view, the group's field, its span and its key, and compares them in SQL as the chart
  does. There are as many rows as the figure counts, on every engine.
- **They are kept by the figure's own view too,** which the read names apart from the view
  that shows them. A figure reads its view's filter though the view sets it aside, and holds
  what the view searches: so do its rows. Another tab, or a filter taken off, never shows
  one the figure does not count.
- **They are read with their reader's own rights,** like any row of the table: the rules of
  rows and the fields hidden are the table's, and an address gives nothing they would not
  find there.
- **The table opens on the view the figure reads,** where it shows all of its rows. A
  calendar, a timeline or a map shows some of them, those of a month or of a place: the rows
  then open on a grid, as they do for a figure that reads no view. If that grid has a filter
  of its own, it is set aside for the reader alone, and nobody else's view changes.
- **What the page prints, sums and exports is kept to these rows,** as when a link of a row
  opens those it names.
- **A public link opens nothing.** It gives figures, and no row (ADR 0265).

## Where there is no link

- What is put together: "Others", the shares left over.
- A figure without a row: a count of none, an empty mean, the zero drawn at a date between
  two others.
- A line of a pivot table whose name another line bears: two clients called Ada. The address
  holds a name, which is not enough to tell them apart.
- On a client's database that is not PostgreSQL's own table of TableurDB, a group by a field
  that holds several values: the engine has no such list to compare.
- A group whose text is longer than 1,000 characters.

## Rejected

- **Writing the group as conditions of a filter.** The reader could then change them, but
  the rows would not be those of the figure (case, accents, spans, empty texts), and a
  condition has no way to say "from this step of the list on".
- **The rows in the address.** A link sent in March would have shown March's rows of a
  figure that has moved since, under its name.
- **A panel over the dashboard.** A second grid, with fewer means than the table's: no sort,
  no row to open, no export.
- **Leaving out the rows a sum or a mean finds nothing in.** Whoever checks a mean looks for
  them first. A count of the empty ones, or of the ticked ones, shows those alone.

## Consequences

- `rows.read`, `rows.place`, `rows.aggregate`, the print and the exports take `behind`
  beside `linkedFrom`.
- A widget whose view is changed or whose groups are changed changes what an address kept
  before leads to. That is the figure of that name.
