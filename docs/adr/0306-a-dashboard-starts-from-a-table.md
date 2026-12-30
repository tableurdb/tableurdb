# 0306 — A dashboard starts from a table

- Status: Accepted
- Date: 2026-12-30
- Extends: 0035

## Context

A new dashboard was an empty page. Each figure on it is a window of its own: a table, a kind,
a field, a measure, a grouping, a title. Whoever only wants to see what a table holds, or what
two hundred answers to a form say, had to know what to ask before seeing anything, ten times
over.

## Decision

- **"Starting point", beside a new dashboard's name:** an empty page, or a table of the base. The
  name is the table's until one is typed, the first that is free. A table offers it too, under "Data" and in the
  command palette, to whoever may make dashboards.
- **The figures are those the table's fields give.** How many rows, then what its numbers come
  to: a sum, or a mean for a rating, a percentage and what is a mean already. Under them, its
  rows by month, by each list, rating, tick box and person, and how its numbers spread. Four
  figures and six charts at most, in the order of the fields.
- **A number that names something is not measured:** the row's own name or its number, `id` and
  `region_id`, and one shown without its thousands told apart, as a client's keys are and as a
  year is best shown. Nor is a field kept beside a client's table, which its database cannot
  add up, nor one that computes nothing any more. The date is when the row was made, else its
  first date, never when it last changed.
- **Each is one the widget's own form would have saved,** worked out by that form's own code
  and titled as it titles them. There is no other kind of widget, and nothing says afterwards
  where one came from: it is changed, moved and removed as any other.
- **They are made with the dashboard, or none is.** `dashboards.create` takes `widgets`, each
  held to what one added alone is held to. A table of another base, an extension that is not
  installed, a setting that does not fit: the dashboard is not made.
- **What its maker does not see is not offered:** the fields are those the application shows
  them.

## Rejected

- **A page of answers of its own for a form.** It would say less than a dashboard does, and be
  another thing to share, filter and print. A form's answers are rows of its table.
- **Only the answers a form received.** Which row came by a form is kept outside the table and
  outside a base's snapshot: a base brought back would say that nobody answered.
- **Choosing the figures one by one before they are made.** One sees better than one guesses:
  what is too much is removed in one gesture.
- **Reading the rows to choose.** A field is judged by its type, at no cost, on a table of ten
  rows and on one of ten million.
