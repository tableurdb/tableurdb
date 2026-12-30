# 0298 — A dashboard goes to the trash, and is copied

- Status: Accepted
- Date: 2026-12-30
- Extends: 0035, 0265

## Context

Tables, fields, views and bases wait in a trash. A dashboard did not: twenty widgets arranged
over a month went at one press, for good, and the dialog that asked could only say so. And
whoever wanted the same for another shop made its twenty widgets again by hand.

## Decision

- **A dashboard deleted goes to its base's trash,** with its widgets and its filters, for as
  long as a table does. Whoever may manage the base's dashboards sees it there and brings it
  back; the notice of its deletion offers it at once.
- **Its public links answer no more meanwhile,** as if they did not exist, and answer again
  once it is back. They are listed as suspended.
- **Its name is free meanwhile.** It comes back under "Name (2)" where another took it.
- **What is deleted for good is forgotten in the trash too.** A field purged is taken out of
  the widgets and the filters of a dashboard there: it would come back naming a field that is
  no more, or another one.
- **A view's link counts what a dashboard in the trash shows of it.** Bringing one back never
  opens to a public link what was refused to it meanwhile.
- **A copy is made in the same base, right after its model:** its description, its filters,
  its widgets where they stand. Not its public links: what is opened to everyone is chosen
  each time.

## Rejected

- **Widgets that go to the trash one by one.** A widget is taken off while the dashboard is
  arranged, where "Undo" brings it back.
- **A copy into another base.** Its widgets name tables, views and fields that are not there.
  A copy of the base, or its snapshot, carries both.

## Consequences

- `dashboards` takes `deleted_at` and `deleted_by` (migration 0045); every read by a person or
  a link leaves out what is there.
- `dashboards.duplicate` is new. `catalog.trash`, `catalog.restore` and `catalog.purgeTrash`
  know the kind `dashboard`.
