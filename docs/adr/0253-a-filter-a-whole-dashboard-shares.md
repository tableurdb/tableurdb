# 0253 — A filter a whole dashboard shares, chosen by its reader

- Status: Accepted
- Date: 2026-12-27
- Extends: 0035 (dashboard charts), 0108 (a snapshot carries dashboards)

## Context

A widget reads its table, or the rows a view of it keeps. To read a dashboard
for one month, or one team, someone had to change the filter of each view its
widgets read: for everyone, view by view, and back again afterwards. Most made
a second dashboard instead.

## Decision

- **A dashboard keeps filters, and each names a field in several tables**, one
  at most in each. Whoever arranges the dashboard sets them; they are kept with
  it (`dashboards.filters`), on its trail, and in a base's snapshot, where a
  table is named by its key as a widget's is.
- **What is chosen belongs to the reader, and is kept nowhere but in the
  page's address.** Two people read the same dashboard over two months at once,
  and an address sent shows what its sender saw. "Me", among people, is
  whoever opens it.
- **A choice becomes a condition on each table's own field**
  (`dashboardFilterOn`, `packages/core`), added to the view's filter with an
  "and", and read under the reader's own rights. A choice shows nothing that
  reading the table does not: a field hidden from its reader reads empty there
  as it does everywhere, and a filter that stands for no field they see is not
  shown to them.
- **The fields of one filter are chosen in alike**: dates by period, options,
  people and linked rows by list, a checkbox, or a part of their text. A number
  is no filter: a figure is measured, not picked.
- **A widget a choice leaves whole says so**, and names the filter: its figure
  would otherwise be read as one of the rows chosen.
- **A field deleted for good is marked** where a filter names it, and where a
  widget does: a field made later under its name is not taken for it.

## Alternatives

- **Keep the choice with the dashboard, or with the account.** One reader's
  choice would be everyone's, or a dashboard would open on a choice its reader
  has forgotten, with figures they take for the whole.
- **Match the fields by their names, with nothing to set.** A "Date" of two
  tables is often two different days: when an order was made, when it is due.
- **A value chosen for everyone in advance.** A widget's view already does
  that, and an address can be sent.

## Consequences

- Each choice is one more read of each widget it reaches, as opening the
  dashboard is.
- An address carries what was chosen: days, options, ids, or a text typed. It
  is in the browser's history and, once the page is loaded again, in the log
  of a proxy in front of the instance, as a link to a row is.
- A dashboard has ten filters at most (`dashboard.filters`).
