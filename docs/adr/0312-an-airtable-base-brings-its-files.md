# 0312 — An Airtable base brings its files

- Status: Accepted
- Date: 2027-01-01
- Amends: [0037](0037-airtable-import.md) (attachments came as the names of their files)
- Relates to: [0136](0136-a-file-no-cell-holds-is-released.md) (quotas), [0188](0188-an-import-reads-a-file-from-a-link.md) (a file read from an address)

## Context

An Airtable base came without its files: a field of photos or of contracts became a text, their
names. Whoever leaves Airtable then had to open each record and send each file again, or to stay.
0037 set it aside, since each file is a download of its own, at an address that soon ends.

## Decision

- **Attachment fields come as attachment fields, their files copied** while their table is filled,
  each checked, sniffed and given its thumbnail as one sent by hand. The snapshot names them by
  Airtable's ids, as an archive's cells name its files, and the same code stores both.
- **Each is read through the outbound service's rules,** four at a time, into a local folder and
  from there to the store: none is held in memory whole. The token is never sent there.
- **An address that has ended is asked again,** of its record, once for all of its files. Airtable's
  stop answering after about two hours, less than a large base takes.
- **A file left out never costs the base.** Too large, of a kind refused here, past the files of a
  cell or a quota, or not to be read: it stays in Airtable, and the report says so, by field and
  reason, with how many and the first ten by name. Once a quota refuses a file, none as large is
  read for nothing.
- **Where the files are is waited for when it does not answer, five minutes at most.** After twenty
  files in a row without an answer, those being read are tried again every fifteen seconds, and once
  nothing has answered for five minutes the rest are left at once. A cut of a minute costs a few
  files, and an instance whose firewall closes that host ends its import in minutes, where each file
  would have run out its time. A file refused, gone, or too slow to come whole is left alone: the
  others are asked for. The log says why, once for each cause.
- **Whoever imports may leave them,** and have their names as before: files count toward their
  quota, and many take hours.
- **A formula that reads an attachment field comes as its values:** Airtable's reads the files'
  names, where one here would read their keys. A lookup of one stays a lookup.

## Consequences

- A cancel is heard after each file, and removes the base begun, its files with it. The base is in
  the list meanwhile: the guide says to wait for the end before working in it.
- A file the instance's own store does not take is sent again for about a minute; a store still
  silent then ends the import, as it would any other.
- An import holds one of the places of `JOB_CONCURRENCY` for as long as its files take, and an instance
  that starts again meanwhile ends it: its token is not kept for a second run.
- An operator whose proxy names the hosts to reach adds the one Airtable gives its files from.
- A file that several records share is stored once for each table.

## Rejected

- **The files brought after the base, by a second job.** People would work in a base whose files
  come under them, and a token would be kept for it.
- **A cell's ceiling raised for this import.** Twenty files is what a cell is drawn, checked and
  exported with everywhere else.
- **The import refused when a quota has no room,** as a snapshot's is. A snapshot is a file one
  still holds, and can import again; here the rest of the base is worth having at once.
