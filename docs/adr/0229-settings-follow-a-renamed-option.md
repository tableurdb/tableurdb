# 0229 — What names an option follows it when it is renamed

- Status: Accepted; amended by 0311
- Date: 2026-12-24

## Context

An option is known by its name: the rows hold it, and so do the filters of the
views, the rules on rows, the webhooks, the automations. Renamed, its rows took
the new name and the rest kept the old one: a view of "To do" was empty, a
public link that left out "Restricted" closed until someone saved its filter
again. Renaming an option is something one does without a second thought.

## Decision

- **An option renamed is followed wherever a setting names it**, in the
  transaction that writes the rows: a view's filter, its colour and format
  rules, the questions its form shows, its folded stacks; a row rule; a
  webhook's filter; the rows a link offers and those a lookup or a rollup
  counts; an automation's conditions and the values it writes; a row template;
  the field's default. The same through a lookup of another table.
- **The names of one save change together.** Each value is read under the name
  it holds, so two options may exchange theirs.
- **Two options merged are one, and a condition does not guess.** One that kept
  the merged option out is closed: it keeps every row out until someone who may
  change it saves it. One that kept the other in takes the merged rows only when
  whoever merged them may write that field on every row: they could have done it
  row by row.
- **A formula follows where it compares the field to a text**, by `=`, `!=` or
  `SWITCH`. Any other text of it, and a script, are left as written: the name
  may mean something else there.

- **How a field is worked out is changed by whoever may change the filter that
  reads it.** A formula, a lookup, a rollup or a type that the filter of a public
  link, a calendar feed or a webhook reads, straight or through other fields, is
  refused (`field_in_shared_filter`) to someone without the permissions to
  publish and manage views, or to manage webhooks. A member's own rules already
  held so.

## Rejected

- **An identifier for each option**, stored in the rows in its place. A row would
  no longer say its value to whoever reads the table in SQL, which is the point
  of real tables; and every import, export and API call would translate.
- **Asking, at each rename, which settings to follow.** The rows are the same
  ones under another name: there is nothing to choose.

## Consequences

- A place that stores a condition joins the one walk that a field's deletion and
  an option's rename share (`rewriteSettings`).
- Someone who may change the fields renames an option in the settings of others:
  what those keep and leave out does not change.
