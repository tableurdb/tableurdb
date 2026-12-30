# 0211 — A member may open only some shared views

- Status: Accepted; amended by 0215, 0310
- Date: 2026-12-18
- Amends: 0131 (an attribution on a table may narrow what it gives)

## Context

A view is a layout of a table: a filter, an order, the fields it shows.
Anyone who can read the table can open every shared view, and a read that
names no view reads the table. A member who should work in one layout can
still ask the table for the rest.

## Decision

- **A table attribution may name shared views.** Absent, or null, every
  shared view stays open. A list is those views only.
- **The list is a rule, read where every rule is.** When attributions are
  loaded, one that names views becomes one attribution per view that
  still stands: its rows are those the view's filter keeps, among the
  attribution's own, and the fields the view hides are hidden. Rules add
  (0131, 0144): the member reaches a row through any listed view that
  shows it, and a field on the rows of a listed view that shows it. Every
  way in follows, since each reads the same rules: a read with or without
  a view, a row asked by its id, the API, an export, a print, a link, a
  webhook, and every write, checked again before it commits (0112).
- **Roles still add.** One attribution that reads the table and names no
  list, including a role on the base, keeps every view. To limit someone,
  they hold no such attribution. Whoever manages the table's members is
  never narrowed, as with any rule.
- **The views are not the member's to change.** Whoever a list binds on a
  table makes, changes, orders, deletes, restores or puts back an earlier
  version of none of its shared views: their settings are that person's
  rule. A copy of one is their own view. Their own views stay theirs, and
  show nothing the listed views do not.
- **A view that can no longer be read keeps everything out.** A filter
  that does not read as written, or a list whose views are all gone,
  reaches no row, as a field rule naming a deleted field does.

## Consequences

- The column is `view_ids` on `attributions`, null today, so an upgrade
  changes no one's reach.
- The tabs list the shared views of the list, and the member's own. A
  shared view outside the list, named by its id, still reads no more than
  the list's rows and fields.
- Changing a listed view's filter or hidden fields changes what its
  members reach, at their next request.
- A restore point and a base's backup keep the list, by each view's place
  among the table's shared views. A restore gives the role back opening no
  view, then names the views it makes again: a member never opens more of
  the new base than they did of the old.

## Rejected

- **A new scope for a view.** Roles add. A scope that granted a view would
  give it on top of the table, which is the opposite of a limit.
- **Checking the list on each way in.** Hiding the tab and choosing a
  view for a read that names none left every other way open: a row asked
  by its id, a view whose filter its member could clear. Rules are read in
  one place.
- **A read with no view held to the first listed view.** Rules add; a
  member of two views reaches what both show, whichever is open.
