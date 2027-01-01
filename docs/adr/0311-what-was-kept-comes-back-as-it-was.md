# 0311 — What was kept comes back as it was, under the names of today

- Status: Accepted
- Date: 2027-01-01
- Amends: [0089](0089-putting-a-value-back.md) (what a value put back is held to), [0141](0141-a-fields-rules-on-its-values.md) (whom a field's rules hold), [0229](0229-settings-follow-a-renamed-option.md) (what follows a renamed option)
- Relates to: [0077](0077-restore-points.md) (restore points), [0116](0116-a-conversion-keeps-what-fits.md) (a write read against a field that has changed), [0255](0255-a-program-undoes-its-own-write.md) (an undo by the API)

## Context

A limit set on a field leaves the values already there: a code of twelve characters stays in
its row when the field is cut to ten. The same value given back, by the trash, a row's history,
an undo, a restore point or the copy of a field, went through the check of what someone types, and was
refused or lost. One such value closed a whole base's restore point.

An option is known by its name. Renamed, its rows and the settings that name it follow (0229); what the trail
kept does not, since the trail only grows. A row put back held the former name, which
no rule of rows and no link's filter names any longer: what they kept out was shown. So did a row
written while the option was being renamed.

## Decision

- **What was already there is held to its field's type alone.** A least, a largest, a length, a
  mask, the stars of a rating, a list of options, one value or several, a value required: these hold
  what is written anew. One mark on the field says which is which (`givingBack`), read by the one
  check of a cell (`assertCellValue`). A value another row has taken since in a field of
  unique values stays refused: two rows cannot hold it.
- **An undo in the grid is asked of the trail.** The screen says that it puts back; the server takes
  a value as given back only where the trail says that the cell held it.
- **Each renaming of options is kept, beside the trail and in its order** (`option_renames`). What an
  event of before it held is read under the names of today: the trash, a row's or a cell's history, an
  undo, a field's settings put back. An option taken off its list comes back under
  the name it had.
- **A renaming keeps the writers out, as a conversion does**, and a row's write compares the options it was
  checked against with those there, under the lock of its table: one that names an option which has lost
  that name is refused (`field_changed`). An import reads its fields again and goes on, each line
  under the name its option has now. It stops when a field it fills has another type.

## Consequences

- A table may hold, after a limit was set, values past it that were not in it the day before: they
  were in its trash or its history.
- Options renamed before this version are not known: what was kept under their former names comes back
  under them, as it did.
- The settings of a view, of a webhook, of an automation or of a widget that are put back from
  their history name the options they named then.
- A restore point is a base of its own, whose rows, lists and rules are of the same moment: nothing in
  it is renamed.

## Rejected

- **Reading the renamings in the trail.** A field's event holds its list before and after, and not
  which option became which: two options that exchange their names look like two put in another order.
- **Rewriting the trail at each renaming.** It only grows (0007).
- **Taking any value back unchecked.** A text in a number's column is refused by the database, in the
  middle of a restoration, without saying which row.
