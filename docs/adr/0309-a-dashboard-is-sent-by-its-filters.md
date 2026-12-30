# 0309 — A dashboard is sent by its filters

- Status: Accepted
- Date: 2026-12-30
- Extends: [0307](0307-an-automation-sends-a-dashboard.md) (an automation sends a dashboard's figures)
- Relates to: [0253](0253-a-filter-a-whole-dashboard-shares.md) (a dashboard's filters), [0301](0301-a-mark-filters-its-dashboard.md)

## Context

An automation sent a dashboard whole. "North's figures to the North team, the week before" took
a dashboard a team, each a copy to keep up, though its reader chose both in its filters.

## Decision

- **"Read a dashboard" chooses in its filters,** with the controls that the dashboard has. The
  step keeps each choice with the fields its filter read then.
- **The text says what is chosen,** under the dashboard's name: an option, a person, a linked row
  by their names, a period by its days. A figure that a filter says nothing of says so, as on the
  screen. Nothing is counted that is not said: what is left of a choice, an option taken out of
  its list, is what the figures are read by.
- **Its address opens the dashboard so,** a period by its days there too: "last week" would be
  another one to whoever opens it the week after. A notification, of three hundred characters,
  leaves that out where the text has no room, and leads to the dashboard whole.
- **It stops rather than send other rows.** A filter gone, one that no longer reads a field the
  choice was made on (taken off it, deleted, converted, or hidden from the automation's author), a
  choice of which nothing is left: sent all the same, the figures would be of every row, to those
  who were to read some, or zeros that nobody would doubt. It is refused as the automation is saved too
  (`dashboard_filter_gone`), and doing without the filter is chosen anew.
- **An option renamed is followed as a condition follows it.** A filter that reads the fields of
  several tables keeps the name that the others still have. Where one list of names would no
  longer say the same rows of each table (an option merged into another in one of them, a field
  beside it that has no list), or two options were merged by someone who may not write the rows,
  the choice keeps no row, and the automation stops. The fields a filter lost are followed too, as
  they may be put back.
- **What a filter reads is held as a condition is:** someone who could not send the rows does not
  redefine the formula it reads (`field_in_shared_filter`), nor does the automation tell of a
  field to whoever is not shown it.
- **"Me" is not offered:** an automation tells others.

## Consequences

- Two steps of one run may read the same dashboard by other choices, each read apart.
- A field added to a filter is followed at once, as on the screen; one taken off stops the
  automations that chose in it, until it is put back or someone chooses again.
- What the dates are grouped by (ADR 0300) stays as each chart is set.
- A part of a text is looked for as it was typed: an option renamed changes no such choice.

## Rejected

- **The choices alone, as the page's address keeps them.** A filter over two tables that lost one
  of its fields then sent that table whole, saying "not filtered" beside a figure nobody expected.
- **Filters of the step's own, on fields.** They would say again, table by table, what the
  dashboard's filters already say, and nobody could open the page they give.
- **A choice taken from the row that starts the automation,** a manager's own region. It is worth
  having, and not needed for a team's Monday: a loop would read a whole dashboard at each row.
