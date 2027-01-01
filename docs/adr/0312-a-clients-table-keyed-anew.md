# 0312 — What is kept for a client's rows follows them to another key

- Status: Accepted
- Date: 2027-01-01
- Amends: [0028](0028-writes-to-client-tables.md) (the record of a write names its row for good),
  [0033](0033-statuses-on-client-rows.md) (so do a row's status, its signatures and their trail),
  [0119](0119-the-trail-answers-to-its-owner.md) (one more exception to a trail nothing rewrites)
- Relates to: [0032](0032-fields-added-to-client-tables.md) and
  [0046](0046-control-plane-enrichment.md) (the fields kept beside a client's row)

## Context

A client's row is named here by its primary key: its status, its signatures, its comments, its
history, the fields kept beside it and the runs that wait on it all go by it. The DBA may give
the table another key, one of several columns, or none. A refresh took the new key and left
everything under the old one: what was kept for a row was found again on whichever row the new key
gave that name, or on none. A link to the table went on holding the old key's values, and a list
that met it could not be drawn at all.

## Decision

- **A table takes another key only with what is kept for its rows.** Each row is read by its two
  keys at once, in the client's database, while both are there; where each former key names one row
  and no more, all that names the row is renamed together, in one transaction, and the table goes
  by the new key.
- **Until then it has no key.** It is read, as one without a primary key is, and nothing is written
  in it nor kept for its rows. It says which of its former key's columns is missing, no longer
  unique or of another type, and what the DBA does about it; a refresh tries again. The former key
  given back is enough.
- **What was kept for a row that is gone goes to no other:** it is set aside under a name that no row
  can have, as when another row takes its key, and comes back with the row where the trash brings
  it back.
- **What the trail alone names holds nothing back.** A table whose rows have a history here and
  nothing else takes its new key at once, and the history of a row that cannot be told is set aside.
- **The trail follows its row, and says so.** An entry `rekeyed` gives the key the row had, and the
  entries before it are renamed: the name alone, never what was done, by whom or when. Only a
  function of the role that owns the trail does it, from the entries `rekeyed` of its own
  transaction, and only where they name as many rows after as before. A copy of the trail that
  left earlier keeps the names it left with, and receives the entry that links them.
- **A link ends at the key the rows go by.** One whose foreign key no longer names it whole becomes
  a plain field of what its column holds, its list on the other side goes, and the refresh names it.
- **A table that cannot be built is listed with its fields in error,** never the reason a base's list
  of tables fails. A rule or a filter that reads such a field lets no row through.

## Consequences

- A refresh reads the key of every row something is kept for, 500 at a time, on the primary.
- The side table is made again in the client's database under another name, and the one before is
  left there: the account may not be allowed to drop it, and its values are the DBA's to keep.
- A change to a row that is being written while the key changes ends first, or is refused.
- A table held this way for good is exposed anew, and starts with nothing.

## Rejected

- **Following by the values of the row:** two rows may be alike, and a locked one is never to be
  taken for another.
- **Naming rows by an identifier of our own,** kept beside the client's key: it needs a column in
  the client's table, or the same question at each change of a key.
- **Dropping what cannot follow, once someone confirms it:** signatures would go by one click of
  whoever refreshes fields. Exposing the table anew says the same, and keeps the former one until it
  is deleted.
