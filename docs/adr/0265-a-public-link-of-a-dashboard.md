# 0265 — A public link of a dashboard gives its figures, and no row

- Status: Accepted
- Date: 2026-12-28
- Extends: 0035 (a dashboard's charts), 0198 (who changes what a link shows),
  0253 (a dashboard's filters), 0261 (a link for signed-in people)

## Context

A dashboard is made to be looked at by people who do not work in the base: a
board of directors, a client, a screen in a hall. It was shown to nobody
without a role. To send it, one gave a role on the whole base, which opens every
row behind the figures, or a picture that is old the next day.

## Decision

- **A dashboard has public links of its own**, at `/s/d/<token>`, with what the
  other links have: a password, an end, signed-in people only, the sites that
  may embed it, a change without another address, a revocation. Making one asks
  `dashboards.manage`, `publish` and `data.export` on the base.
- **It gives what is worked out of rows, and never a row.** A metric, a chart
  and a pivot table are drawn. A widget that lists a view's rows is left out,
  and so is an extension, which is handed rows. Whoever wants to give rows has
  a view's link, whose fields they choose.
- **It names nobody.** A widget that measures, groups or splits by a field that
  holds people is left out: a chart by person is a list of names. So is the last
  value of a field of files: a link has no way to a file.
- **It reads with its maker's rights, asked again at each reading,** under their
  rules on fields and rows. A widget that reads a field they no longer see, or
  one that is gone, is left out by itself; the others stay. The dialog says what
  is left out and why, before a link is made and as long as one lives.
- **A visitor sends choices, never a filter.** They choose in the dashboard's
  own filters (ADR 0253), by the identifier of each. The condition is built on
  the server from the filter its editor set. A filter on a field that holds
  people is not offered.
- **While a link lives, the widgets and the filters are changed by someone who
  could have made it,** when somebody else did. So are the filter, the search and
  the hidden fields of a view whose rows a linked dashboard counts: they decide
  what a figure says to anyone.

## Rejected

- **Rows in the link, with the fields to show chosen widget by widget.** It
  would have put a second way to publish a view inside a dashboard, with its own
  settings to keep in step with those of the view's link.
- **A picture made at regular hours.** It says yesterday's figures, cannot be
  filtered, and a screen reader hears nothing of it.
- **A link that takes any filter.** Whoever may ask any condition of a sum reads
  each row of it, one condition after another. The editor's filters are the
  questions the maker agreed to have answered.

## Consequences

- One migration: a column on the links, and the constraint that each link shows
  one thing.
- Filters narrow a sum, and a sum of one row is that row's value: whoever
  publishes a dashboard with a filter by client publishes a figure by client.
  The dialog says that visitors choose in the filters.
- The page asks for its figures again every five minutes: a screen left on a
  wall follows the base.
