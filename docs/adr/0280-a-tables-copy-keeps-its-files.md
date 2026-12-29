# 0280 — A table's copy keeps its files

- Status: Accepted
- Date: 2026-12-29
- Amends: 0065 (a copy leaves the files of its cells), 0271 (in another base too),
  0272 (and those of its comments)
- Relates to: 0010 (where files are kept), 0136 (a quota for a base and an account)

## Context

A table copied with its rows had its cells of files empty, and its comments
without theirs, where a base's copy and a restore point bring them. A finished
year put aside in another base lost its contracts and its photographs; the way
round was to copy the whole base and delete the other tables.

They were left because a file belongs to one table: who reads it is decided by
that table's roles and rules, and it goes with that table. Two tables cannot
name the same one.

## Decision

- **The copy has a file of its own for each,** those of its comments included.
  It is read by whoever reads the copy, and stays when the first table goes.
- **The store copies them:** an object store inside itself, a folder by a clone
  where the volume makes one, which shares the bytes. They do not come through
  TableurDB.
- **A copied file's key is made from the copy's id and the first file's key.** The
  rows go in SQL (0065) and name their files without a list of pairs, and a file
  that several rows hold is copied once.
- **The files go first, then the rows that hold them,** 5,000 rows at a time: a
  cell or a comment names those the copy has, and no other. The table is written
  all the while: rows found to name a file that came since are not kept, and are
  written again once it is copied. One the store no longer has is left out, and
  counted.
- **Four at once in an object store, one in a folder:** where the volume makes no
  clone, each copy holds one of the few threads that every file and every password
  of the instance goes through.
- **A store that fails ends the copy,** and what it had copied of the hundred goes
  at once. It is given its minute to answer, and a second for each MiB of the file.
- **All of them or none, by the quotas.** They count in the storage of the base the
  copy is in, and of whoever makes it. When either has no room for them all, the
  rows go without files, and the task says how many were left. The room is asked
  again as each hundred files is written down, under the lock that every file sent
  takes: if someone else takes it meanwhile, the files after that are left and
  told too.
- **A cancellation is heard before each hundred files,** and what was copied goes
  with the copy.

## Consequences

- A copy takes the time the store needs for its files, and their size again in an
  object store or on a volume without clones.
- A file is looked at when it is sent, not when it is copied: an instance that has
  since refused its type keeps it in the copy as in the first table.
- The structure alone, copied without its rows, brings no file, as before.

## Rejected

- **Two tables naming one file,** counted by its holders. The roles, the rules and
  the release of a file would each have to ask every table that holds it.
- **As many as there is room for.** Half of a file of contracts looks whole.
- **Refusing the copy when they do not fit.** The rows are what was asked for, and
  an administrator may not be there to give room.
