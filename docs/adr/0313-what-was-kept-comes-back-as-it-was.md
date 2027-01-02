# 0313 — What was kept comes back as it was, under the names of today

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
  Each of its two values, the one given back and the one the cell must still hold, is read under
  the names of today. The write undone answered when it was made (`asOf`), and the screen says it
  again at each undo and redo: once an option has taken the name of another, a name alone does not
  say which one it was. What a change of the table's fields wrote in a row, its options renamed or
  a field converted, is nobody's work on it: the undo that takes the row back does.
- **Each renaming of options is kept, beside the trail and in its order** (`option_renames`). What an
  event of before it held is read under the names of today: the trash, a row's or a cell's history, an
  undo, a field's settings put back. An option taken off its list comes back under
  the name it had.
- **Settings put back follow each renaming as those in place did** (0229): a view's, a webhook's, an
  automation's, and the conditions and the formula of a field. Where two options were made one since, a
  condition that would show more keeps no row until someone saves it.
- **A renaming keeps the writers out, as a conversion does**, and a row's write compares the options it was
  checked against with those there, under the lock of its table: one that names an option which has lost
  that name is refused (`field_changed`), and so is any write checked under a rule of rows that may name it.
  A step waits for it at the table, holding no row.
- **An import's file says the names of the moment it was asked**, however long it waits and however often
  it is taken up again: each line goes in under the name its option has now, and a list it made keeps
  what people have made of it since. It reads its fields again and goes on when they change, and stops
  when a field it fills has another type.
- **A long conversion changes no row before its switch**, the names of its options included: cancelled
  or failed, it leaves the rows and the list as they were.

## Consequences

- A table may hold, after a limit was set, values past it that were not in it the day before: they
  were in its trash or its history.
- Options renamed before this version are not known: what was kept under their former names comes back
  under them, as it did.
- A file that someone goes on writing with a former name, and that an automation reads at each run, names an
  option that is gone: its lines are refused, or add it again, as its settings say.
- A restore point is a base of its own, whose rows, lists and rules are of the same moment: nothing in
  it is renamed.

## Rejected

- **Reading the renamings in the trail.** A field's event holds its list before and after, and not
  which option became which: two options that exchange their names look like two put in another order.
- **Rewriting the trail at each renaming.** It only grows (0007).
- **Taking any value back unchecked.** A text in a number's column is refused by the database, in the
  middle of a restoration, without saying which row.
