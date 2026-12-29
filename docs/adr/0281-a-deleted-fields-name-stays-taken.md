# 0281 — A deleted field's name stays taken

- Status: Accepted
- Date: 2026-12-29
- Amends: 0032 (a side column left by a deleted field is never taken again)
- Relates to: 0069 (the trail is purged past its retention), 0124 (a table's
  circuit), 0131 (rules on fields), 0145 (a field shown on some rows)

## Context

A field has a label, which people read and change, and a name, which its table's
column, the API, the formulas and every setting know it by. The name is made from
the label when the field is made. In the trash a field keeps its name; deleted for
good, it left it free, and a field made again under the same label took it.

Whatever still held that name then spoke of another field. The settings that name
fields are marked one by one when a field goes for good, and a new one is easily
forgotten. Others are not settings, and cannot be marked: the
history of a row, which is never rewritten, a row in the trash, the column a side
table keeps in a client's database. Marking them again when a field is made would
have stopped automations whose script or text holds the same word by chance.

## Decision

- **No field takes the name of one its table had.** The next "Salary" is called
  `salary_2`, as it already was while the first was in the trash. The label is
  what its maker gives.
- **The database keeps the names** (`former_fields`), written by the deletion
  itself, and refuses a field that asks for one. Every way of making a field looks
  there first; one that would forget to is refused, not let through.
- **They go with their table.** Another table is free to use them.
- **The upgrade reads them in the change trail,** which tells every field deleted.
  A name already taken again stays its new field's.
- **The marks stay.** A setting that names a field that went says so, and holds on
  no row until it is set again.

## Consequences

- A program that makes a field reads the name it was given in the answer, and
  does not assume it. One that asks for a name its table had is refused
  (`column_already_exists`).
- A client's column whose field was deleted for good comes back, when its table is
  read again, under another name.
- Where the trail had been purged before the upgrade, the names it no longer tells
  are free.

## Rejected

- **Naming fields by their identifier everywhere.** The API, the formulas and the
  scripts are written by people, who read `salary`.
- **Comparing dates:** a value older than the field is another's. Every reader of
  the past would have to think of it.
