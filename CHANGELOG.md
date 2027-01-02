# Changelog

What changes for those who run or use an instance. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions
follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html): until
1.0, a minor version may change what an operator must do, and says so
first.

## Unreleased

### Added

- **A row deleted in a connected table comes back:** where the table takes new rows too, the
  notice of the deletion has its **Undo**, Ctrl+Z works, for rows added as well, and the
  table's menu has its **Row trash**. The row is added again in the connected database, under
  the same key unless that database numbers its rows itself. Where the table takes no new row,
  or for someone a rule keeps from a part of it, who could not bring the row back, TableurDB
  asks before it deletes.

### Fixed

- **A row put back in a connected table has what its read-only columns held:** an identifier,
  a time of day, an interval, a document or bytes came back empty, or with another value where
  the database gives one of its own, and nothing said so. What TableurDB reads in part only
  still comes back empty, and is counted in the answer. For the rows deleted from this version
  on, a value that its field shows a part of, or would not take (an Oracle date's time of day,
  an offset, an infinite date, a very long text), comes back whole, where it was lost or kept
  every row chosen from coming back. A table of more than 500 columns is put back too.
- **A SQL Server `datetime` is taken back as it is read:** two values of three were refused by
  an undo, a paste, a copy of the row and its history ("Invalid value").
- **An Oracle table that no page can read says so when it is shown in a base:** close to 1,000
  columns, Oracle's own limit, each of its pages failed without a word of why. Show a view of
  it that holds fewer.
- **An Oracle database that stops answering no longer holds what reads it:** a page, a change or
  a check of the source ends at the source's time limit, as on the other databases, and the
  next one takes a new connection. Each such read kept one for good, until none was left.
- **A right to read that the DBA took back is said as it is**, on the page, in the source's state
  and in the event sent: the table, or one of its columns, is no longer there or no longer
  readable by TableurDB's account. It was told as a query that failed.
- **A refused connection says more of why:** a server that takes encrypted connections only, one
  whose TLS is older than 1.2, and, for a source allowed in clear on MySQL or MariaDB, that the
  account may be one that TLS alone lets in. A SQL Server that wants TLS was said not to offer
  it. A program that reads these answers meets three new codes: `source_tls_required`,
  `source_tls_too_old` and `source_auth_failed_in_clear`.
- **On MariaDB and SQL Server, groups, charts and pivots tell apart two texts that differ by
  their case or an accent,** as Unique and the other databases do: `Élan` and `elan` made one
  group, under either name.
- **On Oracle, a search finds `Łódź` by `lodz`, `Ægir` by `aegir`,** and a letter whose accent is
  written apart, as on PostgreSQL. Texts without accents are searched some five times faster.
- **On MySQL and MariaDB, a formula reads a date of before the year 1000,** which it left empty.
  On every database, a date and time written with an offset on the first or the last day of the
  calendar is read as it is written, where the offset took it out of the years 1 to 9999.
- **A batch of records refused for one of them says which one** in every case of a connected
  table: a value someone else changed, a row that is gone, or what the connected database itself
  refuses. `record` gives its place from 0, as it did for the other refusals.
- **Automations and access rules no longer offer, in their conditions, the fields TableurDB keeps
  beside a connected table,** which they cannot read: saving was refused. An automation that
  watches a figure of such a field is refused too, where it was saved and could not read it.

## 0.44.0 - 2027-01-02

**To do before upgrading from 0.43.0, in one case:** a table of a connected database that was
given another primary key, and whose fields were refreshed since. Give it its former key back in
its database and refresh its fields, then upgrade, give it the new key and refresh again: what is
kept for its rows then follows them. Every other instance upgrades with nothing to do. Migrations
0048 to 0052, quick. What answers otherwise, and what to do where it matters to you: the key of a
connected table's row is no longer changed after the row is added; a provider's address without a
full domain makes no account any more; an address that `ADMIN_EMAILS` lists stays with its
account; answers to public forms count 60 a minute from one address; a row's state is written by
its name in the message of an automation; a row put back from the trash starts no automation; the
public link of a timeline shows its bars. Each is told below.

### Added

- **An Airtable base brings its files:** the import copies what its attachment fields hold,
  where it brought their names alone. What stays in Airtable (too large, of a kind refused,
  past a quota or the twenty files of a cell, or not to be read) is counted in its report,
  field by field, the first ten by name, and the base comes all the same. "Copy the attached
  files" is unticked to keep the names only. An instance behind a proxy or a firewall that
  names its hosts lets `v5.airtableusercontent.com` through.
- **A trail longer than its file says so, and goes on from there:** the change trail and the
  sign-in trail, exported as CSV, stop at 10,000 events a file. The page now says at which
  event the file ends, the file's last line says it too, and the same button exports what
  follows, event by event, where no choice of dates could part an import's. A program that
  reads these files meets one last line whose `action` is `cut`.
- **A timeline is sent as a timeline:** its public link shows its bars, its groups and the
  arrows between its rows, over four weeks, a month, a quarter or a year, in place of a
  list of cards. Its reader changes nothing; a bar opens the fields the link shows. A row
  without a date, which the cards gave, is no longer on it, as on a calendar's. A view
  that hides the date its rows are placed by still gives cards.
- **What comes after a bar moves with it, when you ask:** dropped later, a bar that others
  come after says which of them it now runs into, one behind the other, and "Move after it"
  puts each after the one before it, by whole days and for as long as it lasts, those the
  view leaves out too. It is one step to undo.
- **A kanban has lanes:** "Lanes by" draws its columns once more for each person, each
  project or each value of a list. A card carried to another lane, by the pointer, from the
  keyboard or from its menu, takes that value and its column's in one step to undo; dropped
  on a lane's name, it keeps its column. By state, it takes its step first, and Undo takes
  back neither. A lane counts its cards, each of its columns has its own figures, and it
  folds for whoever folds it. A public link shows the columns without lanes.
- **A row of a calendar or a timeline says the essentials where it is pointed at,** by the
  mouse or from the keyboard: its name in full, its dates and hours, and the fields chosen
  under "Details", without opening its panel. On their links too, of the fields these show.
- **A timeline is grouped by person, by room or by machine:** "Group", in its bar, puts the
  rows under a header for each value, folded by a click. A bar dragged to another one's
  lines takes what that group holds, and its new days with it, in one step to undo. A row
  without a date takes the group it is dropped on, too. Folded, a group says on its line
  the days its rows take, and those where it has two: who is free shows at a glance.
- **A timeline shows four weeks from the current one,** whatever month they end in: "4 weeks",
  under "Scale". The arrows move by two, so that half of what one read stays in view.
- **A row lasts longer on a calendar by its edge:** with an "End", drag the right edge of its
  last day to another day or, by the week and by the day, its lower edge down the hours, by
  the quarter. A row without an end is given one so.
- **A timeline scrolls under a bar carried to its edge:** to days out of sight, and down
  to a group further away.
- **A row goes back to those without a date:** with their list open beside a calendar or a
  timeline, a row carried onto it loses the dates that placed it. "Undo" puts it back.
- **A row that only ends is on that day:** an order known by its delivery, a task by its
  deadline. With an "End", a calendar and a timeline draw it there with a dashed edge, on
  their links and in a calendar's address too, where they counted it without a date. It is
  carried by that date; on a timeline its left edge gives it a start.
- **A row is drawn on a calendar:** with an "End", drag over free days, or down free hours, and
  let go: the row takes them, from the first to the last, and its panel opens to fill in the
  rest. What was drawn stays marked until the row is there, and "Try again" asks for it once
  more where the server could not be reached. Drawn one after the other, each is added.
- **A calendar leaves weekends out:** "Hide weekends" gives a month and a week their five other
  days, wider, and says how many rows are on a weekend alone, so that none is lost from
  sight. Its link does the same, and its visitor may show them.
- **A row's panel is enlarged over its view:** its fields on one side, its comments and its
  history on the other. The next row opens as large, until it is put back beside the view.
- **A kanban's column is hidden from its head,** or shown alone: "⋯" writes it in the view's
  filter, so that its rows and its name are left out of the view's link too. A column that
  the filter keeps empty is no longer drawn, and a row added while one is shown alone takes
  its value; by state, it starts in the first.
- **A kanban's cards show a picture:** "Cover" names the field of files it is of, as in a
  gallery. A row without a picture keeps a short card.
- **Cards are typed one after the other in a kanban's column:** "Add a card" asks for the
  title, Enter adds it and waits for the next. "Add and open" opens its row, as "Add a
  card" did; so it still does where a new row has other fields to fill. One that the view
  leaves out, by its filter or by what is searched, is said to be added, and opened from
  there.
- **A kanban's card is sent to another column from its menu,** "⋯" beside its handle: any
  column that takes it, those off the screen and the empty ones a view hides included, or
  by its steps on a kanban by state; or to the top or the bottom of its own. By a finger,
  by the pointer or from the keyboard, which goes on with the next card.
- **The row open in the panel is marked in its view:** a kanban's or a gallery's card is
  outlined, a line of a grid, a list or a timeline carries a bar on the panel's side.
  Opened by its address or by "Next", it is brought into view, and a calendar or a timeline
  goes to its days, by the week and by the day to its hour.
- **A calendar, a timeline and a map name their rows by the field you choose.** "Row
  title", in the bar of the view, as a list has it: until then they took the primary
  field, unless the setting was sent by the API. A calendar's address names its events
  the same way.
- **A timeline is read at a glance:** its axis says the day each week begins on, under the
  months of a quarter and of a year, and the letter of the weekday over each day of a month.
  Saturdays and Sundays are tinted, on a calendar and its link too.
- **A calendar's address says where and what:** under "Subscribe", choose the field an
  event's place is read in, and up to ten told in its description. Each person chooses for
  their own address, which says nothing more until then. Calendars are asked to read it
  again every hour.
- **What you fold stays folded:** the groups of a grid, a gallery and a timeline, and the
  rows of a list, all opened again each time one left the view. They are now as you left
  them, on this browser and for you alone, until you sign out.
- **A plan is typed in a list:** "+" on a line asks for the title of a row under it, at its
  level; Enter adds it and waits for the next, and "Add a row", at the end, does the same.
  The field that says which row each is under is filled for you. Where a new row has other
  fields to fill, it opens as before.
- **A row's fields are changed where its view shows them,** on the cards of a kanban, a
  gallery and a phone, and on the lines of a list: press a choice, a person, a linked row, a
  date or a rating to change it, a box to tick it. "⋯" beside the row offers the same, and
  gives a value to a field that has none.
- **The rows of a list are arranged by hand:** drag a line onto the middle of another to put
  its row under it, or onto an edge to put it beside. "⋯" on a line moves its row up, down,
  under the one before it or out of the one it is under, as Alt+Shift and the arrows do.
  Beside a row whose own the view leaves out, it goes under that one too. A move is one step
  to undo. A view that sorts keeps its order: a row is put under another there, and no higher
  or lower.
- **A file goes on a cell:** pasted, or dropped from a folder, on a cell of a field of files, it
  joins those the cell holds, under the limits of its list; with several cells selected, the
  active one takes it. It is one step to undo from the moment it is given: undone while it is
  still being sent, it is taken back once it is there. On another field nothing is written,
  and the page says where a file goes. Dropped beside a cell, a file no longer makes the
  browser leave the page for it, which lost what was being typed.
- **What is copied fills the cells selected:** two lines pasted on ten rows are written five
  times, as in a spreadsheet, as long as they fit the selection whole, in rows and in fields.
  Otherwise they are pasted once, and the page says so. Repeating adds no row. What was
  pasted is what is selected after: one value on ten cells leaves the ten selected.
- **Cells are copied as a table too:** two or more, pasted in a message or a document, make a
  table there, in place of lines of words. Its dates are written year first, with the time the
  cell shows, so that no spreadsheet takes the day for the month. "Copy with the field
  names", in a cell's menu, puts the names of the fields over them.
- **A comment of the API is sent again without fear:** `Idempotency-Key` on
  `POST …/records/{recordId}/comments`, as for records. The same request under the same key is
  answered the comment of the first, and whoever it names is told once.
- **A row is filled from the keyboard in its panel:** Tab keeps what was typed and opens the
  next field you may change, Shift+Tab the one before, as in a grid. Computed, hidden and
  folded fields are passed over, and a box waits to be ticked. A field that asks for a
  reason asks for it first. Past the last field the keyboard goes on in the page; after
  Escape too, which leaves the value as it was.
- **Files dropped on their field in a row's panel are added to it,** its editor open or not.
  Dropped beside it, they do nothing, and the page stays with what is being typed.
- **An address written in a comment opens** in a tab of its own: a page of the web, or a
  mailbox.

### Changed

- **Two people who set up the same thing are told of each other:** an automation, a widget or
  the filters of a dashboard saved by someone else since you opened them are no longer written
  over without a word. What you typed stays, and you choose: "Save mine over it", or "Drop mine
  and read theirs". A widget's name and its place, and the "Active" box of an automation, are
  saved alone and never refused.
- **For whoever calls the API of the application:** `automations.update` without `enabled`
  leaves the automation switched as it is, where it switched it on. `catalog.updateView` changes
  a form's settings, the widths of columns and their figures one by one: what is not sent stays,
  and `null` takes one out, where the whole was replaced. A form's `fields` and `endings` are
  still replaced by a list, and changed item by item by `items`, each under its key (the field,
  `section:` and the section's name, the ending), and `order`. Send `opened`, the `updatedAt`
  that `automations.list` now gives, to have a save refused (409, `saved_meanwhile`) once
  someone else has saved the automation.
- **What someone else set since you opened a page is not undone by what you save there:** the
  permissions of a table for a person or a group, a connection, a channel of notices and a
  client database say that someone else saved them meanwhile, and you choose, as for an
  automation, beside the button you pressed. The limits, the lists of addresses and domains, the
  permissions of a made role, your own notices, an account, a group, a model of row, a webhook,
  and how often a client database's table is copied or watched, are saved by what you changed
  alone.
- **For whoever calls the API of the application:** in `admin.updateSettings` a limit, a list or
  a text that is not sent stays as it is, and `null` puts a limit back to the value it ships with.
  A webhook that is gone is refused with `unknown_webhook`, where it was `no_row`. An access
  revoked twice, and a base put twice in the trash, answer as done. `catalog.createWebhook`,
  `createView` and `createBase` take an `id` of your choosing: asked again under it, they make
  nothing twice. `admin.sources.setSync` and `setWatch` take only what changes: what the first
  was not sent, as `fullEvery`, went back to its first value, and now stays. Its `opened`
  (`live` or `copy`) says how the table was read on the page.
- **The settings of a field and the circuit of a table are not saved over a colleague's:** a
  field's window sent the whole of it, as it was when it was opened, and took out an option
  someone had just added, with the values of the rows that held it. Its name, its description
  and each of its boxes are now saved by what you changed alone. Its type and its settings, and
  a circuit, say that someone else saved them meanwhile, and you choose, as for an automation;
  saved over theirs, the options they added or renamed stay, and the rows in a state they added
  go where you say, when each of you added one too. An earlier version of a field put back goes
  over nothing saved at that moment either: it is refused, and the window reads the field and its
  history again, what you typed kept. The options someone adds to a list while the file of an
  import is read stay as well, in a table the import makes too, and so does the option it starts
  with once a row holds it.
- **For whoever calls the API of the application:** `catalog.updateColumn` takes `opened`, the
  `fieldType` and the `config` that `catalog.list` gave, and `catalog.saveCircuit` takes the
  circuit as `opened`: once someone else has saved them, the change is refused (409,
  `saved_meanwhile`). Without it, nothing changes. A long conversion asks it again as it begins,
  and when it is tried again. `catalog.fieldUses` gives the buttons, the steps, the states and
  the row templates too: `addresses`, `steps`, `states`, `templates`.
- **A JSON document beside a MySQL table is refused where the table would round it:** MySQL's
  `JSON` holds some 17 digits of a number with decimals, or past 64 bits. The document was
  kept with other digits than those typed, and nothing said so (`source_value_invalid`).
- **For whoever calls the REST API:** these refusals name what is wrong, and some answers
  change with it. A key that is not one is named before the one that is missing:
  `"filters"` sent in place of `filter` answered that `filter` was required. Changing or
  deleting the records a filter matches refuses a wrong filter as `invalid_body`, its body
  being what holds it, where it answered as a list does. The code of a link that is refused
  and of a text no database can keep comes with `record` and `field`, from the tools too.
- **In a list of fields named by label, a label that holds a comma goes between double
  quotes,** with the sign or the word that goes with it:
  `?fieldKey=label&fields="Amount, net",Title&sort="-Amount, net"`, and
  `summaries="sum:Amount, net"`. No record could be read by such a label. A quote inside is
  doubled, and a label that is itself written between quotes is quoted once more. A label
  that starts with `-` can be sorted by.
- **For whoever calls the API of the application:** `rows.audit` gives a JSON field's document
  as its text, as `rows.read` does, where it gave an object whose long numbers were rounded.
- **Answers to public forms have a limit of their own:** 60 a minute from one address,
  where they counted with what a link shows, 240. A program that fills a form writes
  fewer rows before it is stopped, and a class may still answer together. Set it in
  Administration, "Limits and usage", "Answers to public forms": raise it when more
  people than that answer at once behind one address.
- **A day a workbook cannot hold is written in it as a text:** a date before March 1900, and a
  moment past the end of 9999 on its reader's clocks. Excel showed the day before or after, or
  an error. An import reads it back as it was. A workbook follows Excel's count for January and
  February 1900 too, both ways: one that LibreOffice or Google Sheets saved with such days, or
  that an earlier version exported, is read one day later for those two months alone.
- **A base's file is named as the other exports are,** by its base's name, whatever its script:
  `Stock été 2026.tableurdb.zip`, where it was `Stock_ete_2026.tableurdb.zip`, and
  `base.tableurdb.zip` for a name in Cyrillic, in Chinese or in Arabic. A program that looks
  for the file by its former name has to follow.
- **A day is written one way on every screen:** as a cell writes it, its zeros with it, in
  the logs, the alerts, the backups, the certificates and the notifications too, where
  some named the month and some left the zeros out. An instant gives its seconds.
- **The support bundle holds no address:** it says whether the instance is served over
  HTTPS and whether its calls leave by a proxy, how many trusted proxies and how many
  addresses a source may be at, in place of each of them, and names a notification channel
  by its service, no longer by what it was called. In `runtime`, `publicUrl` is now `https`
  (true or false), `outboundProxy` is true or false, `trustedProxies` and `sourceHosts` are
  numbers.
- **`datasource.unreachable` is sent for a source that refuses, too:** a password changed, a
  certificate expired, a database gone, a right taken away. Its `code` field says which;
  `datasource.recovered` ends it, as before.
- The guide says where a modified build gives the address of its own source,
  `apps/web/lib/source-address.ts`: it named a setting, `SOURCE_URL`, that nothing read.
- **Without a container, a backup is restored by a script of the release,**
  `scripts/restore-native.sh <backup folder>`, in place of the guide's block of commands,
  which dropped the database first: use it from this version on. The instance serves while
  the backup is restored beside what it holds, its migrations run and the key in place tried
  on it, so the disk needs room for both, which is looked at first. A backup that is refused
  there changes nothing and stops nothing. On a new machine, nothing needs to be started
  before it.
- **A restore typed again after one that was cut does not replace what people wrote in
  between.** When TableurDB has served what the earlier one gave, `scripts/restore.sh`
  finishes that one, restores nothing itself and ends on a code of its own, 5: run it once
  more to put the backup in place of it all. When TableurDB has served it and is not
  healthy, both copies are kept and nothing changes, until it is, or until
  `--replace-served` says that the backup takes their place. If a command of yours runs the
  script again when it fails, have it stop on 5. The same holds without a container.
- **Without a container, the services wait for PostgreSQL,** five minutes at most
  (`tableurdb database prepare --wait`, for the address of the tables' owner), when its
  machine answers nothing too. Install the three units again with the update, as the guide's
  block does.
- **The names of a new stack are checked before it starts.** `POSTGRES_USER` may hold no
  `/`, `?`, `#` or `:`, nor be `tableurdb_app` or `tableurdb_backup`; `POSTGRES_DB` may hold
  no `?` or `#`; neither may hold a `%` before two of 0-9 and a-f. None of them ever
  started: each failed on a message about a connection. An instance that runs has nothing to
  do.
- **A click on a link chooses its cell:** an address, an e-mail or a phone number in a grid
  opened at the first click, so that its cell could not be chosen, edited or copied with the
  mouse without leaving the page. It opens from the cell already chosen, by one more click,
  half a second after it: a double click edits the cell, and opens nothing, nor does a click
  followed at once by a key. With Ctrl or ⌘ held, or by the middle button, it opens at once.
  Cards, a row's panel and public links open theirs at once, as before.
- **A checkbox is ticked by one click on its box,** in a grid: it took a double click. An empty
  cell shows its box where it is pointed at, or chosen; a click beside the box chooses the
  cell. Each click is one step to undo, and the keyboard ticks as before.
- **The key of a connected table's row is given when the row is added, and is not changed
  after,** on the screens, by the API, by an import or by an automation: TableurDB keeps the
  row's status, its signatures, its comments and its history under it, and the client's database
  may use it in other tables. The cell is read, and a call that gives another key is refused; the
  same key given again is no change, so an import by key goes on as before. **What to do:** an
  automation or a program that changed a key adds the row under the new one and deletes the
  former, or the change is made in the client's own application. A trigger that gives a row
  another key as it is written has the write undone (`source_key_changed`).

### Fixed

- **A folded group is not read.** With an open group before and after it on the screen, a
  grid, a gallery or a phone's cards read all of its rows, a hundred at a time and all at
  once: a thousand reads for a group of 100,000 rows.
- **A group counts a row as soon as it is given to it,** by its field and not only by the
  pointer: beside sums that had changed, the counts stayed as they were until a reload. In a
  gallery, a timeline and a phone's cards, the row goes under its new header too, or away
  once the filter leaves it out; a card given several values waits for their list to close.
  A grid keeps it in sight until it is read again.
- **A row says what another one has become, in every view:** a total worked out from rows of
  the same table, or the name of the row one is under, stayed as it was until a reload
  once that other row had changed, whoever changed it.
- **What is saved stays on the screen:** a value could be drawn back as it was, for a moment,
  when the rows were being read again for a change someone else had made.
- **A row opens from the public link of a grid, a gallery or a list,** and of a base: a long
  text was cut there, and nothing gave the rest of it. It opens on every field the link
  shows, as on the link of a kanban, a calendar or a timeline.
- **The command palette finds its own actions by their names,** in the five languages: typed
  whole, "Account settings" found nothing, and no action was found in German, Spanish or
  Portuguese.
- **Administration says the role someone holds:** a role made there was shown as "Owner" on
  the pages of a base, of an account and of a group, when the page was opened by its
  address. Nobody's rights were other than those of their role.
- **The bounds and the default of a number field are read as a cell is:** in English, "10,000"
  was kept as 10, and "1,500" as 1.5. One that reads two ways is refused, and says so. Look
  at the fields whose bounds were typed with a separator of thousands.
- **What a public form refuses is said under its field** also when the field has changed
  since the page was opened: an option taken off its list, a lower limit. The page said
  "Invalid value" at its foot, and marked nothing. By the API, `invalid_cell` and
  `invalid_attachment` carry `field` there too.
- **A question added to a form while someone fills it is drawn, and waits for its answer.**
  What they had answered stays. Until now their answer was refused for a field the page
  did not show, until they loaded it again.
- **A public link left open asks for its password again** once it is given another one, or a
  first one. It said "Share not found", as of a link that was taken back. An answer begun
  on a form waits behind the password, and is sent after it.
- **A file keeps the quotation marks of its name out,** as it always did with the signs a
  folder refuses: `Plan "B".txt` was kept as `Plan %22B%22.txt`, from a form and everywhere
  else a file is given.
- **The window that shares a base says what its link leaves out:** the tables of a connected
  database, as well as files.
- **A text far too long for a field of unique values names that field** as one a little too
  long does, in the application, in a form and by the API.
- **The cell chosen stays on its row:** a grid kept its place alone. Someone else adding or
  deleting a row above, a sort, a group folded or a field hidden put the frame on another row
  or field, and what one typed, pasted or emptied went there. It now goes with its row and
  its field. So does a range, less the rows that go, be it by an undo, as long as no row or
  field comes between its own: then the cell one was on is all that is left. Once no row
  chosen is left, no cell is chosen, which a screen reader is told, and the next arrow goes
  on from there.
- **A row that leaves the view as one types in it** (its filter, its sort, a group folded) keeps
  its editor open, and Tab, Shift Tab or Enter then saves on that row and chooses no cell:
  they went on from the row that had taken its place, and what was typed next was written
  there.
- **What is typed in a cell chosen out of sight is written there whole,** and the grid goes back
  to it: scrolled away from, or gone down with its row, the cell took the first letter alone
  and showed no editor. A box ticked there from the keyboard comes in sight too.
- **A fill, a copy or a replacement over rows that moved while they were being read** writes
  nothing, and says so. A fill under way when they move is given up, and so is a series asked
  for by "Continue the series…", which says so: it went on from the one cell left selected.
- **"Find and replace" looks in the cells it was opened on:** while its words were being typed,
  other rows could take their places, and it looked in those, still naming the cells
  selected. Once they are no longer together, it asks for them to be selected again.
- **Undo brings back the rows a change had taken out of the view:** filled or emptied, the field
  a filter reads had them leave a grid or a list as it was next read. Undone, they had their
  values again, and were not shown until something else had the view read anew.
- **A range is drawn from a link as from any cell:** the browser carried the link away instead,
  and the grid, believing the button still held, chose every cell the pointer went over
  afterwards.
- **The line that shows where a field will fall is on the right side of it:** dragged to the
  right, a field falls after the one it is dropped on, and the line was before it. Where it
  would not move, no line is drawn.
- **The corner that fills is there whichever way a range was drawn,** from its last cell up
  too.
- **Pasting a picture no longer empties cells:** a screenshot, or anything else without a
  text, pasted on cells wrote an empty text over each of them. Nothing is written, and the
  page says so. An empty cell copied still empties those it is pasted on, in another tab too.
- **In Firefox, Ctrl+C and Ctrl+V work in the grid** (Cmd on a Mac). They did nothing, and
  said nothing, until a cell had been opened for writing once: where no text can be
  selected, Firefox sends both to the page rather than to what holds the keyboard.
- **Rows pasted past the last one stay in the view:** where a filter was on, or among the rows a
  link or a figure opened, they were added without what puts them there, and were gone at
  once. They take what "Add a row" gives, where nothing was pasted in those fields. The page
  says how many the view leaves out all the same, and opens the row when it is alone.
- **Rows chosen quickly in a link's list are undone one by one:** two were taken back together,
  and the cell stayed as it was until the server had answered. The choice shows at once in
  the list and in the cell; refused, both go back, and "Try again" is there when the server
  could not be reached. A row someone else links meanwhile is no longer taken out.
- **Cells are selected from a picture as from any value:** pressed on one in a grid and moved,
  the pointer carried the picture away in place of selecting the cells it passed over.
- **"Saved" is said once everything is:** with two changes on their way, the bar of the view
  said it at the first answer. It says "Saving…" until the last one.
- **A click on a long text no longer chooses all of it:** in a row's panel and in a cell, the
  next key replaced the whole text, and leaving the field saved that. The caret goes where
  you click, in a formatted text too, or to the end from the keyboard. A value of one line is
  still chosen whole, to be typed over.
- **Escape no longer throws away a long text being written:** what was typed is offered back,
  to copy. Left as it was, the text closes without a word.
- **The editor of a long text is as tall as its text,** where it showed eight lines: up to half
  the window in a row's panel, where the next fields go down as it grows, and nearly all of
  it once the panel is enlarged.
- **A field left as it was saves nothing:** passed through while someone else changed it, it
  was sent as a change of yours, refused, and a notice gave back a text you had not typed.
- **A right click in a cell being written is the browser's,** to paste or to mend a word. It
  opened the grid's menu over the editor, and closed it.
- **A comment begun is not lost with the page:** the browser asks before a reload or a closed
  tab takes a comment, an answer or a correction not sent yet. A correction left for another
  comment, another row or the panel's other tabs is offered back, and so is a comment begun
  on a row you then delete.
- **A linked row is made in a table that requires other fields:** "Create", in a link's list,
  was refused there. It now opens the form of a new row, with the name typed, and links the
  row once it is added. Closed, it adds nothing. Asked for again after the connection was
  lost, the row is made once.
- **Everyone on a table is counted:** past the sixth, its header left the others out. It now
  says "+2", and who they are when it is pointed at or reached from the keyboard.
- **What one types after pressing a notice goes to the cell one clicked:** the keyboard went back
  to where it was before the notice, a search or a link, at once or as the last notice left,
  even out of a cell being written in.
- **What one types in a grid is kept whole when its row is read twice:** someone adding or
  deleting rows above it could put it on two lines for a moment, each with an editor. What had
  been typed until then was saved, and the rest lost without a word.
- **The browser asks before a change that waits for its turn is lost:** typed behind another
  of its row that was slow to be saved, a value had not left the page yet, and a reload or a
  closed tab lost it without a word.
- **A row pressed twice stays the one open,** on a calendar, a timeline, a kanban, a gallery
  and a list: its panel moved what was under the pointer, and the second press opened
  another row in its place.
- **A calendar's address keeps its past events as far as its 3,000 go:** once 2,000 were to
  come, it told none of those before, though the dialog says six months of them.
- **A calendar's address takes a row that ends on the last day of 9999,** as many databases
  write "no end": its end was no date, and a calendar could refuse the whole address.
- **The count of a day's other rows is written as your language writes it,** "+1,000", and a
  screen reader says "+1 row".
- **A bar of a timeline says what it comes after by the name the page gives that row,** where
  the view names its rows by another field.
- **Rows that have come are shown,** even when someone changes the table just before they do:
  they were asked for again and the lines stayed empty until then.
- **`tableurdb settings check` refuses what would stop the start:** a store of objects named
  without its address, its bucket or one of its keys, and a mistyped entry of
  `TABLEURDB_SOURCES_ALLOWED_HOSTS`. Both passed, and stopped the application once its
  database had been moved to the new version.
- **A widget on a formula, a lookup or a rollup of a field hidden from its reader says so,**
  as one on the field itself does. It gave them a zero, a dash, or everything under "No
  value".
- **A chart's table of values writes a long number whole,** as a figure and a pivot table do:
  past some sixteen digits, it rounded it.
- **An import finds a row by its key however the file writes it:** a date and time, a number
  written `1.50`, a document, or a key of a connected table. The row was not found and was
  added again at each import; a table that follows a file put every row in the trash and added
  new ones. Look for rows kept twice in a table imported by such a field.
- **An import asked for twice is made once:** a button pressed again after its answer was lost
  on the way goes on with the import under way, a base or a table made from a file included. An
  import that was cancelled may still be started again.
- **A base import that failed or was cancelled can be started again from its page:** its file is
  kept two hours, as the file of an import of rows is. The workbook or the backup had to be
  sent again, even where the page said only to start again.
- **Two imports that update one table by a key go one after the other,** those of an automation
  that follows a file included: both added the rows neither had found. An import that only adds
  rows waits for none. An automation waits ten minutes, then says that another import is not
  finished; run by hand, it says so at once.
- **A server that ends idle sessions no longer turns a finished import into a failed one:** where
  PostgreSQL sets `idle_session_timeout`, an automation that had written its whole file, and a
  synced table just refreshed, could be said to have failed. TableurDB's sessions now ask not to
  be ended so: some are idle on purpose, to hold a lock or to listen.
- **An import offers a column only the fields it can fill:** no field of files, which had every
  row rejected, nor one you may only read, which had the whole import refused. The page says
  why such a column is skipped.
- **The column that finds the rows may be skipped after it was chosen:** the page then said
  that it would add every row, and the import was refused.
- **A base made of a workbook takes its tables in the order of its tabs,** and a sheet that is
  empty, or too wide, is named when it stops the import.
- **An import given up says how many of its rows are in:** cut three times by a server that
  stopped, it said only that it was interrupted.
- **An export to Excel says how many texts it cut:** a workbook's cell holds 32,767 characters,
  and nothing said that a longer one lost its end. CSV and JSON keep it whole.
- **The keyboard stays where it was once a file is chosen,** in a cell, a comment and a form,
  and Escape closes the cell's editor again.
- **No file refused goes unsaid:** of several refused together, a form and a comment named the
  last one only, and a cell's notices hid one another. A form and a comment now name each, with
  the reason; a cell's notice names four, one of each reason first, and counts the others.
- **A base copied with its rows, and a restore point restored as a new base, are on the change
  trail,** as a table copied into another base is: who, which base, and how many rows. A base's
  file gives its number of rows there too.
- **A backup is restored on a new machine at once:** there, `scripts/restore.sh` started the
  database before its certificates were made. It left a cluster half made, which no later
  start could finish, and the restore failed until the volumes were removed and the stack
  started once empty.
- **A restore that TableurDB has served is never undone.** Cut, or told to stop, once the
  application had started on the restored data, `scripts/restore.sh` or the run after it put
  back what was there before, and dropped what people had written since. It is now finished.
  One that was cut before anyone could use it is undone, whole, by the next run, which says
  so, even when that run is then refused.
- **Two restores of one instance do not run at once:** one typed again while the one before
  it, its session lost, still put things back met it half way. The second now says so and
  stops (on Linux, where `flock` is).
- **A restore that could not remove its own copy says so,** and names the database that
  takes the room, in place of "Nothing was changed".
- **A session left open on the database does not undo a restore that succeeded.** The one
  that was replaced is closed to every session until it is removed.
- **A restore that was killed leaves nothing in the way of the next one:** the container
  that checked the key kept a volume, and every later restore failed on it until it was
  removed by hand.
- **`scripts/restore.sh` ends on the codes its head gives:** 3 is for the key alone. A
  statement that PostgreSQL refused ended on 3 too. A signal ends it on 129, 130 or 143.
- **A stop ends in order while pages are open.** One open page kept `docker compose stop`,
  an update or a restart waiting for twenty seconds, then the process was forced out: its
  jobs waited two minutes before they went on. Each page is told to connect again, what is
  under way has ten seconds to end, a long download or a stream of events is cut after that,
  and jobs go back on the queue at once.
- **A backup someone asked for is listed as asked for** when its service was cut dead while
  it made it. It was listed as scheduled, without who had asked.
- **A certificate refused at its renewal no longer makes a serving instance unhealthy.**
  With a certificate of a company's own authority and a key that is not its own beside it,
  the instance went on serving the one before, and its container was said unhealthy: a
  supervisor that restarts such a container took it down.
- **Without a container, an instance comes back by itself when PostgreSQL is late:** still
  recovering after a power cut, or on a machine that starts after. It stayed down until
  someone started it. The units know PostgreSQL's own packages by their names
  (`postgresql-16.service`, `-17`, `-18`).
- **Two machines that prepare the same database at once both start.** One of them failed on
  `tuple concurrently updated`, and its instance stayed down.
- **Without a container, a backup comes back with what others added to the database:** a
  view or a schema of another role, an extension. The restore failed on them, the database
  in service already dropped.
- **Without a container, backups go on after `tableurdb tls reset`:** the folder that keeps
  the certificates replaced could not be read by the service that makes them. On an instance
  that was reset before this version: `chmod 750 /var/lib/tableurdb/tls/replaced-*`.
- **Without a container, the guide's commands that install and update stop at the first
  failure.** An update whose build lacked memory went on, and served the version before's
  pages over the new one's database. The guide says the memory a build takes, some 1.5 GiB,
  and the files are readable by the services whatever root's umask.
- **The backup service starts on a database whose name holds a `%`,** such as `50%`. It
  started again without end.
- **An instance without an account opens on the page that makes the first,** where the
  install token goes. It opened on "Sign in", where nobody could, and said nothing of it.
- **Page Down goes on through cards in Firefox and Safari:** once the card the keyboard was in
  had left the screen, a list, a gallery and a kanban went no further, and Tab started the
  page over.
- **The wheel goes to the last card in Safari:** in a gallery, a list and a kanban's column
  longer than the screen, it stopped on the way, at a card that took its own height.
- **Home and End go to the first row and to the last in one press,** in the same views: they
  stopped on the way, in every browser.
- **A phone turned on its side keeps what one was writing:** the page was drawn anew for its
  width, and the field being written in went without having saved a word, in a row's panel,
  in a dialog opened from it and in a form's builder. The field is now saved as it is when
  one leaves it, and one still there, such as a search, goes on being written in. Under an
  open dialog, that of a row made from a link included, the page waits for it to be closed.
- **What one was writing when the session ended is there after signing in** for a change
  being proposed, an automation and a widget of a dashboard too, as it was for a comment:
  each opens again on what it held, for the same person alone. The text of a form's builder
  is given back to copy. It is so as well for what is saved once the session is over, before
  the page knows of it. The secrets typed in an automation are not kept, and the page asks
  for them again.
- **A step someone else takes leaves the reason one is writing for it:** the dialog went with
  its button, and the words with it. It stays, and says that the row has moved on, and where.
- **A window's buttons are in reach at 400 % of zoom:** with a long explanation, a dialog had
  no height left to scroll in, and its button was past the edge of the screen. In a low
  window, the whole of it scrolls.
- **What explains a function covers none of those one may still choose:** on a phone it lay over
  the list offered to a formula. It stands under the list, or over it.
- **The groups under a group keep their names beside a figure of the first field:** they were cut
  to a few letters, next to a single digit, and a long figure lost its first digits under
  them. The figure takes the room it needs and no more, and what is still cut, name or
  figure, is seen to be and is told in full where it is pointed at.
- **A view of many conditions keeps its rows in sight:** each condition had its chip, and a
  hundred of them left no room for the grid. They stay on one line, which says how many
  more there are and opens the filter on all of them.
- **A value another row has is said under its field wherever a row is filled:** the dialog of a
  new row, a row made from a link and the form of a view said it in a corner of the page, and
  marked no field.
- **Who opens a table sees at once who is on it,** and the cell each is on. It took up to
  fifteen seconds. A screen reader hears who is on a cell with its value.
- **Of two languages chosen quickly, the last is kept:** they were sent together, and the account
  could stay in the first.
- **A base given another name has it on the pages already open,** as a table does. They kept the
  old one until a reload.
- **A pivot table shows its last line, or column, when it has exactly as many cells as it
  reads,** 2,000. It was left out, and the table said there might be more.
- **A base's trash opens on what it holds now:** it showed the list of its last opening for a
  moment, and a click meant for one line could fall on another.
- **A gallery opened by a row's address shows that row's card:** the panel takes some of the
  width, and the card, gone to another line, was out of sight. The card one is on stays in
  sight as the panel opens and closes.
- **A row someone else adds on top while one goes down leaves no copies behind:** in a grid,
  a kanban and a gallery, the last row read by then was drawn twice, and its copies lay over
  the other rows until one left the view.
- **A view no longer counts a level whose field someone else has deleted:** an open page said
  "Grouped by 1 field" or "Sorted by 1 field", and offered "Collapse all", until it was
  loaded again.
- **A row's state is said by its name wherever it is written:** in the message of an
  automation, a copy, the history, a lookup that brings it from another table, and in the
  language of who reads it on a dashboard sent by an automation and in a calendar's address.
  A message said "in_review" for "In review". A filter on such a lookup offers the states by
  their names. A text of yours that looked for the key in a message finds the name there now;
  a condition, a program, an export and a button's address still have the key.
- **A deleted row put back is the row it was:** from the trash or by Undo, it started again the
  automations that wait for a new row, or for one that comes to meet a filter, so that a
  welcome message left twice, and told again the people it is assigned to. A webhook still
  says it, as an added row, for whoever keeps a copy of the table.
- **A table's trash holds the row just deleted:** opened twice within ten seconds, it showed
  the list of the first time, without it. Later than that it showed this list for a moment
  first, and a click meant for one row could fall on another.
- **A failed run is in the history whatever its message holds:** one cut in the middle of an
  emoji left no trace of it, and its author was not told.
- **What follows "Update the row" tells the row as it is then.** The mails, notices, calls,
  scripts and new rows that came after it still said the values from before, while a condition
  placed there read the new ones. They now read the row again, its formulas, its files and the
  people it names included, in a loop too and on a table of a connected database; so they do
  after a script that wrote it, or a row made that leads to it. An action that tells the values
  from before, or writes to an address that the update empties, goes before the update. When
  the row is no longer there by then, or may no longer be read, the run ends as after a wait.
- **A trial tells the values an update would have written:** the texts after it said those from
  before. What only the write works out is shown by its name, as `{{total}}`: a formula that
  reads them, a field that brings them through a link, a column that a connected database
  computes, the people that a notice would go to. A script of a trial works with what was last
  read of those.
- **The rows of one change are told in the order they were written,** to webhooks and
  automations: those written within one millisecond came in any order.
- **The author of an automation is told of a run that started by itself, for a row or at its
  time for instance, and that a stop of the instance cut,** in the application and by mail, as
  of any run that fails: once a day at most for each automation, or each time to whoever had
  started by hand a run that had gone on. Its history alone said so, and it is not run again.
  A run that somebody waited for, by **Run now**, a button or a call that is answered, leaves
  no line when it is cut: whoever waited gets no answer.
- **The earlier versions of an automation name what it used:** a dashboard, a form and another
  automation were told by their identifiers, and a field written in another table by the
  label this one gives to a field of that name.
- **"New automation" takes the keyboard to its name:** pressed from the keyboard, it left it at
  the top of the page, with the whole list to go through.
- **A page left while the bell is read is no error in the log:** it wrote one for each table the
  notices were about.
- **The history of a view names a timeline's scale as its bar does:** a quarter was told as
  "Week", a year as "Month".
- **A calendar, a timeline and a map show at once a row someone else brings into them,**
  and let go of one taken out: until then a row given a day of the month on the screen was
  drawn after a reload alone.
- **The application stays up when its database goes away as a job ends:** the one moment at
  which a mail, an automation or an export was being noted as done stopped it, and it
  started again in a loop until the database was back, where it answers
  `database_unreachable` meanwhile. What was done is noted once the database is there,
  and not done a second time.
- **A row whose date was just taken off is given another from the list beside the month:**
  dropped on a day, it stayed in the list until the calendar was read again.
- **A timeline says every row that starts too soon,** though the row it comes after is
  further down or in another period. Where both dates keep a time, two rows of one day are
  told apart by their hours. An arrow that goes back does so between two lines, and no longer
  along the bar of the row that stands there.
- **A timeline's bar no longer ends before it starts** when its edge is dragged, **says its
  days** when pointed at and to a screen reader, and stays the row one holds while others
  come and go. "Today" goes back to today within the period too, another scale opens on the
  month one was in, and a page left open overnight moves on to the new day.
- **The wheel goes down a timeline as far as it is turned** where scrolling is smooth, in
  Safari among others: it stopped after a line, the names at its left holding the bars back.
- **A timeline and a calendar are found again where they were left,** as a grid is: on the
  same days and the same lines or hours, by their tab, by the browser's "Back" or after a
  reload, which opened them on today. On a calendar too, "Today" brings today in sight.
- **"Save" stays under the pointer as a dialog's history comes:** in the settings of a field, and
  where a base, a folder, a table, a view or a dashboard is renamed, the list of earlier
  versions came above the buttons and pushed them down. A click made as it came saved nothing.
  The list is now under them.
- **Passing by a view does not lose one's place in another:** left before its rows had come, it
  took one back to the top of a grid, or to a calendar's first hours.
- **A row that ends at midnight does not take the day that begins there** on a month and a
  timeline, as it was along the hours. One that starts as a day begins keeps its last day,
  that of 23 hours included, which begins at one where the clocks go forward at midnight: by
  the week, it was drawn along its hours.
- **A calendar's address ends a row on the day the calendar does** where one of its dates
  keeps a time and the other none: a phone showed the first day alone. So does it where both
  keep one and each is when a day begins: the last of these whole days was missing.
- **A row added on a slow network no longer takes the place of what you went on to:** its
  panel closed the row you were writing in, whose words were lost, and brought you back from
  another table. A notice now says it is added, and opens it if you ask.
- **A double click on a calendar's row opens it, and adds none.** Its panel made the days
  narrower under the pointer, and the second click added an empty row to another day.
- **A calendar's link counts every row of its days.** In a month of more than a thousand
  rows, a day counted those the page had read alone, and one whose rows came last seemed
  empty. "+12" opens the day's rows as in the app, and those on hidden weekends are all
  counted too, where it said "at least". Where they cannot be counted, the page says that a
  day counts those read alone, as the app now does.
- **A row without a name goes by its number on a link's cards,** "#8", as it does in the app:
  a gallery, a list, and a grid read on a phone began its card with an empty line.
- **The sharing window says when a kanban's link gives cards:** by person or by state, where
  it promised columns.
- "Subscribe" is offered on a calendar to those who may take rows out, and to nobody else.
  A row of several days carried along the hours ends at the same hour the week the clocks
  change, and the line under a row being carried says the minute it will start at. On a
  month, Enter adds a row for who may add rows without changing them. On a touch screen,
  "Scale" is read whole: "Semaine", in French, lost its last letter.
- **A card goes where it is dropped in another column of a kanban:** above or below the
  card it is held over, between two cards, or last in the room under them. Until then it
  went above the card, or took a place of the table's own. From the keyboard, a card put in
  a column and beside no other is last.
- **Undo puts a row moved by hand back where it was among all the rows,** those the view
  leaves out too: a card alone in its column came back to that column, but kept in the table
  the place it had been dropped at.
- **A kanban by state gives a handle to the cards you may move,** and to no other: one that no
  step of yours leads out of was carried for nothing.
- **A column whose person has left the base, or whose option was removed, takes no card any
  more:** "Add a card" was offered there, and refused. A card dropped on it is told why, and a
  refusal names a field by its label, where it gave the name it has in the database.
- **A row's panel offers every step out of its first state,** not the first alone: a request
  could be accepted from there and not refused. Its history says from which state to which a
  row was moved, where it said "transition".
- **A kanban keeps the field of its columns from the moment it is made,** as its settings
  show it: a list moved before another in the table no longer changes its columns, its link
  follows, and a column folded stays so when its option is renamed. Until then a kanban
  whose "Columns by" had not been chosen kept none.
- **A kanban of many columns no longer stands still:** it draws the cards of the columns
  near the screen, and not of all. On one of 200 columns and 3,000 cards, a card dropped was
  drawn after a second and the page froze for as long; it is now a tenth of one. A change
  that moves no card reads its row, and no longer every card read until then.
- **Rows whose answer was lost are added once.** A connection that goes while a row is being
  saved gives its title back to be added again, though the row may be there: asked for again
  with "Try again", or from the title given back, it is the one already made, whether typed,
  pasted or drawn.
- **An undo leaves the row someone else has worked on:** undoing an addition, a paste or a
  copy deleted its rows with what a colleague had written in them since, and redoing a
  deletion did too. Those that someone else has filled in, commented, or linked, from their
  own row too, now stay. The page names the first of them and counts the others; the rest go,
  those whose options were only renamed since, or whose field was converted, included.
- **An undo puts a link, a card or a row back only where you left it:** a link to one row that
  a colleague had set since, and a card or a row they had carried on or moved by hand, went
  back to what they were before you, without a word. They now stay as your colleague put
  them, and you are told.
- **Undoing a deletion brings back what it can:** when someone had already put one of the
  rows back, the undo was refused whole, and the others stayed in the trash. They now come
  back; a row that someone else has deleted again since stays deleted, and the page says so.
- **The API's undo leaves a row that another has linked since:** undoing a creation deleted
  the row, and the link with it, when the link was made from a field that the row's own table
  does not show. It is refused, `revert_stale`, as for a row written since.
- **A change sent again with "Try again" is undone to what it replaced:** when the first
  sending had gone through and its answer alone was lost, Undo put back the new value.
- **A second row asked for after one whose answer was lost is a second row:** the first was
  given back in its place, and nothing was added. Every row whose answer was lost, pasted and
  copied ones included, now offers "Try again", which adds it once.
- **"Put the row back" does all of it or nothing:** when one of the links it gave back was
  refused, its values had been written all the same.
- **A new row that holds links is told once, as added:** webhooks were called a second time
  for a change, and automations on a changed row ran on it.
- **A row opened by its address is shown where it is, whatever you folded:** its group, its
  column, its lane or the row it is under unfolds for that visit, where the panel opened
  alone. What you folded is found folded the next time, and "Collapse all" keeps as many
  groups folded as a view has: past a thousand, the first ones were open again.
- **A database busy with another change says so:** a change that waited too long for it
  ended in "Internal error". The page asks to try again in a moment, the API answers 503
  `database_busy` with `Retry-After` where it answered 500 `internal_error`, and an
  automation that stops on it names it in its history, where it said "Network error".
- **Enter picks the first match of a list that is searched,** though what is typed leaves the
  list as it was: the only person of a base, or options that all match, had to be reached
  with an arrow first.
- **A card dropped in a column is drawn there at once,** not back where it was until the
  server has answered. Refused, it goes back; moved meanwhile by someone else, it stays
  where they put it. Several dropped one after the other are saved in that order, and the
  browser asks before it leaves a page whose card is half saved.
- **A card or a row changed by someone else while you hold it keeps their value:** dropped in
  another column or another group, it replaced it without a word. You are told, and see what
  they put.
- **Undo takes back the last thing done, though it is still being saved:** after a row added,
  moved or deleted on a slow network, it took back the change before it. What was refused is no
  longer there to undo, and its message gives back what was typed alone, not the name of the
  column a card was dropped in. Sent elsewhere at once, a card or a row goes there after it.
- **Each change is asked its reason, one after the other,** where a field wants one: of two
  that asked at once, on a slow network, the first was lost without a word.
- **A step of a circuit is not undone, and Undo says so:** it passed over the step, and took
  back the change before it without a word. Asked again, it goes on to that change.
- **"Previous" and "Next" in a row's panel follow what is drawn** on a kanban and a list:
  from the last card of a column to the first of the next one, a folded column passed over,
  and from a row to those under it. They followed the order the rows are read in. At the
  first and the last row they keep the keyboard, which left the panel: Escape closes it.
- **Someone kept to some views sets them for themselves alone,** as someone who only reads
  does, under "Local settings". They were offered to sort, filter, rename, move or delete
  them for everyone, and each was refused. A view they add is their own, and the trash
  offers them no shared view, which they could not restore.
- **A setting of a view that could not be saved says so until it is:** its notice stays and
  offers "Try again", the next change takes it along, and the page asks before it is left.
  It stayed on the screen as if it were saved, and was gone after a reload. A form's texts
  are saved one by one: what someone else set there meanwhile stays.
- **Two changes made to a view at the same moment are both kept:** both people were told that
  theirs was saved, and one was lost. A field just hidden from a public link could show on it
  again.
- **Going through a form's settings no longer undoes a colleague's words:** a text left without
  typing anything was sent again as the page had it, with every other one. Each is now saved
  alone, and a field nobody is typing in shows what someone else has just written there. So are
  what each question, each section and each ending of a form says and asks, their order, the
  width of each column of a grid, the figure under it, and each field a view hides.
- **No widget covers another one on a dashboard arranged by two people:** one that someone had
  just added, and that your page did not show yet, lay under the one you moved. It goes to the
  first free place, and your page shows it.
- **Two widgets moved or resized one after the other both end where you put them:** on a slow
  network, the second change was worked out from the places of before the first, and sent a
  widget below the others.
- **A dashboard takes its 500 widgets, whatever their size:** past row 200, a new one was laid
  over the first, and nothing could be moved any more.
- **An automation, a widget or a comment saved again is there once:** when the answer to the
  first save was lost on the way, a second click made another one. Everything the automation
  does was done twice, and whoever the comment names was told twice. A webhook's address, lost
  with that answer, is given anew.
- **A refused save gives the keyboard back to the button it came from:** in a dialog, when the
  answer took more than a moment, it went to the top of the dialog, and one had to go through
  every field again.
- **Permissions taken off or given from a page opened earlier no longer take away those given
  since:** a field just hidden from someone could be shown to them again, and a permission just
  added to a role was lost, by a colleague who saved something else.
- **A webhook changed from a page opened earlier keeps the address, the events and the condition
  someone else gave it since:** once the page had read it again under the form, they went back to
  what they were.
- **The copy of a client database's table keeps what someone else set of it:** changing how often
  it is copied, from a page opened earlier, put back its mode, its column and its whole copies,
  and copied again a table just put back to live reading.
- **A view, a webhook, a base or a row made from a link's list is there once** when the answer
  was lost on the way and you ask again. A webhook made twice sent everything twice. Its signing
  secret, lost with that answer, is given anew.
- **What someone else has just deleted is said by its name:** a role or a group given at the
  moment it is deleted ended in "Internal error", and a webhook or an access already taken away
  in "Row not found". What is already as you ask is done, and the page shows what is left.
- **A dashboard is still arranged once a colleague has deleted one of its widgets:** every move
  and every "Undo" was refused with "Widget not found", and the widget stayed drawn. It goes, and
  the others move.
- **The bell lets go of what is no longer so:** notices read in one tab are read in the others,
  and those of a table you no longer reach leave an open page at once.
- **An account created or an invitation accepted by its link goes straight on.** The page
  said for an instant that the link no longer worked, to the person who had just used it.
- **A notice's close button is named in the language the app is read in,** and so is the
  region a screen reader finds the notices in: both were in English.
- **A list whose "Rows under" field is deleted nests by nothing,** and no longer by another
  link of the table, which nobody had chosen. The field restored, its rows nest as before.
  Where nobody chose the field, it is the first link of the table, and stays that one once
  deleted.
- **The dialog "Have this row completed" says which fields of the table its links leave out**
  because they were added since, and shows them when asked, as "Share" does on a form.
- **Each mark of the people who have the table open is a target of 24 pixels:** once two were
  there, one lay over the other.
- **A row many levels down a list keeps its name on a phone:** each level took its share of
  the width, until none was left.
- A double click on "Add a card" adds one card, as in a gallery, a list and a calendar. The
  lines of a list no longer lie over one another once a row is folded. A field chosen for
  the columns of a kanban, the cover of a gallery or the nesting of a list is no longer
  written on each card as well. On a phone, a card's name takes two lines. In French and in
  German, "None" agrees with the field it stands for.
- **A page that redirects for ever behind a proxy says why in the log** in the two likeliest
  cases too: a proxy that forwards in clear while `TABLEURDB_PROXY_ALLOW_PLAINTEXT` is not
  set left no line. It now names the setting, once.
- **The guide to moving files to an object store writes `STORAGE_DRIVER=disk`:** it said to
  leave it, where no line held it, and the files could not be opened until the copy ended.
- **Without a container, the guide's commands work on Red Hat's family too.** `sudo` looks
  in no `/usr/local/bin` there: the first account could not be made, and the update left
  the services stopped. Root now changes account with `runuser`, which every distribution
  has, and names the command by its whole path. Written the old way in a script of yours,
  they go on working where they did. The command and the build look for Node.js in
  `/usr/local/bin` first, as the services do: a distribution's older one, in `/usr/bin`,
  was found in its place.
- **Going back from an upgrade that stopped, without a container, starts from the backup:**
  once some of its migrations were kept, the version before no longer opens the database,
  and the guide said to start it. It now says to restore the backup taken before the update.
- **A pooler in session mode takes TableurDB, as the guide says.** PgBouncer refused its
  connections ("unsupported startup parameter", `08P01`) and the instance did not start.
  A connection now asks for its settings and its limits once it is open, and is given to
  nothing before. Let the pooler lend as many connections as a process may hold, 25 by
  default, where PgBouncer's own default is 20. One that lends a server for each
  transaction is refused as before, with its reason.
- **A certificate that `DATABASE_URL` names and that cannot be read is said by the check of
  the settings:** a mistyped `sslrootcert`, `sslcert` or `sslkey` passed
  `tableurdb settings check`, then stopped the start on lines that named neither the
  setting nor the file. The check, the start, `database prepare` and the backup service
  name both.
- **An authority of your own that is not read is said to be so.** Without a container,
  `NODE_EXTRA_CA_CERTS` does nothing in `/etc/tableurdb/env`, and nothing said it: a
  channel answered "TLS error". The check of the settings and the start say it, and the
  guide says where it goes, in the service's unit.
- **The mail that gathers notifications leads to the choices it speaks of:** "Your
  preferences", at its end, opened "Page not found". It opens one's settings at
  "Notifications".
- **A notification channel switched off is called no more,** by the tries that were waiting
  either: they went out for as long as a failed call is tried again. Its delivery log says
  "Not sent: the channel was switched off before its turn came", and "Try again" asks to
  switch it on first (`channel_switched_off`). A webhook switched off by hand no longer says
  that it was after too many failures.
- **What a webhook's address takes is said under it,** before it is sent: HTTPS only, with an
  example, then what is wrong with the one given. An `http://` address answered "Invalid
  input" at the form's foot.
- **The event "Import" of a webhook is named as a thing** in French, Spanish and Portuguese,
  where it read as an order to import.
- **A search says how many rows it finds to whoever does not see them:** a screen reader
  hears "3 rows", or that none matches, while the keyboard stays in the search's field,
  in the application and on a public link. A link's table, calendar or timeline now says so
  beside that field. Nothing was heard, and the rows seemed still there. A calendar and a
  timeline say that they speak of the period shown, and a map of the rows with a place: a
  row elsewhere may match. The month of a calendar's link scrolls by the keyboard.
- **A history is told in words:** a row's history and the change trail say what a change came
  through ("an automation", "the API", "an import", "a form") where they gave the
  program's keys, and the trail is filtered by those words, from a list. The earlier
  versions of a view, a form, a dashboard and an automation name their settings in words,
  those of a field as its editor does, and give a formula as it was typed.
- **A date field in ISO or US order keeps its reader's language:** its parts, its calendar and
  what a screen reader says of them were in English for who reads in German, Spanish or
  Portuguese, and in French too for the US order. The field's order stays.
- **What a screen announces is what is there:** the file of an export says until when it can
  be had, where it said 24 hours whatever an administrator had chosen; the accounts
  active in the last 30 days no longer count an invitation never used; the account page
  names a code by email only where one can be had.
- **The email about a webhook says which one, and why it was turned off:** it named the table
  alone. A webhook without a name is told by its host, never by its whole address, one that
  holds an `@` included, and the link opens the webhooks of that table, as the bell's does.
  Administration's list of webhooks gives the host of such an address too, where it gave a
  dash.
- **A webhook or an automation waiting for a formula starts when the formula changes:** told
  to watch a field worked out of its own row, it never started, and said nothing. It now does
  when a change of the row gives the formula another value; on a client's table, which keeps
  no former value, as soon as a field the formula reads changes. What other rows, today's date
  or the instance change (a lookup, a rollup, when a row was last changed) is no longer
  offered, and the form says why in one sentence; an automation or a webhook already saved on
  one is marked on its page, and saving one is refused with `field_never_told`. A webhook's
  `changed` names the formulas it watches.
- **Deleting an account counts the bases it owns through a group:** when a group alone made
  someone a base's only owner, the question did not count that base, the hand-over did not
  offer it, and the base was left without an owner; an account its own holder deleted did the same. It
  is counted and handed over as one owned directly.
- **An alert is raised for a source that refuses:** only one that did not answer raised one. A
  source whose password changed, whose certificate expired, whose host is no longer allowed,
  whose database is gone, or whose watched tables can no longer be read is told of once, in
  words that say which, and again when it is read as before.
- **An automation whose step left the circuit says so:** its page showed "Any step", while it
  no longer started. The step is shown as gone, in the list and in its form, and its author is
  told when the circuit is saved without it.
- **The recent lines say which request was refused:** in Administration, Logs, a request the
  API or a page's call saw refused shows its method, its route and the address it came from,
  where it showed a status alone. The route is the instance's own, such as
  `/api/v1/tables/:tableId/records/:recordId`: no identifier, no value and no secret of the
  address asked for. The line `request completed` of the container's output carries the same
  under `res.request`, for a status from 400.
- **A digest that was stopped no longer leaves:** after "Stop this daily digest", or once a
  kind of notice was no longer chosen for any mail, what was already waiting was mailed the
  next morning. What waits for a digest left for the other one leaves in that one, and what
  is chosen to come at once from now on leaves in the last of its digest.
- **A group of fields stays within its dialog:** in "Add a person", a base with a long name
  pushed its role and the button that takes it back out of sight; the same in "Add a program"
  and in a review's bases.
- **A long address in the note of the sign-in page is read whole on a phone,** and in the
  announcement shown there during maintenance.
- **Initials that begin with an emoji, a flag, or a rare ideograph, are drawn whole.**
- **The sign-in page keeps the keyboard:** "Forgot your password?" and the way back put it in
  the form they open. Why an earlier sign-in was refused is no longer said over the second
  step that a right password opens.
- **A tab left open by one person is loaded anew for the next.** When someone else signed in
  from another tab of the same browser, by their organization or with their password, the
  first tab went on under the name of the one before: what it read next was the other's, and
  a cell written there was signed by them. The server now refuses what such a page asks, and
  the page opens again for whoever is signed in. What was typed and not saved is not given to
  them, nor written in their name. So do the tabs of an administrator who starts to act as
  someone from another one, or whose time as them is over.
- **What an administrator typed is not lost when they start or stop acting as someone.** "Act
  as this person" and "Stop" ask before a page that holds something unsaved is left, while it
  can still be saved, and so does "Sign out", which asked once the session was over. In
  another tab, or once the time is over, what was typed stays on the page to be copied, which
  says that nothing more can be saved there and offers to be loaded again.
- **A shared view that reads a field hidden from you says so.** One that filters, sorts or
  groups by such a field reads it as empty, so that nothing tells what it holds: the list
  could be empty, or in another order, without a word. A line above the rows now says that
  they, or their order, may not be those others see, on a dashboard's view too. A board, a
  calendar, a timeline, a map or a list laid out by such a field was drawn by another one, as
  if it were the view's own: it says that its rows may not be where others see them.
- **A code by email sent before can still be typed.** Asked again too soon, or once the hour's
  codes were all sent, the page refused and had no field for the one just received, as on a
  phone that came back from the mail. The field is there, as one signs in, chooses a second
  factor or moves to another address.
- **Who sets up a second factor because their organization asks for one is taken back to what
  they had opened,** an application's request included. They stayed on their account's
  settings, and the application waited.
- **Two tabs of a first sign-in by the organization both open the account.** The second failed.
- **A row's history shows a document's numbers digit for digit.** In a JSON field, a long
  number lost its last digits there: two values that differ by them alone read the same, and
  no field was named. The cell and "Put back" always had them whole.
- **A deletion refused for one record says which,** by the tools and by the API, as a change
  does: by its place in `record`, and by its id when a filter chose them. So do a batch on a
  client's table, and the undo of a call, which gives the id in `detail`.
- **A program's new secret comes into sight, and is read out:** an application's, a token's,
  an administration token's. It was drawn at the top of the page, above what one was looking
  at, and the keyboard stayed on the button.
- **The API page offers "Comment" to whoever may write one,** a commenter included. It was
  offered to those who may change records alone.
- **An application's long name holds in the page,** where one allows it and in the list of
  applications. One that an administrator revokes while its request is open is said to be
  gone as soon as "Allow" is pressed.
- **The OpenAPI document says 503,** which every request may answer, `Retry-After` with it,
  while the instance is in maintenance or reads too much at once. Its maintenance is no
  longer written in the log as errors, one a request.
- **A directory that sends a parameter twice, or a start no list has, is told so** (400,
  `invalidValue`) by the SCIM API. It read a fault of the server.
- **The n8n node takes what an expression gives:** a search or a record ID that is a number, a
  filter that is an object. It left them out without a word, and the node read, or listed,
  every record. What has no text is refused, by the name of the option, and so is an option
  whose expression gives nothing: a filter read from a field the item lacks read every record.
- **Each word agrees with what it speaks of,** in French, Spanish and Portuguese: "All" and
  "None" had one gender for every noun. One unread notification is said in the singular,
  and a notice is written in the product's letters.
- **A closed list shows its choice whole,** in the settings and in Administration, in every
  language: it was as wide as the English words, and cut the others. It is no wider than a
  phone's screen.
- **A circuit not finished says what it lacks:** a state or a step left without a name is
  marked, and said, where the refusal gave the path of a value; removed, it takes its mark
  with it. The permissions whose words speak of a circuit's steps say that they need "Take
  a circuit's steps" too.
- **An open row, a board and the circuit's own page follow a circuit that changes:** they
  offered steps and states that were no longer there until a reload. What was being changed on
  the circuit's page stays, and so does the reason or the signature being written for a step.
- **A row's history says what each step did:** from which state to which, and by which step, under
  the names its owner gives them. A step of a shipped circuit that was given another name and
  another meaning still read "signed", "locked" or "submitted", on a row nobody had signed. Its
  menu offers a first step by that name too.
- **The name of a state or of a step stays as it is typed:** a word that a shipped circuit
  has, written in English on a page in another language, turned into its translation as one
  typed it.
- **The keyboard stays in the list of steps and states:** choosing where the first step starts
  from, or taking a state or a step away, sent it back to the top of the page.
- **A JSON document beside a client's table is kept in its one spelling,** on MariaDB, SQL Server
  and Oracle as on TableurDB's own tables: with other spaces or exponents, the same document
  made two groups, and a filter found one of the two. Those already there take it the next time
  they are written.
- **A number is taken back as the grid shows it, in each language:** in German, in Spanish and in
  Portuguese, `1.000` and `1.234.567` were refused when typed in a cell, or pasted from another
  window, as a text that reads two ways. They are read as the field writes them, where it does.
  A list pasted in which a point writes decimals is still refused, and so is `1.000` in a form, a
  filter, an import and the API. `1.234.567` reads one way where a comma writes the decimals, and
  is taken there in a form, a filter and an import told so too. An import still proposes a text
  for a column of such values, which may be codes (`192.168.100`).
- **A field's window marks the box at fault:** a currency of one or two letters, and the name of
  an option longer than 80 characters, were refused under the name of an internal setting. The
  first is said under its box, and the second can no longer be typed.
- **A table written in a formatted text reads as words in a cell,** on a card and on paper: its bars
  and its line of dashes filled the line.
- **Two copies of one table asked together are both made,** the second under the next free name:
  it failed with "A table already has this name", each time it was tried again.
- **The copy of a table opens on the kind of view its table opens on:** of a kanban, a calendar, a
  gallery or a form, it made a grid of the same name.
- **Each thing that uses a field is named before it is deleted:** the steps of the circuit that ask
  for it, the states that keep it open, the buttons whose address it fills in and the row
  templates that do. "Nothing else in the base uses it" was said of them.
- **Counts are in the account's language from the first page:** in a browser of another language,
  the fields of a base's diagram, the rows of a calendar and what a form lacks were counted
  in the browser's until the page was loaded again.
- **The list of the pending invitations names each role in the reader's language.** One made in
  Administration is given by its name, in `madeName`, by the administration API too.
- **A computed column of an Oracle table is said read-only** before its table is added, as SQL
  Server's is. Writing in it was refused already.
- **A failed upgrade is told at once.** In 0.43.0, where the application upgrades its own
  database, the instance's channels could hear that a migration failed only once a later
  start had gone well.
- **A connected table without a primary key any more says so above its rows,** on a phone too,
  with what to do, and is read-only until it has another. "Refresh fields" is there for who may
  ask it, and says to which key the rows followed.
- **A link whose foreign key no longer names the whole primary key of its table becomes a plain
  field,** and the report of "Refresh fields" names it: the members of that base could open none
  of their bases any more. A table that cannot be read is listed with its fields in error, and
  takes no other with it.
- **A change made elsewhere is told although an edit of the same row was refused.** On a watched
  table, webhooks, automations and sealed rows heard nothing of it when someone had tried a
  change of that row a moment before, or had changed only what TableurDB keeps beside it. A
  change found while a write of the row is under way is told at the next check.
- **A table keyed by bytes is written in as any other,** with one key column or several, and is
  copied: the rows of one whose key is a `BINARY(16)`, on MySQL, MariaDB and SQL Server, could
  not be opened or changed, nor could their page always be read, and on Oracle a key in `RAW`
  refused every change. Their identifier, in an address, the API and a webhook, is their
  hexadecimal (`0x9F3C…`, without `0x` on Oracle as before), and that of a `BIT` on MySQL and
  MariaDB the number it makes. Bytes that spell a text keep the identifier they had. **What to
  do:** a program that kept the identifier of a row whose key holds bytes, among others on SQL
  Server when it has several columns, reads it again; the one of before finds no row.
- **A row whose key is empty, or holds a tab or a line break,** as a file loaded elsewhere leaves
  one, is changed, commented on, deleted and opened by its address as the others are. It was
  refused, and the comments of its whole page were not counted. By the API, an identifier is now
  refused only when it holds the character U+0000 or is longer than 1,000 characters. Webhooks and
  automations are told of a row whose key is an empty text, too.
- **A base's restore point gives back every row it holds.** One value past a limit its field
  was given since (a least, a largest, a length, a mask, fewer stars, an option taken off the
  list) refused the whole base, its other tables included. It concerned every base with
  restore points, or taken out as a file, on TableurDB's own tables; the points already made
  are read back.
- **What was already there comes back as it was.** A value of before a limit stays in its row,
  and a row brought back from the trash, put back from its history or by an undo of the API
  was refused or lost that value; so was a field's copy, which stopped halfway and left a new
  field half filled. Such a value is now held to its field's type alone, on a table of a
  connected database too, and a cell that was empty before its field was required goes back
  empty. What is typed anew is held to every limit, as before. A field's copy that cannot be
  filled leaves no field behind.
- **An option renamed is followed in what was kept.** A row brought back from the trash, a
  value put back from its history or by an undo, and a field's settings put back held the
  name the option had then, which no rule of rows and no link's filter names any longer.
  They come back under the name it has now; an option only taken off its list comes back as
  it was. So do the settings of a view, a webhook or an automation, and a field's conditions
  and formula, put back from their history: where two options were made one since, a
  condition that would show more keeps no row until someone saves it. An undo in the grid is
  asked of the row's history, and gives back a value past a limit set since.
- **An option renamed while rows are written leaves none under its former name.** The
  renaming waits for the writes under way, and a write checked against the former list, or
  under a rule of rows that may name it, is refused (`field_changed`): read the field again.
  An import goes on by itself, each line under the name its option has now, and reads its
  author's rule again with the fields.
- **An import that waited for its turn, or taken up again after a stop, follows the options
  renamed since it was asked.** It wrote the rest of its lines under the former name, or
  added that option again, and a list it had made lost what someone had renamed in it. So
  does the import of an automation, which reads its author's rights and rule again once its
  turn has come.
- **Steps taken while an option is renamed no longer stop it.** On a large table the
  renaming, or the step, could end on a server error: the step now waits for it.
- **A long conversion gives its field a name that is still free.** A field added meanwhile
  under the name asked left the table with two of one name: the converted one takes the next
  ("Amount 2"). A rule of rows added meanwhile that reads the field as it was stops the
  conversion (`row_check_in_use`).
- **A long conversion that fails or is cancelled leaves its rows as they were.** Where it
  renamed options too, they stayed under new names that were not on the list.
- **A status circuit saved while someone takes a step leaves no row in a state that is
  gone.** The save waits for the steps under way, on a connected table too, moves their rows
  with the others, and a step asked meanwhile is checked against the circuit then in place.
  Rows an earlier version left in such a state are put right from the circuit's page, which
  asks where they go. Until it is saved, they take no change, and neither their table nor
  its base is copied or has a restore point made: the refusal (`state_gone`) now names the
  table and says so, where it asked to try again.
- **A state added to a circuit takes no rows but its own.** Added in the same change as another was
  removed, it could take that one's rows without a question. They are asked about, as alone.
- **Two steps added out of one state are saved,** and a step moved to another state no longer
  meets one of the same key there.
- **A step asks the signature it says.** Where two steps of a circuit shared a key, the stronger
  of their two signatures was asked of both: each row's step now asks its own.
- **Two changes of a table's fields made at the same moment both hold.** The second waits for the
  first and is checked against what it left: an option added while its field is renamed is kept,
  two fields never end with one name, and a table keeps a field that names its rows. "Unique
  values" asked twice at once is done once, where the second answered a server error, and the
  field that names the rows is chosen once a conversion under way has ended
  (`table_converting`). Where a table already has two fields of one name, rename one of them and
  make a new restore point: its base is not given back from a point that holds both.
- **A command copied from the API page runs when an option's name has an apostrophe,** as
  "À l'étude" has. The example of a comment with a file says `<attachment key>` where the key
  goes, in place of a variable that a shell did not fill in there.
- **A sender who leaves before their file is looked at is let go at once:** the request
  waited for good on a file that was not coming.
- **A SAML provider's `emailaddress` claim is read beside a NameID that is only a login**
  (`jdoe@corp`): the NameID alone was, for having an "@".
- **A directory that closes an account is not refused for the address it sends with it,** one
  somebody else has, or that is none: the account is closed and keeps its own.
- **A directory goes on changing an account whose address a sign-up refuses,** as some have
  from older versions, when it sends that same address: each request that carried it was
  answered 400.

### Security

- **A formatted text opens at once, whatever it holds.** A table of many columns whose lines
  are left short is filled up to its width: one of a few thousand lines held the page of
  whoever opened its row for minutes, then closed it. It concerned the fields shown as
  **Formatted text**, and a public form that has one takes a text from anyone. Such a table
  now stays as it was typed.
- **A link of a formatted text never shows another site's address than its own.** One with an
  impossible port, a name before the site, or signs nobody sees passed, and so did an address
  on a link to a mailbox. It now stays as it was typed.
- **On an Oracle database, a formula shows nothing of a field its reader does not see on that
  row.** Where a role sees a field on some rows only, a formula that reads it with
  `TEXT_SPLIT`, `ARRAY_UNIQUE` or `JSON_EXTRACT`, for instance, could give its value on the
  other rows too: in its cell, by a filter or a sort, and in a figure. The other databases are
  not concerned, nor TableurDB's own tables. Every version before this one did so.
- **A row added to a connected table starts with nothing of a row that is gone,** when another
  program had deleted one of the same key: it is a draft, with no signature, comment, proposal or
  value kept beside it, no form's link opens it, and a run that waited on the former row ends, in
  every base that shows the table. Its history says so, and still gives what was said of the
  former one. A row put back from the trash finds what was kept for it, and nothing of one that
  had its key since. Tables where rows are added in TableurDB and deleted elsewhere are
  concerned. A row that another program adds under a key that was used before is still taken for
  the former one: nothing tells them apart. Nothing to do but upgrade; where signatures count,
  look among the rows added so before for one older than its row.
- **What is kept for the rows of a connected table stays with each when the table is given
  another primary key:** "Refresh fields" reads every row by both keys, and its status, its
  signatures, its comments, its history, the fields kept beside it and the runs that wait on it
  follow at once. A change under way ends first; one begun by the former key is refused and keeps
  nothing (`source_rows_rekeyed`), and a webhook or an automation told just before goes on with
  the same row, or not at all. Where the rows cannot be told by both keys, the table is
  read-only, and says why and what to do. Tables whose primary key was changed by their
  administrator, then refreshed, are concerned. **What to do:** nothing for a change to come. For
  one already followed by an earlier version, give the table its former key back in its database
  and refresh its fields **before** upgrading, then upgrade, give it the new key and refresh
  again; giving the former key back once upgraded would carry what is on the wrong rows along with
  them. Where rows were written since the change, compare their statuses and signatures with
  their history instead.
- **A link follows its foreign key, and no other column, once the table it leads to has another
  primary key.** The same tables are concerned, and those that lead to them. **What to do:** once
  upgraded, refresh the fields of the tables that lead to one whose key was changed: a link that
  held another column becomes a plain field again, and is named. Look at the links written since
  that change.
- **"Refresh fields" names the fields that a rule hides and that a table's new primary key
  shows:** a row is named by its key, which whoever reads the row is given. Tables whose
  administrator puts a hidden column in their key are concerned.
- **A rule of rows and a link's filter hold a row whose option was renamed, however the row
  comes back or comes in,** and so does a view's or a webhook's filter put back from its
  history. It concerned the tables where a rule of rows, or the filter of a public link,
  names an option that was renamed. There, look for rows whose option is no longer on its
  field's list, and give them the one it has now.
- **A file that is sent gives back its place and its room before it is answered:** what an
  upload, an import or a copy of a base holds while it arrives no longer waits on whoever
  reads the answer, nor on whoever left before it was read. The places an instance keeps
  for files, for accounts and for public forms, are free again at once. Every version
  before this one is concerned, wherever files are taken; nothing to do but upgrade, and the
  restart gives back what an older version still holds.
- **Public forms leave accounts half of the places for files** (`UPLOAD_CONCURRENCY`), however
  many links take files at once. A file that comes too slowly to be one, under 64 KiB in a
  minute, is cut, and one that passes its limit is refused there and then: both held their
  place for as long as their sender stayed. Instances with public forms that take files are
  concerned; nothing to do, unless many of their visitors send files at the same moment:
  raise `UPLOAD_CONCURRENCY`.
- **The address a provider gives is read as a sign-up reads one** before it makes an account,
  by OpenID Connect, SAML, SCIM and a file of people, and finds an account letter for letter:
  capitals aside from A to Z alone, no letter stands for another. Instances that let a
  provider make or reach accounts by their address are concerned. An account bound to its
  provider signs in as before, and so does one that holds the very address sent.
  **What to do** if your provider sends addresses without a full domain (`jdoe@corp`), with a
  sign such as `&` or `/`, or with letters outside ASCII: a first sign-in with one makes no
  account any more, and says so (`sso_address_invalid`; 400 by SCIM, as before). Have it send
  the mailbox's address, in this order: first give that address to each account that holds
  such a one (Administration, People; a directory that keeps the accounts does it itself),
  then change what the provider sends. The other way round, someone a SAML provider names by
  their address alone is given a second, empty account, and the first cannot take the address
  any more; between the two, they wait. These are the accounts:

  ```sql
  SELECT email FROM users
  WHERE email !~ '^[a-z0-9_''+.-]*[a-z0-9_+-]@([a-z0-9][a-z0-9-]*[.])+[a-z]{2,}$'
     OR email ~ '^[.]|[.][.]';
  ```

  Of these, one alone is refused until then: an account reached by its address alone, when
  the provider writes it with a capital outside A to Z (`Éve@corp.example`).

- **A directory's question finds an account by its user name or its address letter for
  letter,** in the same way. Instances provisioned by SCIM are concerned; nothing to do, unless
  the directory writes one user name now with a capital outside A to Z, now without: write it
  one way.
- **An address that `ADMIN_EMAILS` lists stays with its account** when the account is
  deleted, by an administrator or by its own holder, and when a directory changes its
  address, as it did already for the two other ways of changing one. Instances that set
  `ADMIN_EMAILS` are concerned. **What to do** before you delete or move such an account:
  take its address out of `ADMIN_EMAILS` and restart. Until then it is refused
  (`address_listed`; 400 `mutability` by SCIM). The account can still be disabled, and a
  directory that closes it is heard whatever address it sends with that: the account is
  closed and keeps its own.
- **The commands of a base's API page are written for a shell whole:** the names of fields
  and options stand in them as plain text, whatever characters they hold. Whoever copies
  commands from the page of a base that others may change is concerned.
- **The statement of an index a client's table lacks is given only for names a line can
  hold:** none with a line end or another control character. Whoever copies one from
  Administration, Sources, for a database where others make tables, is concerned.
- **A sign-in ends the session it takes the place of** through a provider, by a sign-up's
  link or after a second step, as with a password. The session the browser had stayed in the
  person's list until it went idle. (Two sign-ins through a provider begun side by side in two
  tabs, or one begun from the organization's own page, still leave the other open.)
- **Administration's list of jobs says of each what its page shows, and nothing it read, wrote or
  refused:** its kind, where it stands, its table, whom it is for, when, and why it failed. An
  administrator or an auditor was given the whole of its result by the server, though no page showed
  it, and the result of an import holds values it refused. It concerned every instance where someone
  operates it without a role on all its bases. Nothing to do but upgrade.
- **A public link says a field's description on its form alone,** beside the question that
  has none of its own. The links of a view, a base and a dashboard gave it with the field's
  name, and a form's gave it too where the question has its own, though no page showed it.
  If a description of a field on such a link holds what its visitors should not read, take
  it that they could.
- **What a script wrote when it failed behind a button is told only to whoever reads the
  whole base, and to the automation's author,** as whom the script reads, since it may quote
  any of it. Anyone else whom a rule keeps from part of a table, or who holds a role on some
  tables only, is told that the script gave a reason that may quote data they cannot read,
  and to ask an owner of the base. The automation's runs, which held it back from them
  without a word, now say so too.
- **A shared view left out of someone's list answers them as one that is not there.** A member
  kept to some views could copy another one whose address they had seen, and read its name, its
  description and its filter, or make links and a calendar's address of it. Every action that
  names a view now asks first whether its caller opens it. A calendar's address made before stops
  telling such a view, and can still be cut. An automation takes in only the forms its author
  opens.
- **A webhook is silent once its maker's account is erased,** as it is once the account is switched
  off, until someone saves it again and becomes its maker. It went on calling its address for
  every row, past its conditions and its maker's rules, with no value of a row. The table's
  settings say on its line that its author is gone: save there those to keep.
- **Every `tableurdb` command asks for the verified TLS a start asks for.** Given by hand
  the address of a PostgreSQL across the network without `sslmode=verify-full`,
  `tableurdb database prepare`, `keys status` and the others connected by it; they now
  refuse before they connect, and so does the backup service. If such an address was ever
  used, change the password of the role it names.
- **What a step or a new row lacks is named only to who reads it.** A step that asks for a field
  kept from the person who takes it, or a row added without a required one, was refused with that
  field's name, and the circuit sent to the page listed it. The refusal names the first missing
  field its reader sees, or says that a value is missing and nothing else, in the application and
  through the API. Instances where a rule keeps fields from some members are concerned.
- **A kanban's folded columns are given with the field they are values of,** and so to whoever
  reads that field. A kanban made without choosing the field of its columns gave the name of a
  folded one, in its settings, to members from whom a rule keeps that field. No value of a row
  was in it. Nothing to do but upgrade.
- **The image holds no glob nor minimatch under an advisory:** seven were published on 30 and
  31 December for what serves the application's own files and what packs a spreadsheet, four
  of them medium. TableurDB gives neither a pattern that someone else wrote; image scanners
  name them.

## 0.43.0 - 2026-12-31

**Nothing to do to upgrade from 0.42.0.** Migrations 0035 to 0047, quick: 0042 reads the change
trail once, for the answers forms have already had. What answers otherwise, and what to do
where it matters to you: someone a rule keeps from part of a table no longer changes its
fields, though a role you made gives **Tables and fields**; a receiver of webhooks may be given
an event a day after it happened, or a `test` that tells of a real row; a program that sends
one `Idempotency-Key` for two requests within a week, no longer a day, is refused the second;
an automation that reads the body of a call takes, of two values that come out under one name,
the one nearer the top; a page of your own that opens a form's link by the API no longer reads
the name of its table; a calendar feed whose view names no day keeps the date field it began
with, and tells nothing once that field is gone. Each is told below.

### Added

- **What a call is answered goes to the actions after it.** An automation asks
  another service for a price, a company's address, the number of an order it has
  just placed there, and writes it in the row, a mail or the next call:
  `{{http_status}}`, `{{response}}`, `{{response_customer_email}}`,
  `{{response_items_0_price}}`. The action "Call a URL" takes a method (GET, POST,
  PUT, PATCH, DELETE) and sends a form as well as JSON. A trial makes the calls that
  only read, five at most, and lists what they give. New refusal: `answer_too_long`.
  ADR 0282.
- **An automation goes on after an action that failed,** where its author asks for it:
  under an action, the next is done all the same; under a loop, the row that failed is
  left there and the next one begins, so that one wrong address no longer deprives the
  ninety after it. What a call was refused with can be written by the next action. The
  history says how many actions failed, and why. New refusals: `failures_too_long`,
  `every_row_failed`. ADR 0284.
- **A webhook's secret is changed without a call refused.** The one before signs beside
  the new one for 24 hours or 7 days: each call carries both signatures, and either
  secret checks it. The webhook says until when, and stops it sooner. By the API,
  `catalog.renewWebhookSecret` takes `keptHours`, and stops the one before at once
  without it, as it did. A receiver that compares the whole `webhook-signature` header
  with one signature has to look for its own among them. Migration 0039. ADR 0287.
- **A call to an automation's address proves who sends it,** where its author asks: a
  signature as Standard Webhooks writes it, which another instance's webhooks carry, a
  signature of the body in a header, or a value in a header. A call without it is
  answered 401 and starts nothing, and the automation says when one was last refused. By
  the API, the trigger `webhook` takes `proof`, whose secret is one of `secrets` with an
  empty `host`. Migration 0040. ADR 0288.
- **An automation links rows.** "Create a row" and "Update the row" fill fields of links:
  by a row's identifier, such as `{{record_id}}`, by its title, such as the client's name
  that a call brings, or by another field of links. The row an action makes goes to those
  after it, `{{created_record_id}}` and `{{created_record_url}}`: create the project of an
  order, link the two, and mail where it is. Where that row was not made, the field keeps
  the rows it has and the action fails. New refusals: `link_unknown`, `ambiguous_link`.
  ADR 0289.
- **An action of an automation is set aside,** and put back later as it was: the runs
  pass over it, and what it names, a field since deleted for one, no longer keeps the
  others from running. A run that failed there goes on with the next action. Written or
  changed while aside, it may name only the tables and fields its author sees.
- **A value is put in an automation's text by choosing it by its name.** A button beside
  each text lists the row's fields, what the actions before it give and what the last
  trial was answered, with its value: the one chosen goes where the caret is, and
  `{{response_items_0_price}}` is no longer copied by hand.
- **What someone who left had made no longer stops in silence.** An automation or a
  webhook acts with the access of whoever made it: once their account is switched off, or
  they lose the rights it needs, its line says that it no longer acts, and whoever may
  take it over, who reads all it names and may save it, is told within the hour. Saving it
  again is enough. A new event in each person's
  notification settings. Migration 0041. ADR 0290.
- **A webhook's test looks like the calls that follow it.** It tells of the first row its
  conditions keep, with the values its calls carry, where it was an empty event: the address
  can be set up against the real thing, and conditions that keep nothing are seen at
  once. A receiver that acted on every row it is told of now passes over `test`.
- **A webhook carries ten HTTP headers,** a token and a tenant for one, where its form
  took one.
- **The run that failed is found among thousands.** An automation's history shows alone
  those that failed, those that went on after an action that failed or those that wait,
  says how long each took, and is read to its end, where it stopped at the last 50. By
  the API, `automations.runs` takes `only` (`failed` and `in_part` are new) and a
  `cursor`, the `next` of the page before.
- **All that a webhook failed to send is sent again in one gesture.** After an outage
  longer than a day, the webhook says how many deliveries it gave up; its log shows them
  alone and sends them again together, one after the other in the order things happened,
  without holding up automations and notifications. New refusal:
  `webhook_switched_off`, for a delivery sent again while its webhook is off, which was
  given up again without a word. Migration 0038. ADR 0283.
- **A run that failed goes on from the action that failed.** What was done before is not
  done again: no second mail, no second order. Put right what stopped it, then "Go on",
  under one run or for all those that failed: after a night's outage, one gesture. One
  whose row the automation has run on since is left out of them, and asked for alone; one
  that finds another under way on its row waits for it to end. It works for a run started
  by a call, a comment or a deletion too, whose data is now kept for it, sealed, 14 days.
  Migrations 0037 and 0043. ADR 0286.
- **A wait ends as soon as its row is ready:** ask a client, thank them once they have
  answered, remind them after three days otherwise, in one automation. The action "Wait"
  takes a condition on the row, and its time is then the longest it waits. The condition
  is read as soon as the row changes, within a minute of an import, and every quarter of
  an hour, so that a date of the row can be waited for too. The history says whether the
  row matched or the time was up. Migration 0036. ADR 0285.
- **A form says what an answer must keep to before it is given.** Under a field: how many
  characters it takes, counted as they are typed; how it is written ("Written like
  AB-1234"); between which numbers or days. Under a field of files, how much each may
  weigh. At the top of a public form, until when it takes answers. A form of the app, the
  dialog of a new row and a proposed change say the same.
- **A file too large is refused before it is sent,** in a cell, a comment or a form, with
  the size the instance takes.
- **A form closes when it is full.** "Answers its links take at most", in its settings:
  the twenty places of a workshop go to the first twenty, and two people who ask for the
  last one at once are not both taken. The link then says that the form has all the
  answers it takes. A row deleted gives its place back, and the settings say how many are
  taken. New refusal: `form_full`. Migration 0042. ADR 0291.
- **An automation starts when a figure passes a value:** the stock falls below a thousand,
  ten requests are open, the month's hours pass 150. "A figure passes a value" takes any
  figure of the table, of all its rows or those of a filter, and a value written as the
  figure is. It starts once, as the figure passes, and again only after it has come back;
  the figure is read within a minute of a change, and every quarter of an hour otherwise.
  Texts take it as `{{figure}}`. Migration 0046. ADR 0305.
- **A dashboard starts from a table.** "Starting point", beside a new dashboard's name, or "Make
  a dashboard" in a table's "Data" menu: how many rows it has, what its numbers come to, its
  rows by month, by each list and by person, ready to be changed or removed. The answers to a
  form are read that way too. By the API, `dashboards.create` takes `widgets`. ADR 0306.
- **An automation sends a dashboard's figures,** each Monday or as a row is created. "Read a
  dashboard" gives the actions after it `{{dashboard_text}}`, its address and its figures as a text,
  for a mail, Slack, Teams or a notification: each figure with the one before and its goal, and
  the first lines of each chart and pivot table. They are read as the automation runs, with what
  its author may see and export. Someone who could not have sent the whole base no longer changes
  what a dashboard that another person's automation sends shows. New refusal: `dashboard_sent`.
  ADR 0307.
- **A dashboard is sent by its filters:** "Read a dashboard" chooses in them, North's figures of
  the week before to the North team. The text says what is chosen, and its address opens the
  dashboard so. Once a filter it chooses in is gone, or has lost a field, the automation stops
  there rather than send the figures of every row. "Between two days…" begins with the days of the
  period chosen before. New refusal: `dashboard_filter_gone`. ADR 0309.
- **An answer to a form is corrected by whoever sent it.** "Days an answer may be corrected", in
  the form's settings, puts a button on the page of thanks: it opens the form filled in, and what
  is sent there changes the row instead of adding another. It asks all that the form's link asks,
  a password or an account. Off by default, and not in a connected database's tables. New refusal:
  `answer_settled`. ADR 0308.
- **What a link to a row can no longer write is refused.** A field locked, or taken off the form,
  after the page was opened was left out without a word, and its visitor told that all was saved.
  `share.submit` answers `form_field_hidden`, and the page shows what can still be changed.
- **A dashboard says when its figures were read,** under its name, in the app and on a
  public link, and which could not be read again. A button beside it reads them again, for a
  client's table changed outside TableurDB, and another gives them the whole screen, without
  the navigation. A link whose tables are read from a copy now says of when that copy is.
  ADR 0304.
- **An embedded form or dashboard takes its height.** The code a link gives to paste now
  tells the site how high its frame should be, and to show what comes next: a step, a
  refusal, the thanks. Nothing scrolls inside the page any more. A frame pasted before keeps
  its 600 pixels: paste the code of a new link to change it. ADR 0303.
- **A form is tried before it is sent.** "Try this form", beside it, opens the page a link
  would show, with the settings of the screen, saved yet or not. What is sent is checked as
  an answer is, down to the values another row holds, and its end is told: the message, or
  the address a visitor would be led to. No row is added, no number is taken, no automation
  runs. In a connected database, the trial stops before its rules. By the API,
  `catalog.formToTry`, `catalog.tryAnswer` and `catalog.tryLinkRows`. ADR 0302.
- **A form ends as it was answered.** Its author adds endings, each with a condition on
  the answers, a message and an address of its own: "your file is incomplete" to some,
  a page to pay on for others. The first whose condition is met is said; the form's own
  message is for everyone else. A public link is sent the ending that applies, never the
  others. By the API, `form.endings` holds them, and the answer to `share.submit` says
  the one met in `ending`. ADR 0293.
- **A long form is asked step by step.** Its author parts it in sections, each with a
  title and a text over the fields it heads: twenty-five questions read as five short
  pages. A section shows on a condition, with all it asks. One may begin a step: the
  visitor goes on once the step before is answered, comes back without losing anything,
  and is taken to the step whose answer is refused. Forms made before are unchanged. By
  the API, `form.fields` may hold items `{ "section": …, "title": …, "text": …, "page": …,
"showIf": … }` beside those of a `column`. ADR 0292.
- **A dashboard's figure opens the rows it is worked out from.** Twelve orders in the
  North in March: press the bar, and the table shows those twelve, with your rights on
  it. So do a number, a cell of a pivot table, a step of a funnel, and the plot of a
  curve above a date; from the keyboard, the values of a chart's table. What is chosen in
  the dashboard's filters holds, the address can be sent, and what you print or export is
  kept to those rows. A public link still shows no row. ADR 0295.
- **A dashboard's figure is shown beside the one before.** Give it a period, this month or
  this week, and it says "12 % less" than the month before as far as the same day, and
  what it was. Or beside the same month a year before. A period chosen in the dashboard's
  filters takes its place. By the API, a metric takes `datedBy`, `period`, `against` and
  `rise`. New refusal: `figure_without_date`. ADR 0296.
- **A dashboard holds a text.** A title over the widgets that follow, and under it what is to
  be known of them: that amounts are before tax, whom to ask, a link. Bold, lists and links
  are drawn from Markdown. It may be one row high, is read whole on a phone, and is on the
  dashboard's public link too. A base's snapshot that holds one is refused by a version
  before this one. Migration 0044. ADR 0297.
- **A dashboard is duplicated, and one deleted comes back.** The same for another shop:
  "Duplicate", in the list, copies its filters and its widgets, not its public links. One
  deleted goes to the base's trash as a table does, for as many days, and its links answer
  no more until it is restored. By the API, `dashboards.duplicate`, and the kind
  `dashboard` in `catalog.trash`, `catalog.restore` and `catalog.purgeTrash`. Migration 0045. ADR 0298.
- **A goal, on a figure and across a chart.** 50,000 euros a month, by its name if it has
  one: the figure says "Budget: 82 % of €50,000", and a chart of columns, bars, lines or
  areas draws a broken line at it. It is typed in the figure's unit, `7:30` for a duration.
  Set for a month, it is not shown for the year or the days a reader chooses. A base's
  snapshot that holds one is refused by a version before this one. ADR 0299.
- **A bar filters the whole dashboard.** Press North, choose "Filter by “Region”: North",
  and every widget follows, where one of the dashboard's filters reads the regions. The
  name of a line does it at once in a pivot table or the values of a chart; so does a bar
  on a public link, which has no rows to show. The same mark takes it off.
  In the address, the choice of a text may now say `"whole": true`. ADR 0301.
- **Days, weeks or months, at the reader's choice.** Beside a dashboard's filters, "Dates
  grouped by" brings every chart and pivot table of dates to the day, the week, the month,
  the quarter or the year, for whoever chose it alone. Nothing is to be arranged. A pivot
  table with dates both ways stays as it is, and a public link gives no more detail than its
  dashboard is set to. ADR 0300.
- **A form takes one answer from each person,** where its settings ask it: a vote, a
  registration. Its links then ask to sign in, those made before too, and someone who
  comes back reads that they have answered already. New refusal: `form_answered`.

### Changed

- **A rule that keeps part of a table from someone keeps its fields from them too.** A made role
  with **Tables and fields** changes the fields of a table only where no rule keeps a row, a
  field or a view of it from its holder (`access_denied`): how a field is worked out decides what
  everyone reads. The roles that come with the product are as before. To have someone build a
  table without one of its fields, put that field in a table of its own, linked to it, and hide
  it there. ADR 0310.
- An automation started by a webhook reads its body four levels down and the first ten
  of a list, `{{body_order_lines_0_price}}`, where it read two and no list. When two
  fields come out under one name, such as `user_id` and the `id` inside `user`, the one
  nearer the top is given, where it was the last.
- **A webhook outlives an outage of its address.** A call that fails is tried for a
  little more than a day, eight times, where it was given up after 36 minutes. While the
  address does not answer, one call at a time asks whether it is back and the others
  wait, so that a dead address no longer holds up automations and notifications; they
  leave once it answers, one after the other, in the order things happened. `Retry-After` is followed. The webhook switches itself off
  after five days without a call that goes through, no longer after ten given up in a
  row, or at once on a 410. Its maker is told after two hours: a new event, "Webhook you
  created whose address does not answer", in each person's notification settings. A
  receiver may be given an event a day after it happened: `occurredAt` says when.
  Migration 0035. ADR 0283.
- **A chart draws the dates without a row.** June and September stood side by side when
  nothing was sold in between: July and August are now drawn, at zero for a count or a
  sum, empty for a mean. A series without a row in a category is a zero too. A year of
  days at the most; past it, the chart says that dates are left out. ADR 0294.
- **A widget worked out from a field hidden from its reader says so,** where it showed a
  zero, or everything under "No value".
- **Shares of the total are of a count or a sum.** A chart that asked for the shares of a
  mean is drawn as bars of the means themselves, and so is one whose figures go below
  zero, each with the reason under it.
- **A dashboard left open reads its figures again** every five minutes, and when you come
  back to it, where it waited for a change made in TableurDB: a client's own database
  tells none, nor does midnight. It does not keep a session open.
- **A required box of a form must be ticked.** "I accept the terms", required, went
  through once it had been ticked and unticked, and on a link that completes a row whose
  box was not ticked. A field that shows Yes and No asks for one of them, and takes No.

### Fixed

- **A link that has a row completed shows a field its table gained since only once someone who
  could have made that link says so.** Whoever may share the form, without being allowed to
  export its rows, could have the field shown there, with what the row holds in it.
- **What someone else shares shows a field as they chose it.** A formula, a lookup or a rollup that
  a public link, a calendar feed, a dashboard they send, a webhook or an automation of theirs
  shows, counts or filters on is worked out otherwise only by someone who reads all it would then
  hold, and may share it the same way (`field_in_shared_filter`). So it is for bringing one back
  from the trash, and for the primary field, which names a table's rows wherever they are linked:
  choosing another, or deleting or converting the one that is (`primary_field_held`). The same is
  asked of whoever has a table require a field that a public form would then ask, hold each of its
  values once, or refuse the rows by a rule, where a public form writes there; gives another type
  or zone to one that a figure of theirs counts or groups by; redraws a circuit so that rows change
  state or that a link to a row shows one field more; or brings back a view (`view_linked`) or a
  dashboard (`dashboard_linked`) whose links would open again. A lookup or a rollup no longer takes
  a field hidden from whoever makes it. This concerns made roles alone.
- **A calendar feed whose view names no day keeps the one it began with,** until the view's day is
  chosen or cleared. It told the first date of the table, and another as soon as one was put
  before it. Where that field is gone it tells nothing: choose the day in the view, or renew the
  feed's address. Where the field chosen to name its rows is gone, they go by their number.
- **A calendar someone else subscribes to is filtered, dated and titled by whoever sees the whole
  table and may export it** (`view_fed`), and so is bringing it back from the trash.
- **A form left without any of its fields asks nothing.** Once the last field it named was deleted
  for good, it asked all those of its table.
- **A form's link no longer tells the name of its table,** nor its view's once it has a title:
  they are for whoever works in the base. Its page shows its title and the instance's name. By
  the API, `share.open` answers `table: null` for a form, and its title as `view.name`.
- **A row's box waits for its row to be read.** Pressed too soon, after a jump to the end of a
  long table, it did nothing and did not say so.
- **In a low window, a date's calendar scrolls.** Its last week could be out of reach.
- **Another form of the same table opens empty.** It kept what was being answered in the
  one before, down to its thanks.
- **A webhook's call that waits, or is sent again, follows the webhook as it is now:** it
  carries no value once the webhook is told to send none, and does not leave while its
  table or its base is in the trash.
- **A row added to a view whose filters are set aside** no longer takes the values they
  ask for. Added to one that filters by a group of conditions, all to be met, it does.
- **A dashboard's figure is written whole,** in letters as small as it takes: cut on both
  sides in a narrow widget, €1,234,567.89 could read as another amount.
- **A public dashboard that cannot read its figures again says since when they stand.** A
  screen on a wall showed those of the morning as if they were of now.
- **An address that chooses in a filter the dashboard no longer has says so,** or in one its
  reader is not shown: the figures of everything were read as those of a part.
- A chart's groups, the lines and columns of a pivot table and the bins of a histogram are
  written as their field writes its values: a currency, a percentage, a duration, Yes or
  No. A histogram takes a field of durations.
- A chart's day is the day it names in Auckland and in Fiji, where it was the next one.
- On a line of more than 24 points, one that stands alone between two empty ones is drawn.
- **An answer to a public form is written once,** though the visitor's connection dropped
  before the reply: sent again, after the page was reloaded too, it is known for the same
  one. Changed meanwhile, the form says that the first had arrived, and offers to add the
  new one beside it.
- **A value that another row already has is said under its field,** in a form and in the
  dialog of a new row: the message came at the foot of the page. By the API, the errors
  `value_duplicate` and `unique_value_too_long` now carry `field`, the field's name.
- **A condition on a field left out of the form is ignored everywhere.** The form hid the
  question in the app and showed it on the public link. Its settings now say so.
- **A form's conditions read what will be sent, not what is typed.** `12,000`, typed in
  English, counted as twelve on the page and as twelve thousand once sent: a question was
  asked that the server then refused, or was left out unasked.
- **A form is not taken from under whoever fills it.** The network lost and found, the
  link was asked for again, and a form that had filled up meanwhile took the place of the
  answer being written. One that is full or ended says when an answer sent from there got
  no reply.
- **An ending of a form is not said on a part of its condition alone,** when a field it
  reads is in the trash, changed type, or has no value there. Its settings say which, and
  that part taken out of the condition stays out.
- **A section taken out of a form gives its condition to the fields its author does not
  see,** hidden from them or in the trash: they came back asked of everybody. They stay
  in their section when what is beside them moves. The
  condition of a section is kept, too, while its table requires a field in it.
- **A creation sent again under its key is known for seven days,** where it was one: a
  visitor who came back to a form after two days, its answer sent without a reply, wrote
  it twice. The same holds for `Idempotency-Key`: a program that gives one key to two
  requests within the week is refused, 422 `idempotency_key_reused`. The key
  `retention.creation_key_hours` of the instance's limits is now
  `retention.creation_key_days`.
- **An automation stays in the list of whoever wrote its script,** though a word of it be
  the name of a field hidden from them: it left the list without a word.
- What a public form refuses is said under its field, and an address or a web address
  written wrongly is told how it is written. Line breaks of a form's descriptions show on
  its public link.

### Security

- The image carries ws 8.23.4, through which pages hear what changes
  (GHSA-rx28-c24h-x234, GHSA-w7p6-25gg-jppr): a message sent in many pieces no longer has
  the server keep more memory than the limit on its length says. The second advisory is of
  compressed messages, which TableurDB does not take.
- The image carries js-yaml 4.3.3 (GHSA-2xrw-5p2q-h55j), which the job queue brings for a
  configuration file it is not given: nothing anyone sends reached it. Image scanners named
  both.

## 0.42.0 - 2026-12-30

**Nothing to do to upgrade from 0.41.0.** Migrations 0031 to 0034, quick: the last one
reads the change trail once, some seconds for each few million changes. What answers
otherwise, and what to do where it matters to you: a script whose token may not delete
rows, and which deletes a field, a table or a base; a program that makes fields, which
reads in the answer the name each was given; an application given access before this
version, which may delete rows unless it is read only: look at it in Account settings.
Each is told below.

### Added

- **When, and by whom, chosen fields of a row last changed.** A field "Last
  modified time" or "Last modified by" can follow the fields you tick, where it told
  the last change of any: since when an order waits, when its price moved. It
  sorts, filters and groups as any date does, whichever way the change came. Rows
  already there take a date at their next change. New refusal:
  `field_not_followed`. ADR 0274.
- **A week starts on a Monday, a Sunday or a Saturday**, as an administrator says in
  Administration, Settings: for "this week" in a condition, charts and groups by
  week, calendars, `IS_SAME(…, "week")`, and what the API answers. Monday until it is
  changed, as before. Week numbers stay those of ISO 8601. ADR 0275.
- **An assistant connects by the address alone.** Given `https://<instance>/mcp`, it
  opens the instance, where its person signs in and chooses the bases: no token to
  make, nothing to copy. An administrator first allows the host it introduces itself
  from (Administration, Applications); none is allowed by default. The MCP endpoint
  now says whom to ask for access, as the protocol requires, so that an application
  registered by hand finds its way too. Migration 0032. New refusals:
  `application_host_refused`, `application_unreachable`, `application_unreadable`.
  ADR 0276.
- **A program changes or deletes every record a filter matches, in one call**, by
  REST (`POST …/records/matching/update`, `…/matching/delete`) and by MCP
  (`update_matching_records`, `delete_matching_records`). It says how many it
  counted: when another number matches, nothing is written. A thousand at most, all
  or none, and one call takes them back. When none matches, the answer has no `change`:
  a base's OpenAPI document no longer promises it after a write, and a program generated
  from it has to allow for that. New refusal: `matches_differ`. ADR 0277.
- **An automation waits.** The action "Wait" leaves those after it for some minutes,
  hours or days later, a year at most: three days after a request, remind whoever has
  not answered. They act on the row as it is then. The run is listed as waiting, with
  when it goes on, and can be stopped. What it keeps until then is sealed with
  `AUTH_ENCRYPTION_KEY`. Migration 0033. New refusal: `too_many_waiting`. ADR 0278.
- **A program reads the first records of each group:** the last order of every
  client, the three latest notes of each case. A list of records takes `groupBy` and
  `perGroup`, by REST, by MCP (`list_records`) and in a script's `records.list`.
  ADR 0279.
- **A table copied with its rows brings its files**, those of its comments
  included, beside the table or in another base: they were left empty. The copy's
  files are its own, and count in the storage of its base and of whoever made it.
  Where there is no room for them all, none is copied, and the task says so.
  ADR 0280.

### Changed

- **An application comes back to its person's own computer on any port.** An address
  registered as `http://127.0.0.1:8123/done` or `http://localhost/done` is matched
  without its port, which a program takes as it finds it free.
- **A token that may not delete rows no longer deletes what holds them:** a field, a
  table, a base, a restore point, the trash (`token_cannot_delete`). It could, where
  its author could. If a script relies on it, give its token the right to delete.
- An application revoked loses the codes it had not exchanged yet.
- **A field made under the label of one deleted for good takes another name for the
  API**, `salary_2`, as it did while the first was in the trash. A program that makes
  fields reads the name in the answer; one that asks for a name its table had is
  refused (`column_already_exists`). Migration 0034 reads the names given before in
  the change trail. ADR 0281.

### Fixed

- **A field no longer takes up what was said of another of its name**, deleted for
  good before it was made: rules of rows, views' filters and their public links,
  rights and formulas that named a link to a deleted table, the fields a status lets
  change in a closed row, what a webhook waits for, a button's address, a row's
  history, a row put back from the trash, and what a side table keeps in a client's
  database. A field's name is now given once in its table (see "Changed").
- **A webhook's call sent again is held to what its maker may read now.** What had
  failed kept what it was to say, as whoever made the webhook then could read it: sent
  again later, or after somebody else gave the webhook another address, it could tell a
  field or a row that a rule hides from its new maker, or from one whose rights had been
  narrowed since. It leaves without that field, or not at all.
- What named a link to a table deleted for good is marked, as for any other field: it
  holds on no row until it is set again.
- A step that asked for a field deleted for good can be taken: nobody could any more.
- A formula, a lookup or a rollup that no longer reads can be given another name.
- Saving a webhook that waited for a field deleted since no longer has it follow every
  field: the field stays in its list, as deleted, until it is taken out.
- By the API, `search` with `fields` finds the words in every field the caller
  reads: it looked only in the fields given back, and so told fewer records.
- The page where an application asks for access says whether it may delete rows. With
  "Read only" unticked it could, and the page did not say so: it is now a choice of
  its own, off at first, as for a token made by hand. An access already given keeps
  what it had: look at it in Account settings.
- The settings of a "Created time" or a "Last modified time" field no longer offer an
  earliest and a latest date, which were refused.
- The list of automations says how the run that ended last went, not the one that
  started last. A run whose script fails with a NUL character in its message is in the
  history, and told to its author: it was in neither. So is one whose row could not
  be read as it began, its database being away.
- In the editor of an automation, a refused save puts the keyboard on the action it is
  about, the first time too.
- Rows of a client's table are grouped, and drawn in a chart or a pivot table, by two
  fields that refused it: on MariaDB, a text kept in a character set older than UTF-8
  (`latin1`); on SQL Server, a formula that is always blank or always an error.
- The small calendar a date is picked from starts its weeks as the calendar view does:
  it followed the reader's language, and could disagree with the page behind it.
- A field that no longer reads, a formula of a field deleted since, says why in the
  reader's language: it was in English for everybody.
- A step that asks for a field put in the trash since can be taken: it waited for a
  value nobody could give, and the table's statuses could no longer be saved. The step
  asks for the field again once it is put back.
- `IS_SAME(…, "week")` over a SQL Server table no longer refuses the page of all its
  rows when one holds the first of January of the year 1, which many programs write
  for "no date".

## 0.41.0 - 2026-12-29

**One thing to do after upgrading from 0.40.0: choose the instance's time zone**,
in Administration, Settings. Until then it stays in UTC, as before. Nothing breaks
for most operators. Migrations 0028 to 0030, quick. What answers otherwise, and
what to do where it matters to you: a program that reads comments, whose `text`
may be empty beside files; an automation on a schedule, whose conditions and dates
are now read in its own time zone; a role kept to the rows of the day; an address
listed in `ADMIN_EMAILS`. Each is told below.

### Added

- **An instance has a time zone**, in Administration, Settings, beside its
  language: what "today" is for an automation, for a row a program adds and for a
  subscribed calendar, the hour its mail tells, and the morning its digests
  leave, where all of it was UTC's. In Paris, what ran after midnight was dated
  the day before. A schedule's own zone now holds for all its automation does,
  not for its hour alone (ADR 0273).
  **What to do**: choose it. An instance that is there already stays in UTC; a new
  one takes the zone of the browser that makes its first account. What the API and
  the webhooks send does not change.

- **An automation counts days**: `{{today}}`, `{{today_plus_14}}`,
  `{{today_minus_7}}` in its texts, up to 9999 days. A task it makes is due in two
  weeks, a mail names its deadline, with no formula field for it.

- **A button is pressed on every row you ticked**: "Press a button", over the
  grid, runs it on each, one after the other, leaves those that do not meet its
  condition, and says which failed. It can be stopped on its way, and waits when
  the runs of a minute are all taken.

- **A button acts where you say, and asks first if you wish**: a condition on
  the row's own fields, "Status is Submitted", or "Approver is me", greys it on
  the others, where it says why; and a question may come before a mail leaves.
  The server holds the press to the condition, whatever the page shows. An
  option renamed is followed, and the deletion of a field says which buttons
  name it. **What to do**: nothing; a button that has no condition acts on every
  row, as before. An API client may receive new codes: `button_inactive`,
  `button_unread` once the condition no longer reads, and `condition_untold` for
  whoever changes a condition on what is kept from them.

- **A comment carries files**: paste a capture of the screen, drop a file or
  choose one, ten at most, with or without a word. It takes the right to comment,
  not to write, and whoever reads the comment reads them (ADR 0272). Over the
  API, a file is sent with `for=comment` and named in `files`; `text` may be left
  out beside it. **What to do** if a program of yours reads comments, or hears
  them from a webhook: `text` may now be empty, and `files` says why. Migration
  0030, quick.

- **A program has an account of its own**: Administration, Accounts, "Add a
  program". A nightly import, a connector or an assistant holds the roles you
  give it, signs its changes with its own name, and goes on when the person who
  set it up leaves. Nobody signs in to it: it acts with the tokens an
  administrator makes on its page. It receives no mail, owns no base and never
  administers (ADR 0269). An API client may receive a new code,
  `program_account`; the accounts' `origin` has a new value, `program`.
  Migration 0028, quick.

- **You change the address of your account yourself**, in your settings: a code
  mailed to the new one confirms it, behind your password. The address you leave
  is told. Only an administrator could, and still does where no mail is set up,
  where the account has no password, or where a directory or a provider finds
  people by their address (ADR 0270). Migration 0029, quick.

- **An administrator revokes one API token of an account** from its page, where
  only all of them could be.

- **An automation's mail is copied to others, and answered where you say**:
  "Copy to" and "Replies go to", each an address or a field that holds one.
  Until now an answer went to the instance's own address, which often nobody
  reads.

- **An automation's mail carries the files of its row**: tick the fields that
  hold them, such as an invoice or a signed form. Twenty files and 10 MB at most;
  past that, or if a file is lost, the mail does not leave and the run says why.

- **A table is copied to another base**, from its menu: its rows with their
  dates, authors, statuses and comments, its choices, its circuit and its
  settings. Links to other tables become the names they showed, and what the copy
  lacks is named (ADR 0271). It takes `schema.manage` on both bases and, with the
  rows, `data.export`. The trail records the rows that left, as an export
  of the new kind `table`.

- **A dashboard's widget is duplicated from its menu**, with all it shows: the
  same chart on another measure no longer starts from nothing.

- **A form's message and its redirect say which answer it was**: `{{record_id}}`,
  the table's automatic number and what was answered, by the names of the fields
  (`{{name}}`), so that a visitor is given a reference, or goes on to a payment
  that knows the row.

- **A field of files says which it takes**: images, PDF, text documents,
  spreadsheets, presentations, audio, video. A form, public or not, says so
  before a file is chosen, and any other is refused, there, in a cell, by an
  import and by the API (`file_not_taken`). Files such a field already holds
  stay, and go with a copy of their row.

- **A view of many fields finds one by its name**: past ten, the list where they
  are shown or hidden is searched, and "Show those found" and "Hide those found"
  act on them together.

- **A view takes the settings of another**, from its menu: the fields shown,
  the filter, the sort, the groups, the widths, the colours, the totals, each
  ticked or left. The view keeps its name and its links, where only a copy of
  the other could be made.

- **A sort puts empty cells first where you ask**: "A → Z, empty first" and
  "Z → A, empty first", in a view's sort and its groups, and `:empty_first`
  after a field in the API's `sort`. The rows left to fill come to the top; they
  stay last otherwise.

### Changed

- **Empty cells sort last both ways in every field**, unless you ask otherwise.
  Those of a field of files came first from the fewest files to the most; in a
  table of MySQL, MariaDB, SQL Server or Oracle, the rows whose links bring
  nothing came first from Z to A.

- **An address that `ADMIN_EMAILS` lists stays with its account** while it is
  listed: left free, it made an administrator of whoever signed up with it. What
  to do: take it out of `ADMIN_EMAILS` and restart before an administrator
  changes it (`address_listed`).

### Fixed

- **A rule on rows reads "today" where the instance is**, for everyone and for
  every way in: a page and the write that follows it hold to the same rows. A
  formula that refuses a row takes the hour of a date and time there too. **What to
  do** if a role is kept to rows by their date: choose the instance's time zone.

- **The history of a field's settings goes no further than its reader**: where
  they name other fields, as a formula's or a lookup's do, it is for those who
  see every field of the base's tables, as a button's already was.

- **A directory that changes an account's address ends the links mailed to the
  old one**, a password's reset among them.

- **An authenticator's code, or a backup code, is no longer spent** when the code
  by email it was given for could not leave: asked for again within the minute,
  or with no mail set up.

- **A row that holds files is duplicated with them.** "Duplicate row" was
  refused as soon as one of its fields held a file, and so was the row's own
  copy from its panel.

- **A table is duplicated as many times as you ask**: the second copy failed,
  the first having the name it was given. It is now "(copy 2)", and a name asked
  through the API that a table of the base has is refused at once. A base or a
  table whose name is long is duplicated too, and such a base restored, where
  each was refused as "Invalid job".

- **A table's copy opens on its first shared view**, where it took the settings
  of a personal one its owner had put before. A filter on a field the copy does
  not have no longer leaves it empty, and a row written in the copy while it
  fills no longer stops it.

- **A date an automation fills from a date and time is the day it was there**,
  in the field's own time zone, else in its schedule's or the instance's, where it
  was always UTC's; and a day it writes in a date and time is its midnight there.
  A schedule kept in UTC now says so beside the hours of its texts.

- **A button says why it did not run**: a row gone meanwhile, or more runs than
  a minute allows, was told as "Already running". Where several automations wait
  behind one button, none starts unless each has a place in its minute.

- **A button in a short row is drawn whole**, where its bottom was cut, and a
  screen reader says its words with its cell.

- **On a phone, a button grows with words that take two lines**, which left its
  frame in the longer languages; and the instance's health, the settings a
  deployment fixes and a formula's editor hold in the screen's width.

## 0.40.0 - 2026-12-29

**One thing to look at before upgrading from 0.39.0: a form whose fields already
name a link**, which only the API could do, begins to ask it on its public
links. Where it should not, take the link out of its fields first. Nothing else
to do by hand. Migrations 0020 to 0027, quick. What answers otherwise, and what
to do where it matters to you: the sorts of a client's tables already exposed, a
program that deletes a field or waits for an automation's answer, a
password-protected link open during the upgrade. Each is told below.

### Added

- **A row's comments are followed**: "Follow", over them, tells you of each one,
  whoever wrote it, without your having written there or been named. Only what
  you may read, and as you chose to be told of a reply (ADR 0257).

- **An automation, and each of its actions, says what it is there for**: a
  description, read under its name in the list and beside the action it
  explains.

- **A chart of columns, lines or areas draws two measures**: what was billed
  and the margin, by month. Two measures of one unit share a scale, side by
  side; two of different units each have their own, one above the other, over
  the same categories, and pointing at a category reads both. A widget too low
  for the two shows their values as a table.

- **An S3 store opened by the machine's role**, with no key to keep: on an
  instance, a task or a pod of AWS whose role opens the bucket, set
  `S3_CREDENTIALS=machine` and leave the two keys empty. Health says when the
  machine gives no role.
  ([Where files are kept](docs/operations.md#where-files-are-kept))

- **The command palette finds a base or a view by a word of its description**
  too, after those whose name matches, and shows the words it found.

- **Administration names the index a client's table lacks for the sorts of its
  views**, beside those it lacks for its links, with the statement to run, on
  PostgreSQL, MySQL, MariaDB and SQL Server. TableurDB makes none itself.
  ([Client databases](docs/sources.md))

- **An instance leaves its network through a proxy**: name it in
  `TABLEURDB_OUTBOUND_PROXY`, and webhooks, automations' calls, single sign-on,
  an S3 store, imports from a link and the release check go through it (ADR
  0260). ([Out through a proxy](docs/operations.md#out-through-a-proxy))

- **A public link for signed-in people only**, to a view, a form or a whole
  base (ADR 0261): it opens for whoever has an account on the instance, with or
  without a role on the base, and for nobody else. Each answer to such a form is
  recorded under the name of who sent it, which the form tells them first.
  **Administration › Security** can ask it of every public link.

- **A form asks for rows of another table**: which client, which slot, which
  products, one or several (ADR 0262). Tick the link among the form's fields.
  Whoever opens its public link searches those rows by their names and reads
  nothing else of them: those its author may share, among those the field's
  selection keeps. An address fills one by its id, `?prefill_client=<id>`. A
  new row of a table asks for its links too.
  ([Share a base](docs/guide.md#decide-who-sees-what))

- **A base makes its restore points by itself**, each day or each week, at the
  hour you choose, and keeps the last ones, 7 unless you say otherwise (ADR
  0263): in the base's settings, under **Restore points**. None is made when
  nothing has changed since the last. Those made by hand stay beside them. You
  are told when one could not be made. Each takes the room of the whole base in
  the files' store.
  ([Go back to an earlier state](docs/guide.md#go-back-to-an-earlier-state))

- **The REST API reads rows by a `POST` too**: `POST …/records/query` and
  `POST …/summary/query` take in a JSON body what `GET …/records` and
  `GET …/summary` take in their address, and answer the same. A long filter,
  percent-encoded in an address, was refused by the server or by a
  proxy before it.
  ([From a program](docs/guide.md#from-a-program))

- **A program and an assistant read and write comments** (ADR 0264): on a row or
  on one of its fields, as an answer in a thread, and to resolve one. Whoever
  the comment concerns is told, as of one written on the page. Three tools of
  the MCP server do the same.
  ([From a program](docs/guide.md#from-a-program))

- **The files of a view are downloaded at once**: "Download the view's files", in
  its "Data" menu, gives those of the rows it shows in one archive, each named
  after its row. They were opened and saved one by one. It asks the right to
  export, and is kept on the change trail as an export is.
  ([Import and export](docs/guide.md#import-and-export))

- **A view is set for you alone first**: "Set it for me alone", under the
  filter, the sort, the groups and the fields of a shared view. What you change
  stays on your screen until you save it for everyone, keep it in a copy, or go
  back to the saved view. Whoever may change a view moved it under the others as
  soon as they looked for a row with a filter.
  ([Choose a view](docs/guide.md#choose-a-view))

- **A dashboard is shared by a public link** (ADR 0265): "Share", on its page.
  Whoever has the link sees its metrics, its charts and its pivot tables, and
  chooses in its filters, with no account and no role; it opens no row and names
  nobody. The dialog says which widgets stay out of it, and why. It takes a
  password, an end, signed-in people only, and the sites that may embed it.
  ([Decide who sees what](docs/guide.md#decide-who-sees-what))

- **A row is completed by someone without an account** (ADR 0266): "Have it
  completed by a link…", in an open row's menu. The link opens a form of the
  table filled in with what the row holds, and the answer changes that row; it
  adds none. Only what was changed is written, and never over what someone else
  wrote meanwhile without saying so. It asks `rows.write`, `publish` and
  `data.export`, and takes a password, an end, and signed-in people only.
  ([Decide who sees what](docs/guide.md#decide-who-sees-what))
- **An automation sends each row the link that completes it** (ADR 0267): the
  action "Make a link to complete the row" makes one, and the mail, the message
  or the call after it writes `{{form_link}}`. "A form is submitted" now starts
  on an answer that completes a row too, when it is asked to. Whoever saves such
  an automation needs `rows.write`, `publish` and `data.export` on the table,
  and the form names the fields it asks: one that asks them all would ask those
  added later too. Links to a row leave its list 90 days after they ended.
  ([Run an automation](docs/guide.md#run-an-automation))

### Changed

- **A client's table sorted by a number, a date, or a date and time is read
  through the client's own index**, from the greatest as from the least, where
  the column is `NOT NULL` (ADR 0258): a page of 50 rows among 200,000 takes 1
  to 3 ms on PostgreSQL, MySQL, MariaDB and SQL Server, and took up to 49. Rows
  that hold the same value follow their key in the direction of the sort.
  **What to do:** "Refresh fields" once on the tables already exposed
  (**Administration › Sources › Tables**).

- **A field of money starts in the currency of the others**: the one most of
  the table's are in or, when it has none, most of the base's. It started in
  euros each time.

- **What uses a field is named before it is deleted**: the views and forms, the
  automations, the dashboards, the webhooks and the access rules that stop or
  change without it, and the fields that must let go of it first. For a program:
  a deletion held back by fields of tables its caller does not read alone is
  refused as `column_in_use_elsewhere`, and `column_in_use` names those they
  read.
- **A program finds the views of a table**: the list of a base's tables, by the
  REST API and by `list_tables`, gives each table's views, with the identifier
  that `view` takes. It was read in the address of a page until now.
- **A failed run of an automation is started again** from the list of its runs,
  on the same row: "Run again" says which steps had succeeded, and will be done
  once more.
- **An automation calls again what did not take its call** (ADR 0268): an
  address that answers 429 or 503, a mail server that says "not now", or one that
  is not reached is tried twice more, as long after as it asks and 30 seconds in
  all. One such answer stopped the run. Nothing is sent twice: a call that may
  have been taken is not made again. The run says how many times it tried, and
  how many of a mail's addresses were refused while the others had it. What to
  do: a program that waits for an automation's answer may get a 504 where it
  got a 500; the run goes on, and calling again would start another.
- **An automation is duplicated**: "Duplicate", beside it in the list, opens a
  new one with the same start and the same steps, to be changed before it is
  saved. It stays off until it is switched on. The values of its secrets are
  not copied.
- **A public link is changed without another address** (ADR 0259): "Change",
  beside a link you made, gives it another password or takes it off, moves its
  end, opens it again past that end, and says whether its data is copied and
  which sites embed it. A link had to be revoked, and another sent to everyone.
  Another password is asked at once of those who gave the last one, and the
  trail says when a link's password was given or taken off. What to do: nothing;
  whoever had a protected link open during the upgrade types its password once
  more.
- **A form whose fields already named a link begins to ask it**, on the public
  links it has: whoever holds one can then search the names of the rows it
  leads to. Only the API could name one there; the screen offered none. What to
  do: where such a form should not ask it, take the link out of its fields
  before the upgrade.
- **A search puts accents aside**: `societe` finds `Société`, and the other way
  round, in a view, in the list a link is chosen from, and by the API's
  `search`, on every engine; the words found are marked the same way. Until now
  `é` was found by `é` alone, but on MySQL and MariaDB. `strasse` finds `Straße`
  too, and `coeur` finds `cœur`, but on MySQL and MariaDB, which compare letter
  by letter. A filter still compares as it did. In a long text of Oracle
  (`CLOB`), and in a client's PostgreSQL whose database is not in UTF-8, the
  accents still count.
- **A search finds each of its words in any field**: `dupont paris` finds the
  row whose name holds one and whose town the other, in a view, in the list a
  link is chosen from, in the palette, and by the API's `search`. It was looked
  for whole in each field. Words between quotes are still found together, and
  so are more than five. Every word found is marked in the cells, choices
  included. A date is found from four characters on (`2026`, `12-24`): the 11
  of `Task 11` was in every day of November.

### Fixed

- **Digits stay text in Safari on a phone.** It turned a reference, an amount
  or a field's name that looks like a telephone number into a link to call.
  A telephone field is now such a link itself, in every browser.

- **A button on a client's table runs its automations.** Every press was
  refused, as if the row had no key.

- **On Oracle, a table is read whose link leads to rows named by a long text**
  (`CLOB`, `NCLOB`). Every page of it failed, "Source query failed".

- **The values at the ends of a chart's columns no longer stand one on
  another** on a phone or in a narrow widget: they are written while they fit.
  Pointing at a column tells its value, and so does the table of values.

- **A page the browser translates shows what changes on it.** Once Chrome, Edge
  or another had translated a page, a cell went on showing the value of before
  after another was saved, a count of rows stayed at the last one, and a page
  could stop on an error. What a chart draws is left untranslated.

- **Someone who left a base is still named in it.** The rows they added or
  were in charge of showed "?" in the grid, a chart and a print, an account's
  identifier in an exported file and nothing in an automation's message. Each
  says their name, as a row's history does. A cell that names them beside
  others can be changed again, and they can be taken out of it; no other cell
  takes them.

- **An account's page in Administration stays still while it is read**: its
  attributes, its rights of the day and what it did came one after the other,
  and pushed down the links under them as one was pressed.
- **Administration counts the links to a whole base** among a base's ways out:
  its list of bases said none where a base had only that one.
- **A read given up at once stops in the database too.** One left in the first
  instants, before it had begun there, went on to its end or its time limit and
  held its connection. An export given up as its file was being finished left
  that file in the server's temporary folder until the next start.
- **A backup by `scripts/backup.sh` has a folder of its own.** Two begun in the
  same second shared one: the second wrote over the first's files, and removed
  them if it stopped. The backups the instance makes itself never did.

## 0.39.0 - 2026-12-28

**Nothing to do by hand before upgrading from 0.38.0.** Migrations 0016 to
0019, quick. What answers otherwise, and what to do where it matters to you: a
field added with a default, a form's required field that has one, a program that
answers a form, the addresses the change trail keeps, and two kinds of install,
one with its own RustFS 1.1.0, one without a container. Each is told below,
with its **What to do**.

### Added

- **A field gives new rows a value**, set in its dialog under "Default value": a
  text, a number, a ticked box, an option. A date takes the day the row is
  added, a date and time the moment, a collaborator whoever adds the row
  (ADR 0254). Every way of adding a row gives them: the grid, a form, an
  import, the API, an automation. The window of a new row opens on them, and
  on what the view's filter gives.

- **An option is added to a list from the cell that lacks it**: type it and
  choose "Create". A paste that holds options the list does not have asks
  first, then makes them all and pastes, or pastes the rest. For whoever may
  change the table's fields. Two people who add one at the same time both keep
  theirs.

- **Change a field in every ticked row**: "Change a field", over the grid,
  gives them all one value, or empties it, in one step to undo. Rows that
  cannot change are counted and left as they are.
- **Shift ticks every row between two boxes**, in the grid's margin, those not
  read yet included.

- **A column takes the width of what it shows** with a double click on its
  edge, as in a spreadsheet, or by "Fit the width to the content" in its
  field's menu; "Fit every column to its content", under it, does so for the
  whole grid. A long text is held to 600 pixels.

- **A grouped grid tells the figures of each group**, at every level: the sum,
  the average or the count chosen under a field is also in each group's header,
  under that field, over all its rows, folded or not. On a phone the header
  lists them, and a print carries them. A median stays that of the whole view.

- **A row is added to a group, and carried to another**, in a grid and a
  gallery: "+" in a group's header adds a row that holds the group's values,
  and a row dropped on a header, or beside a row of another group, takes
  theirs. Not where a group is made by a formula, a link to several rows, or a
  field you may not change.

- **A gallery groups its cards**, as a grid does its rows: up to five fields
  ("Group"), a header with its count for each value, folded and unfolded by a
  click. A print and a file follow the same groups.

- **A grouped view's public link tells its groups**, a grid's and a gallery's:
  each header with how many rows it holds, folded and unfolded at a click. The
  link gave the rows in a plain list. A visitor who sorts by a field the rows
  are grouped by turns its groups. A level whose field the link does not show
  is left out, as are people, whom a link never names, and the steps of a
  status circuit. Groups that take too long to count are left out too, and the
  rows still come.

- **A kanban's columns are people, or the rows of another table**: "Columns by"
  takes a field of one person and a link to one row, where it took a single
  select alone. A card dropped in a column is that person's, or is linked to
  that row, and one added there is from the start. In a client's database, a
  foreign key makes the columns. A public link draws the board of a link, and
  lists the rows of a board of people, whom it never names. A kanban draws 200
  columns, those that hold cards first.

- **A calendar shows a week or a day as well as a month** ("Scale", in its bar;
  the view keeps it, and a visitor to its link may choose another). For a date
  and time, the hours run down the page: a row lasts from one to the other, rows
  of one moment stand side by side, and one dropped along the hours starts
  there and lasts as long. An hour pressed twice takes a new row.

- **A date and time field may keep a time zone of its own, chosen in its
  dialog.** Everyone then sees and types it there. Only the API could set it.

- **A filter on a date and time counts hours and minutes from now**: "is within
  the past 30 minutes", "is before now", "is before 2 hours ago". It counted
  days alone. The API takes `{"mode": "past_minutes", "minutes": 30}`.

- **A long text can be drawn with its formatting**: choose "Formatted text
  (Markdown)" under "Display" in its field. An expanded row then draws titles,
  bold and italics, lists, tasks, quotes, tables, code and links; a cell, a
  card and a printed page show the text without its marks. The text itself is
  not changed: the editor, a copy, an export and the API give it as typed. HTML
  is shown as text and a picture is never fetched. A rich text brought from
  Airtable is formatted at once.

- **A comment can be on one cell**: from the cell's menu, with Shift F2, or
  beside the field in the row's panel. The cell is marked while the thread is
  open, and only those who may see the field read it.
- **A cell has its history**, from its menu: what one field held, who changed
  it and when, without the row's other changes.

- **A base shows its tables and their links as a diagram**, a client's database
  included: every table or one and those around it, with the fields that link
  them or every field, and the same links told in words below. Open "Tables and
  links" from the base's page, its menu, or the search.

- **A funnel on a dashboard**: a chart's new style draws the options of a
  single select, or the states of a circuit, as steps. Each says how many rows
  reached it, or a field's sum over them, and what part that is of the step
  before and of the first. Leave out, with a view's filter, the rows that left
  the path.

- **A dashboard's filters**: while editing it, "Filters" sets a field for
  several tables at once, such as the due date of tasks and the date of orders.
  Whoever reads the dashboard then chooses a period, options, people, linked
  rows, a box or a text above the widgets, and every widget of those tables
  follows. The choice is theirs alone, and stands in the page's address: send
  it, and it shows the same. A widget that a choice does not reach says so.

- **An automation calls another**: what several do alike is written once, in one
  that starts when "Another automation calls it". It runs about the same row, or
  each row of a loop, with its own author's access.
- **An automation answers the program that called its address**, with a status
  and a text of your own ("Answer the call"): the program waits for it, 30
  seconds at most. An address without an answer says 202 as before.

- **An automation starts when a single select goes from one option to another**,
  "Done" back to "To do" for one: each side takes one option, several, any, or
  none at all. One that watches changes can start on a row created too. Not on a
  client's table, whose changes are not kept value by value.
- **An automation runs every 5, 10, 15, 20 or 30 minutes, on working days, or
  once a month**, on a day of your choice or the last.

- **An automation starts when a row is commented on, or a thread resolved**, on
  the row or on one of its cells. Its texts have what is said, who said it, and
  the field: a message to a team's channel for one.
- **A webhook hears comments too**: `comment` for one added, a reply included,
  and `comment_resolved`. What is said goes only with the row's values, and
  nothing goes of a field or a row its maker may not read.

- **An answer begun on a public form is no longer lost** when its page is read
  again or left by mistake: it waits in the visitor's tab, for 30 minutes after
  its last change. The form's settings can have it kept on their device for seven
  days instead ("Keep an answer begun on the visitor's device"), off unless you
  tick it, as the next person to use the device could read it. The visitor is
  told, and "Start over" erases it. Files are chosen again (ADR 0256).

- **A program sends a creation again without making it twice**: named with an
  `Idempotency-Key` of its choice on `POST …/records`, it is answered the rows
  of the first time for a day, in a client's table as in TableurDB's own.

- **REST API and MCP: a write can be undone** (ADR 0255). Creating, updating,
  saving by key and deleting now answer `change`; send it to
  `POST /tables/{table}/changes/{change}/undo`, or to the tool `undo_change`,
  and the records take their values back, go to the trash or come back from it,
  all of them or none. Refused once someone has changed what the write left, and
  known to nobody but the account that made it. Not on a client's table.

- **The page of a source's tables names the indexes its links lack**, with the
  statement to hand to the database's administrator, on PostgreSQL, SQL Server
  and Oracle: without one, finding the rows of a link reads the whole table.
  TableurDB changes nothing in the client's database.

### Changed

- **A range dragged on goes on with its dates and its numbered names**: two
  Mondays with the next ones, 31 January and 28 February with 31 March, 9:00
  and 9:30 with 10:00, `INV-009` and `INV-010` with `INV-011`. They were
  repeated; numbers alone went on.

- **A grid stays on the row chosen in a search once the search is cleared**:
  it is shown among the rows around it, its cell still chosen. A search in
  which nothing was chosen leads back to where one was, as before.

- **Two rows of the same name can be told apart when one is linked**: under
  each name the list shows the first three fields of its table that say
  something in a few words (a city, a company, a date), and the search finds a
  row by them too. Rows whose name matches still come first. A field hidden
  from whoever picks is neither shown nor searched.

- **A field added with a default leaves the rows already there as they are.**
  They were all filled, without an entry in the change trail. **What to do:**
  nothing in the app, where no dialog offered it. A program that adds a field
  with a `defaultValue` and counts on the rows there holding it writes them
  itself.
- **A form no longer forces a required field that has a default** on whoever
  answers it. Left empty or out of the form, it takes its default, unless that
  is a day its own limits refuse. Tick it as required in the form to ask for it
  all the same.

- **Shift F2 comments on the cell**, where it opened the row: Space and Shift
  Enter still do.

- **A read nobody waits for any more stops in the database**, TableurDB's or a
  client's: a tab closed, a search or a filter changed before its answer, a
  call to the API given up. A count or a sort of a large table went on to its
  end, up to its time limit, and held its connection from those who waited. A
  write goes to its end as before.

- **A large table of a client's database opens a row without reading all the
  others.** A row opened, read again after a change or named by a link was
  looked for by the text of its key, which no index serves; it is looked for by
  the key itself. On 500,000 rows of PostgreSQL, a row takes 0.2 ms where it
  took 24, a hundred rows 0.6 ms where they took 315.

- **A page of a MySQL table with links, lookups or rollups no longer reads the
  whole table**: 2 ms where it took 294 on 200,000 rows, and 9 where a page
  far down took 354. A sort by the link itself still reads them all.

- **Filtering, or searching, by a link no longer makes every row's list of
  links first**: 0.3 ms where it took 900 on the same rows, for the rows linked
  to one other. "Is empty" on a link is quicker too, on TableurDB's own tables
  as on a client's. **What to do:** on PostgreSQL, SQL Server and Oracle, have
  the indexes made that Administration › Sources › Tables names.

- **An install without a container makes its own backups**, as a Compose
  stack does: the unit `tableurdb-backup`, the account `tableurdb_backup`,
  Administration's schedule and "Back up now". **What to do** when you
  update such an install, once its new units are in place: make the group
  `tableurdb_files`, the account and the role as the guide ("Without a
  container") now says, install `systemd/backup.env.example`, let the group
  read what is kept already (`chmod -R g+rX /var/lib/tableurdb`), and start
  both units. A `pg_dump` of your own, then
  `tableurdb backups record`, still tells the instance of a backup made
  by other means.

- **The object store the stack can run is RustFS 1.1.0.** It keeps files as
  1.0.7 did. **What to do:** nothing with the stack's own composition. If yours
  names RustFS 1.1.0 already, update TableurDB: the backups of an earlier
  version stop on a file this one keeps for itself.

- **The operations guide names the three ways to install**: Compose,
  Podman, and a systemd service on Linux with no container engine. Using
  TableurDB still needs only a browser.

- **A public form no longer drops an answer without a word.** A field may be
  hidden by its condition between the moment it is answered and the moment the
  form is sent: the form names it, and is sent again without it. A program that
  sends answers to a form gets `form_field_hidden` for a value given to such a
  field, and is taken as before when it gives none.

- **The change trail keeps no more of a chat's address than its host, nor what
  follows the `?` of the address a file is read from.** Whoever has a chat's
  address writes in the channel, and the other may hold a key. **What to do:**
  the entries written before stay as they are: where the trail is read by more
  people than the automations, make those addresses anew.

### Fixed

- **A field that keeps its own time zone has its days counted there.** Its cell
  showed 30 June at 23:30 in New York while a filter on 30 June, a group, a
  chart, a calendar, a rule of colour or a form's condition took it for 1 July
  for a reader in Paris. **What to do:** nothing, unless a filter was written a
  day off to make up for it.
- **A timeline draws a date and time on the day it falls on**: its bar began at
  the hour of UTC, across two days.

- **A calendar left open overnight shows the new day as today.** It went on
  marking the day before until the page was drawn again.

- **Rows grouped by a field their view hides are named as that field is
  shown**: a person by their name, where the header gave their identifier, a
  box by yes or no, an option with its colour.

- **Two linked rows of one name make two groups**, folded and counted apart, in
  a grouped grid, a gallery and a print: they were taken for one.
- **A figure of each group over a list field answers on a MySQL table** (what a
  lookup brings, the rows of a link), on a kanban and in the API's summary: it
  was refused as if the table had changed.

- **A grouped grid keeps its lines together when a row changes group**: a
  header took the height of the row before it, and left a gap below.
- **A card dropped in another column of a kanban is put back by one undo**, in
  its column and at its place: two were needed, and it came back after the
  cards it had stood before.

- **A card added to the column without a value stays there**, where the field's
  default put it in another.

- A ticked row that leaves the view (its value changed, someone deleted it) is
  no longer counted, copied or deleted with the others.

- **`1,5E+03` is read as a number**, as a spreadsheet in French or German
  shows and copies a large one, and so are the losses accounts write
  `(1,234.50)` or `1.234,50-`. They were refused.

- **A search in a grid begins with no cell chosen**: the one chosen before it
  stayed at its place, on whichever row the search put there.

- **A grid of a MySQL table grouped by two fields or more gives each group
  once.** A group of the first field could come several times, each with a part
  of its rows and of their count.

- **A form read in a page the browser translates takes a choice of a list**:
  it sent the translated word, which the field refused, and a field shown on
  that choice never appeared.

- **A row opened from a public link shows its long texts whole**, where it cut
  them at the third line.

- **What was said of a deleted row goes once nothing can bring it back**: where
  the change trail is kept for a time, the comments on such a row and the
  changes proposed to it stayed in the database, and nobody could read or
  delete them.

- **A widget whose field was deleted for good says its field is gone**, even
  once another field is made under the same name: it drew that one's values
  under the title of the first.

- **Every automation due at one time starts in that minute**: twenty at most
  did, and those left waited for the minutes after.

- **An automation that waits for a condition and sends values out no longer
  counts as an undeclared permission** in the log and the metrics: it ran, and
  was reported each time.

- **A write that a client's PostgreSQL or Oracle refuses as it commits**, a
  deferred key for one, is told as refused, by its rule. It was left as a write
  whose end nobody knew.

- **A version put back from a row's history keeps every digit of a JSON
  document's numbers.** One of more than some fifteen digits came back rounded.

- **Backups are encrypted to the keys `age-keygen` makes today**, which start
  with `age1pq1` since age 1.4: Administration and the backup service refused
  them. The short keys of before still serve.

## 0.38.0 - 2026-12-27

**Nothing to do by hand before upgrading from 0.37.0.** Migrations 0013 to
0015, quick. What answers otherwise, and what to do where it matters to you:
some formulas over dates and zeros, a field added since on a public link, a
name two people share, a link changed from its other side. Each is told below,
with its **What to do**.

### Added

- **A calendar and a timeline say how many rows have no date**, and list them
  beside the days: drop one on a day to give it that date, or open it. They
  were on no day, and nothing said they were there.
- **A date counts in days in a formula**: `{Start} + 30` is thirty days later,
  and `{End} - {Start}` the days between the two. Both were blank.
- **A kanban tells figures at the head of each column**: a sum, an average or a
  count of the fields you choose ("Figures"), over every row of the column and
  not only the cards read, and kept with the view.
- **The rows a link names open in their own table, alone**: from the arrow
  beside the field in a row's panel, or a cell's menu. Its views, figures,
  files and prints are then of these rows, a row added there is linked to the
  same one, and the address can be shared.

### Changed

- **Under single sign-on alone, the sign-in page leads with the organization's
  button.** Administrators unfold the password form from a link below it.
- **Contributors submit, validators approve and reject**, in the circuits
  shipped with the product: they could take no step until an owner named them.
  A table keeps the circuit it has; name them there on its page ("Status
  circuit"). Locking, signing and unlocking stay the owners'.
- **A formula is read as it is pasted**: curly quotes, `×` `÷` `−` `≠` `≤`
  `≥`, a quote written twice inside a text, and nine more names spreadsheets
  use (`REGEXMATCH`, `TRUNC`, `ARRAYJOIN`, `ENCODEURL`…).
- A formula refused says what is out of place, which unit is unknown, and how
  the function is called.
- **The change trail no longer keeps what follows the `?` in the address of an
  automation's call**, as it already did not for a webhook: a key is often
  there. Entries written before stay as they are.
- **A `tableurdb` command asked wrongly is answered its fault and its own
  usage**, where every command's followed; `database prepare` says whose address
  it needs when the role may not change the tables.

### Fixed

- **The image carries Node.js 26.15.1**, with the security corrections Node.js
  published in 26.15.0, some of them in the HTTP/2 and TLS the instance serves
  its pages with. It carried 26.13.1. Installed without a container: update
  Node.js on the machine too.
- **A link has the same rights on both of its sides**: whoever may write the
  field that made it, by their role on its table and by its rules, changes it
  from either table; for the others it is read-only from both. **What to do:**
  where someone is to change a link from its other side, let them write the
  field that made it too.
- **A file long to send no longer takes away the ones added meanwhile**: sent
  to a cell while someone else put a file there, it replaced theirs. It joins
  what the cell holds once it has arrived.
- **Enter chooses the word being composed** in Japanese, Chinese or Korean, and
  Escape drops it: they ended the edit of the cell, closed a list, or picked
  the person offered in a comment.
- **Months, years, weeks and days in a formula go by the reader's clock**,
  where they went by UTC's: in Paris, the first of February to the first of
  March gave no month, a month added near midnight could fall a day off, and a
  day added across the night the clocks change moved the time by an hour.
  **What to do:** nothing; a formula that counted
  days between two times may give one more or one less around such a night.
  For the time that went by, ask for `"hours"`.
- **A row refused for one of its links leaves nothing behind**: webhooks and
  automations heard of it, and it waited in the table's trash. A new row and its
  links are now written, and told, together.
- **On an Oracle database, a time in the hour the clocks skip no longer stops
  the whole page**: it is read in the hour that follows, as on the others.
- **A table of a client's database opens whatever dates it holds**: with a
  source set to a time zone, one row dated `0001-01-01` or `9999-12-31`, which
  many programs write for "none" and "never", stopped every page on SQL Server
  or Oracle, and read as another year elsewhere. A time a zone would take out
  of the years 1 to 9999 stops at their first or last instant. The filter "is
  9999-12-31" finds its rows on every engine, and a formula that goes back
  before the year 1 is blank on MySQL too.
- **A formula that writes several computed dates as text prepares faster on
  Oracle and SQL Server**: each date is written once in the statement, not once
  for each part of its format.
- **The figures under a grid are those of the rows on the screen.** With a
  filter of your own, on a view you may not change, they stayed those of the
  view's filter.
- **A state or a step given another name shows that name** everywhere, and a
  public link, a chart and a pivot table say a state by its name, in its
  circuit's order, where they gave its key.
- **Taking another circuit while rows are sealed** says that the circuit keeps
  their state, and puts it back, where it offered a move that is always
  refused.
- In the formula editor, Escape closes the list of completions and no longer
  asks to discard the field; a completion chosen before `(` or inside `{…}`
  leaves a formula that reads.
- **Putting back an earlier address of a webhook no longer takes its key
  away.** The change trail keeps an address without what follows its `?`; it
  now says so (`?…`), and such an address is shown, not offered back (ADR
  0244).
- **A formula no longer takes a zero for a blank**: `{Stock} = BLANK()` was
  true of a stock of zero. It asks what `IS_BLANK({Stock})` asks. **What to
  do:** where a formula, a rule of rows or a check compares a number to
  `BLANK()` and meant zero too, write `OR({Stock} = BLANK(), {Stock} = 0)`.
- **A shorter session, chosen in Administration, holds for the sessions
  already open**, as its page says: the idle time counts from the change, and
  a session older than its lifetime ends. They kept the end they had, up to
  eight hours.
- **A field added to a table is no longer shown at once by the public links
  its views have.** A link shows the fields the table had when it was made; the
  sharing dialog names those added since and has them shown. The links there
  are keep what they show. **What to do:** after adding a field meant for a
  link's readers, open "Share view" and choose "Show them".
- **An account an identity provider removes (SCIM `DELETE`) loses its API
  tokens and its applications**, as one it deactivates does. They worked again
  if the provider created the account again.
- **Single sign-on brings a person back to the page they were going to**: the
  link of a table, an invitation, an application's consent page. OpenID
  Connect, SAML and GitHub all ended on the home page.
- **An application whose request to authorize cannot be served is told at
  once**: another response type than `code`, another challenge method than
  S256 or a malformed challenge goes back to it with
  `unsupported_response_type` or `invalid_request`, before anyone is asked to
  allow it.
- **The n8n node tells what the instance refused**, in its words and with its
  code, in place of n8n's general sentence. When the workflow goes on after an
  error, the item holds `error` (the code) and `message` (the sentence), and
  goes to the node's error output when there is one.
- **An amount is read in any currency**, typed, pasted or imported: `US$1,234.50`,
  `1 234,50 CHF`, `1 235 F CFA`, `1'234.50`. Only `€`, `$`, `£` and `¥` were, and
  an amount copied from the grid in another currency was refused where it was
  pasted. `12€50` is refused, where it was read as 1250.
- **A file a spreadsheet saves as "Unicode text" (UTF-16) is imported**, where
  it was refused.
- **Spaces no longer answer a field a form requires.**
- **The comments of a deleted row are no longer read**: they come back with it
  from the trash.
- **A refused request names its field in the Administration API too**, and a
  key that is not taken is named everywhere (REST, Administration, MCP):
  `detail` holds `displayname` where `displayName` was meant.
- **A sender that is not one address is refused when the email settings are
  saved**, with what to write. It was called verified, and every mail failed
  or left from an address nobody holds. A name with a comma in it stays whole.
- **The owners of a base an administrator puts in the trash are told**, in the
  app and by mail: who did it, and until which day they can restore it.
- **"Find a setting" finds a setting of Administration by its own name**,
  there and in the command palette, and opens its page at the setting. Each
  setting has an address that can be sent to someone.
- **A browser tab open on one account, group, base, source or review says
  which.**
- Administration: "Rights at the end of this day" stops at today. It answered
  for a day to come with today's roles, in the CSV too.
- **A name two people share no longer stands for the first of them**, pasted in
  a field of people, imported, sent by the API or written by an automation: the
  value is refused and says why. **What to do:** choose the person in the list,
  or send their identifier.
- **An invitation is sent in nobody's name when that name holds a web address**,
  which a mail reader would make a link of.
- **A new password is another one**: the current one, given again, is refused.
- **The trace collector's headers have a label of their own** in
  Administration: it led to the webhook channel's field, on the same page.
- **The app's pages come at once while the database says nothing**, where each
  waited more than thirty seconds; the limits set in Administration hold
  meanwhile, and `/metrics` answers within four seconds. A page opened then
  says that the server is slow to answer.
- **Without a container, a `tableurdb` command runs from any folder**, root's
  own included, where it stopped on an error. Copy `systemd/tableurdb` to
  `/usr/local/bin` again, as the guide's update does.
- **A person with a table open in two tabs stays shown to the others when one
  is closed**, and stops being shown on a cell as soon as they go to another
  table. Someone who opens a table is shown at once, where it took up to
  fifteen seconds.
- **A double click on "Add a row" adds one row**, where it left an empty one
  behind.
- **From the keyboard**: Down in a table without rows goes to the line that
  adds one; a table added from the sidebar no longer leaves the keyboard on a
  button out of sight; each menu of the sidebar says of which base, folder or
  table it is.
- A long word no longer runs over the settings beside it, and a "Remove"
  button is found by voice in every language.
- **An automation no longer fails on a long text that holds an emoji**: a
  message, an error or a name kept shorter than it was written could be cut in
  the middle of one, and the database refused it. The same cut names a copied
  table, a sheet, an uploaded file or a line of an import's report.

## 0.37.0 - 2026-12-27

**Nothing to do by hand before upgrading from 0.36.0.** One migration, quick.
A program that calls the REST API or MCP is refused where it used to be
answered beside its question: a condition with no value (`invalid_filter`), an
eleventh field in a sort, a `next` sent with another table or another sort
(`invalid_query`), a link from the other table outside what its field offers
(`row_outside_selection`), a filter on a field its caller may not read
(`unknown_column`), and, under `typecast`, a value past its field's rule by the
rule's own code. An empty file is refused by a code of its own
(`attachment_empty`, 400). Each is told below.

### Added

- **How many shares a chart draws** is chosen, as for any other chart: the
  largest, the rest being one more, "Others".
- **The address an automation calls takes the row's values**, in its path and
  its query: `https://example.org/orders/{{record_id}}`. Each goes there
  encoded, as one part of it, never in the host. A value that is empty in the
  path, or that would call another address (`..`), stops the run, which names
  the field (`address_value`). Such a key was sent as it is written.
- **REST API and MCP: counts, sums, means and extremes by group** (ADR 0243).
  `GET /api/v1/tables/{tableId}/summary`, and the tool `summarize_records`,
  answer how many and how much, by state, by month, by client or in all, over
  every row that matches: a program read them all, a thousand a page, and
  added them up itself. One or two fields make the groups (`due:month`), up to
  ten figures are told of each (`count_all,sum:amount`), and either orders
  them. The rows and the fields are those the caller reads.

### Changed

- **A job cut by a restart goes on by itself** (ADR 0242): an export, a copy,
  a restore, a restore point, or an import that can be taken up goes back on
  the queue once the instance is back, where it was said to have failed and its
  author had to start it again. Three runs in all, so that a job which ends its
  own process stops ending it. A field's conversion still waits for its author.
- **A field is deleted from its own window too**, beside its API key: a phone
  draws no header, and had no way to.
- **A table keeps a field that can name its rows.** The last text, number,
  date… of a table could be deleted, and a table be made of checkboxes alone:
  links to it then showed the rows' identifiers. Both are refused
  (`primary_field_needed`), as the conversion of that field was. Deleting or
  converting the primary field now says which one takes its place, and "Undo"
  gives it back.
- **Several rows given to someone in one gesture are told once.** A list
  pasted over a field of people sent a notice and a mail for each row. One
  row is named and opened as before; several are counted, and their notice
  opens the table.
- **A person is told of the role they are given** on a base or on one of its
  tables, by whoever gives it, under the kind of notice "Role given to you, or
  on a base you own".
- **A mail and a digest say who did it**: "Ada mentioned you in "Cases"",
  as the bell did. The bell and the home page name the row under each notice
  of one, for a reader who still reads it, on the tables TableurDB keeps.
- **REST API and MCP:** a refused value says its field. `field` is its name,
  beside `detail`, which is the rule for a value past one (`0 – 130`): with
  two fields under the same bounds, nothing said which. Under `typecast`, a
  value past its field's rule or read two ways answers the rule's own code
  (`value_out_of_range`, `value_too_long`, `value_mismatch`,
  `ambiguous_number`), as it does without: it was `invalid_cell` for all.
  A program that looks for `invalid_cell` there takes these in.
- **A write that changes nothing is told to nobody.** A row saved with the
  values it already held called its table's webhooks (`changed` was empty) and
  ran its automations on "A row is updated", on a client's table too: two
  programs that write to each other never stopped answering. The trail takes no
  line of it either: a program that sends the same rows every minute grew it by
  a copy of each. One migration, quick.
- **REST API:** a list's `sort` takes ten fields, as a view does, and more
  are refused (`invalid_query`). It took five and left the rest out without
  a word, a field that does not exist included.
- **A sorted or grouped view is written to a file, printed or read whole many
  times faster**: its rows are put in order once, where they were for each
  thousand of them.
- **On a phone, a view's own choices wait with its settings.** The field a
  kanban stacks by, a calendar's dates, a timeline's scale, a map's latitude
  took up to four lines above the rows. They unfold with the bar's settings
  button, as the fields, the sort and the colours do.
- **On a phone, the search of a view takes the whole line** while you type in
  it: it showed three letters.
- **What an automation, a view, a widget, a field or a webhook was before is
  told in words** under "Earlier versions": "On a schedule", "Every day", a
  table and a field by their names, where it gave the settings' own keys and
  identifiers.
- **REST API and MCP:** a list's `filter` with a condition that has no value
  is refused (`invalid_filter`, naming the field). It was left out, and the
  list answered every record. `{"op": "is_empty"}` asks for the empty ones.
- **REST API and MCP:** a page's `next` is good for the table and the sort
  that gave it. Sent back with another, it is refused (`invalid_query`): it
  went on at a count, in an order where that count meant nothing. A program
  in the middle of a list when the instance is updated starts it again.
- **MCP:** a tool's `filter` is taken as an object too, not only as a text
  that holds it, as models often write it.
- **An empty file is refused for what it is** (`attachment_empty`, 400), in a
  cell, a form and the REST API. It was said to be too large (413).
- **The address an account leaves is told**, when someone changes it in
  Administration, that it is no longer the account's own. Nobody was, and every
  later mail went to the new one.

### Fixed

- **A chart or a pivot table over a field whose key is `k0`, `k1` or `s0`**
  answers its figures. A field labelled "K1" is given such a key, and every
  chart that measured it or grouped by it showed an internal error.
- **A link field limited to some rows is held from the other table too.** On
  TableurDB's own tables, a link added from the field that shows it on the
  linked table took any row, though the picker, the API and an import
  refused it from the limited field. It is now refused
  (`row_outside_selection`) unless the row, as the write leaves it, is among
  those the field offers. The links already there stay.
- A JSON field given a number with an exponent wrote it out in the database
  only: `1e131072` answered an internal error, and `1e20000` was kept, longer
  than the field takes, in a cell nobody could then change. The number is
  written out as it is checked (`1.50e3` is `1500`), and one too long, or that
  the database does not hold, is refused as any value that does not fit.
- **An automation without a row no longer takes texts that read one.** On a
  schedule, or when its address is called, `{{title}}`, `{{record_id}}` and
  `{{record_url}}` were offered under the actions and left a hole in what was
  sent. Saving one is now refused with the name nothing gives, and so is
  `{{record_url}}` once the row is deleted. A loop lists the values of the rows
  it goes through. Automations saved before run as they did.
- An automation's time was cut on a phone set to a 12-hour clock: "09:00 A".
- **`tableurdb trail verify` fails on a file that holds no batch**: it answered
  that nothing was rewritten, and `0`, having checked nothing. A job that
  verifies the wrong file every night now says so. An event of a batch that is
  missing is no longer said never to have been sent.
- A required field with a default refused a new row that said nothing of it,
  and the grid asked for it. The row takes the default; one that says the
  field is empty is still refused.
- A view grouped by a checkbox showed the boxes never checked and those
  unchecked as two groups, and so did a chart and a pivot table. They are
  one, as a filter finds them.
- **A row duplicated from its panel opens on its copy**, and says so. The
  panel stayed on the row copied: on a phone, which it covers, nothing told
  that a copy had been made.
- A change proposed to a row is declined by who could accept it: someone who
  is not shown one of its fields, or may only read it, closed it for everyone
  through the API. The page never offered it to them.
- **A row's panel no longer draws its pencil over the end of a value**, on a
  link in particular, and an editor hides the value it replaces: a web address
  of two lines stood out under it.
- **A calendar holds in the narrowest phone.** Its days are named by their
  first letter there, where Portuguese ran each into the next and pushed the
  page sideways, and a month's name keeps its small words small ("Dezembro de
  2026").
- **A base muted is quiet whole**: roles given on it and owners named still
  came. An administrator opening it is still told by mail, as always.
- Converting a field of several choices counted the rows where nothing is chosen
  among the values it would clear.
- **A digest leaves out a row that a rule now keeps from its reader**, as it
  did a table no longer theirs.
- The notice of an account locked, and its mail, open that account's page.
- **"In an emergency" is read on a phone**: each button covered the text that
  says what it does.
- A field of several people sorted a cell that was emptied first, and one
  never filled last. Both are last.
- **A webhook that sends values leaves out the fields its maker may not see.**
  They came as `null`, which a program that copies the row takes for a value
  to empty. A field that is empty still comes as `null`.
- A webhook turned off after ten failures says so once in the bell and by
  mail, and no longer once more for each call that was still on its way.
- An accented value in a webhook's or an automation's own header reaches the
  other end as it was typed.
- Administration's list of webhooks names one that was given no name by the
  host it calls, there and in the question that switches it off; its list of
  deliveries that failed calls their events as the base does.
- On a phone, a webhook's name and address have a line of their own: two
  letters of them were left beside its buttons.
- **A field of a client's table could not be changed**: its label, its
  description, its options or "require a reason" ended in an error once the
  table took writes. They are TableurDB's own and change there; the client's
  table is never altered. Renaming an option of such a field is refused with
  what to do instead (`external_option_kept`): the rows keep the option they
  hold.
- **A chart of more groups than a read holds gave wrong figures without a
  word**: months in series by a thousand customers lacked customers in some
  months, and later months altogether; the "largest value first" of three
  thousand customers was the largest of the first two thousand by name; what
  was not drawn was counted among those read. The database that holds the
  rows now weighs every group before any is left out, adds up the series
  past the seventh, and counts the rest.
- Shares of the total were shares of the forty categories drawn, the first
  of the alphabet. They are the largest, each of the whole, and what is not
  drawn is one share, "Others".
- A chart of dates drew the oldest forty, and a pivot table's columns the
  oldest fifty: they keep the latest, in the order of time.
- A chart by a number field put "1.5" before "1.25" and "-1.5" before
  "-20": numbers follow their value.
- A dashboard given a name another one of its base has was refused with
  "Duplicate values prevent uniqueness": the refusal says a dashboard
  already has this name (`dashboard_already_exists`, 409, where the API
  answered `duplicate_values`, 400).
- The value written at the end of a chart's line was cut by the edge.
- "Earlier", beside "Move earlier" in a widget's menu and in a view's, is
  now "Earlier versions", which is what it opens.
- **A base's activity names a field deleted for good** only to those no rule
  kept a field from, and who are not limited to some shared views, as a row's
  history does.
- On SQL Server, a write that a client's `INSTEAD OF` trigger set aside was
  told as saved: it is refused (`source_write_ignored`), whatever options the
  account's sessions have. A write waits for a row another session holds for
  as long as on the other engines, then says so.
- A row kept in the trash because another took its unique value is refused with
  the field's name (`value_duplicate`), as any other write; it was told by an
  index's. One brought back by two people at once is `unknown_row` for the
  second.
- Restoring a table, a field or a view asks who calls first: an account with no
  role there is answered as for an id that names nothing.
- On SQL Server, a formula that multiplies or adds two whole numbers past two
  thousand million failed the whole page: it is computed as a decimal. The
  figures "Empty", "Filled" and "Unique" of a link, or of the values a lookup
  brings, failed: they are counted. A sum of whole numbers is written without
  ten zeros after its point.
- **A new base, or a new workspace, asked by an account that still lacks the
  second factor the policy wants:** the page says so as it opens, with the way
  to turn one on. It showed the form, and refused once it was filled in.
- **What the server refuses is said at once.** A page asked a second time for
  what it had just been refused, and showed nothing for that second. The page
  of a workspace someone is not in says so and leads back home; it offered to
  try again.
- "Unique" counts two texts that differ by their case or an accent apart on
  MySQL, MariaDB and SQL Server, as groups already did.
- **The smallest and the largest of a list.** A rollup's `Minimum` and
  `Maximum` over a multiple select, or over a lookup that brings texts, days,
  instants or checkboxes, were always empty on TableurDB's own tables, and
  the `Earliest` and `Latest` of a lookup's instants gave the day without the
  hour. They are now what a client's MySQL or MariaDB already gave.
- On Oracle, a `JSON` column is read as its text; a table with an `XMLTYPE`
  column could not be filtered by what a long text does not contain; rows
  could not be sorted by the values a lookup brings. Links and those values
  make no group and no distinct count there, and are no longer offered for
  one.
- **Everyone who speaks in a thread of comments is told of a reply.** Only who
  began it was: whoever had answered never heard what was said back to them.
  Who deleted all they had said there is out of it. "Reply" leads to the box
  under the comments, and says whom it answers.
- **A linked row searched from the keyboard is linked, not created again.**
  While the search was under way the picker listed "Create" alone, and kept
  it under Enter once the rows arrived: typing "bo" then Enter made a row
  "bo" beside Bob. The rows already listed that match stay meanwhile, and a
  new row is offered only once the search has found none of that name.
- On Oracle, an account that may not sign in, `SYS`, and a right taken back
  are named as what they are, not as a source out of reach or a failed read.
- **On a phone, a first visit by a row's link answers.** The row's panel and
  the product tour opened together, each closing the other to every key and
  finger, "Skip" included, and a reload changed nothing. The tour now waits
  until the row is closed.
- `REPT` past what Oracle holds in a text is blank and says so: it was cut.
- **A request with an address too long for the server is told so** (431). The
  connection could be cut before that answer arrived, the more often the
  longer the address.
- `SUM`, `AVERAGE`, `COUNT`, `MIN` and `MAX` of a list of texts read each one
  as the number it is on MySQL, MariaDB, SQL Server and Oracle, as on
  PostgreSQL: they gave 0 or nothing.
- **In Firefox and Safari, the keyboard was lost with the button it was on:**
  the last level of a sort or of the groups taken off from the keyboard left
  the tool open, and Escape did nothing. In every dialog and popover, the
  keyboard now goes to what stands where the button was.
- A copy refreshed by its change column tells the rows it adds as added:
  webhooks, automations and open grids were told each was changed.
- **A grouped view's file holds its rows in the order of its groups**, then of
  its sort, as the screen and a print do: it had left the groups aside.
- **A file takes the whole of its table's name.** "Sales 2025/2026" gave
  `2026.csv`; it gives `Sales 2025-2026.csv`. The same for the export of an
  account's data.
- **A workbook opens without a repair** when its table is called "History" or
  has an apostrophe at an end: spreadsheet programs refuse a sheet named so.
- **A file sent with a name past 200 characters keeps its extension.**
- Trying a source without TLS asks for the same right as saving it so.
- **Fields added to a client's table, once it is read from a copy**: where the
  source names no schema for them, TableurDB keeps their values in its own
  database, and all of them read empty as soon as the table was synced. They
  show, and a view's filter finds them, as beside a live table. No value was
  lost. As there, a view neither sorts nor groups by one.
- **REST API and MCP:** `expected` is compared for a link field too, and
  takes what a read gave, a file and a link included. Links were written
  whatever they had become, and a file as it was read was refused.
- An update of values and links together wrote the values first: refused on a
  link, it had changed the values. It writes all of a batch, or nothing.
- A refusal about a person, a file, a link or a value changed since names its
  record in a batch (`record`), as the others do.
- **A filter sent to the REST API or MCP on a field the caller may not read**
  is refused (`unknown_column`), as a sort and a list of fields were. The field
  was read as empty: "is empty" answered every record.
- **In a list, End goes to the last row** when it is far below: the keyboard
  was lost, and the next key did nothing. A link among a row's fields is tall
  enough to be pointed at.
- **A form shown to someone who may not answer it** scrolls from the keyboard.
- **Putting a table's views in order** leaves alone the personal view of
  someone else, which a program could move by its identifier.
- **A group's header says its value as the cells do**, on the grid, on a phone
  and in print: a person by their name, a duration in its format, a day written
  out, a box by its field and yes or no. It showed what the database holds: an
  identifier, seconds, `2027-01-31`, `false`.
- **A wrong password given to delete one's account puts the keyboard back in
  its field** on a busy machine too. It could stay on the button beside it, as
  an action chosen from the command palette could lose the menu it opened.
- **A calendar's private feed shows what the calendar shows**: a row that began
  more than six months ago and still runs, each row by the field its view chose
  for the title, in that field's own format, and one without a title by its
  number. It left the first out, always took the table's main field, and gave
  the last an identifier. Past 3,000 events, those to come are kept first.
- **A heavy page that comes down a slow line no longer refuses the rest of the
  application.** While more than 10 MB of answers waited to leave over one
  HTTP/2 connection, every other request on it was cut, and the page said that
  the server could not be reached; behind a proxy that forwards over HTTP/2, so
  did everyone else's.
- **A file's name loses the marks that turn round how it is read**, as every
  other name does: a file reads as what it is, on the screen and once saved.
- **Escape in the preview of a cell's file closes the preview alone** and gives
  the keyboard back to the file: it closed the list under it too, and the
  keyboard was lost, as when a file was taken off. The button that takes one
  off, a level of a sort or an automation's value says which.

## 0.36.0 - 2026-12-26

**Upgrading from 0.35.2: nothing to do by hand.** Three migrations, each
quick. The language now follows the account (ADR 0241), and a rule of rows
that says a field **is** the reader's attribute leaves case aside: both are
told below.

### Added

- **A table's proposed changes that wait** (ADR 0238): a row with a change
  proposed to it and not answered carries a mark and their count in the grid,
  and Data › Proposed changes lists the table's, the oldest first, each
  opening its row where it is answered. One migration, an index.

- **An install without a container** (ADR 0239): on a Linux machine with
  systemd and no container engine, TableurDB runs as a service built from a
  release's sources (`scripts/build-native.sh`, the units and settings under
  `systemd/`). Two system accounts that PostgreSQL knows through its socket,
  with no password: one owns the tables and runs the migrations before each
  start, the other runs the application, with no privilege and nothing to
  write but its two folders. The instance's commands are the same
  (`sudo -u tableurdb_app tableurdb …`). Backups are made by the operator
  there, and told to the instance; the guide gives the install, the update,
  the backup and the restore
  ([`docs/operations.md`](docs/operations.md#without-a-container)).
- **Extensions an operator installs** (ADR 0240): a folder of your own
  pages, named by `EXTENSIONS_DIR` (with Compose, the folder `extensions`
  and `compose.extensions.yml`), each drawn on a dashboard as a widget of
  its own kind. Its page runs in a frame that has no origin: no session, no
  storage, no request. It is given the rows of the widget's view as the
  person looking may read them, and may ask that one be opened. It reads
  only, and never acts as its reader; it is still code run in front of your
  rows, to read before installing it.
  `docs/integrations/extensions.md` says how to write one, and
  `integrations/extensions/row-cards` is one to start from. One migration,
  quick: the kind of widget.

### Fixed

- Whoever may propose a change and not write a row found no way to do it
  where they looked: a cell's menu and the row panel's "More actions" now
  offer "Propose a change…", which opens the form; made from there, the
  panel shows it waiting.
- A row opened on its proposals (the grid's mark, the list of proposed
  changes) selected the tab and showed the row's first fields: the tabs sit
  under every field. The panel brings them to its top. A notice of a
  proposal, in the bell and by mail, opened the row on its comments: it
  opens it on its proposals (`?row=…&on=proposals`).
- A proposal on a row locked or signed since had no button and no word for
  who writes the row: it waited in the table's list until its author took
  it back. It can be declined, and says why it cannot be accepted yet.
- The mail and the digest told a proposer "A change is proposed in …" when
  theirs had been accepted or declined. They say which, in the five
  languages.
- `scripts/restore.sh` took `RESTORE_START_SECONDS` with a zero in front
  (`090`, `0600`) as a number. The shell reads such a value as octal: `0600`
  waited 384 seconds, and `090`, which is no number to it, ended the wait
  before it began, so the restore went on to remove the previous database and
  files without having seen the application healthy. Such a value is now
  refused before anything is touched, as is one a container reports.
- A date of a workbook on 31 December 9999 with an hour (`23:59:59`, what
  many databases write for a date with no end) was refused at import as a
  number: it is read. In a workbook that counts its days from 1904, a number
  past that day is a number.
- A filter on a date, a report or a day's count failed for a reader whose
  browser names their zone as it was once called: India, Ukraine, Argentina,
  Vietnam, Nepal and some others (`Asia/Calcutta`, `Europe/Kiev`). `CET` and
  its like had no summer time. Each is read under the zone's current name, on
  PostgreSQL, MySQL, MariaDB and SQL Server.
- A filter on a text or a choice called "me" looked for the reader's account.
  The word stands for the reader in a field of people, and in a lookup of one.
- "Is empty" left out a looked-up field whose linked rows hold nothing there,
  though its cell shows nothing.
- Past the end of a table of more than 10,000 rows, a page said its offset as
  the table's total.
- In the filter of a view: "is empty" on a number did nothing; a filter of
  some sixty conditions or more was never sent, and the page said the server
  could not be reached; a field looked up offered no choice and no place to
  write one; more than 36,500 days closed the filter on the name of a field of
  the request; the chip of a filter on a row's state said its key; and on a
  phone a range of dates ran off the panel.
- "Next month" meant the calendar's under "is" and the month that starts today
  under "is within". The second says "a month from today", and the same for a
  week and a year.
- One row whose `DATE_ADD` or `WORKDAY` left the calendar (a number of years
  typed wrong) refused the whole table to everyone, on PostgreSQL, SQL Server
  and Oracle. That row shows a blank, as on MySQL and MariaDB.
- A client's foreign key became a link only when the table it names was in the
  base first. The order no longer counts, and **Refresh fields** makes the
  links missed until now. A field that a filter, a rule or a formula reads
  stays as it is, as do those of a table that a public link or a webhook
  gives out.
- A PostgreSQL table granted by some of its columns was not offered. It is,
  with those columns, when its primary key is among them.
- A value that a rule of a MariaDB database refuses, or characters a MySQL
  column cannot keep, were told as a query that failed. The rule is named, and
  the value said to be at fault.
- A client's server whose TLS is older than 1.2 was said to be unreachable, or
  to have a certificate not trusted. The page says that its TLS is too old.
- An account's backup codes, once all used, were never given again to who
  signs in with a passkey or a code by email: a factor set up next gives new
  ones, and the account's page says how many are left and makes new ones
  behind the password or a code (`auth.backup.left`, `auth.backup.remake`),
  which the person is told by mail. The code by email turned off, when it was
  the only second factor, takes the backup codes with it, as a passkey
  removed did.
- A code is taken as its app shows it, "123 456", wherever one is asked. An
  incomplete one is said on the page instead of "Invalid input: code".
- What sign-in, sign-up and the second factor's forms say: a wrong password
  there no longer names an email address; a passkey's window closed is no
  "Request refused", nor a line in the operator's log; past the codes by
  email of an hour, the page no longer says to wait a minute
  (`email_otp_hour_limit`); a display name refused is told what it takes, and
  a password too long its limit, with the keyboard on the right field.
- Without email, the sign-in page no longer offers to create an account that
  every sign-up would refuse. A sign-up's link, a reset link and the first-run
  page have a title in the browser's tab, and that page names the code by
  email where it offers it.
- A form sent to a procedure (`multipart/form-data` under `/trpc`) answered
  500 and was logged as a fault of the server, which anyone could write: it
  is refused with 415.
- **A workbook made a base read its times in UTC**, whatever zone its
  importer was in, where the import of one sheet into a table read them in
  the importer's: 10:30 in a sheet showed as 11:30 or 12:30 in Paris. Both
  read them in the importer's zone. Bases made before keep what they hold.
- A workbook written by a script library, whose parts are named from the
  archive's root, lost its sheets' names, the choice of a sheet and which
  ones are hidden: it is read as one saved by a spreadsheet.
- An import that makes fields refuses at once a name the table or another of
  them already has, and a type no file fills (a number the product gives, a
  date of creation…): it was accepted, then failed, and left a field or an
  empty table behind. The page asks a new field's name in a table that
  exists too, and says which one is taken.
- A calendar's event repeated on dates it names, without a rule, lost its own
  first date; a date named twice came in twice.
- What a rule keeps from someone stays kept once its field is deleted. The
  history of a row gave them the past values of a field shown on other rows
  only, as soon as that field was in the trash, and a field made later under
  the name of one deleted for good took up the access the rule once gave. One
  migration, quick, takes such leftovers out of the rules.
- A webhook whose maker is under a rule named the fields hidden from them
  among those that changed, and told of the deletion of rows they do not
  read; it does neither any more, and is not sent when nothing they see
  changed. Someone put in a field of people hidden from them, or mentioned on
  a row their rule keeps from them, is no longer told; the trash no longer
  names a row by a field that was hidden from them on it.
- On a PostgreSQL of your own (`compose.managed.yml`),
  `TABLEURDB_ACCEPT_UPGRADE` set in `.env` did not reach the application,
  which runs the migrations there: an upgrade that may be accepted (ADR 0131)
  stayed refused. The variable is passed, at a start and to
  `run … app tableurdb database prepare`.
- Changing one's password left open a sign-in begun with the old one and
  waiting for its second factor: whoever held both could still finish it,
  for five minutes. It ends with the other sessions.
- What a stranger may have mailed to an address by typing it is bounded for
  one that has an account too: three mails a day from sign-ups, and three
  reset links an hour while the last one works. The answer to a reset
  request, and to a sign-up, takes the same time whether the address has an
  account or not.
- A proposed change that waited on a field of options kept an option's old
  name once the option was renamed, and could then only be declined
  (`invalid_cell` on accepting it). It follows the new name, as the rows and
  the templates of new rows do; a proposal already answered keeps what was
  proposed.
- A department, a division, an organization or a cost centre that SCIM sent
  with more than 80 characters was cut to 80, and the account's attribute
  held that beginning, which a rule of rows then compared. It is kept whole
  up to 200 characters, and one longer says nothing, as a claim of a sign-in
  already did: a value is never cut, since its beginning may be another's.
- A rule of rows that says a field **is** the reader's attribute compared
  them to the letter, where the same value typed in the rule leaves case
  aside: someone whose directory says `NORTH` read none of the rows of
  "North". Both compare alike now, so a reader may see rows that differ from
  their attribute by case alone; **is any of** still compares to the letter.
- The preview of a table as a member reads it, in **Rules**, showed a file
  by its key and left empty a field hidden from them on a row: it names the
  file, and says **Hidden**, as their own page does.
- Taking for an attribute a field of the directory that another one has was
  refused with "already has this name"; it says that the field is taken.
- An account's page in Administration said "No base yet" of someone whose
  roles are on some tables alone. It lists those bases, and what the account
  may do in each.
- A page already open did not follow a change of what its reader may read:
  someone whose attribute changed (their ward, their department), or whose
  rule of rows or fields was changed, kept the former rows on screen until
  they reloaded, and someone given access saw nothing. Their open pages read
  again within seconds, as they did when a right was taken away; no other
  page does.
- Removing a person's attribute emptied the tables of whoever read them by a
  rule that names it, and said so nowhere. The question asked first names the
  bases whose rules name it, their owners are told as they are of a changed
  value, and the rule says that what it compares with was removed.
- An attribute bound to a claim now says what that does: each sign-in through
  the identity provider replaces the account's value, and takes it away when
  the claim is missing. A claim's name with a space is refused in words
  instead of a greyed button, and the page says when no OpenID Connect or
  SAML provider is set up to send one.
- A base moved to another workspace left behind whoever holds a role on some
  of its tables only, who could then not be put in a team there. They join it
  as the base's other members do.
- On a client's table whose added fields are kept in TableurDB, the values
  of a deleted row stayed, and the next row added under the same key showed
  them as its own. A deleted row takes them with it (its history keeps them,
  and a row put back from the trash finds them again), and a new row starts
  with none.
- An automation that starts when a row meets a condition started for rows
  that met it all along: one already inside when the automation was made, or
  changed, started it at its next change of anything, and any save of the
  automation, a corrected word of its message included, made every such row
  start it once more. The rows inside a condition are now noted when its
  automation is saved with another condition or switched on, up to 100,000
  of them, and a save that leaves the condition as it was keeps them: a row
  starts it when it comes to meet the condition. Switched off, an automation
  no longer remembers a row that left meanwhile, which could not start it
  when it came back.
- A trial of an automation said that its steps held, and neither on which row
  nor what they would have done; it tried what was saved, not what was on
  screen, and on an empty table it failed with "No row". **Try** now stands
  beside **Save**, takes the automation as it is on screen, one never saved
  included, and names the row it took. Step by step, it shows the people and
  the text of a notification, the addresses, subject and text of a mail, the
  fields and values of a row, the address, body and headers' names of a call:
  nothing is written, sent, or called, and a header's value and a secret are
  never shown. A table without a row says so.
- The list of automations said what each one does and nothing of how it
  fares. Under its name it says when it ran or failed last, and when a
  schedule runs next. A schedule of every hour asks for its minute, no longer
  for a time of day.
- An automation's runs and a webhook's deliveries did not say on which row.
  Both name it, with a link, to whoever may read it, and say when it was
  deleted since. A run that stopped in the middle of other rows says which of
  them it stopped at ("row 4 of 5"), and a notification how many people it
  told, or that the row names no one.
- An automation's refusals named a path ("Invalid input: actions.0.headers")
  or something else ("Invalid webhook" for a call's address). A header the
  instance sets itself, a name that is not a header's, two headers of one
  name, which kept only the last, and a recipient that is not an email
  address are each said under their line before saving. A call to an address
  that is not public HTTPS says so.
- An automation's own address did not say what it answers: 202 to a JSON
  body, 404 to what it cannot read or while the automation is switched off.
  It is said beside the address, with a call to copy.
- A row's list of proposed changes read its latest hundred, answered or not:
  past them, one that still waited was counted on the row and could not be
  answered. Those that wait are always listed.
- The mail of an automation that tells someone held neither its message nor
  its name ("Automation in …", whatever it was made to say), and a failed
  one's did not say which. The subject names the automation and the text
  opens on its message, as the bell does; the daily and weekly digests write
  the same line.
- A digest's lines led nowhere: each has its notice's link under it. A notice
  about a table deleted for good while it waited was still listed, by the
  table's name; it is dropped, as one about a table its reader no longer
  reads already was.
- The mail "A role changed on …" said neither whose role, nor which, nor who
  changed it: six roles given in a row made six mails alike. Its subject says
  who gave which role to whom, on which base, and so does the digest.
- An access review's mail gave the instant the review ends ("before 1 January
  2027 at 00:00 UTC") where its pages give its last day. It gives the last
  day.
- The bell listed the latest thirty notifications and counted the others,
  which could be read nowhere. "Show earlier" reads back to the first, and
  "Unread only" leaves out those already read.
- A dashboard chart of values below zero draws them as such: a column
  writes its number at its outer end, under a bar that goes down; a curve
  lays its axis on zero, and one alone writes its last value under a point
  below it. An axis of durations goes below zero by the same steps as above,
  and a stack of both signs is measured on each side: its bars were cut.
- A right-click in the grid acted on another cell than the one under the
  pointer: "Copy" copied, and "Continue the series…" wrote over, the cell of
  that row in the column last used. The menu acts on the cell it is opened
  on, or on the selection when it holds that cell.
- More than 5,000 lines pasted in the grid broke each cell that holds a line
  break or a quote into several, with no word. However long, a paste is read
  as a short one.
- A row restored where another had been put meanwhile took the same place: a
  row then inserted or moved between the two landed elsewhere. It comes back
  just after the row that took its place.
- After "Undo" on the notice of a delete, Ctrl+Z answered "No row": it takes
  back the change before the delete.
- A paste that writes over the last rows and adds others took two undos, the
  first of which left half of it. It is one step, asked for one reason.
- A format rule painted nothing more once one of the fields it paints was in
  the trash, or hidden from its reader: it paints the others. A rule whose
  condition reads such a field still paints nothing.
- The statistics of a selection stayed on screen once Escape or a click had
  left one cell.
- Ctrl+D sent a change for a reader who may write nothing, and showed
  "Access denied": it does nothing, as Delete and a paste do.
- A number of 61 or 62 digits was stored, and could not be edited in the
  grid: past 60 digits it is refused, however it is written.
- A confirmation that was refused (a wrong password on deleting an account,
  the only owner's role removed) left the keyboard on the page behind it:
  neither Escape nor Tab reached the dialog again, and only a pointer closed
  it. The keyboard goes back to the button that was pressed, in every dialog
  that runs an action.
- The language chosen in one browser did not follow the account: another
  browser, set to English, showed English and turned the account's mail to
  English with it. The app is read in the account's language wherever it
  signs in, and only a choice made in the account's menu changes it (ADR
  0241). **At the first visit after the update, a browser takes the language
  its account last had: choose it again if it is not the one you want.**
- An access review did not say which roles wait for an administrator alone (a
  base's one owner, a role of Administration, a base in the trash): they
  ended "not reviewed" among those its managers answer. Their number is on
  the review's page, "Administrators only" lists them, and the
  administrators' notice counts them, in the bell and by mail.
- An access review's CSV did not date itself. Five columns come after the
  note, on each line: who started the review and when, its last day, who
  closed it and when.
- A wrong password when deleting one's own account was said in the dialog as
  "Invalid email or password", over the field to correct. The dialog closes,
  and "Wrong password" is written under the field, with the keyboard in it.
- A page of Administration outside one's role, opened by its address, drew
  its buttons over lists that never came. It says that it is not part of the
  role.
- A new person's first link spoke of a password changed and of sessions
  ended. It asks for a password, and says that it is set.
- "Test certificate" on a SAML certificate that cannot be used spoke of the
  entry point too: the certificate has its own refusal
  (`invalid_saml_certificate`; `invalid_saml` is the entry point's alone). An
  entry point or an email address that is no address is said so, in place of
  "Invalid input: entryPoint".
- A base's page in Administration gave its tables' rows without saying that
  they are the database's estimates.
- An invitation's "Create an account" and "Sign in" opened a form with an
  empty address, to be typed again: one letter off made an account the
  invitation then refused. The form starts on the address the invitation was
  sent to.
- A page opened by a public link (a view, a form, a base) and an invitation's
  page named their tab by the instance alone: two links open, a bookmark and
  the history could not be told apart. Each says its view or form and its
  table, its base, or the base it invites to.
- A calendar, a timeline, a kanban or a map on a table that lacks its field
  offered "Add a field" and opened the dialog on Text: it opens on the type
  the view just named (a date, a single select, a place).
- Administration's help for "Map tiles" read "holds , , and .": its three
  names, {z}, {x} and {y}, are written again, in every language.
- A table's webhooks could only be found in its base's settings, among those of
  every other table: the table's Rules menu and the command palette lead to its
  own list.
- A webhook's signing secret was one small line under the list, gone with the
  page: it is shown in a field, with a button that copies it, until you say it
  is done. Lost or leaked, it meant making the webhook again: "New secret", in
  its form, makes another. The last one signs nothing more, at once, and the
  history says who asked.
- The API page offered writes its reader may not make, a write by key on tables
  where no field holds each value once, and one body for every operation. It
  offers what the reader's role and the table take, each write with its own
  body, "What changed since a place" among them, and both calls that keep a
  copy in step. "Create a token" opens the tokens' section.
- Sending and reading a file with a token was written nowhere: the base's
  OpenAPI document, its API page and the guide tell both calls and what they
  answer.
- A file sent in a form that is malformed, or cut on its way, answered
  "Internal error" (500), or "File too large" when the file had begun: 400
  now, 415 for a body that is no form at all, for a file of a row, of a
  public form, to import or to restore a base from.
- The count of proposed changes on a row's tab took in those whose every
  field is hidden from its reader, and could say one above an empty list.
- A view of a client's database without a key, once it had no field left,
  kept the pages of its base's members from loading, those of their other
  bases included. It is shown without a field, and everything else goes on.
  **Refresh fields** on a view that MySQL or MariaDB can no longer open (its
  table was dropped or renamed, or it calls a function the account may not
  execute) put all its fields in the trash; it is refused now, and the view
  reads again once the server opens it. Such a view is no longer offered in
  a source's **Tables**. Fields that went to the trash that way are restored
  from the base's trash.
- A dashboard's widget could be placed on a personal view, which only its
  owner has: it was drawn for its author and said "Invalid view" to every
  other reader. The widget form lists the views everyone has, and the server
  refuses a widget saved on a personal one. A widget placed on one before is
  still drawn for its owner, and tells the others what to do.
- The widget form offered a form as the view to show or to filter by, which
  draws no row: the widget showed the whole table. Forms are no longer
  listed.
- A widget whose view, table or field was deleted showed "View not found"
  and a "Try again" that could only answer the same. It says what is gone
  and where to restore it, or to edit the widget; its form says that the
  view it read is gone and saves what its list shows.
- A widget's size could be set only through the API: while a dashboard is
  arranged, its menu makes it wider, narrower, taller or shorter, a step at a
  time, and Undo takes it back.
- What a reader sorted, filtered or hid on a view that is not theirs to
  change was said to "stay local", and was gone once they left the table. The
  bar says so, and keeps it in a copy of the view; Duplicate copies a view as
  the page shows it, where it copied what was stored.
- A table made from a calendar file (.ics) has a calendar view beside its
  grid, from each event's start to its end, and the import says in which time
  zone the events of whole days are kept at midnight.
- The list of a calendar day's rows ("+2") gives each its hour, and goes in
  the day's order: it wrote no hour, and followed the order the rows were
  added in.
- A chart or a pivot table grouped by a formula, a lookup or a rollup that
  gives dates offered no week, month, quarter or year, and wrote each day as
  the database gives it: the server grouped such a field by a period already,
  and the dashboard judged by the field's type. Both now go by what the
  field gives, and the days are written in the reader's language.
- The list view drew a row's colour in the browser's own red or green, the
  same under the dark theme and gone under a contrast one, where the grid and
  the six other views take the theme's.
- The field dialog let a name, a description or an option's name grow past
  what the server takes, and a name hold a brace, which only formulas use:
  each was refused on saving as "Invalid", without a word of which. The
  dialog now stops at the server's lengths, and says of a brace why not.
- A batch refused by a rule of the rows, or for a value already used, did
  not say which of its rows was at fault. The API and the MCP tools name it
  in `record`, its place in what was sent, from 0, and the grid says "Row
  13 is the one refused" after a paste, a fill or a replacement.
- A step of a row's circuit that the server refused closed its dialog and
  lost the reason or the meaning just typed. The dialog stays open, says
  why, and asks for the proof alone again; a field the step wants filled is
  named before anything is asked. A draft submitted from its panel's menu
  is asked for the reason or the signature its first step requires, where
  that step was always refused.
- A row's history names a row that is no longer linked, if its reader may
  read it, where it only counted it. The panel writes the row's own number
  as "No. 5", and "Row 5" is its place in the view everywhere.
- "Find and replace" counts the cells of the fields its reader may only
  read, where it said "Nothing to replace". "What you typed", on a change
  that was refused, is written as its cell writes it: a percentage, a
  duration, a date.
- A workbook's number computed from decimals came in with the seventeen
  digits the file keeps under it (3 × 1.1 as 3.3000000000000003), which the
  grid rounded on screen while a filter, a field of unique values and the API
  compared them: "is 3.3" found no row. It is read at the fifteen digits a
  spreadsheet shows. Rows imported before keep what they hold.
- An import that updates rows by a column changed one row when several held
  the line's value, the first it read, and counted the line as done. Such a
  line is now refused and named, "Several rows hold this value", and none of
  them is changed. **An import that matched on a column whose values repeat
  in the table now lists those lines instead of writing one of the rows.**
- A calendar imported again into its table added every event a second time
  unless its importer chose "Update when Identifier matches", the last of the
  list: that choice is now the one the page starts on for a calendar.
- An import tells more of what it left out. **"Download the rejected rows"**,
  on its result and in the tasks menu, gives a CSV to correct and import
  again: the file's own columns, the rows rejected (the first 10,000) and what
  is wrong with each. It is kept as long as an export, for who made the import
  alone. An event of a calendar is named by its title, with its reason (no
  date, a date that does not exist, a rule of repetition an import cannot
  follow); the lines are listed in the file's order; a value another row holds
  is shown.
- Before a calendar is imported, the page says until which day its repeated
  events are read, and how many tasks the file holds, which are left out.
- A column of numbers or dates that a few values alone made a text says so
  beside its type ("1 of the 60 values read is not a number"), and is no longer
  offered as a list of choices.
- The tasks menu says how many rows an import left as they were, as its page
  does. "Import a file from an address" is in a new automation's list of
  actions whatever its trigger, with the triggers it takes.
- An import by a column into a table of more rows than it can match (100,000)
  failed with "Too many rows (100,000 at most)", which read as the file's,
  and offered a Retry that met the same refusal. It says that the table is
  too large to be matched, and offers nothing to try again.

## 0.35.2 - 2026-12-25

**Nothing to do by hand before upgrading from 0.35.1.** Three migrations, each
quick: where an attribute takes its values from, the pace of an access review,
and the proposals.

### Added

- **A person's attributes from their sign-in** (ADR 0234): an attribute of
  Administration › People › Attributes can take its values from a claim the
  identity provider sends when it signs someone in, through OpenID Connect (a
  claim of the ID token) or SAML (an attribute of the assertion). A row rule
  such as "Ward is the reader's ward" then follows people as the provider
  moves them, without SCIM. The values are read at each sign-in: one the
  provider no longer sends is taken away, and on an account the provider signs
  in they are no longer set by hand (`409 attribute_provisioned`). An
  attribute has one source, a claim or a field of SCIM.
- **A review of who has access starts again by itself** (ADR 0235): "Starts
  again", when a review is started and on its page, every month, three months,
  six months or year. That long after its start the next one begins, with the
  same name, the same bases and as many days to answer; whoever has roles to
  answer is told, and the review before is closed if it was still open, each
  role kept where it stood. The pace is changed or ended on the latest review.
- **A change proposed to a row** (ADR 0237): whoever may comment on a row and
  not edit it proposes values for its fields, with a word saying why, from
  the row's panel ("Proposals"). Nothing is written until someone who may
  edit the row accepts: the values are then written as that person's change,
  over what they saw, with the source `proposal` in the trail. A proposal can
  be declined with a word, or taken back by its author; those who may edit
  are told of a proposal, its author of the answer (a notification of its
  own, "Change proposed to a row, or your proposal answered", in each
  person's settings). No permission is added: proposing asks `rows.comment`.
  Three ceilings in Administration › Limits: proposals waiting on a row (20),
  shown for a row (100), people told of one (100).

### Changed

- **An import that only adds rows to a client's table is tried again from
  the tasks menu too** (ADR 0236), and goes on after the lines it kept,
  writing no row twice: a restart of the instance, a failure or a cancel no
  longer leaves its author to find which lines of the file are in. One case
  is still not tried again: an import that stopped at the very moment the
  client's database committed some of its lines. It says which lines of the
  file (`import_lines_unsure`), to look for in the table before importing
  the rest.

## 0.35.1 - 2026-12-25

**Nothing to do by hand before upgrading from 0.35.0.** One migration adds an
index to the change trail, which takes a moment on a long one.

### Added

- **A formula can be a rule of its rows** (ADR 0233): "Refuse a row where this
  reads false", in a formula field's dialog. `{Ends} >= {Starts}` then refuses
  a stay that ends before it starts, wherever the row is written: the grid, a
  form, an import (which names the lines refused and writes the others), an
  automation, the API and the agents' tools (`400 row_check_failed`, its detail
  the formula's label). Only false refuses: a formula that reads nothing,
  because a field it needs is empty, lets the row through. Rows written before
  the rule stay as they are until a field the rule reads is changed; a view
  filtered on the formula lists them. A rule reads fields its row stores, so
  not a link, a lookup, a rollup nor the day's date (`row_check_invalid`), and
  a field's change that would undo a rule is refused (`row_check_in_use`).
  TableurDB's own tables only: a client's database holds its own constraints.
  A rule written with `REGEX_MATCH` holds a text to a regular expression.
- **The demonstration catches the mail it sends**, at `http://127.0.0.1:8025`
  on the same machine. A sign-up, a reset and an invitation can be tried
  without a relay of one's own. `TABLEURDB_DEMO_MAIL_PORT` chooses another
  port. It is still not an installation.
- **A checkout can try OpenID Connect and a webhook** against companions
  of its own (`docker/compose.try.yml`): a local provider and a catcher
  on an address TableurDB accepts. Not part of an installation.
- **A program is told what changed in a table since it last asked**
  (ADR 0232): `GET /api/v1/tables/{tableId}/changes`, and the tool
  `list_changes`. Asked once without `since`, it gives the place of now; after
  a whole read of the table, each call from the `next` of the one before gives
  the records added or changed, as they are now, and the ids of those gone. A
  program that keeps a copy no longer reads the table again to find them, and
  loses nothing while it is down: a place stands for a year. A change is told
  once every write begun before it has ended. Not told: a client's table, a
  table read under a rule of rows (`403 changes_under_rules`), and a value a
  record takes from other records. A field added or changed, or a backup
  restored, ends a place (`410 changes_lost`): the copy starts again from a
  whole read. An upgrade adds one index to the change trail, which takes a
  moment on a long one.

### Fixed

- **The demonstration no longer sends whoever signs in at once to set up a
  second factor.** It said it was ready before the application served what it
  had just set: for a few seconds, a base's owner was asked for one.
- **A form's public link asks only what an answer can give.** A form whose
  fields nobody had chosen listed every field of its table: a formula, a
  lookup or a link showed as a label with nothing to type under it. A field
  the form's creator only reads is left out too: its answer was never written.
- **The REST API and the administration API say that the database could not
  be reached.** While TableurDB's own database gave no connection, they answered
  `500 internal_error` where the app, the agents' tools and the operations guide
  say `503 database_unreachable`, with the moment to ask again; a database whose
  disk is full was a `500` too, and is `507 database_full`. A program that calls
  them can now tell "try again shortly" from a fault to report.
- **A button that fails on the page's own fault tells the instance,** which
  logs it for its operator, wherever the page says the failure in a toast: the
  lists of Administration, the account's page, a base's settings, a view's tabs,
  a row's panel. Only dialogs and settings pages told it so far. It is now so
  for every action of the app that says its failure there: a cell's write, an
  undo, a job followed, an export.
- **A name longer than 80 characters is no longer offered and then refused.**
  A table imported from a file and a base made from a workbook took their
  name from the file's, up to 100 characters, and a widget's title could be
  typed that long: the server keeps 80, and refused them. They are kept to 80
  as typed or offered.
- **A reason typed in Administration holds 500 characters,** as the server
  keeps it: giving a role on a base, opening a base, changing a person's
  attributes let 1,000 be typed and refused the rest. That limit is now read
  under **Administration → Limits**.

## 0.35.0 - 2026-12-24

**Nothing to do by hand before upgrading from 0.34.0.** A program that receives
the copy of the change trail meets a new form for the lists of links longer
than 100 rows: see **The history of a row that more than 100 rows link to**
below.

### Added

- **People can sign in with their GitHub account.** Register an OAuth app at
  GitHub, then give its client ID and secret under **Administration →
  Connections → Mail and sign-on → GitHub**: they are checked before they are
  saved. Name an organization there and only its members come in, asked at every
  sign-in; without one, the sign-up rule of the instance decides, as it does for
  a password. An account is found by its number at GitHub, whatever its name or
  its address becomes, and is reached the first time by its main address, once
  GitHub says it is verified (ADR 0230).

### Changed

- **An import or an export someone starts goes before the files automations
  follow** that wait at the same moment: on the hour, it no longer waits for all
  of them to be read.
- **A followed file whose missing rows go to the trash** spends less on a row
  that cannot be deleted, a sealed one for instance: found by halves, it no
  longer has the rows beside it deleted one by one.
- **The home lists each base with the tables it holds.** A base was a name
  and a count of tables; its tables are links now, in the folders they sit
  in, eight at most, then how many more the base holds. A workspace's page
  lists them the same way. A base's own page groups its tables by folder,
  lists its dashboards, and keeps its other pages as a row of links rather
  than four boxed tiles. The tables opened last stay on the home. Nothing
  waiting is no longer a section of its own.
- **The history of a row that more than 100 rows link to** keeps, at each
  change, how many it lists and which joined or left, no longer the whole list
  twice: a row added under one that lists 20,000 wrote 0.9 MB of history. A
  collector that receives the trail's copy reads `count` with `removed` or
  `added` there; shorter lists, and what is already written, are unchanged
  (ADR 0231). A change of such links alone no longer offers **Put the row
  back**, which was always refused.

### Fixed

- **What an automation's scripts wrote** is shown, in the history of its runs,
  to whoever reads every row and field of the base, or started that run
  themselves. Others who manage the automation read which step held and which
  failed.
- **A field that an automation sending values out filters on** is redefined by
  whoever may manage that automation, as one a public link, a calendar feed or a
  webhook filters on: a made role with **Tables and fields** alone is refused
  (`field_in_shared_filter`). The roles that come with the product are not
  concerned.
- **An automation that follows a file, tried or run by hand,** reads it one at a
  time for each person and two at a time for the instance: a slow address no
  longer keeps database connections from everyone else. The next is told to try
  again in a moment (`imports_busy`). A trial no longer holds back the run of
  the same automation.
- **An invitation accepted or past its time is deleted** within the hour, with
  the address it holds: it was kept as long as its base.
- **An erased account's name leaves the notices** other people were sent about
  it (a lock, a role, an administrator acting as them), in the app and waiting
  for a digest.
- **Signing out also clears from the browser's tab** the place kept in each view
  and the filters remembered in Administration.
- **The bundled database, at its first start,** reads its password from its
  environment, no longer from a command's arguments.
- **The list of what a client's database holds,** in Administration, is read
  by those who may browse the sources (`sources.browse`). An auditor, who reads
  every other page there, is kept from it, as from the rest of what goes out to
  a client's database (ADR 0071).

## 0.34.0 - 2026-12-24

**Nothing to do by hand before upgrading from 0.33.0.** If options of a list
were ever renamed several at once, or exchanged their names, look at those rows
in the table's history: they may hold the wrong one since.

### Added

- **A new row can start from a template.** Beside **Add a row**, a menu lists
  the table's templates: a name, and the values it puts in the fields. One is
  written there, or made from a row by its menu, by those who may change the
  views (`views.manage`); everyone who adds rows can use it, less the fields
  hidden from them. An option renamed is followed. Files and links are not kept
  (ADR 0228).

### Changed

- **An option renamed is followed wherever it is named** (ADR 0229): the
  filters of the views, their colours and formats, the rules on rows, webhooks,
  link fields, lookups and rollups, what automations check and write, and the
  formulas that compare the field to it by `=`, `!=` or `SWITCH`. They kept the
  former name: a view filtered on it was empty, a public link that left it out
  was closed, and `IF({Status} = "Done", …)` no longer held. Another text of a
  formula, and a script, stay as written.
- **Two options merged into one** close a condition that kept one of them out,
  until it is saved again. One that kept the other in takes the merged rows when
  whoever merged them may write the field on every row, and is closed otherwise.
- **A formula, a lookup, a rollup or a type that a public link, a calendar feed
  or a webhook filters on** is changed by whoever may change that filter: the
  permissions **Publish** and **Shared views**, or **Webhooks**. A made role
  with **Tables and fields** alone is refused (`field_in_shared_filter`). The roles
  that come with the product are not concerned.

### Fixed

- **Several options of a list renamed at once each keep their own rows.** The
  names were changed one after the other: with "Low" become "Medium" and
  "Medium" become "High" in one save, the rows of both ended in "High", and two
  options that exchanged their names became one. The field's default value
  could pass to another option the same way. In every version before; the
  table's history holds what each row had.

## 0.33.0 - 2026-12-24

### Added

- **Find and replace, in the grid.** Ctrl H (⌘ ⇧ H on a Mac), a cell's menu
  or the command palette replaces a text by another in the cells selected, in
  one field, or in every text field of the view. The cells are counted and the
  first ones shown before anything is written; a locked row, a field one may
  only read, and a value its field would refuse stay as they are, and are
  counted too. It is undone in one step, and reads 10,000 rows at most.

- **A calendar can be imported.** An `.ics` file, sent or read from its
  address (`webcal:` included), gives one row per date: an event that repeats
  is a row for each of its dates, up to a year ahead, those moved or taken out
  as the calendar has them. Imported again with its identifier as the key, it
  updates the rows already there (ADR 0226).

- **A table can follow a file at an address.** Once a file read from a link is
  in, the import offers to read it again every hour, day or week: the rows its
  key finds are updated, the others added, and a row gone from the file stays.
  It is an automation, with a new action, **Import a file from an address**:
  its runs say what was added, updated and refused, it can be tried, paused or
  called from outside, and its author is told when it fails. It asks
  `automations.manage` and `data.import` (ADR 0227).

- **A followed file can take rows out.** Where a table follows a file at an
  address, the rows whose key left the file go to the trash if you ask for it;
  they stay otherwise, as before. It asks `rows.delete` too, and takes nothing
  out when the file comes empty, when all its lines are refused, or when one of
  its keys cannot be read (ADR 0227).

### Changed

- **A mail's signature and invitation note follow its language.** An
  administrator writes them, under Identity, in each language the instance
  speaks. A mail in German, Spanish or Portuguese no longer takes the
  English texts: until those languages have their own, it carries none.
  English and French keep what was already written.
- **An import by key leaves alone the rows that have not changed.** It wrote
  every row it found, the same value over the same value: each got a line in
  its history and a new date of change. Those rows are now counted apart, and
  importing a file again writes only what differs.
- **A template's fields have English keys.** A base made from a template gave
  the API, an automation's texts and a webhook keys in French (`statut`,
  `montant`), whatever its language. They are now those of the English names
  (`status`, `amount`). A base already made keeps its own.

### Fixed

- **A long text can be written in a field a view sorts by.** Once a view
  sorted by a text field, a text past some 2,700 bytes there was refused as
  an internal error: 1,000 characters of Japanese, a certificate, a long
  note. Every way of writing it was concerned, a form and an import included.
  A text now sorts by its first 500 characters (ADR 0224). The upgrade drops
  the indexes concerned and the start builds them again. Past 64 MiB of rows,
  a table's wait for `docker compose run --rm indexes`, as Health says: until
  then, its views sorted by a text read more slowly.
- **A text too long for a field of unique values is refused as that,** where
  the answer was an internal error (`unique_value_too_long`). An import leaves
  its line out and names it, as it does for a value already used.
- **A ? typed on a cell no longer replaces its value behind the keyboard
  help.** With a cell selected, the key opened the help and began to edit the
  cell at once: closing the help left the cell with "?" for value, and saved
  it. It is now the first letter of what is typed, as any other. The help
  opens with Ctrl / (⌘ / on a Mac) from anywhere, a cell or a text included,
  and still with ? elsewhere.
- **A table's search is still made when one comes back to it,** by the
  browser's button or once the page is drawn again; it was forgotten, and
  the rows found with it. The address does not tell it: a search may hold
  someone's name.
- **The earlier versions of an automation, a view or a base are read from the
  keyboard.** Their list scrolls once it is long, and nothing in it could be
  reached when none of them could be put back.
- **What a page of settings refuses stays said.** When two of its settings
  were changed one right after the other and the first took longer to save,
  its "Saved at" took away the reason the second was refused. Nothing was
  saved wrongly. Each section now says how its own save went.

## 0.32.0 - 2026-12-23

**AnyGridDB is now TableurDB, and this version begins anew.** Same product,
same licence, another name, everywhere.

**There is no upgrade from 0.31 or before.** This version refuses a database
made by an earlier one, and changes nothing in it: that instance goes on with
its own version. To move, install TableurDB beside it and
[bring each base over in a file](docs/operations.md#update-tableurdb): its
tables, rows, views, dashboards and files. Accounts, automations and the
change trail are not carried over.

**For whoever sets an instance up**, against 0.31:

- **The image** is `ghcr.io/tableurdb/tableurdb`, the archive
  `tableurdb.tar.gz`, the command `tableurdb`, and the Compose project
  `tableurdb`. `image-pin.env` gives `TABLEURDB_VERSION`, `TABLEURDB_IMAGE`
  and `TABLEURDB_DIGEST`.
- **The settings** are `TABLEURDB_TRUSTED_PROXIES`,
  `TABLEURDB_PROXY_ALLOW_PLAINTEXT`, `TABLEURDB_SOURCES_ALLOWED_HOSTS`,
  `TABLEURDB_SOURCES_ALLOW_PLAINTEXT`, `TABLEURDB_ACCEPT_UPGRADE` and
  `TABLEURDB_DEMO_PORT`.
- **Metrics** begin with `tableurdb_`, and `source` is `tableurdb` in what the
  collectors receive.
- **Tokens** begin with `tdb_` (API), `tdba_` (administration API) and
  `tdbscim_` (SCIM); `tdbcal_` and `tdbhook_` in the addresses of a calendar
  and of an automation.
- **The n8n node** is a package of the new name.
- **In a client's database**, a base held in a source has a schema that begins
  with `tableurdb_`: on MySQL and MariaDB, the
  [grant](docs/sources.md#a-base-held-in-a-source) names it.

This version also holds all of 0.31.3 below, which was never published.

### Added

- **The API creates or updates records by a key of yours.**
  `POST /api/v1/tables/{table}/records/by-key` takes the name of a field
  that keeps each value once and up to 100 records: the row that holds a
  record's value is changed, its other fields kept, and one is created
  where none does. The answer says which. Every record is written, or none
  is, and two calls that bring the same new value make one row: a program
  that keeps a table in step with another system no longer reads it first,
  and may send a call again. The `save_records` tool does the same for an
  assistant, the n8n node has "Create or Update", and the list of tables
  says which fields are `unique` (ADR 0221). A batch refused for a sealed
  row says which record it is (`record`), `PATCH` included, where it
  answered `row_locked` and no more.
- **A kanban opened by its link is a kanban.** Whoever opens a kanban's
  link sees its columns, one for each option of the field the view stacks
  by, each card in the column of its value, where the page was a list of
  cards that said nothing of where each stood. A column says how many
  rows it holds and shows the first of them, more when asked; they fold
  columns, search, and open a card on the fields the link shows of its
  row. Nothing is moved or changed from there. A kanban whose view hides
  the field it stacks by keeps the cards, and so does one stacked by the
  rows' state: the link shows no more than the view does. For a script
  that reads a link: `share.open` says which field the board stacks by
  (`view.kanban`), and `share.rows` gives the rows each value holds
  (`stacks`) or the rows of one value (`stack`).
- **An automation notifies whoever its row names.** The "Notify
  collaborators" action takes fields of people beside the accounts it
  always tells: a collaborator field, "Created by", "Last modified by", or
  a lookup of one. Each person the row names there is told once, in the app
  and by mail if they asked for it, as long as they read the table. Inside
  a loop the loop's row names them; a deleted row, those its own fields
  held. One action tells 50 people at most (`automation.notified_people`):
  past that its run fails as `too_many_notified`, and its author is told.
  Where no row starts the run (a schedule, a webhook), such an action is
  refused outside a loop. In the API, the action's `columns`.
- **The user guide covers automations, and a formulas reference lists every
  function.**
  [`docs/guide.md`](docs/guide.md) says how to start an automation, run it,
  read a run, keep a secret, and wait for an administrator before a script
  runs. [`docs/formulas.md`](docs/formulas.md) names each function with its
  arguments, what it gives, and an example.
- **A run lists each of its steps.** Under the result, each action is
  named, whether it held, and why it failed. Someone who may not read the
  row still sees only the kind and whether it held. No value of a cell and
  no secret is shown there.
- **An automation can be tried without writing, sending, or calling.**
  Try sits beside Run now, including while the automation is off. It
  reads the row, evaluates filters, branches, and texts, and shows the
  result as a trial, step by step. Nothing is written, mailed, posted, or
  notified, and no run is kept in the history.
- **A call of an automation may set headers, and a header may name a
  secret of that automation.** The instance puts the secret in, only
  for the host it is kept for, and never shows it again. The change
  trail names the headers and holds none of their values (ADR 0223).
  An automation already saved keeps its address and its body.

### Changed

- **A base's file** is `.tableurdb.json` or `.tableurdb.zip`, and its kind
  `tableurdb.base`. One of 0.31 or before is read once its kind is renamed.
- **An automation's calls** name it in `x-tableurdb-automation`.

### Removed

- **The headers of outbound calls from before 0.29.0**: `x-anygrid-signature`,
  `x-anygriddb-signature`, `x-anygrid-event`, `x-anygrid-delivery` and
  `x-anygrid-automation` (ADR 0207). Verify `webhook-signature`; the event and
  the delivery are in the body, as `event` and `id`.
- **`scripts/upgrade-postgres.sh`**: the stack starts on PostgreSQL 18.

### Fixed

- **A page no longer stops working for the order its files came in.** The
  app's code is several files, which a browser runs as the network brings
  them. In some orders one ran before another it needs: opening the
  notifications then ended the page ("This page stopped working"), on a
  slow connection above all. Each part now runs once what it needs has.
- **A restore starts again the database it has just stopped.** On a busy
  machine, `scripts/restore.sh` could ask Compose for the stack while the
  engine still listed the database as running: Compose left it stopped, and
  the restore failed ("dependency failed to start"). The instance was put
  back as it was before; with `--in-place` it was left stopped, its data
  replaced whole, where the script said "partly". The script now waits until
  the stop is seen, wherever it stops a service.
- **A row opened by its link shows what is changed in it.** Opened from a
  mail, a notification, or the search, a row that the view had not read
  (too far down, or left out by its filter) kept the values it had on
  opening: a change made there was saved, and the panel went on showing
  the old value, so that the next change to that field was refused as
  written over someone else's. It now follows every change, one's own and
  others', as the rows of the view do, and stays open while a search or
  another view is being read.
- **A row deleted while someone has it open says so.** The panel said the
  row "could not be opened", and the comment being written was lost. It
  now says that the row was deleted, or is no longer shared, and gives
  the comment back; the row put back from the trash opens again with it.
- **A session no longer ends under someone who writes.** A page asks the
  server nothing while a long comment is typed or a long text read, and
  the session ended for want of activity: the page left for the sign-in
  with what was being written. Typing, pointing and scrolling now count,
  within the session's longest life.
- **What was being written when a session ends is there after signing in.**
  The comment is in its field again, and the text of an open cell is given
  back to copy: to the same person, in the same tab, and never on the
  sign-in page. Signing out forgets it. The notices still on the screen,
  what the page had read and what was copied now leave with a session that
  ends, as they did when signing out.
- **A cell being written survives a change of its view.** The view sorted,
  filtered or deleted by someone else drew the grid anew, and the editor
  opened again on the old value. It goes on with what was typed.
- **What is typed in a row's panel is not lost with its field.** When the
  row, the field or the table went away under someone who was writing
  there, the text went too, without a word. It is given back in a notice,
  to copy.
- **The rows on the screen stay while the server is away.** When someone
  changed a table during a restart, an upgrade or a cut of the network,
  every row was taken away for "The rows could not be read", and the cell
  being written with them. They now stay, with a line that says they may
  have changed since; a client's database that is busy or away, a read too
  long and maintenance do the same. A refusal still takes them away.
- **A table no longer moves down at the first change saved.** On a window
  of 1,280 to 1,440 pixels, according to the language, "Saving…" and "Saved
  at" pushed the bar's last tools on to a second line, and the whole table
  under it: a click made to leave the cell being written fell beside what
  it aimed at. The bar now keeps their place, and writes them where it has
  room; elsewhere their mark says it.
- **What others say on a row shows at once.** With a row open, a comment
  someone else wrote, changed, resolved or deleted was seen only once the
  row was opened again, and the grid's count of comments followed late.
  Both now follow as cells do. A reader kept to some rows learns nothing
  of the others: the message names the table and no row, and each page
  reads again with its own rights.
- **A restore in place says what it left.** When the restore script, run
  with `--in-place`, had replaced all the data and only the start failed
  after it, it said the data was partly replaced. It now says that the
  data is the backup's, whole, and how to start TableurDB on it.
- **A base's members: each list of roles says whose it is.** A screen
  reader heard "Role" for every one of them; it now hears the person's
  name.
- **A comment shows the people it mentions by name while it is written.**
  Once someone was chosen after `@`, the field held their name between
  brackets and the identifier of their account; it now reads `@Name`, as
  the comment does once sent. What is typed right after choosing them
  follows the name, where its first letters could land further on. A
  letter erased in a name takes the whole mention away, rather than leave
  a name that tells nobody. Comments keep the form they had, in the API
  too.
- **A page left open lets its session end.** The time a session may stay
  idle counted from the last call of the page, and a page makes some by
  itself: the administration's overview every half minute, a table each
  time someone else changes it. A screen left open on one of them stayed
  signed in up to the session's longest life. The time now runs from the
  last sign of its person, a key, a click, a scroll or the pointer moved.
  For a dashboard kept on a wall, which nobody touches, set the idle time
  under Administration > Security: up to eight hours.
- **A reason given to a change is always kept.** The API and an assistant may
  say why they write. Where no field changed asked for a reason, theirs was
  left out of the history without a word. It is now recorded, and one longer
  than 500 characters is refused (`invalid_reason`).
- **A page already read stays while the server is away.** The overview of
  Administration reads itself again every half minute: during a restart or
  a maintenance it gave way to "This page could not be loaded". It keeps
  what it showed, under the line that says the connection is lost, and so
  do the other pages and the dashboards. What is refused, or was never
  read, says so as before.
- **A view someone else sorts or filters shows its rows so at once.** The new
  setting was shown over the rows in their former order, until something else
  had them read again.
- **A window asks before it loses a formula, a rule or a chart.** A click
  beside a window, or Escape, kept or asked about what was typed in its text
  fields alone: a formula, colour and format rules, a widget, a new row's
  choices, the bases of an access review or the tables ticked in a source
  went without a word. They are kept as text is, and the question reads
  "Discard your changes?".
- **A page opened while the server is away keeps the app.** During a restart
  or an upgrade, a link to a page not opened before put the browser's own
  error page in place of TableurDB. The app stays, the page says that the
  server does not answer, and opens by itself once it is back; whoever went
  elsewhere meanwhile is left there.
- **A page comes back with the server.** What could not be read during a
  restart waited for "Try again" long after the connection was restored: it
  is read as soon as it is. And the line "Connection lost" stayed up to half
  a minute while changes were being saved again: the server's first answer
  now brings the next try forward.
- **A view keeps its place.** Coming back to a table, by the browser's
  button, from the navigation or once the page was drawn again, always
  started from its first row, and a calendar from the current month. Each
  view now keeps its rows, its cell and its month for as long as the tab
  is open, as each sheet of a workbook does. A second grid of the same
  table opened as far down as the first had been left, with its cell
  chosen: it opens at its own top. And a search made far down a table
  showed the end of what it found: it shows the first row, and clearing it
  leads back to where one was.
- **Back closes the row's panel** instead of leaving the table, on a phone
  above all, where the panel covers the whole screen. The address now names
  the row that is open: the page drawn again opens it, and the address
  copied leads to it. Going from row to row adds no step to the browser's
  history, and closing the panel leaves none behind.
- **What is being typed is kept when one goes back:** a cell, or a field of
  the row's panel, still open when the browser's Back or Forward was
  pressed lost its text without a word. It is saved, as it is by a click
  elsewhere.
- **A map's buttons no longer cover its pins.** They stood over its top
  right corner, and a place there was hidden until the map was moved. They
  are now in one line above it, as they were already under it on a phone.

## 0.31.3 - 2026-12-22

Tagged and never published: the trial of its image met a restore that gave
up on a busy machine, corrected in 0.32.0, which holds everything below.

### Added

- **The command palette opens a view by its name.** Inside a base it lists
  the views of the tables you read, each with its table and those of the
  table on screen first: a view is one name away, as a table is. Whoever
  reads a table through some of its views is offered those, and their
  own.
- **A calendar shows a row on every day it lasts.** Beside the date a
  calendar places its rows by, "End" names the date they end on: a
  workshop of three days is on its three days, where it was on the first
  alone, and a row begun before the weeks shown is on those of its days
  they hold. Its days join at their edges and each says which it is
  ("day 2 of 3"); the hour is written on the day it starts. Carried to
  another day, the row moves by as many days and keeps its length, when
  you may change both dates. A day counts the rows that go on through it
  with those that start there. A calendar whose view already named an
  end (the one its feed writes) now draws it; choose "None" to place each
  row on its first day again.
- **A calendar opened by its link is a calendar.** Whoever opens a
  calendar's link sees its month, each row on the days it lasts, where the
  page was a list of cards that said nothing of when. They walk the
  months, search, and open a row on the fields the link shows of it; on a
  phone each day counts its rows and the day chosen lists them. Nothing
  is changed from there. A calendar whose view hides the date its rows are
  placed by keeps the cards: the link shows no more than the view does.
  For a script that reads a link: `share.open` says which dates the
  calendar goes by (`view.calendar`), and `share.rows` takes the days
  wanted (`days`, six weeks at most).

### Changed

- **Every mail the instance writes to a person says that a program wrote
  it** (`Auto-Submitted: auto-generated`). A notice, a digest, a code, an
  invitation or an administrator's message left as a person's mail would,
  and the out-of-office rule of a reader who was away answered it, to the
  instance's own address. A mail an automation sends, a webhook's and a
  notification channel's leave as before: such an address may be a
  tool's that reads a mailbox, and one can be set to leave aside a mail
  that says so.
- **A notice's mail no longer waits in the request that causes it, and is
  tried again.** A comment that mentions people, a role given, an
  administrator's alert or a word about an account's safety (a changed
  password, a lock) opened a session with the mail relay for each reader
  before it answered, and a mail the relay did not take was lost. These
  mails are now queued and sent by a worker: a relay that does not take
  one is tried again, ten times in some three and a half hours, and one
  that refuses the mail for good is not asked again.
  `anygriddb_mail_failed_total` counts every try that failed. A code, a
  link to sign up or to choose a password and an invitation are still
  sent while the person waits (ADR 0220).

### Fixed

- **A template's tables are announced under the names the base made will
  give them.** In French and in Spanish the CRM template listed a table
  as "Opportunités" and "Oportunidades", and the base made from it named
  that table "Affaires" and "Negocios": the page that makes a base kept
  translations of its own. It now shows the names the server writes, in
  the reader's language, and the template's description uses the same
  word.
- **A day of a calendar no longer counts a row that has left it.** A row
  carried to another day, deleted, or changed by someone else left "+1"
  on its old day until the month was opened again, and a seventh row
  added to a full day was neither drawn nor counted. While the calendar
  holds every row of its six weeks a day counts those it has; past 1,000
  rows the counts are read again once the table's rows have changed.
- A base's live channel no longer opens while the base is in the trash, as
  its pages do not, nor to someone whose only way into it is a table in the
  trash. A page left open on it stops listening at the next check.
- **In Safari on a Mac, the first click after a drag and drop is taken.**
  Once a row, a card, a calendar's row or a widget had been moved with the
  mouse, the next click on a button, a menu or a list did nothing, and the
  second one worked: that browser sends the press that follows a drop
  without the event such a control waits for. The app now sends it in its
  place. Other browsers, and a move made from the keyboard, were not
  concerned.
- **The form that connects a client database says what it still needs.**
  "Test the connection" and "Save" stayed greyed until its name, database,
  host, account and password were all filled, and nothing said which one
  was wanting. Both are now live: the form names the first field left
  empty, under that field, and puts the keyboard on it.
- A file, an export, an import and an upload answer why they refuse an
  account as every other way in does: `mfa_enrollment_required` (403) to
  one that owes a second factor, `instance_maintenance` (503) during
  maintenance, and a server error when the account could not be read. They
  answered all three as if no one had signed in (401).

## 0.31.2 - 2026-12-22

### Security

- **A row is signed only by the step of its circuit, with the proof that
  step asks.** A second way to sign, which the app no longer used, asked a
  password alone: an account with no password (one its identity provider or
  a passkey signs in) signed there by its recent sign-in, where the step
  asked a code of its authenticator. Every version before this one did so.
  Instances whose circuits ask no second factor to sign were not concerned.
- **What an automation or a webhook names is read against the fields its
  author sees.** Saving one refused a name its table did not have and took a
  field the author's rule hides from them: who manages automations or
  webhooks learnt that such a field exists, and its name, never a value
  (what they made reads with their rights). A hidden field is now refused
  wherever a name goes, by the same answer as a name the table does not
  have; taking back an earlier version of an automation asks the same of
  whoever takes it back.
- **Reading and putting back an earlier version asks what changing it asks.**
  Whoever could change a base's fields read the earlier versions of its
  automations and webhooks (a webhook's address among them, which for a
  chat is its secret), of its dashboards and of the base itself, and put
  them back, as long as they could change fields: none of the rights those
  changes ask was asked. Each kind now asks its own (managing automations,
  webhooks or dashboards, the base's settings), and an automation or a
  webhook put back asks what saving it asks, of the version put back: a
  write to each table it writes, an export of each table its values leave,
  and names the person sees. Only a made role that gave changing fields
  without those rights was concerned.
- **A rule holds whoever it keeps when they change fields.** Someone a rule
  keeps to some rows, or shows a field on some rows, who may also change
  fields, could change how a field the rule reads is worked out (a formula,
  a lookup, a field converted or its options renamed, or one such field is
  worked out from) and read past the rule. That change is now refused to
  them, by a new answer, `field_in_rule` (403), whether made, run later as a
  conversion, or put back from an earlier version; whoever no rule keeps
  makes it, and the rules then read the new definition. A field's name,
  description and checks change as before.
- **An automation or a webhook that names a field someone does not see is
  kept from them.** Whoever managed a table's automations or webhooks was
  shown each of them with every name it held, a field their rule hides from
  them or a field of a table they do not read among them. Such an
  automation or webhook is now left out of the list they read, which says
  how many and no more, and answered as one that is not there when they
  name it, to change, run, test, retry or delete it. Its earlier versions
  are shown and put back only to those who see every field they may name,
  as a view's are: the fields of its table for a webhook, of its base for
  an automation. A field of a table someone does not read is also one they
  cannot name when they save either.
- **The n8n package's credential signs in over HTTPS only.** Its nodes
  called an instance only at an HTTPS address (or HTTP on the machine's own
  loopback), and its credential sent the sign-in, and the client's secret
  with it, wherever its address said, `http://` included. The credential now
  takes an address by the nodes' own rule, and one typed otherwise sends the
  sign-in nowhere. Update the package in n8n.
- **A base's file is weighed before anything in it is unpacked.** What its
  archive holds, once unpacked, may reach 32 GiB in all, and the rows its
  tables declare may not pass the rows an import brings
  (`import.max_rows`): a file past either is refused at its upload, where
  it was unpacked whole first. An empty line is refused as a broken file,
  and a table's lines past the count it declares as soon as the first of
  them comes. An export that would pass 32 GiB unpacked is refused, as one
  past 2 GiB is, so that an instance never writes a copy it cannot read
  back.
- **A message to Teams shows what a row holds as it is.** A Teams card reads
  Markdown, and a value such as `[words](address)` became a link whose
  address its words hid. Each value a message or its title names is now
  written so that it names no address behind other words; an address
  written in a value still shows itself, and the message's own links stay
  links.

### Added

- Two series on `/metrics`: `anygriddb_sso_unavailable_total`, sign-ons the
  identity provider did not serve, and `anygriddb_error_store_unread_total`,
  reads of the error store's settings that failed. The second also writes
  `error store not read` in the log, with the error's kind: settings that no
  longer open with the instance's key sent nothing, and said nothing.
  `anygriddb_database_unreachable_total` now counts the queue's statements
  left unanswered too, as it counted a request's.

### Fixed

- **A link field limited to some rows holds a client's key written as a
  value.** The rows a link field offers held a link chosen in the grid, but
  a client's foreign key written as a value (by the API) or by an import
  took any row its writer reads. Both are now refused outside the field's
  selection (`link_outside_selection`; an import refuses the line and
  writes the rest), and a key a row already holds stays when the selection
  changes, as a link does.
- What reads as a link is underlined, at rest and not only under the pointer
  (signing in, creating an account, the jobs' actions, a new base's other
  ways in, the notices' links), so it is told from the text around it by more
  than its colour. A button drawn as an icon keeps its size in a narrow row,
  where a phone squeezed it below a finger's target, and the name of a field
  an automation sets breaks instead of being cut.
- An import into one of AnyGridDB's own tables whose lines are refused in a
  run (a file of values other rows already hold, say) writes each of them
  about once. It split a refused part in two again and again, and wrote
  every row of such a run once at each of some ten levels: a thousand lines
  refused took near two thousand writes. A single refused line is still
  found in some twenty.
- A table wider than its place shades the side it hides, so a column out of
  sight is no longer missing without a sign (Administration's lists, a table
  in a dashboard, the screens' other tables). A colour, a tag or a date in a
  small table keeps one line, where a colour broke one letter a line.
- Administration's tables are drawn alike: one room for every cell, so a
  page of tokens or of logs reads like the list of accounts, and each header
  stands over its column; their header is a sheet's, as in the grid, with its
  stronger rule. Each table keeps its row's actions in view when it scrolls
  sideways, as the accounts' did, and the tokens of the API and of
  provisioning are one list, which says when each was made on both pages.
  The instance's health lists its sources' load in the same
  table, and the support page draws its jobs, its failed deliveries and the
  accounts to choose once they are read, not an empty frame over their wait.
  Under a system's contrast theme, the side a table hides is marked by a
  dashed edge, where its shade is not drawn.
- The sweep of files no row names walks the store once, a batch at a time,
  and deletes as it goes. It kept every unnamed file it met in memory until
  the end of the walk: on a store another instance shares, whose files all
  look unnamed, as many as that instance holds. It now reads the store's
  marks first, from their own folder, and signs the store before it deletes.
- Every page of the notebook puts its title at the same place: a page and a
  wide one (Administration, the API's page, an import) no longer centre two
  columns of different widths, so a title no longer jumps from one page to
  the next. The home, a new base, a base's settings, the account and the
  instance's health show their parts together once they are read, instead of
  each pushing the others down as it arrives; the trails and the webhooks draw
  their table where its wait stood. A title typed as one long word breaks
  instead of widening the page, a page's buttons go under its title on a
  narrow screen, and a new workspace's page scrolls.
- Checking a MySQL or MariaDB source that keeps AnyGridDB's own fields in a
  side schema waits for that schema as long as for any other statement, not
  for as long as the server says nothing.
- A cell changed twice in quick succession on a slow server no longer says
  that someone else changed it, and a link cell no longer keeps the first of
  two changes: the second waited for nothing, and could reach the server
  before the first. A row's changes now go one after the other.
- "Older" or "Newer" clicked twice, in a base's activity or in
  Administration's sign-in trail, turns one page: the second click turned
  from the page still shown, and showed it twice or went back two.
- A refresh of Administration's limits or alerts that fails keeps them on
  the page, and says above them that this part could not be read again. The
  limits' editor gave its place to the failure until the next refresh, with
  what was being changed in it out of sight.
- A table's rules for a person or a group are shown once they are read: the
  editor showed every field as read and write meanwhile, and could save
  that over them. A base's page, its activity, a webhook's deliveries, an
  automation's runs and a public link's cards no longer move as they arrive:
  what was opened in the base comes with its tables, the navigation draws a
  base's dashboards with its tables, and a list draws its table, or its
  pages, once there is something in it.
- A second click on a button whose action is under way does nothing:
  "Resend" on a pending invitation mailed twice, the first mail's link
  already dead, and the support page could send its test mail, or a
  delivery again, twice. The pages of groups, sources, syslog, a base's
  members, a row's comments, webhooks, views, the account and its second
  factor run their actions the same way.
- The list of workspaces and a workspace's page read every role of the
  instance again for each of its bases: close to a second at 2,000 bases and
  100,000 roles, in the first read of every page the app opens. They read
  them once, in some 30 ms and 6 ms there.
- Mail counts as its reader's language does: the alert of a certificate
  about to expire says "in 1 day" rather than "in 1 days" (in each
  language), a count of thousands is grouped as the language writes it
  ("1,500", "1 500", "1.500"), and French says "0 rôle". Four French mails
  no longer break a line before a colon or a semicolon.
- Warnings are drawn alike on every page, on their surface and with their
  border; the instance's health no longer gives four of them as bare red text.
- The daily and weekly digests read every person's notices of the period at
  once, and held them until the last mail was sent: some 200 MB of the
  server's memory at 1,000 people with 200 notices each. Each person's are
  read in turn, some 9 MB there.
- A row that many rows link to, by a field that shows the link on both
  sides, took one event in its history for each of them, each carrying its
  whole list again: 2,000 rows made, deleted or put back in one write added
  some 90 MB to the change trail, and up to 6 s. The row now takes one
  event for the write, from what it listed before to what it lists after:
  1.6 MB at most there, and some 2 s whether they are made, deleted or put
  back. A restore also says, in that event, what the row listed before the
  restore, where each of its events left out only its own row.
- The operations guide no longer says that an image of a version before
  0.24.0 cannot be downloaded again: some still can. Keep the image your
  stack runs until the new version has started, as the guide says: those
  versions are not maintained, and their images may be withdrawn.
- The notice that a backup ended is tried three times when it fails, as a
  mail is, rather than 25 times over four days.
- An automation's run on a row of a client database, left unfinished by a
  process that stopped, is said in the automation's log, as one on a
  row of AnyGridDB's own tables already was.
- "Me" in a view's filter reads as the person the rows are read for wherever
  they are read: a public link's creator, a calendar feed's owner, and, in a
  link field's choices, whoever picks or writes the link. It was read as the
  text "me" there, so that "has any of me" kept every row out and "has none
  of me" let every row through, the creator's own rows included.
- A public link whose view is sorted by a field moved to the trash opens
  again: the order on that field is left out, as on the view's own page.
- Downloading a view whose filter no longer reads, or a view that is gone,
  says why with a 400 and its code, rather than a server error.
- The browser's tab names the page before the instance's name ("Sessions ·
  Administration · …", a view with its table and its base, a dashboard, the
  sign-in page), so tabs, bookmarks, the history and a screen reader tell one
  page from another.
- Mail to someone is written in the language they read the app in: their
  notices, digests, alerts, security mails, and the words around a notice
  from the administrators. It follows from their next visit to the app;
  until then, and for an invitation, it is in the instance's default
  language, as before. The account's data export says the language.
- Each page of Administration is titled by its own name ("Accounts",
  "Sessions"), under a link back to Administration, so a screen reader's list
  of headings names where one is. A heading is drawn by what it heads on every
  page: a section's, a part's and an entity's name each have one size, and an
  account's name and address, or an automation's, break on a narrow screen
  instead of being cut. The links back to a list, a base or a review look
  alike and are large enough to press.

## 0.31.1 - 2026-12-21

Nothing to do before or after the upgrade.

### Changed

- A table read whole through the API, an assistant's tool or a script is no
  longer counted again on each page: in the table's own order the first page
  counts, its `next` carries the total, and a page counts again only when it
  may reach it (records added meanwhile are read and counted). A table of
  900,000 records read in pages of 1,000 took 14.6 s, now 3.9 s; filtered, a
  read in pages of 100 is close to eight times faster. Between the first page
  and the end, `total` is what the first page counted (ADR 0218).

### Fixed

- A token (an account's, the Administration API's, a SCIM one) or an OAuth
  application clicked twice in a row on its button is made once: the second,
  made while the first was on its way, lived with a secret nobody was shown.
- A form (a public form's link, a form view, the dialog of a new row) waits
  for the files on their way before it sends its answer: its button is off
  until they arrive. Sent before, the answer was saved without them, or
  refused as missing a required file, and a file that arrived after was kept
  for the next answer.
- Ticked rows clicked twice in a row on Duplicate are copied once, and an
  automation clicked twice on Run now runs once: each waited for nothing, and
  a run by hand sent its mail and its calls twice. The buttons are off while
  the first is under way.
- A lookup or a rollup shows what it brings as the field it reads shows it:
  euros as euros, a percentage with its sign, a date in its order, an instant
  in its field's zone, and each box as Yes or No in the reader's language. A
  lookup of a price showed 1,250.5, of a percentage 20, of an instant
  `2026-12-07T13:45:00.000Z`, of boxes `true, false`; the durations alone
  were right. So do a row, a total, a chart, an automation's messages, the
  address a button opens and an exported workbook; a rollup of the earliest,
  the latest or the distinct values too, and a mean or a spread, with the
  decimals it has. A format the field sets itself comes first. In a workbook
  an instant is at its field's hour, and a lookup's list writes its durations
  as hours and its percentages with their sign: its durations were seconds
  there, 5400.
- The figures of a selection count its rows as a number, and those of a
  column of durations are hours: a column of euros counted its rows in euros,
  and durations were added up in seconds.
- A page open on a base reads its rows, its dashboard's figures and the
  list of tables once for a burst of changes to the base's tables or fields,
  and never twice side by side: a program that added thirty fields in a few
  seconds made each open page read all of them thirty times at once.
- An export, or an account's export, whose file cannot be written (a disk
  with no room left, its working folder gone) fails alone and says why: the
  server stopped, with everyone's requests and jobs, when that came between
  two pages, and a workbook's export could wait without end. A full disk is
  said as the instance's lack of room.

## 0.31.0 - 2026-12-21

**If a script calls the import routes**, have it read the new codes of a
refused file (`import_line_too_long`, for instance): `invalid_import` now only
stands for a file that no reader makes out. The status is still 400.

**If a program reads the values an automation puts in a mail or a message**,
have the automation call a webhook instead: those values are now written for
people, and a webhook still carries them as they are stored.

**If you import workbooks that hold percentages**, look at the number fields
they fill: `20%` now comes in as 20, as when it is typed or read from a CSV
file. It came in as 0.2.

**If a program reads exported workbooks**, have it read durations as fractions
of a day and percentages as fractions of one, as any spreadsheet writes them:
they were a number of seconds, and 20 for 20%. CSV and JSON do not change.

**If a script changes, deletes or restores a view some members are limited
to through an API token**, have a person who manages the members do it: the
call is now refused (`view_limits`). Other views are not concerned.

Nothing else to do before or after the upgrade.

### Added

- A field turned into a list proposes its own values as the options, to
  colour, move or delete before anything changes. Every value that was not typed
  again was cleared. A field of more than 200 different values proposes none,
  and says so.

### Changed

- An automation's mails and messages write a row's values as the app shows
  them, in the instance's language: €1,250.50, 1:30, Yes, and 07/12/2026,
  13:45 UTC, instead of 1250.5, 5400, true, and 2026-12-07T13:45:00.000Z. An
  instant is in its field's zone, else in the schedule's, else in UTC, and
  then says so. An address keeps the stored value, whether it begins with
  `https://`, `www.`, `mailto:` or a field; so do written rows, scripts and
  webhooks.
- A dialog asks before it loses what was typed in it. A click beside it leaves
  it open, and Escape or its cross ask first. A change given up at the question
  of its reason says that it was not saved, and gives back what was typed, to
  copy once its table is left. A search asks nothing, nor does a dialog that
  saves each field as it is left, but for what is still being typed.
- The forms of Administration that lost what was typed to a click on another
  page ask first, as the others do: a role, an attribute, a person's
  attributes, the sign-in addresses, a notice to everyone, the key backups are
  encrypted to; a base's webhook too.
- Taking a group's role on a base or a table, someone out of a group or a team,
  or an invitation back asks first, and says what is lost. One click did it, for
  everyone in the group; only one person's role asked.
- A base's activity tells a burst of writes on one line: past five changes of
  a kind by one person in a table within a minute, with the number of rows. An
  import of 50,000 rows filled a thousand pages. One row edited many times is
  one line, with its name and the fields changed, and rows moved by hand say
  so.
- The REST API and the assistants' tools say which record of a batch is
  refused: `record`, its place in what was sent, from 0. The field alone was
  named, and the records had to be tried one by one.
- **A view some members are limited to is changed, deleted, restored or put
  back as it was by a person who manages the table's members, never through
  an API token**, whatever its scope: what such a view shows is those members'
  rule, which no token changes. A script that changed one has its call refused
  (`view_limits`); one that changes another view is not concerned.

### Fixed

- An application that asks a person for access (OAuth) connects whatever its
  library drew. A PKCE verifier with a dot or a tilde, which the standard
  allows, was refused: with some libraries, two connections in three failed. It
  also gets back a `state` that is a number or JSON, which was lost.
- A directory (SCIM) that changes a person's address is heard whichever way it
  names it, `emails[primary eq true].value` among them. The change was let go
  and answered as done: if your directory writes it so, have it send its
  accounts again.
- The API, the assistants' tools, the app's own calls and `/metrics` read a
  token after `bearer` as after `Bearer`. A program that wrote it so was refused.
- A link to a row of a client's table opens that row whatever its key: several
  columns, a decimal such as `1.10`, a number of seventeen digits. "Copy row
  link" in the grid and an automation's `record_url` keep a key that holds `&`
  or `#` whole.
- An exported workbook shows what the grid shows: 1:30 for a duration, which was
  5400, a real percentage, an amount with its currency, the decimals asked for.
- A percentage of an Excel workbook comes in as it shows, 20 for `20%`. It came
  in a hundred times smaller than from the same sheet saved as CSV.
- On a group's page of Administration, a click on a base gave the whole group a
  role there at once, "Viewer" unless it had been changed first. The base is
  chosen, then the role, then "Give the role" gives it, as on a person's page.
- A confirmation the server refuses says so above its buttons, and stays open.
  Eighteen of them closed as if it were done, with a message for a few seconds
  in the corner: turning public links off, revoking every token, deleting an
  account or a base, among others.
- A colour rule on a lookup of checkboxes paints the rows the same condition
  keeps as a filter. "Has any of true" painted none, "has none of true" all.
- A column dropped in a client's table stops only the tables that read it. It
  stopped each table linked to that one, and refreshing their fields did not
  help. Refreshing a table's fields refreshes the tables it reads through its
  links, however far. A table dropped, renamed, or no longer allowed to the source's account
  has its own answer, `source_table_missing`, in place of
  `source_schema_changed`.
- A refused import says why, and which line is at fault: a cell too many, a
  quotation mark never closed, an older Excel file, another encoding, too many
  columns. One sentence, false for most, stood for them all.
- An Excel workbook comes in as its cells show it. A time alone, 8:30 or
  26:15, came in as a day of 1899 that a Duration field refused; a formula
  whose result is 0 or FALSE, empty; one that gives a date, as a bare number;
  a postcode, without its first zero; a text half in bold, without its
  beginning. A column of times is proposed as a Duration. Two kinds of files
  some programs write had their dates wrong: those that count days from 1904,
  and those that write `2026-03-04` where others write a number.
- A heading of an Administration list sorts the whole list, not the fifty
  lines of the page shown. The accounts' sort is in the page's address, as
  their filters are.
- "Test the connection" says when the schema kept for AnyGridDB is missing from
  the client's database, or closed to the source's account. It said Connected,
  and the fields added later were refused.
- A port, a time zone or a limit out of bounds says what the field takes, in
  place of "Invalid input: port".
- The names and types of an import's fields can be read on a phone.
- A filter typed just after another was applied keeps what was typed. The
  view, read again once the first was stored, put the filter back to it, and
  Enter applied the first one again.

### Security

- **A field AnyGridDB keeps beside a client's table reads empty, in a filter
  as on the page, wherever its reader's rule hides it.** A filter on it chose
  rows by what it held, and a field shown on some rows was given on all of
  them. Every version before this one did so. Instances where no field rule
  names a field kept beside a client's table are not concerned.
- An automation's webhook whose body is written as JSON writes each value it
  names as a value of that JSON: a text in quotes keeps its quotes and
  backslashes as characters, and a value outside quotes is put in as it is
  when it is one whole JSON value (a number, true, a list), a quoted text
  otherwise, null when empty.
  What a row held, or what a webhook that starts the automation brought, was
  put in as typed, and could add keys to the body sent. A body that is not a
  JSON object or list, `{{body}}` alone among them, is filled as before.
- A message to Slack, or to a service that takes Slack's, writes each value
  it names with its `&`, `<` and `>` as Slack asks: what a row holds no
  longer becomes a link, or a call to the whole channel. The message's own
  words keep theirs.
- A base's activity names, in an edit, only the fields its reader sees on every
  row. A field a rule shows them on some rows only was named on the others
  too, with when it changed, and counted in a burst of edits. The row's own
  history, which leaves it out where it is hidden, tells the rest.

## 0.30.0 - 2026-12-20

**If a program calls the REST API with a query parameter of its own**, against
a cache for instance, take it out: a parameter the API does not know is now
refused with `invalid_query`, which lists those it takes.

**If a rule reads the sign-in events for disabled accounts**, have it watch
`account_disabled`: `session_revoked` with `admin_disable` is now written only
where a session was open.

**If you kept workbooks exported before this version to import them again**,
export them anew when they hold times: those were in UTC, and a workbook's
times are now read as local ones.

**If a field was copied in a table that has a public link**, look at what the
link shows: the copy of a field its view hides was not hidden with it.

Nothing else to do before or after the upgrade.

### Security

- **An import by key changes a row only where its person may change it by
  hand.** Someone who reads a whole table and edits some of its rows, through
  two roles, has a line that names another row refused on its number, and so
  is a field that a rule lets them write on some rows only. Every version
  before this one wrote it. Instances that give no rule on rows or fields are
  not concerned.
- **What a change of a field's type would do shows values only to someone who
  reads that field on every row.** Anyone else whose role lets them change
  fields is told how many values change, and names the options of a list
  instead of having them taken from the values. Every version before this one
  showed some of them. Instances that give no rule on rows or fields are not
  concerned.
- **The copy of a field is hidden in the views that hide the field**, on their
  public links, and from a role limited to them. It showed there with its
  values. Fields copied before this version stay as they are: where a table
  has a public link, look at what the link shows.

### Added

- A range's links are copied, pasted, filled down (Ctrl+D) and continued with
  its other cells, in one step to undo. A link whose rows go with one row only
  is left out, since the copy would take them, and the page says which links it
  left and why.

### Changed

- The share dialog says what a visitor sees: the rows of a grid, cards for
  another view, and no file. A link made with no expiry chosen says how long
  it lives, the longest the instance allows.
- A public link's cards show five fields, and have a button for every field:
  a visitor had no way to read the others.
- A calendar's address is replaced or revoked once it is confirmed: it stops
  at once for whoever subscribed to it.
- The sign-in trail, and the collectors it is sent to, say who disabled an
  account and who enabled it again: `account_disabled`, then
  `account_updated` with `enabled`. Disabling was `session_revoked`, with or
  without a session, and enabling was not written. A rule that watches
  `session_revoked` with `admin_disable` should watch `account_disabled`.
- The overview counts failed automation runs apart, with a link to the
  automations.
- A workbook holds times as the grid shows them, in the field's time zone or
  the reader's: both ways were in UTC, and said nothing. A file exported
  before this version, imported now, is read as local time: export it again.
  In the hour that comes twice in autumn, the second passage is a text with
  its offset.
- A workbook holds numbers as numbers, so that a sheet adds them up. One of
  more than 15 digits stays a text, which a spreadsheet would round.
- A base's export downloads once it is ready, as a view's does.
- An automation that fails tells whoever made it, in the bell and by the
  channels chosen for "Automation you authored failed", once a day at most.
  That choice covered something else until now, the messages an automation
  sends by its "notify" action: they have a choice of their own, "Message
  sent by an automation". Both start from what each person had chosen.
- An automation whose texts put in a name that nothing gives, such as
  `{{Full name}}` for a field named `full_name`, is refused when it is saved,
  and the name is said. It sent its messages with a hole in them.
- A row added in the grid, at its end or beside another, takes the cursor:
  what is typed next is written in it, without a click. Down from the last
  row goes to the line that adds one, and Up comes back.
- An empty dashboard has the button that adds its first widget. A widget's
  title can be left blank: it takes the one the form shows. A new chart is
  grouped by a list, a person, or a date before the table's title.
- An empty base, and the dialog that makes a table, offer to import a CSV,
  Excel, or JSON file. It was only in the menu beside a base's name.
- A row's menu acts on the rows it is opened on, and says how many:
  "Delete 3 rows". Rows ticked elsewhere are left alone, and a search or a
  filter lets go of them. On a field's name, the menu is the field's.
- A webhook is changed where it is listed: its name, address, events,
  watched fields, condition and header. It had to be deleted and made again,
  with a new secret and its log lost, even to set again a condition the list
  said was broken. On another host, its header is asked for again.
- The row trash restores every row shown at once.
- The limits page says how long something lasts in days, hours, or minutes,
  where it wrote 86,400,000 milliseconds.
- The REST API refuses a query parameter it does not know, with
  `invalid_query` and the list of those it takes. It left it aside: a filter
  misspelt answered every record of the table. A client that adds one of its
  own to the address, against a cache for instance, has to stop.
- An import of a workbook names the sheet it reads, and takes another. It
  read the one the file holds first, often not the first tab, and did not
  say so: it now starts with the first tab shown that holds something.
- An import is told when the first row is data: the columns are then named by
  their place.
- Options shown as radios are gone through with the arrows, and Enter keeps
  the one they stopped at.
- Delete empties a range's links with its other cells. It did nothing on them,
  without a word.
- An invitation sent by email says when its link expires as every other mail
  says an instant, in its reader's language: "1 December 2026 at 10:15 UTC",
  where it wrote `2026-12-01`.

### Fixed

- Leaving a page asks first when a form's answer, a person's permissions on
  a table, a base's description, or an administration form holds something
  that is not saved. It was lost without a word.
- The permissions set for a person are kept while another is looked at, and
  the panel says for whom some are not saved.
- A sort or a filter put on a view one may only read is kept when another
  view is opened and left. It was gone on the way back.
- "Show more" on a public link adds the next rows under those read. The list
  emptied and went back to its top.
- The form builder keeps a redirect address that is not HTTPS in its field
  and says why. The server refused it, and the message did not say which
  setting it was about. A field's display condition is saved once, when its
  panel closes, rather than at each letter.
- An administrator who acts as someone sees that person's bases at once, and
  their own again after. The bases read before the change stayed listed.
- Enter answers "Confirm it is you", "Add a person", "Start a review" and
  every confirmation with a field. A wrong password is said without naming
  an email, and Escape closes the dialog behind again.
- A disabled or locked account is said beside its name in the list of
  accounts, where its column was out of sight. "Their whole sign-in trail"
  opens that person's events, not everyone's.
- A client's table nobody may write says "Read only" beside its name. Typing
  in a cell did nothing, without a word.
- Choosing a source's tables has a search whatever their number past ten,
  and keeps what is ticked through it. Its button stays in view, and a
  missing base is said first.
- A date typed with its separators is the date that was typed: `5/1/2027`
  was saved as December of the year 27. A year in two digits is refused, and
  says so, instead of being saved as a year of the first century. Look for
  dates before the year 1000 in what was typed by hand.
- A dashboard cuts days in the reader's time zone, as the grid does. It cut
  them in UTC: a sale late in the evening counted for another day. The
  preview of what a person sees in a table did the same.
- A calendar of dates with a time writes each row's hour, and orders a day by
  it, unless the view has a sort of its own.
- Going from month to month in a calendar, or along a timeline, keeps the
  buttons in place and the keyboard on the one pressed. The whole view gave
  way to a waiting page at each step.
- The navigation shows the line of the table open, however long the list.
- A table opened from another one's page has an address of its own. It kept
  the view of the table it was opened from.
- A pivot table's total line stays over the lines that scroll under it.
- In a row's panel, a field being edited and a comment being written stay
  with their row. They went on with the next row, and were saved there.
- "Next row" and "Previous row" go through every row of the view. They
  stopped at the hundredth row, or jumped over the rows not read yet.
- Adding, pasting, copying, deleting, or restoring more than 500 rows works,
  as does undoing a delete of more than 100: all were refused. When the
  server refuses rows midway, the grid says how many went through, and
  what did not stays ticked.
- Copying, clearing, or deleting a long selection takes all of it, up to
  10,000 rows. Only the rows already read were taken, and the notice counted
  the others too.
- A paste says which values were refused: the row, the text, and why, with a
  value the field takes. It said how many, for a few seconds, and the cell
  kept what it held before. The notice stays until it is closed.
- A duplicated row keeps its links. They were left out without a word. A link
  whose rows each go with one row only stays with the row copied.
- Undoing a fill puts back what every row held. Rows further down, read for
  the fill itself, were emptied instead.
- A delete that leaves fewer pages than were read no longer leaves empty
  lines at the end of the grid.
- The first letter typed on a list, a person, or a link is part of the
  search. Searching for the choice a cell holds, and picking it, keeps it.
- A cell's files, radios, and checklists open with the keyboard on them.
- Choosing a trigger without a row, such as a schedule, keeps an automation's
  actions, and says which need a row. It replaced them with empty ones.
- A button that no active automation answers says so when it is pressed.
- A file a cell refuses is named, with the reason: a type the instance does
  not take was "Upload refused". A row's history names its files too, where it
  wrote the keys they are stored under.
- The notice that follows a delete says "Undo" on its button, not "Cancel".
- "Earlier" on an automation, a view, a widget or a webhook names what
  changed, where it wrote out the whole of it as JSON.
- The guided tour no longer opens over the first row someone adds, where it
  took what they were typing. It waits for a table that opens with rows.
- A filter on a number reads it as a cell does: with the decimal mark of the
  reader's language, or as hours and minutes on a duration. `11,5` said it
  filtered and showed every row, and a public link of that view showed
  none. A view saved with such a number filters again by itself.
- What a filter cannot read as a number is said beside it, and the filter
  stays open. A condition left blank is no longer counted as a filter.
- A condition keeps its value when its operator changes to one that takes
  it, and Enter applies the filter.
- A search finds a decimal typed with a comma.
- A look at a view's colour rules leaves its colour by field as it is.
- A table's own export is imported back. A column whose field is calculated,
  a link, or a file is left out and says why: one of them refused the whole
  file. The apostrophe an export puts before `=`, `+`, `-` or `@` is taken
  off by itself when the file shows it came from one.
- The lines an import refused are still read in Tasks after its page is
  left, with their field, their value, and the reason. A cancelled import
  says how many rows it kept, and opens its table.
- A column of dates and times without a time zone, or with one of them at
  midnight, is guessed as a date and time. It was a text, or lost its times.
- A CSV file that begins with empty lines, or with the `sep=;` line some
  spreadsheets write, is read from its header. The first was refused, the
  second took that line for the columns' names.
- In Portuguese, a message counts and writes its numbers as Portugal does:
  "0 linhas" and "12 345", where it said "0 linha" and "12.345" as Brazil
  does, beside cells that were right. So do a histogram's bins and the count
  of a source's rows.
- The sign-in trail has words for every event's detail, in each language:
  some, such as a backup's settings or an application's tokens, showed the
  name the trail keeps. A review that takes an administrator's role away writes
  `admin_revoked`, as Administration does, where it wrote
  `administrator_revoked`.
- A public link, a public form, an export and a print give a view's fields in
  the order the app shows them. A link had the table's order: a form could ask
  a question before the one it depends on. An export and a print did not put
  the primary field first.
- Two notification channels ticked one after the other are both kept, as are
  two refused kinds of files: the second could undo the first. The channels the
  instance gives by default say so when they cannot be read.
- A value put back from a row's history into a field converted since is read as
  the conversion reads it. It emptied a multiple select, or a field of people
  or files; what the field cannot hold is now refused, the cell left as it is.
- A field kept in AnyGridDB beside a live client table filters a view as any
  other field does, with every operator of its type. "Is today" on a date, "is
  not ticked" on a checkbox never touched, or "is 12.50" on a number holding
  12.5 found no row.
- A field kept in AnyGridDB beside a live client table follows its row: the
  row's deletion records it, and putting the row back brings it back, where it
  came back empty. A row added with one is no longer said to be unverified.
- What an account may do on a base, open in Administration, is read again when
  one of its roles changes there.
- An import into one of AnyGridDB's own tables refuses the one line whose value
  another row holds, in a field of unique values, or whose row was locked
  meanwhile, names it in its report and writes the others. It stopped there,
  its 500 lines lost, as it never did into a client's table. Refused lines cost
  a few writes each instead of a write for every line of their batch: 10,000
  lines with 20 refused take 2 seconds where they took 21.
- The REST API's description says what `view` does on a list of records: its
  filter and its sort apply, and not its fields, which `fields` names.
- A rollup takes the smallest or the largest of checkboxes: whether all are
  ticked, or one is. It was offered, and the table's page then failed on
  PostgreSQL.
- The usage chart of Administration names the right days west of Greenwich,
  where it said the day before.
- A field kept beside a client's table that is only read is edited from the
  row's panel too, not only from the grid. A calendar and a timeline no longer
  let a row be dragged when the date it would change is read-only for you,
  hidden on that row, or held by the row's state, nor does a kanban a card,
  unless its rows are ordered by hand. A card refused by another stack keeps
  its place among the rows: it changed its order there.
- A row with more than 100 links in one field can be duplicated. The request
  was refused.

## 0.29.10 - 2026-12-20

Nothing to do before or after the upgrade.

### Added

- The interface and system mail speak German, Spanish, and Portuguese, beside
  English and French. A browser that asks for one of them gets it, and an
  instance's default language can be one of them. People who already picked a
  language keep it.
- A date with its month's name, a yes or a no, and the roles of a file of
  people are read in German, Spanish, and Portuguese too, typed, pasted, or
  imported: `14. März 2026`, `14 de marzo de 2026`, `sim`. So is a duration
  with its days in German, `1T 1:01`.
- A view paints its cells by rules: a fill, bold, italic and a size, on the
  fields chosen or the whole row, where a filter matches. They are set in
  the view's Colour menu, and show in every kind of view, the record, a
  print and a public link. A link is given the style, never the rules.
- The demonstration fills nine made-up bases instead of one: a clinic's
  findings beside the water samples, the product's templates, and a base
  that uses every kind of field, with circuits, dashboards, automations,
  rules on what a reader sees, and public links. Seven people sign in to
  it, each with another role. One already started stays as it is.

### Fixed

- A total of durations is written as a duration: at the foot of a grid, in a
  print, and on a dashboard, 3 h 30 read 12,600, its seconds. A chart's axis
  goes by minutes, hours, or days, and a value beside its mark is written as
  its field is, where a mean could read 24.983.
- A base's name in the navigation, and an option's badge, end with "…" when
  they are too long for their place: they were cut in the middle of a letter.
- The command palette keeps an option only when its text holds the words
  typed, each as letters in a row. A person's name no longer lists
  administration pages that merely share its letters, and Enter opens
  what was named.
- The command palette finds a row from home and from any screen, in the
  tables the person may read, not only in the base on screen. Choosing
  it opens the row.
- A notebook page keeps the same column while it loads, so its title does
  not jump when the page arrives.
- On a card, the choices, people, files and links of a field go on to the
  next line instead of being cut to one letter, and a text runs to three
  lines before it is cut.
- A table wider than its place scrolls in its own frame, by keyboard too,
  and the page does not.
- A read that failed no longer looks like an empty list, a zero or a
  setting that is off. The home page, the navigation, the tasks, the
  notifications, the palette, a base's settings, an account's tokens,
  dashboards, public links and Administration say what could not be read,
  and offer to try again.
- A view whose later rows could not be read says so, and keeps its place,
  rather than leaving those places empty. A calendar's day counts and a
  grid's summaries say so too.
- An empty table, and a search or a filter that leaves no row, say so on a
  phone, in a kanban, a gallery, a list, a timeline, a map and a public
  link, as the grid already did.
- A chart with no row to count says so, and is drawn as soon as its table
  has one.
- A calendar whose dates keep a time counts each day's rows, in the
  reader's time zone, as one whose dates are days already did.
- A link to a row opens it when its table is already on screen. One to a
  row that is gone, or that could not be read, says so.
- A row opened from a mail, a notification, a calendar or home stays in the
  page's address, so loading the page again keeps it open.
- Someone who may add rows but not change them adds one from a gallery, a
  list, a kanban or a calendar. Someone who may not sees a form's fields
  closed, and why. Only someone who may change the view rearranges a form.
- A list can be shown without nesting its rows.
- A client's table offers an import when its inserts or its updates are
  enabled, as the sources guide already said.
- An import says why its preview stays closed, and how many rejected rows
  it leaves out of its list. After a failed or cancelled import of a new
  base, the page can be used again.
- A task the server refuses to report on is no longer waited for without
  end; one whose server restarts still is. A failed task says why on
  Support, and so does the export of an account's data.
- A large export is built as a task from the first one asked, when the
  instance does that.
- A webhook by email is offered only where mail is set up, and a delivery
  that had no mail server says so.
- An invitation opened from another account says which address it was sent
  to. Creating an account, or a base, is offered only to someone who can.
- After single sign-on, a second step that could not be read says so,
  rather than showing the password form.
- A source manager reaches Connect a database from the first pages, as an
  administrator does.
- Administration's pages are named as its navigation names them, in the
  guides and in the mails that point there.
- A search or a filter on a link, and an insert of many rows with links,
  take less time on a large table.
- Rows inserted together are all linked, or none is. The history of a row
  they named could keep a link that was refused a moment later.
- The row trash lists more than its first hundred rows, and a client
  table's trash no longer leaves one out when a row was deleted twice.
- A word searched in a SQL Server table whose fields on the page hold only
  numbers and dates finds nothing. It answered with an error.
- A public link locked after too many wrong passwords says so, as does one
  that could not be reached. It answered "Wrong password" to the right one.
- In French, the change trail names its events ("Modification",
  "Verrouillage") instead of giving orders, a session's button says
  "Terminer", and a circuit's step goes "De" one state "Vers" another.
- A grid's middle row height is "Medium" (it said "Average"), and a
  gallery's picture that covers its card is set to "Fill" (it said "Cover",
  the name of the field above it).
- A job whose database keeps the connection and stops answering is given
  up after 65 seconds, as a request already was. The jobs that follow are
  no longer held until the process is restarted.
- A closed port of an Oracle server whose name holds "tls" or "ssl" is said
  to be unreachable. It was said to have a certificate that is not trusted,
  and any other Oracle server was too, once in some 830 tries.

## 0.29.9 - 2026-12-19

### Security

- A shared view that some members are limited to is their rule, and only
  someone who manages the table's members changes what it shows, deletes
  it or restores it. Anyone who could change views could empty its filter,
  and so open the whole table to those members.
- A form named in the list of views a member is limited to opened the
  whole table to them. It opens nothing now, and a list no longer takes
  one.
- A rule on a member's or a group's rows that named a field in the trash,
  brought back with a restored, imported or copied base, no longer applies
  to a field made there later under the same name. It could show them rows
  and values the rule was made to hide. In a base brought back before this
  version, read once the rules that name a field the table does not have.
- Importing a base file holds a few megabytes of its rows at a time, and
  stops at the first value that is wrong. A file made on purpose, small as
  it was, could take all the memory of the instance and stop it.

### Changed

- **A new refusal, `view_limits` (403),** for a change to a view that
  limits members by someone who does not manage them. They copy the view
  to change it.
- A table rule saved through the API without `viewIds` keeps the views it
  names. It gave them all back.
- The first files that nothing names any more are deleted seven days after
  this upgrade, and take room until then. `anygriddb storage sweep` waits as
  long, and says so; `--force` does not wait.

### Fixed

- A view that hides the field it filters by opens for the members limited
  to it, on every way in. It was empty for them alone.
- A listed view whose filter no longer reads closes itself, and no longer
  the other views of the list, nor another role's rule on the same table.
  A filter emptied on screen shows every row to its members, as it does
  to everyone.
- A rule can be saved while one of the views it names is in the trash.
  The view is in the list again once it is restored.
- Administration says that a role limited to some views is narrowed, on an
  account's rights and on a group's page. Pages open on the table hear at
  once that such a view shows something else.
- A copy of an instance left on the same bucket or folder, a database
  brought back without its files, or an empty one started in front of them,
  no longer deletes at night the files it does not know. Each database signs
  the store every night, and deletes nothing until it has been alone there
  for seven days; Health says when another uses it. An instance that runs an
  earlier version does not sign: give a copy a bucket of its own.
- A restore point, a copy of a base or an exported file comes back whatever
  state its base was in. It was refused ("Invalid view", "Unknown column")
  when a lookup or a rollup read a formula, or a computed field of a table
  placed after its own; when a view named a field in the trash; when a
  field's change of type had stopped a view or a rollup; and when a lookup
  went through a link to a table in the trash. The restore points and files
  already made come back too. What no longer read in the base comes as it
  was: a view whose filter names a field the copy does not have shows no row
  until that filter is saved again.
- A restore point, a copy of a base or an exported file brings back every
  link of a row. Past the first 500, they were left out and nothing said so,
  where a link joins many rows to many. The restore points and files already
  made hold all of them: bring one back again after the upgrade to find them.
- A row too large to be read back, 4 MiB of text and links, refuses the
  export, the copy or the restore point that would hold it, and names its
  table. The file was made, and could not be imported.
- A copied base or table keeps the condition of its lookups and rollups,
  which then read every linked row and gave other totals; the format of a
  rollup's figure; the rows a link field offers; what a link, a lookup or a
  rollup says of itself; the order of its fields; and, for a base, the lock
  of its views. Restore points and files made before this version do not
  hold these: set them again after bringing one back.
- An Airtable base comes over whatever its cells hold. One value that a
  field's type refuses here refused the whole base: a link without https://,
  a phone number with words in it, a text past 20,000 characters, a negative
  duration, a select with no choice, with more than 200 or with one past 80
  characters. Such a field now comes as text, or as numbers, and the
  import's report says so; a text too long is cut, and the report says that
  too.
- An Airtable import no longer leaves out, without a word, a record's links
  past 500, the second link of a field that prefers one, a table's fields
  past 200 and its views past 50. A base of more than 100 tables has those
  left out named in the report.
- A table copied whose rollup reads, through a link to itself, one of its
  formulas is copied. It was refused.
- A view's tool left open as the window narrows, a tablet turned for one,
  closes with the bar that folds. It opened by itself the next time the
  view's settings were shown.
- `scripts/restore.sh --in-place` tries the key before it replaces anything.
  With an `AUTH_ENCRYPTION_KEY` that does not open the backup, it found out
  once the database in service was gone, and left the instance stopped; it now
  refuses (status 3) and changes nothing. Its options are also taken before the
  backup's folder, where they ended on "cd: --: invalid option".
- A move from PostgreSQL 17 to 18 that stops midway (no room left, the
  machine off) no longer leaves a new database that the stack would start on
  with part of the data, or none. The stack refuses it and says what to do,
  and `scripts/upgrade-postgres.sh`, run again, starts over from the old
  volume, which it never changes.
- A backup, a restore or the move to PostgreSQL 18 stopped by a missing
  setting ends as a failure (status 1) under the bash of macOS. It said so
  in words and ended with 0, which a scheduled task takes for a backup made.

## 0.29.8 - 2026-12-19

### Security

- A workspace's people, its teams and its settings are read and changed by
  a person signed in, and no longer with an API token, whatever its scope.
  An administrator acting as someone reads that person's workspaces and
  changes none.
- When the only owner of a workspace has their account erased, the
  workspace goes to an owner of one of its bases. It went to its earliest
  member, whatever their role.

### Added

- A workspace's page renames and describes it, renames and deletes its
  teams, and asks before taking someone out, lowering one's own role or
  deleting. A base moves to another workspace from its settings. The
  navigation and the home page keep a workspace its owner has left empty.
- A new base is made in the workspace chosen beside its name, an import
  included. A copy and a restored base go into the workspace of the one
  they come from.

### Changed

- Deleting a workspace is final, with its teams; it must hold no base, the
  trash included. An upgrade removes those already marked deleted: nothing
  gave them back.
- The owners of a base are told when someone joins a team that has a role
  on it, as they are for a group.

### Fixed

- An account that alone owns a workspace can be erased. It was refused,
  to its holder and to an administrator, even when the workspace was empty.
- An administrator who hands a person's bases to another hands over the
  workspace they are in when nobody else owns it.
- A base whose only owner is a team keeps an owner: the last person is not
  taken out of that team, nor the team deleted.
- A new base asked from a workspace's page is made in that workspace: the
  choice was lost at the form's second step.
- The navigation no longer links to a workspace its reader is not in.
- A formula or a script typed fast keeps every key: in Firefox, on a busy
  page, the editor could write back a text it had held a moment before,
  and a key typed since was lost.

## 0.29.7 - 2026-12-18

### Added

- An n8n package, in the repository's `integrations/n8n`: a credential
  that signs in with OAuth (PKCE), a node that creates, reads, lists,
  updates and deletes the records of a table, and a trigger that starts a
  workflow from a table's webhook, which refuses a delivery not signed with
  the webhook's secret. It is installed in n8n, not in the instance, and
  asks nothing new of it (ADR 0212).
- A member can be limited to some shared views of a table, in the table's
  rules. They then reach the rows those views show and the fields they
  show, on every way in: a read with any view or none, a row asked by its
  id, the API, an export, a print, a link, and every write. They change
  none of the table's shared views. A role on the base still opens every
  view. A restore point and a base's backup keep this list, and a restore
  gives it back on the views it makes again.
- Bases belong to a workspace. An upgrade puts the bases of one owner into
  one workspace, which its owners name, and nobody loses a role. A team is
  a group of that workspace: a base's owner can give it a role on a base
  of the same workspace, and on no other. Being a member of a workspace
  does not open a base, nor show who else is in it. A base created through
  the API with no workspace named goes into the oldest its maker owns.

### Fixed

- On a touch screen, what is typed in a field is drawn at 16 pixels at
  least: an iPhone zoomed the page into each smaller field as it took the
  keyboard, and left it zoomed. A field drawn larger keeps its size, and
  a screen used with a mouse is unchanged.

## 0.29.6 - 2026-12-18

### Added

- The command palette finds rows of the open base by a word in their
  stored fields, after the tables, bases and actions its text names.
  It reads the tables that person may read (through a token, those its
  role also exports), a few rows of each and a few tables at once, and
  says when more rows match or how many tables it searched. Choosing a
  row opens it; the table's own search reads it in full.
- A person or a file can be required on a table AnyGridDB keeps: a new
  row fills it, from the new row's form too, and a change cannot leave it
  empty. A public form's answer is the one exception for a person, whom a
  stranger is not shown: the base's members fill it in. A link still
  cannot be required, since rows it names can empty it, and a checkbox
  always holds true or false.

### Fixed

- The field dialog's "Create field" no longer stays greyed without a
  reason: sent without a name or a formula, it says which is missing
  under it and puts the keyboard there. A formula that does not work
  takes the keyboard back to where it says why.
- A value refused in a cell says what its field takes, with a value that
  would do (a number, a date, a date and a time, a duration, an email or
  web address, a colour), instead of "Invalid value".
- That refusal is said under the field it was typed in, or over it at the
  foot of what can be seen, and the field gives it as its description to
  a screen reader. It was a notice at the foot of the screen, which a
  phone's keyboard covers.
- A new base's "Create" and "Import" no longer stay greyed without a
  reason: sent without a name, or a workbook with no sheet kept, the page
  says which and puts the keyboard there.
- A base or a table that does not exist, or is not shared, offers a way
  out: its base when it is a table of a base still there, the home page
  otherwise. On a phone the navigation is folded away.
- An address the app has no page for is drawn in the frame of the sign-in
  page, with the instance's name, and says that it may have been
  mistyped.
- A slow server shows the shape of the app while the session is read,
  instead of a small spinner on an empty screen.
- The page that stops a notice's emails keeps its button after a failure
  other than a link that is not valid: it can be sent again without
  reloading the page.
- A link to shared rows or to a base cut short when it was copied says
  that it does not exist, has expired, or was revoked, instead of
  "Invalid input: token" with a "Try again" that could not help. An
  unsubscribe link cut short says that it is not valid.
- The navigation's dialogs (a new table or folder; renaming or deleting a
  base, a folder or a table) say a refusal, such as a name already
  taken, inside the dialog, which keeps what was typed. A dashboard's rename
  refused no longer closes its dialog.
- A field that types a name (a table, a view, a base, a dashboard, a
  folder) holds 80 characters, what the server keeps, instead of letting
  more through and then answering "Invalid input: name". The length is
  the limit `name.chars`, listed with the others.
- The account's password form says what is missing, two new passwords
  that differ, and a current password that is wrong, under the form and
  in the app's language, and puts the keyboard in the field to correct.
  The pages that reset a password and confirm an account do the same.
  After a refused sign-in or code, the keyboard goes back to the field
  to correct.
- A change of a cell the server never answered, the connection lost on
  the way, is no longer lost with its notice: the notice stays, says what
  was typed, and offers to send it again. One the server refused gives
  back what was typed, with a button to copy it.
- A row opened from a cell's menu ("Expand row") gives the keyboard back
  to that cell when its panel closes, as one opened with Space does. It
  was left nowhere, and the grid had to be clicked again.

## 0.29.5 - 2026-12-17

### Added

- A date or an instant takes an earliest and a latest, both included, set
  on the field. A value already stored stays until it is changed. One
  outside is refused as `value_out_of_range`, as a number is.

### Fixed

- The queue's connections give up after thirty seconds when the database
  accepts one and never finishes signing in. The start waits for them,
  and waited for as long as the server said nothing.
- A failure's log keeps the frames of its stack, each with its file and
  its line. A line of the message that begins like a frame is left out:
  a message quotes what failed.
- A field rule on a client's table cannot hide a column of the table's key,
  nor show it on some rows only: that column is the row's id, so it stays
  visible. A rule saved earlier that hid one no longer does.
- A list's `next` is the text that page gave. Any other text sent as
  `after` is refused (`invalid_query`, detail `after`). A list that was
  in progress on the version before starts again from its first page.
- A reply from the process that reads an import file is kept only when it
  is one of the replies that process sends. Anything else ends the read.
- A filter the API refuses on a field a rule hides says the filter is
  wrong, and not what kind of value that field holds.
- A step the API refuses on a row whose status a rule hides does not say
  which state the row is in.
- A link of a table kept here, given as a plain value, is refused: a link
  is written as a link. A foreign key of a client's table, given as that
  column's value, is held to the same check a link is.
- A read that asks for an exact total records how long that count took.

### Security

- The statement that reads a row of a client's view without a key binds the
  source's secret instead of writing it in the statement. The row's id is
  unchanged.
- The image no longer carries semver 7.8.5, which the server's framework,
  its job queue and the SQL Server client pulled in (GHSA-rfgr-cjwv-66j6):
  it takes 7.8.6. Each of them reads only version ranges written in its own
  code, never a value someone sends; image scanners named it.

## 0.29.4 - 2026-12-15

### Removed

- Limits and usage, in Administration, no longer lists "An import's working
  folder": a folder is now known by the process that made it, not by its age.

### Fixed

- A table of a client's database whose host the instance no longer allows is
  refused, `source_host_not_allowed`, without naming the host: whoever reads
  it, in the app, through the API or by a shared link, was told the address of
  the client's server. Administration's test of the source still names it.
- A request of the API that names a record in its path, to read it or move it
  to a state, leaves its key out of the request log, the traces and the
  failure reports: `/api/v1/tables/…/records/…`. The key of a client's table
  may be an address or a number someone is known by.
- The instance removes, as it starts, the working folders a process that
  stopped part way left in its temporary space (an upload, an import, an
  export, a snapshot), whatever their age. Only an import's parser's were
  removed, and only past an hour: the others stayed through restarts and
  upgrades, which keep the volume, and took more of it at each crash. A folder
  in use, by this process or by another that runs beside it, stays.
- A notice about a row of a client's table (a mention, a reply, a change)
  reaches the daily or weekly digest of whoever chose one. It was refused,
  the row being named by its key, and with it every notice delivered at the
  same moment: their mails went out to no one, though the bell showed them.
- A connection the instance keeps open after a call into a private network,
  where an administrator allows one (a sign-in provider, a notification
  channel, a log collector), serves no later call where private networks are
  refused: each kind of call keeps its own.

### Security

- A row of a client's view without a key is named by a digest of its content
  keyed by a secret of its source's, made for each source as the instance
  upgrades and never shown. An id made of the content alone said something of
  values that a field rule hid, or that a shared link did not give. **Such rows
  take new ids once.** Their comments and notifications, what an automation
  watches or did, and what a webhook sent follow them; a link or a program that
  kept an id will not find its row again.
  A copy of such a view is read live from the upgrade until it is made again,
  which the instance does as it starts.
- An import into a client's table writes a link, its foreign key, as a link
  written in a cell is: to a table its importer reads, and to a row of it they
  may read. A file that maps such a key for someone who cannot read the table
  it leads to is refused whole; a line whose key names a row outside what
  they may read is refused on its number, `access_denied`, whether that row
  exists or not. Both were written before.
- A step of a client row's statuses shows the fingerprint of what it sealed
  only to a reader who may see every field it sealed, and not when those
  fields are older than the history read. The fingerprint, a digest of the
  sealed values, was shown to anyone who could read the row's history, a field
  hidden from them included.

## 0.29.3 - 2026-12-15

### Fixed

- A list's `after` that holds a count no page gave, past what `offset` may skip,
  is refused as every such `after` is, `invalid_query` with the detail `after`,
  through the API, MCP's `list_records` and a script's `records.list`. It
  answered `invalid_offset`, though the request named no offset.

### Security

- A code or a refresh token of an application, given a second time, ends the
  grant it gave, renewals included, and the person's sign-in trail says so
  ("An application's code or renewal used twice"). Both were refused before,
  and the grant went on: whoever held a copy could keep it alive alongside the
  application. **An application that renews one grant from two places at once,
  or retries a renewal whose answer it lost, now loses the grant** and asks the
  person again: renew from one place, one request at a time.

## 0.29.2 - 2026-12-15

### Added

- A program can read a whole table through the API and miss no record. By
  `offset`, each record deleted meanwhile made the next page pass over one, and
  nothing said so. A page now gives `next`, to send back as `after` for the page
  that follows, and null after the last: without a sort, the list goes on after
  the last record given. The MCP tool `list_records` and a script's
  `records.list` take it too. A program that sends `offset` goes on as before
  (ADR 0208).

### Removed

- Limits and usage, in Administration, no longer lists six limits that held
  nothing: five were of the MongoDB and OpenSearch sources that 0.29.0
  removed, and one of a CSV export that a job has replaced.

### Fixed

- An export or a print of a client's view without a key holds every row. Past
  1,000 rows, those alike were left out where a page ended, and nothing said
  so: an export of such a view made before is worth making again.
- The copy kept of a client's view without a key holds every row too: it kept
  one of those alike, and counts, sums and charts read from it were short.
  Its next refresh adds the others, and tells webhooks and automations as it
  tells any row added in the client's database.
- An export or a print of a client's live table in a sort's order holds each
  row once, though its application adds, removes or changes rows meanwhile.
  Past 1,000 rows, some could be missing or written twice. One that moves
  while it is read may come last.
- A file of 2 MiB or more is sent again to an object store whose certificate
  a private authority signed, the stack's own included (`compose.s3.yml`).
  Since 0.28.0 the instance asked the store for such a file without the
  authority named by `S3_CA_FILE`, and told the person who sent it that the
  file storage could not be reached. If you set `NODE_EXTRA_CA_CERTS` for it,
  as 0.29.1's notes said, you may take it out.
- Under a contrast theme of the system (Windows' forced colours), what is
  chosen is seen again: the entry a menu is on, the open table and the open
  view, the cells selected, a switch, the main buttons. A timeline drew no bar
  there, a chart's legend no colour, and a chart's names could be dark on
  black. Choices keep an edge, and colour rules their band.
- Where the keyboard is shows under a contrast theme in every field and
  control: some drew it as a shadow, which such a theme leaves out.
- A page read at 400 %, or on a very narrow phone, keeps its tools: a table's
  last buttons lay past the edge, and opening their menu shifted the whole
  page with no way back. In so low a window the page now scrolls, and the
  view takes the window's height: its rows had next to nothing left.
- On a phone a table's views have a line of their own, under its name: beside
  it they were left the width of one icon.
- The open view's tab comes into sight in the bar, at every width. A view
  opened by a link, or far in the bar, left none marked.
- A page's title keeps the room of a few words, what is done from the page
  under it, and a role's name is read whole in a narrow page.

## 0.29.1 - 2026-12-15

### Fixed

- On a phone or a tablet, the members and groups in a base's settings show
  their names again: the role beside them took the whole line, and the button
  that removes a member could lie outside the screen. The same on a group's
  page, and in the lists of groups and attributes of Administration.
- A list no longer cuts the choice it shows while there is room for it.
- A timeline by quarter or by year keeps the month's name in sight while it
  is scrolled.
- People are named wherever a field brings them: in a chart's or a pivot
  table's groups, put in the order of their names, and in a lookup or a rollup
  of a field of people, in its cells, its exports and the messages automations
  write. An account's identifier stood there.
- A public link no longer gives the fields that hold people, which showed "?"
  and carried the accounts' identifiers, nor the key of a file a lookup brings.
- A file a lookup or a rollup brings is shown as the file it is, in a cell, a
  print and an export, and by its name in a message an automation sends, as an
  attachment field's own now are: its key stood there. Steps that write a field,
  scripts, webhooks and the API still get the key.
- A picture in a narrow cell keeps its size beside the names of other files.
- A chart names the rows without a value and the series it adds up in the
  reader's language, and puts the rows without a value last.
- A chart's legend stands above it and no longer covers it; choosing a name
  there takes its series off the chart, or puts it back. The names on an axis
  are cut to the room they have: some ran out of the chart, or were not drawn.
- A dashboard's widgets stand one under another wherever the page is too narrow
  for its twelve columns.
- On a tablet held upright the navigation folds away, as on a phone, under the
  button at the top left: beside it, the days of a calendar, a form's editor, a
  dashboard and the home page had no room for a name.
- Names are no longer cut on a phone in the lists of groups, attributes,
  accounts, dashboards and automations, nor in a form's fields at any width. The
  page of Automations no longer runs past the screen's right edge.
- The home page names the base of each table to pick up, on a phone too.
- A public form keeps every answer it shows: one whose condition reads a field
  the form leaves out was shown, then dropped when the answer was sent.

### Security

- A process of the stack that crashes no longer leaves a core file, a copy of
  its memory, on a volume or the host: it held the instance's keys, or the file
  being imported. Take the new `compose.yml` with the update, as the guide says.
  If you start the image yourself, give it `--ulimit core=0`. What the host's
  own crash handler may still note, and how to keep the keys out of it:
  `docs/operations.md`, Secrets from files.

## 0.29.0 - 2026-12-14

**If you declared a MongoDB, FerretDB or OpenSearch source, export its tables
before you update.** These sources, deprecated since 0.25.0, are no longer read.
The upgrade is refused while one is declared and changes nothing: the version
you have starts again. `docs/operations.md`, "Update AnyGridDB", gives the steps.

**If a script reads accounts from the administration API**, change it: they come
under `accounts`, and a new one's identifier is `id`.

### Added

- **What an instance sends is signed as Standard Webhooks asks** (ADR 0207): a
  table's webhooks, notification channels and the collector of sign-in events
  carry `webhook-id`, `webhook-timestamp` and `webhook-signature`, which
  libraries for most languages verify. A call kept and sent again later is told
  from a new one. The new guide `docs/integrations/webhooks.md` says what a
  webhook sends and how to check it.
- **The demonstration's file is attested**, as the archive is:
  `gh attestation verify anygriddb-demo.yml --repo ngsanogo/anygriddb` says which
  run of which workflow wrote it.
- **`anygriddb settings check`** reads the settings as a start does and names
  the one it refuses, before an update changes the database. The steps of
  "Update AnyGridDB" begin with it.

### Changed

- **The administration API speaks of accounts.** `GET /api/v1/admin/accounts`
  answers `accounts` in place of `users`, and `POST` answers the new account's
  `id` in place of `userId`. Its document now describes the settings it answers.

### Deprecated

- **The headers `x-anygrid-signature`, `x-anygrid-event`, `x-anygrid-delivery`,
  `x-anygrid-automation` and, on a collector's calls,
  `x-anygriddb-signature`.** Still sent, they leave in 1.0.0. Verify
  `webhook-signature` instead, with the secret you have: the guide gives the one
  step it may need. The event and the delivery are in the body, and an
  automation's calls now name it in `x-anygriddb-automation`.

### Removed

- **Sources that do not speak SQL** (ADR 0206): MongoDB, FerretDB and
  OpenSearch. PostgreSQL, MySQL, MariaDB, SQL Server and Oracle are read and
  written as before, and any of their tables can still be read from a copy.

### Fixed

- **"Find a setting", in Administration, was squeezed to 20 pixels** on a screen
  lower than its menu, a laptop's for one. It keeps its height.
- **A wrong code is said wrong.** At sign-in and when an authenticator app is set
  up, a mistyped, late or already used code was answered "Sign in to continue". A
  sign-in left at its second step too long, or after too many tries, goes back to
  the password and says why; the page stayed on a code it would never take.
- In French, an account or a webhook is « actif », the filters of the accounts
  agree with what they list, and a webhook's events are all named alike.

## 0.28.0 - 2026-12-14

**If your `docker/.env` holds `SMTP_`, `OIDC_` or `SAML_` lines, read them
before you update.** They had no effect; they now apply, and win over what is
set in Administration. Remove the ones you no longer mean. An address in
`http://` or a file that is not there stops the start: `docker compose logs app`
names the line.

### Added

- **An identity provider whose certificate your own authority signed** (ADR
  0204). Paste that authority under Administration → Connections, or name its
  PEM file in `OIDC_CA_FILE` beside `OIDC_ISSUER`. Verification stays on. If
  you added it to the container's own authorities before, that still works.
- **A sign-in begun on a SAML provider's own page of applications works.** It
  was refused as a sign-in that had taken too long.
- **An instance runs with Podman, without Docker and without root**, SELinux
  left on. `docs/operations.md`, "With Podman", says what to install and the few
  things that differ. A start, a backup and its restore are played with it
  every night.
- **An object store whose certificate your own authority signed**: name its PEM
  file in `S3_CA_FILE` beside `S3_ENDPOINT`. Such a store could not be used.

### Changed

- **What comes in or goes out is worked on in `/scratch`**, no longer in `/tmp`,
  which Podman keeps in memory. This release's Compose files say so: there is
  nothing to do. An image run another way still works in `/tmp`, unless
  `TMPDIR` names another folder.
- **Single sign-on is set up in the order a provider asks for it**: the
  addresses to give it come first, saved or not, each with a button that
  copies it. `docs/operations.md` has the steps, for OpenID Connect and for
  SAML. With one provider set up, its button on the sign-in page reads "Sign
  in with your organization".
- **The API's OpenAPI documents are written for client generators** (ADR 0205).
  Functions and types take the tables' names (`listOrdersRecords`,
  `OrdersRecord`) where they took their ids, what a read gives is described
  apart from what a write takes, and every answer is described. The requests
  and the answers have not changed: a client already written goes on as it
  does, and one written again from the new document has other names.
- **The API says which fields a token may not write**: `readOnly`, in a base's
  list of tables, is now true of a field its reader may only see, and of a
  client's table closed to writes. It was true of computed fields alone. A link
  of a client's table is written from the table that holds its key, and is
  read only on the other side, as it already was in fact; a refusal names it.
  The API page of a base says the same.
- **A syslog collector is told which instance speaks.** Each line names its
  sender by the host of `PUBLIC_URL`. It was the container's identifier, which
  changes with every update: a rule of your collector's that expects one is to
  be written again.
- **A file is read for an import in a process of its own** (ADR 0203). It
  was read in a thread, whose memory ceiling did not always hold: a file
  that took more could end the API process, and every page with it. The
  process opens that file and nothing else of the instance, and has no
  network. Nothing to do; a container that limits its processes
  (`pids_limit`) needs room for two more, of a dozen threads each.

### Fixed

- **Mail and single sign-on set in `docker/.env` reach the instance.** The guide
  said they could be set there, and the Compose files did not pass them on:
  nothing happened, and nothing said so. `compose.ca.yml` mounts the private
  authorities that `SMTP_CA_FILE`, `OIDC_CA_FILE` and `SYSLOG_CA_FILE` name.
- **A client's PostgreSQL behind PgBouncer can be added.** It was refused as
  "Source timed out", at once: AnyGridDB asked for its time limit as the
  connection opened, which a pooler refuses. The limit is now each
  transaction's, as it already was for reads and writes, and transaction mode
  works. AnyGridDB's own database still needs its sessions (ADR 0172).
- **A client generated from the OpenAPI document works.** In Python, it read no
  record that held a date and time, and could make no account with the
  administration API. In any language, it did not learn the id of a record it
  made, could not empty a field, and one that checks what it receives stopped
  reading a table once a list gained an option.
- **A new field keeps its letters that count for two.** "Main-d'œuvre" is
  named `main_d_oeuvre` in the API, where it was `main_d_uvre`. Fields that
  exist keep their name.
- **Health says why the file storage does not serve**, and what to look at: an
  address that does not answer, a certificate not trusted, keys or a region
  refused, a bucket that is not there. It said "Error". Whoever sends or opens
  a file is then told the file storage is unavailable, where they read
  "Internal error".
- **A notification channel behind a private authority can be reached**:
  `compose.ca.yml` passes `NODE_EXTRA_CA_CERTS`, which the guide named and
  nothing handed to the instance.
- **`anygriddb trail verify` reads what a collector keeps as JSON**, where the
  message is a field of its own. Every batch was reported missing.
- **A refused single sign-on says why.** A wrong client secret, a person who
  cancelled, an identity provider that was down, an answer that could not be
  verified and an account linked to another identity were all told as an
  address not verified, or as a sign-in that took too long. Each has its own
  sentence on the sign-in page, and its own line in the sign-in trail, which
  said "Wrong email or password" for most. A provider that does not answer now
  brings people back to the sign-in page: they were shown a JSON error.
- **Testing an OpenID Connect issuer says what is wrong**: nobody answers, the
  certificate is not verified, no OpenID discovery at that address, or the
  issuer the provider names instead, such as one with a last slash. One
  sentence was said for all of them.
- **A SAML certificate pasted as the provider's metadata writes it is taken**,
  without its PEM lines. It was refused as invalid.
- **An account made by a SAML sign-in has the person's name**, when the
  provider sends one: it was named by its address. An address sent under its
  usual claim name is read too, where no account was made before.
- **A restore that cannot ask its database about the extensions' rows fails.**
  It went on without them, and said it had succeeded.
- **A workbook whose archive lies about its sizes is refused at once.** Its
  reading waited for five minutes, and held one of the two places an
  instance reads files in: others were told to try again later.
- **A busy team reads a client's MySQL, MariaDB, SQL Server or Oracle without
  "Source timed out".** Past twice the source's connections (ten requests at
  once, as a source is set by default), the next one was refused at once,
  though the server answered. It now waits its turn, ten seconds at most, as on
  PostgreSQL.
- **A page of a MySQL table is read when it is sorted or grouped by long
  values.** With the memory MySQL gives a sort by default, grouping by a link
  that lists thousands of rows, or sorting by texts of hundreds of thousands of
  characters, answered "Source query failed". AnyGridDB now asks for up to 16 MB
  for its own sessions, taken only by a sort that fills them, and keeps a higher
  setting of the server's. Nothing to set, and no right to give the account.
- **Long values that start alike are two groups on MariaDB.** Values the same
  over their first 1,024 bytes were counted as one group, in a grid and in some
  charts. On MySQL and MariaDB, texts are now sorted by their first 1,024
  characters.

## 0.27.0 - 2026-12-14

**If you copy tables through the API, read them again once.** `total` could be
short of the records there are, past ten thousand, without saying so.

**If you post to Zulip, change the channel's address** to the Slack-compatible
one of an incoming webhook bot, then send a test: the former one delivered
nothing.

**If an MCP client sends arguments of its own making, read what it is
answered**: an argument a tool does not know is refused, where it was passed
over.

**If an Alertmanager route reads the `subject` label of `backup.failed`,
change it**: the label is gone.

### Security

- **Field and row rules hold for the links and the files a write names**
  (GHSA-hh4g-rjcx-9xrr). A link to a row that a rule keeps from someone stays
  when they write the rest of the list, where it was removed without a word. A
  link written from the other table asks the right to write each row it
  changes, as that row's own page does. Someone a rule narrows names only files
  they sent, files they see on a row, and those the same cell held before, in
  the app, the API and an import. Nobody else's writes change. Instances where
  no table has a field or row rule were not concerned.

### Changed

- **A Zulip channel takes another address.** It posted to a webhook Zulip
  does not have, and delivered nothing. Paste the Slack-compatible address of
  an incoming webhook bot, as [Rooms and alerts](docs/integrations/rooms.md)
  says.
- A source that stops answering and a backup that fails stay up in
  Alertmanager until the source answers or a backup succeeds. They closed by
  themselves after five minutes, and what should have closed them raised an
  alert of its own. `backup.failed` carries no `subject` label any more: look
  at your routes if one reads it.
- Uptime Kuma is no longer told "up" when a job starts: one that never ended
  passed for one that succeeded.
- A message to a channel ends with the address of the page where the event is
  looked into. It named its source or account by an identifier alone. The JSON
  a webhook receives is as it was.
- **An error store (a Sentry-compatible DSN) is told each failure the log
  holds**, with its place, its kind and code, its stack and the version, and
  still no message or value. A page's failures never reached it, nor did those
  of most background tasks; what did said "Error: internal" and no more. The
  same failure is sent once a minute at most. If yours counts events, expect
  more of them. [Errors and traces](docs/integrations/errors.md) lists what is
  sent.
- A traced request goes by its method and route, where each was "HTTP GET", and
  is a server span. A call that failed is marked as an error under it.
- [Connecting a client database](docs/sources.md) is written anew, in the
  order one needs it, and says what each refused connection means. Its
  statement for SQL Server's side schema failed when pasted whole, and it now
  gives the trigger that watching a PostgreSQL table needs.
- [Connecting an AI](docs/mcp.md) is written anew, in the order one needs it.
- An MCP tool refuses an argument it does not know. A filter sent under
  another name was passed over, and every row was answered.
- The OpenAPI document tells the parameters of a list once, among its
  components, and names them from each table.

### Fixed

- A read replica that stopped answering without closing its connections, as
  when frozen or behind a firewall, held every page of its source up for as
  long as a connection may take to open, or had it refused. The primary is read
  at once, and the replica again once it answers.
- The list of sources hid each one's **Tables**, **Edit** and **Delete** past
  its right edge, at every width of window. They stay in view.
- The form of a source says which password a new read replica asks for, and
  names each of its fields.
- A write right opened or closed on a client's table showed its former state
  for up to fifteen seconds once saved. It shows what was saved, and asks the
  client's database nothing more.
- Testing the connection of a source being edited tried it as it was saved,
  whatever the form held, and said "Connected". It tries what the form holds,
  with the password kept unless another is typed.
- An Oracle listener whose certificate a public authority signed was refused
  unless that authority was pasted, where the form says it need not be.
- A refused connection to a client's database says what is wrong where it
  said something else: a PostgreSQL or MySQL server that does not let
  AnyGridDB's address in (a wrong password, or an unreachable server), an
  Oracle service that does not exist, an Oracle listener that speaks no TLS,
  a firewall that drops the call, a SQL Server account that may not make a
  schema, a certificate whose key or signature is too weak, and which fault a
  certificate has on MySQL, MariaDB and Oracle.
- A pasted certificate that is not one, or lost a line on the way, is named as
  the fault, for a source as for the mail relay. The first was "Invalid
  input", and the second blamed the server.
- **The API's `total` could be short of the records there are**, and said
  nothing of it: past ten thousand, a table read whole was given the number its
  engine's statistics held, so that a program reading until `total` left out the
  last records. REST, MCP and the scripts of automations now count up to a
  million, `totalEstimated` says when the number is an estimate, and
  `exactTotal=true` asks for the count. If you copy a table through the API,
  read it again once.
- A filter refused over the API or MCP was "Invalid filter" and nothing more.
  It says where the filter is wrong and what goes there: its shape, the
  operators the field takes, the values they compare with. The OpenAPI
  document and the MCP tools say how a filter is written, which nothing did.
- A value refused over the API or MCP names its field, a body or a query its
  key, and a step of a status circuit that cannot be taken those that can.
- A scheduled automation that failed told its heartbeat it had succeeded, and
  the trash purge told it before its work was done.
- A Healthchecks address with a slug and `?create=1` lost its start and its
  failure: `/start` and `/fail` went after the query.
- A heartbeat that could not be sent showed nothing on its line. It shows its
  error and the time of its last call.
- The table of channels hid the name of each behind its buttons, at every
  width of window. Its actions stay in view, the answer to a test is said
  under its line, and the delivery log opens in a window, in words.
- An application is registered with each address it may send people back to.
  The form took one, where the API and the guide take several, and it says
  which address cannot be used and why. An address with a backslash is
  refused: a browser reads it as the end of the host.
- The page that asks a person to allow an application had a **Cancel** beside
  **Deny**, which left the application waiting for an answer. **Deny** answers
  it. **Allow** says that a base is to be chosen, where it stayed grey.
- Links to the documentation of Rocket.Chat, Zulip and Uptime Kuma led
  nowhere.
- The file the application gave for Claude Desktop held an address, which that
  client does not take. It gives one that starts `mcp-remote`.
- Each failure is one line in the log, where a page's was two, and says which
  request it was. The log page shows what caused it, and its **Copy** takes the
  failure with the rest.
- `increase()` and the starter alerts miss no first event any more: a counter
  with known labels starts at zero, where it appeared with its first event.
- A DSN whose store is served under a path (`https://key@example.com/errors/12`)
  was posted to the wrong address.
- A channel or a probe whose address no DNS knows says so. It was "not
  allowed", and proposed to allow private networks.

## 0.26.1 - 2026-12-13

**If you copied the guide's line for `cron`, check that your backups are
there.** It wrote its log in a folder that a new install does not have, and no
backup was made: end it with `>> backup.log 2>&1` instead.

**If you installed before 0.26.0, close your settings file**: every user of the
machine may be able to read it. `chmod 600 anygriddb/docker/.env`.

### Security

- Account erasure clears free-text notes on access-review lines that named
  the erased account or that they answered. The lines stay as evidence,
  without that text.

### Fixed

- An API token asked with an empty list of bases reached every base of its
  owner. The list is refused now, and the form says "All bases" while none
  is checked.
- An import proposes a text field for a column of codes written in digits: a
  postal code (`01000`), a telephone number, a part number. It proposed a
  number, which dropped their first zero without a word. The whole file is
  looked at, and a workbook brought in as a base follows the same rule.
- A webhook's header whose value no call can carry (a space of no width
  pasted with a key, a letter outside Latin-1) is refused when it is saved.
  It was taken, and every delivery failed.
- The tables of a base of more than 500 can be put in order again, as can
  long lists of folders, views and dashboards. An order that names an item
  twice and forgets another is refused, and moving an item writes only the
  places that change.
- A base that holds a table of more than 200 fields or 50 shared views, or
  more than 500 links, can be exported, copied, and kept as a restore
  point: each failed with no reason given. Such a table's columns can be
  put in order and hidden, its form laid out, and its rules set. A table is
  made, copied and written whole up to the 500 fields it may hold.
- A dashboard of more than 48 widgets can be arranged again.
- Changing a field in its dialog keeps the settings the dialog does not
  show. Renaming a field, or writing its description, took away its default
  value, a date's own time zone, the plain digits of a client's key (`1234`
  became `1,234`), and the mark that closes a client's list to new options.
- A list's default value follows its option when it is renamed, and goes
  with it when it is taken out: new rows were given an option that no longer
  existed. A default that a field refuses is answered `invalid_default`.
- A client's tables can be exposed together when one is linked to another
  that has a column of its name (`orders`, and `customers.orders`): it was
  refused as "Table already exists". Two keys of one table to the same other
  one make two lists there, `orders` and `orders (shipping_id)`, where both
  were called `orders`.
- A formula that reads one of two fields with the same label keeps it when
  it is saved again: it took the first of them. Such a field is written by
  its own name in the formula's text.
- A second factor, or any other secret, sealed with an `AUTH_ENCRYPTION_KEY`
  the instance no longer has is refused by saying so (`sealed_unreadable`),
  where it answered "Internal error". The guide says how an administrator
  gets back in, and what is to be given again.
- The application started as a role of its own before `database prepare` has
  run says to run it, on an empty database too. It ended on a failure of
  the alert it tried to send.
- A renewed certificate that is refused gives its reason in the log.
- `scripts/build-image.sh` builds before `docker/.env` is filled in, and
  where the secrets are in files.
- The guide's line for `cron` makes its backup on a new install, and its update
  closes the settings file.
- Files are copied to the object store of the stack before the instance
  switches to it, so that none is missing meanwhile.

## 0.26.0 - 2026-12-12

**Before upgrading:** each release now carries what an install is made of,
`anygriddb.tar.gz`, and `compose.release.yml` and
`compose.managed.release.yml` are gone. An install made from the published
image moves to it once, in four commands that keep its volumes and its
settings (`docs/operations.md`, Update AnyGridDB). If you had mounted your own
certificate by a line in `compose.yml`, use `compose.tls.yml` instead: an
update replaces `compose.yml`. From the sources, nothing changes.

### Added

- `anygriddb.tar.gz`, on each release: the Compose files, which run that
  release's image by its digest, and the scripts that back up and restore.
  One command to install, the same one to update, and every command of the
  guide works as it is written (ADR 0201).
- `compose.tls.yml` puts your own certificate in place: two files in a
  folder, one line in `.env`.
- AnyGridDB to try in one command, with nothing to configure: each release
  carries `anygriddb-demo.yml`, which starts an instance on your own
  machine, fills it with a made-up base whose rows were submitted, locked
  and signed, and says how to sign in (`docs/operations.md`, Try it first).
- A reverse proxy on the same machine, or on the stack's own network, may
  forward to the instance in clear, with no certificate to install in it:
  `ANYGRIDDB_PROXY_ALLOW_PLAINTEXT=true`, beside
  `ANYGRIDDB_TRUSTED_PROXIES` (ADR 0199). Off unless you set it. The guide
  has the settings of Caddy and nginx (`docs/operations.md`, Behind a
  reverse proxy).

### Security

- **A rule hides a field it does not name, whatever the field is called**
  (GHSA-p695-qgqc-hxwv). On a table with a field named `constructor`,
  someone whose two roles reach the table could read that field on rows
  where only the role that hides it applied. No other name was concerned.

### Changed

- `scripts/backup.sh`, `scripts/restore.sh` and `scripts/upgrade-postgres.sh`
  act on the stack that `docker compose` runs: the files `COMPOSE_FILE` names
  in `.env`, else `compose.yml`. `scripts/compose.sh` reads it too, and
  `scripts/install.sh` writes it.
- Administration says when a source does not speak SQL: it keeps working,
  and version 1.0 will no longer connect to it. A new one can still be
  added. On the sources list, such a source is marked "Leaves in 1.0".

### Fixed

- A restore given no option started the stack again from `compose.yml`
  alone. An instance behind a proxy, or with your own certificate, came back
  with its port open to every address and the instance's certificate. Name
  your overlays in `COMPOSE_FILE` and it keeps them.
- The guide's way to install a machine with no way out works with the
  published image.
- A field or a state named `constructor` works as any other: such a field,
  when required, could be left empty in a new row, and such a state could
  not be taken out of a circuit.
- The product tour shows all it says: on a computer, the cards of its first
  and fourth steps had no room beside the navigation and the rows, and were
  cut to a line, their buttons out of sight.
- REST API: a base's OpenAPI document says that `createdTime` and
  `lastModifiedTime` are `null` on a record of a client's table, as they
  always were. A program generated from the document, in a strict language,
  refused every record of such a table: generate it again.
- A view's menu no longer offers its earlier versions to someone whose rules
  hide a field of the table: they were refused once they asked.
- In a grid, the active cell stays in sight when the keyboard takes it past
  the bottom edge: it went under the grid's last line.
- In a grid of more than nine rows, a row's number, its lock and the button
  that opens it no longer run over its first cell. On a row with comments,
  their count is the button that opens it.
- A view's filter keeps its meaning when someone who does not see one of its
  fields changes it. Where a condition on that field stood inside one
  alternative of an "or", it was set beside the others instead, and the view
  showed more rows than meant: look again at such filters.

## 0.25.0 - 2026-12-12

**Before upgrading:** take the Compose files of this version with its
image, as always: the stack has one more service, `backup`, and two more
volumes. If you set `BACKUP_AGE_RECIPIENT` or `BACKUP_KEEP_DAYS` for
`scripts/backup.sh`, the service keeps to them too; a key that is not a
whole age public key stops it, and its log says so.

### Added

- The instance makes its own backups. In Administration, Instance,
  Health: every day or every week at the hour chosen, or at once with
  "Back up now"; how long each is kept; an age public key to encrypt them
  to. They hold what those of `scripts/backup.sh` hold, and
  `scripts/restore.sh` restores both. A service of its own makes them
  (`backup` in `docker/compose.yml`, some 50 MB of memory): the
  application can neither read nor remove them. Nothing is scheduled
  until an administrator does it, and a crontab that runs
  `scripts/backup.sh` goes on as before. They go to a volume of the
  stack; `BACKUP_SERVICE_DIR` names a folder on another disk instead
  (`docs/operations.md`, Backups). An instance on a PostgreSQL of your
  own has no such service.
- With a schedule set, administrators are told of a late backup from the
  first one on. Until now an instance that had never reported a backup
  raised no such alert.

### Security

- **What a view's public link shows is changed only by those who could
  have made that link** (GHSA-5qhg-fw5x-vwjc, ADR 0198). A member may
  change a table's views while a rule hides fields or rows from them, or
  without the right to publish. By what they changed of a view, they could
  have a link made by someone else show rows and fields kept from them.
  While a view has a link that opens, its filter, its hidden fields and
  its form now ask the right to make such a link, and no field or row rule
  on the table. With or without a link, a save no longer drops what a view
  says of a field its author does not see, and a view's earlier versions
  are for those who see every field. The change trail names who changed
  each view.
- **A webhook sends as whoever last said what it sends** (ADR 0198): its
  events, its filter, its fields, its values. It went on with the rights
  of whoever made it, rows its last editor may not read included. One
  changed so by someone who may not read or export the table pauses, as
  an automation does, until someone who may saves it.

### Deprecated

- Sources without SQL: databases that speak the MongoDB wire protocol, and
  OpenSearch. They work as before in this version; 1.0 is to leave them
  out. If you rely on one, say so in an issue: what is used is kept.
  Nothing changes for PostgreSQL, MySQL, MariaDB, SQL Server and Oracle.

### Changed

- The database role `anygriddb_backup`, which reads everything and
  changes nothing, now has a password, made at the start and kept in a
  volume only the database and the backup service mount. Nothing to do.
- The last backups say who made them (the schedule, a person, or a report
  from outside) and why one failed.

### Fixed

- Over the REST API with `typecast`, a list holding an object or a `null`
  sent to a text field was kept as the words "[object Object]" or "null",
  and answered 200. It is now refused as `invalid_cell`, as is any value
  that cannot be read exactly. A JSON field takes an object as it is,
  where it took a list alone, and refuses one in which an integer past
  9007199254740991 was rounded on its way (sent as a text, the document
  keeps every digit). A list nested thousands of levels deep answered 500
  and now is refused too. If a program of yours writes lists to text
  fields, look for "[object Object]" in them.
- A colour rule on a linked field ("Client has any of Acme") never
  coloured a row, and one on a field the view hides stopped colouring as
  soon as the field was hidden. Beside another condition, theirs was left
  out, so that the rule coloured rows it says it does not. Rows are now
  coloured as a filter of the same conditions would keep them, and by the
  options of a hidden field too.
- An identity provider that renames a group over SCIM and repeats the
  group's `id` beside the new name, as Okta does, was refused ("Unsupported
  path: id"): the group kept its old name. The name is now taken.
- Over SCIM, an attribute written with its schema before it
  (`urn:ietf:params:scim:schemas:core:2.0:User:active`), which the
  standard allows, was passed over without a word in a change to an
  account, the one that turns it off included, and refused for a group or
  in a filter. It is now taken as the attribute alone is. If your
  provider writes them so, have it send its accounts again.
- Over SCIM, a change to an account's list of addresses took the first of
  the list for the account's; it now takes the one said to be primary,
  then the work one, then the first. An address of another kind added
  beside the account's own no longer takes its place.
- A view whose rows were being read when the network changed (a laptop
  that leaves its cable for the Wi-Fi, a gateway that restarts) showed
  "The rows could not be read" in place of its rows until someone asked
  again. The rows are now asked for once more a moment later, as the rest
  of the page was, and the message comes only if that fails too. A row
  changed by someone else, or a link just saved, is read again the same
  way instead of staying as it was.
- A view that held two filters, one from an early version and one set
  since, applied both; once one of them no longer read, the next change
  to the view kept the other alone. The view now stays closed, as with
  any filter that no longer reads, until its filter is set again.

## 0.24.1 - 2026-12-12

**Before upgrading: nothing to do.** On a MySQL or MariaDB source, a
filter, a sort or a search of a long text may keep or order rows
otherwise than before (see Changed).

### Changed

- On a MySQL or MariaDB source, a long text (`LONGTEXT`) is filtered,
  sorted and searched by its column's own collation, as every other
  text column is; it followed the connection's, `utf8mb4_unicode_ci`.
  Where the two differ in what they tell apart (case, accents), a
  filter or a sort of that column follows the column from now on. On
  MariaDB a `JSON` column is such a long text, in `utf8mb4_bin`: a
  filter, a sort and the search read it by bytes, as MariaDB does, and
  no longer find in it a word written in another case. Nothing to do.
- On a SQL Server source, a text a formula makes of a list that
  `TEXT_SPLIT` cut (`ARRAY_JOIN(TEXT_SPLIT({tags}, ","), " ")`) is
  filtered, sorted and grouped by the database's collation, as the other
  texts a formula makes are; it was compared by code point, case and
  accents told apart. Nothing to do.

### Fixed

- On a MySQL or MariaDB source, a formula that joins a text field to a
  long text (`LONGTEXT`) or a time of day (`TIME`), or that chooses
  between them with `IF`, showed its values and could not be filtered,
  sorted or grouped: "Source query failed". The table's search failed
  with it. It happened wherever the table's collation is not
  `utf8mb4_unicode_ci`, which is so on a server left to its defaults.
  Such a column was read as text by a conversion, whose text held the
  connection's collation as firmly as a text column holds its own, and
  the two joined had none. A long text is now read with its own
  collation (see Changed), and a time's text yields to the field beside
  it. Nothing to do.
- On an Oracle source, a formula that chooses with `IF` or `SWITCH`
  between a text of the national character set (`NCHAR`, `NVARCHAR2`)
  and any other text, a text written in the formula included, stopped
  every page of its table: "Source query failed". Oracle takes the
  results of a choice in one character set: they are now brought to the
  national one, which holds every character of the other. A result that
  is not national and is longer than a national text holds (2,000
  characters, or 16,383 where the database has extended strings) is
  left blank on its row, and its cell says "Text too long". Nothing to
  do.
- On a SQL Server source, a formula that puts a text field beside a text
  made of a list that `TEXT_SPLIT` cut, such as
  `{name} & ARRAY_JOIN(TEXT_SPLIT({tags}, ","), " ")`, stopped every page
  of its table: "Source query failed". So did `ARRAY_JOIN` with a
  separator read from a field. Both now answer. Nothing to do.
- On a MySQL source, a formula that puts a text field beside a text made
  of a list (`ARRAY_JOIN`, `TEXT_SPLIT` and the other list functions), the
  row's own id (`RECORD_ID()`) or a `JSON` column, by `&`, `IF`, `SWITCH`,
  `SUBSTITUTE`, `REPLACE` or `REGEX_REPLACE`, showed its values and could
  not be filtered, sorted or grouped, and the table's search failed with
  it: "Source query failed". On MariaDB `RECORD_ID()` did the same, and a
  list where the field's collation is not the database's. It happened
  wherever the field's collation is not the one the other text holds. The
  other text now follows the field's. Nothing to do.

## 0.24.0 - 2026-12-12

**Before upgrading: keep the image of the version you run on the machine
until this one has started, and do not prune it before: no version
before this one is published here any more** (see Breaking). An update
by the guide needs nothing more.

### Breaking

- **0.24.0 is the first version released under the MIT License, and the
  earliest one this repository publishes.** Versions up to 0.23.x
  were released under the GNU Affero General Public License, version 3
  or later, and their images are not distributed at
  `ghcr.io/ngsanogo/anygriddb`: this replaces what the notes of 0.23.0
  said of them, that each was there under the digest it always had. The
  former addresses, `github.com/anygriddb/anygriddb` and
  `ghcr.io/anygriddb/anygriddb`, are not maintained: rely on neither. An
  instance of an earlier version keeps running from the image its
  machine holds, and is updated to this one by the guide's commands.
  What can no longer be counted on is pulling an earlier version: a pin,
  a mirror or a script that names one by its tag or its digest must
  expect to find nothing, and `docs/operations.md` no longer says how to
  verify one's attestation.
  Where an upgrade is refused and asks a step of the version that ran
  before ("Upgrade refused"), that version starts again from the image
  the machine still holds: keep it until the upgrade has gone through.

### Changed

- AnyGridDB is now published under the MIT License, where it was under
  the GNU Affero General Public License, version 3 or later. "About
  AnyGridDB" in the app says so, every instance serves the new text at
  `/license.txt`, and the image's label names it. `SOURCE_URL` stays for
  someone who runs a version they changed and publishes its source
  (`docs/operations.md`). Nothing to do.
- "About AnyGridDB" names the copyright holder as the license does:
  Issa Sanogo and the AnyGridDB contributors. Nothing to do.
- A vulnerability is reported through the repository's private
  reporting form alone (`SECURITY.md`), and so is conduct in the
  project's spaces (`CODE_OF_CONDUCT.md`): the e-mail address both gave
  is no longer a way to report.
- The documentation says more exactly what the software does and what
  it does not claim. The README: AnyGridDB is at 0.x, no third party has
  audited its security, and whoever runs an instance answers for their
  own regulatory obligations; what an administrator may relax and what
  the role that owns the tables can still do are said where the
  protections are listed. `NOTICE.md`: what the license check reads (the
  npm packages), what else the image holds, the three packages shipped
  with patches, and the Unicode License's notice for the time zone names
  taken from CLDR, which the built application now carries too. Nothing
  to do.

### Fixed

- On a MySQL source, a filter on a formula that replaces what a pattern
  matches by a text read from a field
  (`REGEX_REPLACE({name}, "-", {separator})`) could keep other rows than
  the ones its page shows, or fail with "Source query failed". It
  happened when the replacement held a `$` or a backslash, on a table
  that shows a link, a lookup or a rollup: to filter such a table before
  it reads its links, MySQL copies the formula into the condition, and
  it copied a backslash the formula's SQL wrote as two. The cell itself
  always showed the right text. The backslash is now sent as a value,
  which MySQL copies as it is. MariaDB was not affected. Nothing to do.
- A view sorted or grouped by a formula that is blank on every row, one
  that is only `BLANK()` or `ERROR()`, could not be read from a SQL
  Server source: every page answered "Source query failed". Such a field
  orders nothing, and is now left out of the order on every engine.
  Nothing to do.

## 0.23.1 - 2026-12-11

**Before upgrading: nothing to do.** A program that reads the code of a
429 finds `rate_limited` where it found `request_rejected`; the status
and the `Retry-After` header are as before (see Fixed).

### Fixed

- A view sorted twice by one field, or grouped twice by one, could not
  be read from a SQL Server source: every page answered "Source query
  failed". The editors of a view's sorts and groups let a second level
  take a field the first already holds, and so does the `sort` of a
  read through the API. The first level that names a field now orders
  by it and a later one is left out, on every engine: it ordered
  nothing more. Nothing to do.
- A request refused because its address had sent too many in a minute
  was not told so. The app said "The server could not be reached. Check
  your connection, then try again." to someone who had mistyped a
  password a few times too many, or who shares an office's address with
  many others: it now says that too many requests came from their
  network in the last minute, and to wait a moment. So it does for any
  other refusal the server makes before a procedure runs, each by its
  own sentence. To a program, the answer was a 429 under the code
  `request_rejected`, the one of any refused request: its code is now
  `rate_limited`, and its `Retry-After` header says, as before, how many
  seconds of the minute are left. A SCIM client was answered 400
  `invalidSyntax`, which tells an identity provider that its request is
  wrong and not to send it again: it is now answered 429, as a SCIM
  error. A person on the way to their organization's sign-in reads the
  same sentence on the sign-in page.
- On a MySQL or MariaDB source, some computed texts could not be
  filtered or sorted, and any search of their table failed, each with
  "Source query failed". Three things make such a text: a rule that
  shows a text field on some rows only, for whoever the rule narrows; a
  formula that gives a text field or nothing, `IF({paid}, {name})`; and
  a formula that joins a text field and a number, `{name} & {amount}`,
  or gives one or the other. It happened where the table's collation is
  not the one AnyGridDB's connection asks for (`utf8mb4_unicode_ci`),
  which is so of a database made with the defaults of MySQL 8.4 or
  MariaDB 11.4. The page itself read well, and nothing was shown that
  should not be. Nothing to do: the same filter, sort or search answers
  after the update.

## 0.23.0 - 2026-12-11

**Before upgrading: an update by the guide needs nothing more, with the
guide's commands as they read now. Where the image's name or the
repository's address was written by hand, change it** (see Breaking).
After, on a stack that runs the bundled object store: look at the
backups you keep, and make another where `rustfs_data.tar.gz` is missing
(see Fixed).

### Breaking

- **The project's repository and its image have a new address:**
  `github.com/ngsanogo/anygriddb` and `ghcr.io/ngsanogo/anygriddb`, where
  they were `github.com/anygriddb/anygriddb` and
  `ghcr.io/anygriddb/anygriddb`. The former ones are not kept: count on
  neither. An update by the guide needs nothing more: a version's Compose
  files and its `image-pin.env` are fetched from the new address, and the
  pin names the new image. Change the address wherever it was written by
  hand: a Compose file of your own that names the image, a registry
  mirror, a script that fetches a version's files or its pin, a
  checkout's remote. Every version published
  before is at the new name under the digest it always had, and its
  `image-pin.env`, fetched again, names it there: a pin kept from before
  holds the right digest and the former name, to change in its
  `ANYGRIDDB_IMAGE` line. The attestation of such a version names the
  repository it was built from and is read from the registry, as the
  guide's "Install" says. An instance of an earlier version that checks
  for a newer one asks the former address, and its About window links to
  it: both are right again once it is updated.

### Added

- A row's history goes back as far as the trail does. It showed the
  latest 200 changes and nothing said that earlier ones existed: a
  button under them now shows the 200 before, and so on to the row's
  first, each of which can be put back like the others. The history of
  a row of a client's database still shows its latest 200 changes, and
  now says when earlier ones are kept. A write that was abandoned, and
  the note AnyGridDB keeps of a deleted row's links, no longer take one
  of the 200 places without being shown.

### Changed

- The list of bases, tables and fields every page starts from is built
  in a time that follows its size. A part of it grew with the square:
  for each two-way link, every field of the list was looked through. And
  the home page, to count the rows of the tables last opened, read that
  whole list first: it now reads those tables alone. On generated tables
  of 30 fields with one two-way link each, the list of 500 tables is
  built in 126 ms where it took 258, and of 1,000 tables in 265 ms where
  it took 1.3 s; the home page's counts of six tables take 5 ms whatever
  the instance holds, where they took 222 ms beside 500 tables and 1.2 s
  beside 1,000.
- Each call of the app read its session three times before its own
  work: twice to know who calls, once more to extend it. It reads it
  once. A page of rows also read its table again once the reader's
  rights on it were checked, and counted its rows with a second
  statement where the page, ending short of its limit, already said how
  many there are. On generated rows, a page of a table of 30 rows asks
  the database 11 statements where it asked 19, a page of a larger
  table 16 where it asked 19, and every other call 2 fewer: as many
  round trips saved to a database across a network.
- Pages open sooner. Each page loads its own code, and loaded it while
  it was being drawn: a wait took its place meanwhile, and what follows
  a wait is held back 300 ms so that it does not flash, however soon the
  code came, from the browser's cache included. A page's code is now
  loaded with its address, before the page is drawn: the page before
  stays meanwhile, and a wait shows only once the code has been 150 ms
  in coming. A table also read its first rows twice, before it knew its
  view and again once it did: it reads them once. On generated rows,
  with the app's files in the browser's cache, a table's page loaded by
  its address draws its first row after some 140 ms where it took 600,
  and a table opened for the first time from another page after some
  80 ms where it took 390.
- A first visit asks for far fewer files. The server answers a browser
  six files at a time, and the app was built as 197 script files: 45 of
  them before the sign-in page could draw, 115 before a table's first
  row, each round of six a round trip. What every page needs is now 3
  files, and a table's page 27 in all, for the same bytes. On generated
  rows, with nothing in the browser's cache and 50 ms between the
  browser and the server, the sign-in page draws after some 240 ms
  where it took 640, and a table's first row after some 680 ms where it
  took 1,620; at 100 ms, 430 for 1,170 and 1,370 for 3,010. Where the
  browser and the server share a network, a round trip is a few
  milliseconds and little changes.
- The instance's port speaks HTTP/2 to browsers, and HTTP/1.1 to
  whatever does not ask for it, a socket included (ADR 0196). A browser
  asks an HTTP/1.1 server for six things at a time, and a table opened
  for the first time is drawn from some twenty files and half a dozen
  reads: they now leave together on one connection. On generated rows,
  with nothing in the browser's cache, a table's first row is drawn
  after some 440 ms where it took 560 with 50 ms between the browser and
  the server, and after 770 ms where it took 990 with 100 ms; where a
  round trip is a millisecond or two, nothing changes. There is nothing
  to set: a proxy in front may forward in either protocol, and the
  upgrade of `/ws` stays HTTP/1.1. A connection carries at most 100
  requests at once, the rest waiting their turn, and is closed after two
  minutes of nothing; a request is received whole within five minutes,
  as over HTTP/1.1. The three are in Administration's "Limits and
  usage".
- A page loaded by its address asked for its words, then for its code,
  then for who is signed in, then for what is shared with them, one
  after the other: four round trips before it asked for anything of its
  own. They now leave together, the words and who asks first. On
  generated rows, with nothing in the browser's cache, a table's first
  row comes after some 550 ms where it took 680 with 50 ms between the
  browser and the server, and after 1,000 ms where it took 1,370 with
  100 ms.
- A page loaded by its address asks once for what it asked in three
  turns. It asked who is signed in, then, once answered, for the bases
  shared with them, then, once it knew those, for the table's views, its
  circuit, and its base's people and dashboards: three round trips, each
  waiting for the one before, and only then the table's rows. One read
  now answers them all, each part only as far as who asks may read it:
  nothing of the bases before a second factor the policy asks for,
  nothing about a table that is not shared with them. On generated rows,
  with nothing in the browser's cache and 100 ms between the browser and
  the server, a table's first row is drawn after some 590 ms where it
  took 770 over HTTP/2, and after 880 ms where it took 990 over
  HTTP/1.1; any other page behind a session saves one round trip.
- A full page that still needs a count no longer opens a second
  transaction for it (begin, set local, count, commit): the count runs
  in the page's own. A count stopped by the read's time limit still
  falls back to the estimate, leaving the page. Every read of rows also
  opens its transaction with its time limit in one message, where it
  sent two. With both, on generated rows, a page of a table of 30 rows
  asks the database 10 statements in all, and a page of a larger table 12.
- Once a call knew who calls, it asked the database again for that
  account's second factors, to know whether the policy lets it work;
  the call every page starts with asked three times. They are read with
  the session, or the token, in the statement that finds it. A table is
  asked for its relations only where it has link fields, and a write no
  longer reads again the table its rights were checked on. On generated
  rows, the call every page starts with asks the database 4 statements
  where it asked 7, a page of a table of 30 rows 8 where it asked 10, a
  page of a larger table 10 where it asked 12, a cell changed 16 where
  it asked 19, and every other call one or two fewer.

### Fixed

- A backup could leave the object store's files out and say that it went
  well. `scripts/backup.sh` asks the stack's composition whether it runs
  an object store, and the question could fail where the answer was yes:
  twice in 3,000 runs on the default composition with every core of the
  machine busy, never on an idle one, and every time on a composition
  much longer than the default. The backup then held the database and the
  app's volumes without `rustfs_data.tar.gz`, and its list of sums named
  no such file. `scripts/restore.sh` asked the same way: a stack that runs
  a store could then be restored from a backup without the store's files
  with no `--keep-store-files` asked for, or refuse a backup that holds
  them as made for a stack without a store. Both now read the composition
  whole. **A backup of a stack that runs the bundled object store holds
  `rustfs_data.tar.gz`** (`.age` when encrypted): look at the ones you
  keep, and make another where it is missing.
- A PostgreSQL that stopped answering without closing anything (its
  host froze, its disk stalled, a failover dropped what it was sent)
  held every request already sent to it for as long as it said nothing,
  each with a connection of the pool: a few of them, and the pool had
  none left. A statement is now waited for as long as its own time limit
  and 5 s more, 20 s for a read of rows and 65 s for anything else; the
  request then answers `503 database_unreachable`, as it does when the
  connection ends, and its connection is closed and replaced. What a
  request waits 2 s for before its own work (its count, and the limits
  Administration set) and what `/ready` and `/readyz` ask are given up
  after those 2 s, with their connection: they held the pool's while
  nobody waited for them any more, and the limits' settings held the
  request itself. Every connection AnyGridDB keeps open (the pool's, the
  queue's, the one realtime listens on, one that builds an index) also
  has the system check its server after 30 s of silence, so that one
  gone without a word is found within seconds: a connection that only
  listens would otherwise never have known, and pages would have
  stopped following changes until a restart.
- A change typed then the page left, and a report of the page failing,
  both ask the browser to finish once the page is gone. They share one
  64 KiB budget: five reports of some 7 KB each, or a report beside a
  large change, could fill it and make the browser refuse the change
  outright. They now reserve from one shared pool; when a report would
  not fit, it goes as an ordinary request so the change the person saw
  stays the one kept.
- A file that took more than five minutes to send was cut with a 408,
  whatever its pace: a large attachment, a workbook or a base's archive
  over a slow line never arrived. The time a request is given to arrive
  whole no longer counts for a file being sent, which is cut only when
  nothing of it has come for 15 s.
- A page whose code failed to load stayed broken until the tab was
  reloaded: going elsewhere and coming back drew "This page stopped
  working" again, without asking for the code. The next visit asks for
  it again.
- The bell could count notifications its list did not show. One about a
  table its person no longer reads was left out of the list and kept in
  the count: the home page said that nothing was waiting and that some
  more were, until everything was marked as read. The count is now of
  what the list shows, and a notification left out no longer takes one
  of the places asked for. Both also leave out a table in the trash, or
  of a base there, until it is put back.
- An account could run out of live connections without having any open.
  Each tab holds one, up to what "Limits and usage" allows an account
  (`sockets.per_account`), and gives it back when it closes: of several
  tabs closed together, as when a window closes, one stayed counted for
  as long as the process ran, and so did the connection of a tab closed
  while the database did not answer. Once enough had stayed, the
  account's pages no longer followed changes as they happen until the
  process was restarted. Each connection is now given back, at the next
  renewal (30 s) when the database could not be told at once. Upgrading
  restarts the process, which clears what an earlier version left
  counted.
- A base in the trash was not gone for everything. Whoever held a role
  on it was still told the names of its people and, on the home page,
  how many rows its tables hold and who changed them last; a calendar
  feed made before went on giving the view's events to the person it
  belongs to; and a client's table that is watched or copied went on
  being read in the client's database, a change seen there sent to the
  table's webhooks. None of it happens now until the base is put back,
  as every other read already refused: a watched table then tells the
  changes made meanwhile. The names of a base's people are no longer
  told either to someone whose only table is in the trash.

## 0.22.10 - 2026-12-09

**Nothing to do before upgrading.**

### Fixed

- After a table's rows change, the files its cells name are read again
  to tell those still held from those let go. They were read a thousand
  at a time in the order the rows sat in storage, each page a new read:
  a row changed or deleted meanwhile moved the pages, so a file could be
  read twice and another not at all, and the one not read was counted
  out of the base's storage until the table was looked at again. They
  are now read along the rows' ids, every page as the table stood when
  the first was read, without sorting the whole table again for each
  page.
- A formula brought back from the trash after a field it reads had been
  deleted answered with a server error. It is refused as a lookup is in
  that case, naming the field it misses: bring that field back first.
- A field of files deleted for good, from the trash or by its nightly
  purge, took with it every file it named, even one another field of the
  table still held. A field duplicated with its values names the same
  files as the field it was copied from: deleting the copy for good left
  the original's cells naming files that were gone. Only the files no
  other field names, in the trash included, go with it now. A file lost
  that way before this version cannot be brought back from the instance;
  a backup or a restore point made before the purge still holds it.

## 0.22.9 - 2026-12-09

**Nothing to do before upgrading.**

### Fixed

- In Administration, the change trail and the sign-in trail, read page
  by page, skipped the events written at the same instant as the last
  one of a page: every event one change writes shares its instant, so
  rows added, changed or deleted together past a page's end were left
  out of the next page, either way the trail was read. Each event is now
  shown once, in a steady order; an export, read in one go, held them
  all already.
- An account's data file, which an administrator downloads from the
  account's page, left out of each list the lines of the same instant as
  the last line of each page it read, 500 lines a page: rows a person
  added, changed or deleted together, past a page's end, were missing
  from the file. Every line is now in it.
- `anygriddb trash recover-links` read the deletes of the change trail
  500 at a time, and a delete of more rows than that, made at once by an
  earlier version, kept the links of its first 500 rows only. It reads
  them all; running it again finds the rest.

## 0.22.8 - 2026-12-09

**Nothing to do before upgrading.**

### Fixed

- A status step, a lock or a signature asked on an id that names no row
  answered "Access denied" to someone a row rule narrows, and "Invalid
  row identifier" to everyone else. It now says the id is invalid,
  whoever asks.
- A formula that read another formula, a lookup or a rollup of its own
  row computed that field again wherever it named it, and the fields
  that one read with it: a row of formulas over rollups read each
  rollup's lines as many times as its chain named them, and a page of
  such rows, its count, groups and footers took seconds. Each such field
  is now computed once a row. On generated rows, one row of 34 formulas
  over 14 rollups of 1,000 lines reads in 3 ms instead of 170 ms, a page
  of 100 such rows in 0.1 s instead of 7.4 s, and the same page sorted
  by the last formula of a chain in 0.15 s instead of 3.9 s. A client
  database's tables read as before.

## 0.22.7 - 2026-12-08

**Nothing to do before upgrading.**

### Added

- `/metrics` counts the requests a rate limit refused, by the limit that
  refused them: `anygriddb_requests_limited_total{limit="rate.api"}`. A
  limit that turns people away, many of them behind one address, or a
  client that sends too much, shows there before anyone reports it; the
  limit is the one to raise in Administration › Limits and usage.

### Fixed

- A page whose fields look up or roll up a formula, a lookup or a
  rollup of the rows they link to computed it again for each of its
  rows, and again for each field that read it: a few rows that all link
  to one row of formulas over rollups took a second to read on a small
  server. The page now finds its rows first, then computes each row
  they link to once. On generated rows, 17 rows that each look up the
  same row of 30 formulas over 14 rollups of 1,000 lines read in 8 ms
  instead of 240 ms. A client database's tables read as before.
- A formula refused as too long said only "Formula too long", where
  what made it long was a field it reads, written out in full wherever
  the formula reads it, and again where it compares or checks it: a
  status compared as text, say. It now names the computed field that
  weighs most in it, the one to shorten or to read in a smaller form, in
  the app and in the API's `detail`.
- A page of a client's PostgreSQL table with formulas, lookups or
  rollups could take seconds, or stop at the source's time limit:
  PostgreSQL compiled the statement to machine code (JIT) for longer
  than it took to read it, wherever the client's server or role left
  JIT on. Each read and write on such a source now turns it off for its
  own transaction, as AnyGridDB's own database already did.
- An automation's script never started, and its run stopped with
  "Script stopped", on an installation run from its sources whose
  `node_modules` folder is a link to another folder: the script's
  process may read only its own code and packages, and was refused the
  folder the link leads to. It is now given that folder too, and nothing
  around it. The published image was not affected.

## 0.22.6 - 2026-12-08

**Nothing to do before upgrading.**

### Fixed

- A date written relative to today counted spans of 24 hours from the
  date's midnight in UTC: from noon in UTC, a field's date of today read
  "yesterday" and tomorrow's "today", and an instant of last night read
  this morning "today". It now counts the days of the calendar: a date's
  from the reader's today, an instant's where its field shows it.
- An instant whose field writes its dates as ISO was written day first,
  as a European date: `03/04/2026, 22:05`. It reads `2026-04-03 22:05`,
  its day in the field's zone.
- A map view zoomed out past the whole world lost its shape: the world
  was drawn stretched, its tiles wider than high. It now stays the
  world, at the map's shape.
- A list's option left without a name, or named as one above it, went
  to the server as it was: it refused the whole change without saying
  why, and a new option left blank was dropped. The field's dialog now
  marks that option, gives it the keyboard, and sends nothing until each
  option has a name of its own.

## 0.22.5 - 2026-12-07

**Nothing to do before upgrading.**

### Security

- The image no longer carries minimatch 11.0.8, which the static files'
  server and the spreadsheet writer's zip library pulled in through glob
  (GHSA-3924-r96c-gp9w): it takes 11.0.10. AnyGridDB never reached the
  shared cache the advisory fixes, which glob does not use; image
  scanners named it.

### Fixed

- A base's downloaded file named an accented letter inside a word as the
  letter and an underscore: "Réunion" gave `Re_union.anygriddb.json`.
  The accent is dropped: `Reunion.anygriddb.json`.
- A change made while an undo or a redo was still being saved could be
  passed over by the next undo: picking a link just after a redo, then
  undoing, undid the step redone and left the link. A change made then
  now comes after the step undone or redone, and the next undo takes it
  first; one made during an undo leaves nothing to redo.
- A date or an instant of the years 1 to 99, in the copy of a store that
  speaks no SQL, read empty and was counted among the values that do not
  fit their field. It is kept as the store gave it.
- A view's setting changed just after another one waits for the first
  to be saved before it is sent, and a page reloaded or closed meanwhile
  lost it without a word. Leaving the page before it has gone now asks
  first.

## 0.22.4 - 2026-12-07

**Nothing to do before upgrading.** After it, under Compose (where the
application has a role of its own), a table over 64 MiB whose views are
sorted or grouped waits for the tables' owner to build their indexes:
the start's log says how many, and Administration, Health opens the
alert "Indexes waiting for the tables' owner", mailed to administrators.
Run `docker compose run --rm indexes` once, beside the running instance:
it builds them without holding the table's writes. Until then those
views read as in 0.22.3.

### Changed

- A view sorted or grouped by a text, a number, a rating, a duration, a
  date, an instant or a checkbox reads its pages by an index of that
  field, which the instance builds a few seconds after the view is saved
  and drops once no view needs it: eight at most on a table, those most
  views use (ADR 0195). On 300,000 generated rows and one core, a page
  far down a view sorted by a text took 5.6 s and now 61 ms; by a number,
  0.3 s and now 30 ms. Each such index is written at every change of a
  row. On a table over 64 MiB, an instance whose application has a role
  of its own (the default under Compose) leaves the index to the tables'
  owner: the start log says how many wait, Health opens an alert mailed
  to administrators while any does, and `docker compose run --rm indexes`
  builds them beside the writes.
- A search reads a number or a date field only when the text searched
  could be one: a word no longer turns every number and day of the table
  into text. On 300,000 generated rows and one core, a search over a
  table of three texts, a number and a date counts its rows in 0.3 s
  instead of 0.45 s.

### Fixed

- A link's grid, and a base's link, read on a phone show their rows as
  cards, as the app does, and their bar sorts them. They drew a
  table there, its first column as wide as the screen.
- A calendar's month on a phone counts each day's rows, and lists the
  chosen day's under the month, today's until another is tapped. Each
  event there read "Row…", whatever its name.
- A card's name on a phone takes two lines before it is cut, in the app
  and on a link. It kept one, some thirty letters.
- A map's buttons on a phone stand under it, in one line. Over it, three
  by three, they covered its top right and the pins there.
- A table's bar on a phone keeps within the screen in French too, and
  with filters on: the filter shows its funnel there, and its count. Its
  last button ran past the screen's edge. A popover is no wider than the
  screen: a view's sort drew past a phone's edge.
- Administration, Accounts, on a phone keeps each account's menu alone
  beside its name, and the menu holds Disable and Delete. With the two
  buttons the column of actions covered the name.
- The instance's log no longer says "page failed in a browser" when a
  browser notes that a size observer's last changes wait for the next
  frame ("ResizeObserver loop completed with undelivered notifications").
  Nothing failed: the page drew right, and the warning hid real ones.
- A page closed, or a network lost, while the instance made its answer
  was logged as an error (`ERR_STREAM_PREMATURE_CLOSE`), counted as a
  500 among the server's faults, and sent to the error report when one
  is set. Nobody was there to answer: it is now `request_closed` (499)
  on an info line, as a read left mid-way already was.
- While the instance is under maintenance, each request it refuses
  (`instance_maintenance`, 503) was logged as an error with its stack,
  and a refusal of the tables' API was sent to the error report: the
  operator's own choice read as faults. It is an info line now; the
  caller still gets a 503, and a sign-in refused for it is still in the
  trail of sign-ins.
- An automation run by hand ("Run now") or by a button says it reads,
  deletes and exports rows, as one run on its trigger does. A script
  that made, listed or deleted rows from there wrote "asks rows.read
  without declaring it" in the instance's log and counted it in
  `anygriddb_undeclared_permission_total`, which asks to report it; who
  may run it did not change.
- A part of a page whose read failed says so, with "Try again", where it
  showed an empty list, a setting off, or a wait with no end: on the
  account's page its notifications, muted places, tokens and passkeys;
  a base's members, invitations, links, restore points, rules and
  webhooks; a table's status circuit and automations; the new base's
  templates; and in Administration the policy, Health's checks, sources,
  bases, accesses, webhooks, both trails, notification channels and
  support. The muted
  places said "Nothing muted", and Support "Set up email", when their
  read had failed.
- "Try again" reads again every part of the page that failed, not only
  the one that drew it: on a page of several reads lost together, one
  click brings it back.
- The notification bell, a row's comments and history, a view's shared
  links, a base's trash, and the page that resets a password say when
  their read failed, with "Try again": the bell said "No notifications",
  and a row "No comments". Administration's accounts no longer read
  "0 accounts" while their list loads.
- A change the server refused, or could not receive, is said wherever it
  was sent from. "Mark all as read", "Sign out", "Stop" acting as
  someone, and other buttons with no place of their own to say it did
  nothing visible. A notification opens what it is about even when it
  cannot be marked read: a click on it did nothing.
- A change, an import or a file that never reached the server (the
  network gone, the instance restarting) says "The server could not be
  reached. Check your connection, then try again." It said "Request
  refused", which sent people looking for a right they lacked, and an
  import or a file lost so was told to the instance as a page that
  failed.
- When an automation's runs are dropped for waiting too long, its author
  is told the wait that was passed, as Administration sets it ("Limits
  and usage": an hour to a week). The notice said "more than a day"
  whatever the setting. Notices sent before say the runs waited longer
  than allowed, and so does a dropped run in an automation's runs, which
  said "more than a day" too. The log line and the metric
  `anygriddb_automation_runs_paced_total` no longer say a day either.
- A rating in a form lets Tab go on to the next field: on a form's link,
  in a form's view and in a new row's dialog, it held Tab, and Escape,
  which could not close the dialog from there. In a cell, Tab keeps the
  rating and goes to the next cell, as from any other field; it went
  down, as Enter does.
- A table's grid reached with Tab is framed until an arrow takes its
  first cell, and so is a grid left without a cell after an edit was
  given up. Nothing showed where the keyboard was.
- Administration's list of pages scrolls on its own when it is taller
  than the screen. On a long page its last pages stayed below the
  screen's edge however far the page went, a page Tab reached included.
- In Administration's tables, what Tab reaches is brought clear of the
  header and of the actions that stay at the end of Accounts: a column's
  sort went under them.
- A form's title and description, written in place, and a table's import
  zone show when they have the keyboard. They showed nothing.

## 0.22.3 - 2026-12-06

**Nothing to do before upgrading.** After it, a SQL Server table exposed
before that has a column whose name holds a double quote or a closing
bracket shows it, with its own rights, once its fields are refreshed
(Administration, Sources: Refresh fields, beside the table); an
OpenSearch table fills its objects at its next copy (Refresh now, or its
schedule).

### Fixed

- A paste of more than 500 rows is one step: one undo takes it all
  back, a table that asks for a reason asks once, and leaving the page
  asks first until its last row is sent. It was a step for every 500
  rows, asked as many reasons, and a page left between two of them lost
  the rest without a word.
- A change of more than 500 rows (a paste, a fill, a range cleared) that
  the server refuses after its first request stops there, keeps on the
  page the rows saved before the refusal, says how many, and undo takes
  them back. A paste went on with the rows after the one refused and
  added the rows it needed below; a fill or a range cleared showed every
  row as it was before, and undo passed over it.
- Two changes of one cell that both fail, the server out of reach, show
  what the cell held before the first. The cell showed the first change,
  which no save wrote, until the page could read the row again.
- A SQL Server source shows every column its account may read, whatever
  its name holds. A column whose name held a double quote or a closing
  bracket was left out of the table as if it could not be read, and a
  column named in brackets, such as `[code]`, took the rights of the one
  named `code` beside it: shown as one that may be changed, it was then
  refused by the server.
- An OpenSearch source copies an object's fields that its documents
  write with dotted keys (`"ship.city": "Lyon"`, as logs often come):
  they are gathered into the object, as the index maps them. The copy
  showed that object empty for those documents.

## 0.22.2 - 2026-12-06

**Nothing to do before upgrading.**

### Changed

- A SAML provider signs people in whether it signs the assertion or the
  whole response, as most do by default; both were required, and a
  provider set as it came was refused at every sign-in. A response with
  neither signature is still refused (ADR 0194).

### Fixed

- Leaving a page (closing its tab, reloading it, typing an address) while
  a change could not yet reach the server now asks first, in the
  browser's words: a value still being typed in a cell, a paste of more
  than 500 rows, which goes in several requests, or one change too large
  for the browser to finish after its page. Such a paste was left half
  written, and the value lost, without a word. A small change still goes
  even when the page is left at once, without asking.
- A Google Sheet's link that already gives a file is read as it is: a
  query that answers CSV (`/gviz/tq?tqx=out:csv`, which may name its
  sheet) brought the first sheet in place of the one it names, and a
  sheet published to the web at its older address (`/spreadsheets/d/<id>/pub`
  or `/pubhtml`) was asked by its export, which needs the sheet shared by
  link as well. Both since 0.22.1.
- An import from a link answers that no file could be read when its
  time runs out while an address it was sent to is looked up: it was a
  server error. An empty file, sent or at a link, is said to be
  unreadable, no longer too large.
- A page opened while something changed now shows it: a table's first
  copy of a client's database that arrived as the page opened, or another
  person's change made then, stayed unseen until the page was read again.
  The page's realtime link says how long the page has been reading, and
  the server answers whether anything changed meanwhile (ADR 0193), from
  when the page asked, however long the server took to know its session.

## 0.22.1 - 2026-12-06

**Nothing to do before upgrading.** This release holds all of 0.22.0,
which was never published: read its section below too. A script that
calls the app's own `rows.read` with the flat list `filters` must send
`filter` instead (0.22.0, Breaking).

### Added

- An import reads a share link as its file. A Google Sheet's link, the
  address the browser shows or the one its Share button copies, gives
  the sheet it shows; a link from Google Drive, Dropbox, SharePoint,
  GitHub, or GitLab gives its file. The file must be shared with anyone
  who has the link (ADR 0192).
- A new base takes a workbook from a link as well as from a file: a
  Google Sheet's link brings all its sheets, each one a table to keep or
  leave, as a workbook sent does.

### Changed

- A new account's first page offers to import a spreadsheet beside a new
  base: it opens the new base's page on a workbook, sent or read from a
  link. Its "Connect a database" opens the form of a new source rather
  than the list of sources.
- A source's connection is set on a page of its own, no longer in a
  dialog that ran past the screen with its buttons at the bottom:
  "Add a source" opens `/admin/sources/new`, a source's "Edit" opens
  `/admin/sources/<id>`, with a link back to the sources over the
  title. Leaving the page with something typed and not saved asks
  first; Cancel and Save go back to the list.

### Fixed

- A date and time written with an offset past 15:59 either way
  (`+16:00` to `+23:59`, which RFC 3339 allows and PostgreSQL does not
  keep) is refused as an invalid cell, written as it is or by typecast,
  and an import no longer reads such a column as dates and times; the
  write failed with a server error. A role's end and an access review's
  due date with such an offset are refused as invalid input. The API's
  document says it: a date and time field takes `Z` or an offset of at
  most 15:59. No zone in use goes past 14:00.
- A field that asks a reason for every change says so in its column's
  header to a screen reader, as a field that requires a value does: it
  read only "*" there.

## 0.22.0 - 2026-12-06

Tagged and never published: the checks run before its release found a
server error on the public API, fixed in 0.22.1, which holds everything
below.

**Nothing to do before upgrading.** A script that calls the app's own
`rows.read` with the flat list `filters` must send `filter` instead (see
Breaking); the public API and the views saved are not concerned.

### Breaking

- The app's `rows.read` no longer takes the flat list `filters` an older
  page sent: a client sends `filter`, a group of conditions, as the app
  has for many versions. A view saved with flat filters is still read,
  and becomes a group when it is opened. Nothing to do on an instance.

### Added

- A short product tour on the first grid that has rows: five steps for
  the bases list, the views, filter and search, opening a row, and the
  command palette. Skip or Finish keeps it done in that browser; the
  grid's keyboard tips show after it. Escape skips it.
- When an administrator acts as someone, the owners of every base that
  person can reach are told at once (one notice per owner listing those
  bases), as they already were for emergency access.
- A field's settings open from the list of fields in a table's bar, for
  whoever may change them: in a board, cards, a list, a calendar, and
  the grid on a phone, which have no header to their columns.

### Changed

- A refused input (`invalid_input`) names, in `detail`, the first field
  the request got wrong (`rowIds`, `values.amount`), on the REST API and
  in the app alike. The path stops before any part that is not a plain
  name or an index: text the request carried is never said back.
- The interface reads at one scale: cells, values and the grid's headers
  are 14 px (they were 13), small labels 11 px, titles 20 and 28 px, and
  icons 14 or 16 px. A colour rule's band at a row's edge is darker in
  the light theme and lighter in the dark one, so it shows on the sheet
  in both; a toast that says something went through takes the theme's
  own green. With reduced motion asked for in the system, nothing in the
  app moves.
- Administration lists its pages in one rail beside the page, each under
  its section, so that every page is one click from any other; under
  1280 px they are one list above the page. "Find a setting" narrows the
  rail to the pages whose name or keywords hold what is typed (TLS finds
  Relaxed requirements and Mail and sign-on), and the command palette
  finds them by the same words. The notice of a newer release and the
  one of channels paused after failing are lines of the Overview, no
  longer above every page. Security's first page is now "Policy",
  Connections' "Mail and sign-on", Sharing's "Access without sign-in"
  and "Webhooks and automations", at `/admin/sharing/webhooks`: its old
  address, `/admin/sharing/access`, opens the new one.
- What the app says to everyone in it takes one line of 36 px over the
  page, in one order: acting as someone, maintenance, a lost connection,
  then the instance's announcement; "+ n" opens the others, and a line
  cut short opens whole. Each reader can dismiss the announcement, which
  stays away in that browser until its text changes. A view's description
  is read from a mark on its tab instead of a band over its rows, and
  "Local settings" in the bar says why a reader's changes to a view stay
  in their browser.
- A settings page says beside the setting how its save went: "Saving…",
  then "Saved at" and the time, or what the server refused, under the
  section's title or next to the form's button, as a view's bar does for
  its rows. The toasts that said "Saved", "Settings saved", "Done", or
  that repeated what the page already shows (a role changed, a member
  added, an attribute removed) are gone. A toast is kept for what can be
  undone, what ends out of sight (a job, a mail, the clipboard, a test of
  a connection), and what changes something elsewhere (sessions ended,
  tables added to another base); "Done" after an account's action now
  says which, for whom.
- A page, a list or a panel that waits draws nothing for its first
  150 ms, then the shape of what is coming, at its size, so that nothing
  moves when it arrives: Administration's pages and lists, the home page,
  a table, the navigation, the row's comments and history, dashboards and
  their widgets, the dialogs' lists. The shapes pulse, and hold still when
  the system asks for reduced motion. A spinner is left only in a button
  at work and for the app's first load.
- A table's automations, its status circuit and an import are pages under
  the table's address, with a link back to it: `…/automations` lists the
  automations on the left and opens one on the right
  (`…/automations/<id>`, its runs at `?runs=true`), `…/circuit` edits the
  circuit, `…/import` reads a file in four numbered steps (the file, its
  fields, a preview of its first rows across the page's width, the
  result). A new table imported into a base is at `/b/<base>/import`, a
  new base at `/bases/new`, in two steps (where it starts, then its name
  and what it keeps). Each step has its own address, so the browser's
  back returns to the one before, and a link opens the same screen. A
  page left with changes not saved asks first. An import left while its
  rows are written goes on in the jobs menu. The field's settings stay a
  dialog, wider and in two columns, so that they hold on one screen.
- The command palette (Ctrl K, ⌘ K on a Mac) offers what the screen on
  view lets the reader do, first, under "On this screen": on a table, add
  a row, show or hide fields, filter, sort, group, row height, colour,
  search, undo and redo, export, print, import, the row trash, the
  automations, the status circuit, a new view, the view's link and the
  base's settings. What the reader may not run is not offered, as the
  table's bar does not offer it. A command shows its keys beside it, from
  the same list the keyboard help (?) draws, which the palette now opens
  too. The table's "More actions" is two named menus: "Data" (export,
  print, import, row trash) and "Rules" (automations, status circuit). A
  button's hint opens from the keyboard as from the pointer: the
  browser's own tooltips are gone from buttons and links.
- Under 1280 px, beside the navigation, a table's bar keeps one line:
  the view's settings (fields, sort, group, row height, colour) fold
  behind one button, as on a phone, and the filter stays.
- The rows with no value in a grouped field are "No value" in every
  view: a grouped grid, cards, a chart's key and a printed view said
  "(empty)".
- The navigation draws a base's "Dashboards" line under the base on
  screen alone, when it has a dashboard or the reader may make one,
  instead of under every base unfolded.
- A row's history writes a changed link by the titles of the rows linked
  now, and counts those no longer linked, instead of their ids; a change
  of one field offers "Put this value back" without "Put the row back"
  under it. A base's history shows what a creation made, without an
  arrow from an empty value.
- A shared link says its expiry whole, on a line of its own, and its
  first choice of expiry is "Longest allowed". A base's settings say
  once, not under every table, how a rule narrows a role, and a
  person's role on a table is as wide as its words. Administration's
  empty lists of webhooks and automations say where one is made.

### Fixed

- A value typed in a cell, or any other change, is saved even when the
  page is left at once (an address typed, the tab closed). The change
  waited for the page's next task before it was sent, and a page left in
  between lost it, one time in a few; a change sent is now finished by
  the browser after its page is gone, as long as it is small.
- The total a large table shows from its statistics is never below the
  rows a page has already reached: statistics taken before an import or
  a copy said fewer rows than the last page held until they caught up.

## 0.21.10 - 2026-12-05

**Nothing to do before upgrading.** An import from a link needs the
instance to reach the Internet over HTTPS.

### Added

- An import reads its file from a link: paste the public HTTPS address
  that downloads it, under the place a file is dropped. The file is read
  once, through the same checks as a file sent; an address on a private
  network is refused, and one that opens a web page (a sign-in, a file
  shown on a page) is said to. The instance must reach the Internet over
  HTTPS for it.

### Fixed

- A view's filter left without Apply (Escape, a click beside it) lets go
  of what was written in it. Its next opening showed the conditions
  dropped instead of those the view applies, and Apply then saved them.
- Acting as someone asks why each time. A reason typed then cancelled
  was offered again at the next opening, for the same person or, without
  leaving the page, for the next one, who is told it.
- The colour rules dialog opens on the rules as they are. A rule added
  then cancelled came back at the next opening, and rules changed since
  the last one (an undo, a field put in the trash, someone else's save)
  were not shown, and the next save wrote the old ones back.
- A view saved while one of its fields is in the trash keeps that
  field's colour rules and the conditions its form puts on it: once the
  field is restored, the view colours its rows and asks its questions as
  before. They were lost.
- A path with a part that starts with a dot, such as `/.git/config`,
  answers 404 instead of the app's page, whose 200 told a scanner the
  hidden file was there.

## 0.21.9 - 2026-12-05

**Nothing to do before upgrading.** Administration is now reached from
the account's menu.

### Changed

- A table's header names its base, a link back to it. A view that a
  filter or a search left empty offers to clear them. A row's button to
  open it, its comments and its marks stay in view; on a touch screen,
  the small buttons that a pointer reveals (a base's or a table's menu,
  pin, edit a field) show at once. Administration is reached from the
  account's menu. An empty home offers one thing to do: enable a second
  factor first where the instance asks for one, create a base, or ask an
  administrator. The row panel's Comments and History tabs move with the
  arrow keys.

### Fixed

- A page left while a part of the app was still loading no longer reloads
  itself in place of the page asked for: in Firefox and Safari, a link
  followed or an address typed just as a page opened could bring the person
  back to it.
- Shift+F10 opens the grid's cell menu in Safari too, which never turned
  the key into a menu, though the list of shortcuts offers it; in every
  browser the menu opens under the active cell.

## 0.21.8 - 2026-12-05

**Nothing to do before upgrading.**

### Security

- **An automation's runs and a webhook's deliveries name only the rows
  their reader's rule lets them read** (GHSA-8mxh-qwch-5gpw). Someone who
  manages a table's automations or webhooks through a made role, under a
  row rule, could read there which of the rows kept from them changed,
  and when, and in a run on one of them what its steps said, what its
  scripts logged included. Such a run now says when it ran, how it was
  started and whether it held, and of its steps only their kind and
  whether each held; such a delivery does not say which row it was about.

## 0.21.7 - 2026-12-05

**Nothing to do before upgrading.** After it, an automation run now from
its settings acts as whoever runs it, not as its author (Security).

### Security

- **A button or a run started now no longer acts, through its author's
  automation, where its starter may not** (GHSA-6fvg-c86q-98fp). A member
  who may write a table's rows could press a button on any row by naming
  it, one their row rule keeps from them included, and through a button
  field their field rule hides (since 0.1.0); someone who may manage the
  table's automations through a role made without "Write rows", or with a
  row rule, could run another person's automation now on any row (since
  0.9.1). Either way the automation acted on that row with its author's
  rights. Now a button is pressed only on a row the presser's rule lets
  them write, through a button they see, and the automation still acts as
  its author; an automation run now acts as whoever runs it, with their
  own rights, rules and exports. An automation's runs say who started
  each one, on which row.

- **Comments on a row a member's rule keeps from them are no longer
  theirs to count, change or delete** (GHSA-46r6-fr43-92x7, since 0.1.0).
  A member whose row rule kept some rows of a table from them could still
  read how many comments each of those rows held, by naming its key, and
  change or delete the comments they had written there before the row
  left their rule, naming people in them, who were notified. No value of
  such a row and no comment's text was read. Now comments are counted
  only on the rows a person's rule lets them read, and a comment is
  changed, deleted or resolved only by someone whose rule lets them
  comment on its row.

### Fixed

- **A notification channel refused changes nothing.** A heartbeat made or
  changed with a schedule that is not one was refused, yet saved: made, or
  renamed with its address and settings changed, and its failures cleared.
  The schedules are checked first now, and a channel, its schedules and
  the line on the sign-in trail are written together or not at all.

## 0.21.6 - 2026-12-05

**Nothing to do before upgrading. After it, look at the automations of a
table where a field was deleted for good and a field of the same name
made since** (Security). An automation that names a field that no longer
reads is held, and says so in its settings, until someone saves it
again.

### Security

- **An automation no longer acts through a field made under the name of
  one deleted for good** (GHSA-68h2-fw4m-3352). Someone who may change a
  base's fields but not its automations (a role made with "Manage the
  schema" and without "Manage automations", since 0.9.1) could put a field
  an automation names in the trash, let it be deleted for good (by the
  trash's retention, or by whoever empties it), then make a field of the
  same name, a formula for instance: the automation took it up in its
  conditions, its watched fields, the fields it writes and the values it
  sends, and ran with its author's rights. Its author's automation could
  so delete or change rows the field's maker may not, add rows to another
  table, or mail a row's values to an address their field held. Now every
  place an automation names a field deleted for good names a deleted field
  instead, which no field made later takes up; a script that may read it
  is held until it is read and saved again. An automation that names a
  field in the trash or deleted does not run, says so in its table's
  automations, is logged once and counted
  (`anygriddb_automation_fields_gone_total`), until someone who manages
  automations sets it again; saving it as it is is refused. What to look
  at: the change trail says who deleted each field and who made the field
  of the same name, and an automation's runs say what it did.

### Changed

- **An application can be given a base reached through some of its
  tables.** Its consent page listed only the bases a person holds a role
  on as a whole, and refused the others; it now lists every base an API
  token of theirs reaches something of, and says beside each what: the
  whole base, or only the tables named. The consent and the page read the
  same answer, and the application's token reaches no more than a
  personal token of the same bases: what each use reads is the person's
  roles at that moment.

### Fixed

- A form field shown only on the answer to a field deleted for good since
  was shown to every answer, its condition dropped. Its condition now
  names a deleted field, which no field made later under the same name
  answers: the field stays hidden, on the form and its link, and the
  form's editor says why until its condition is set again. A field the
  table requires stays shown, as before.
- An automation whose condition names a field in the trash stopped every
  automation of its table from reacting to that table's rows, the time
  the field stayed there. It is held alone now, and the others run.
- In Administration, an account's number of bases counted roles that had
  ended and bases in the trash, and left out the bases reached through a
  role on some of their tables, and sorting accounts by it did the same; a
  group's counted ended roles and the trash too. Both count the bases
  reached now, by the account's own roles and its groups'.

## 0.21.5 - 2026-12-05

**Nothing to do before upgrading. After it, look at the public links,
calendar feeds and webhooks whose filter names a field converted, given
other options or deleted since the filter was saved** (Security, the
fourth line). A view whose filter no longer reads shows no rows and says
why; saving its filter again restores it. An API client that sends "is
not" or "is none of" an option the field does not have, or a range
without two ends, is answered `invalid_filter` (Changed).

### Security

- **A new password is refused when it is one of the 10,000 passwords
  people choose most among those of 12 characters or more, the account's
  email address or the part before its @, or the instance's name**,
  whatever its case (OWASP ASVS V6.2.4, V6.2.11, V6.2.12). It holds
  wherever a password is set: at sign-up, the first administrator's
  included, when a sign-up's link is opened, on a change, and through a
  reset link, which also sets the first password of an account made in
  Administration or from the command line. The list ships with the
  application: nothing is sent outside the instance. A password set
  before keeps working, until its holder changes it. The refusal reads
  `password_too_common`.
- **What a session or a token reads is answered with
  `Cache-Control: no-store`** (OWASP ASVS V14.3.2): the app's
  procedures, the tables' API, Administration's API, MCP, a row's files
  and their thumbnails, a calendar feed, and every refusal. Without it, a
  browser could keep rows on disk once their reader had signed out of a
  shared machine; a row's file was kept an hour, a calendar feed five
  minutes. The application's own files keep their year, and its page,
  the instance's logo and the OAuth server's metadata what they said.
  MCP answers now carry the headers every other answer has,
  `X-Content-Type-Options: nosniff` and the policy that nothing frames
  them included.
- The application's page allows no base element (`base-uri 'none'`, OWASP
  ASVS V3.4.3): it uses none, and one slipped into it could not change
  where its relative addresses lead. It allowed one of its own origin.
- **A filtered view's public link, its calendar feed, a dashboard on it, a
  link field's choices and a webhook no longer let out more when a field
  their filter names is changed or deleted** (GHSA-gcwj-952j-3whx).
  Someone who may change a base's fields but not its views (a role made
  with "Manage the schema" and without "Manage views", since 0.9.1; a
  base's owner, under a member's own calendar view and its feed) could
  make such a filter keep fewer rows out than it was written to: by
  converting the field to another type (a value the field no longer takes
  was skipped); by renaming or removing an option that an "is not", "is
  none of" or "has none of" condition keeps out; by converting a field a
  rollup reads, so that the rollup read as empty; or by putting the field
  in the trash until it was deleted for good, which took its conditions
  out of the filter (and a field made later under its name took them up).
  A filter, or the fields a link shows or a form asks, stored in a form
  that no longer read was dropped as well. Every version from 0.1.0 to
  0.21.4. Such a filter now keeps every row out until someone who may
  change it saves it again: a link and a dashboard answer
  `invalid_filter`, a feed answers as one that no longer exists, a link
  field offers and takes no row, a webhook sends nothing (said once in the
  log, counted each time in `anygriddb_webhook_filters_refused_total`),
  and the view shows no rows with a notice that says why. Its condition on
  a field deleted for good stays, as one on a field that no longer exists,
  in views, webhooks, row rules, link fields' choices and rollups'
  conditions. A link whose shown fields or form no longer read is closed
  (`invalid_view`). One webhook's filter no longer holds back the table's
  other webhooks. **To check:** a public link, a calendar feed or a
  webhook whose filter names a field converted, given other options or
  deleted since the filter was saved, and what it sent then; the change
  trail says who changed the field and when.

### Changed

- **A request's range is refused as `invalid_filter` unless it has two
  ends** (`is_between` with `["1", "5"]`, a blank end leaving it open),
  in the app, a view's settings, the REST API and MCP, before anything
  is read. It was refused only once the query was built, and as
  `invalid_view` in a view's settings. A range already stored is read
  as before, and refused where it is applied if it does not read.
- **"Is not", "is none of" and "has none of" an option the field does
  not have are refused as `invalid_filter`** in a REST or MCP request's
  filter, in a row rule (saved, or as it is read: it then keeps every
  row from whoever it binds, as a rule that does not read does), and as
  `invalid_webhook` in a webhook's: they kept nothing out. A webhook's
  condition is checked when it is saved as its deliveries read it: a
  value its field does not take is refused then.
- **A view's filter is saved as the person saving it saw it**: a
  condition on a field in the trash no longer comes back into it when the
  field is restored. While such a field is in the trash, the view shows
  no rows, and its notice offers to save the filter without it.
- **A view as the API gives it names the settings it cannot apply**
  (`config.unreadable`: `filter`, `hiddenFields`, `form`), and a table's
  webhooks say whether their filter still reads (`filterBroken`).

### Fixed

- A division in a formula, and a mean a rollup or a formula computes,
  is rounded once to 20 decimals, half away from zero, on a table
  AnyGridDB stores and on a PostgreSQL source. It was rounded first at a
  scale of PostgreSQL's own, which could turn a 21st decimal of 4 into a
  5: `1 / 20002` read `0.00004999500049995001` instead of
  `0.00004999500049995`. MySQL, MariaDB and Oracle already rounded once,
  and SQL Server wherever its field does not say it may round.
- **A list keeps an item that holds a comma, a semicolon or a quote**
  through a CSV or Excel export and its import, and through a copy and
  its paste: a multiple select's option `a,b` came back as two options,
  `a` and `b`, or was refused, and so did a person whose name holds a
  comma. A list's item in such an export (an option, a person, a linked
  record, a file, a lookup's value) that holds a comma, a semicolon or a
  line, starts with a double quote, or starts or ends with a space is
  now written in double quotes, a quote in it doubled (`"a,b", plain`);
  an import, a paste and the API's `typecast` read it back whole. A list
  without quotes means what it meant: `a, b` is still two items.
- **A text that starts with an apostrophe before `=`, `+`, `-` or `@`
  comes back as it was through a CSV export and its import.** The export
  put its apostrophe before a formula, and an import that took it off
  could not tell `=x` from a text written `'=x`: `'=x` came back as
  `=x`. Such a text now gets one apostrophe more (`''=x`), and an import
  told to take the export's apostrophe off takes one, whatever the
  field. A spreadsheet still runs no cell of the file. A select whose
  options are both `=x` and `'=x` reads a CSV as the export wrote it,
  and an Excel or JSON file, which nothing guards, as it is.
- **A form shows a field that depends on a number as the row its answers
  make would match the same condition in a view**, and a grid tints a
  row by a number as its filter would. The form read a number as a
  float, as JavaScript writes it: it took `0x10` for 16 where a view's
  filter takes no such number, and could not tell
  `12345678901234567890` from `12345678901234567891`. It now reads the
  condition's number as a view's filter does, an answer as its field
  keeps it (`1 500` is 1500), and compares them exactly.
- **A formula shown in a field's settings can always be saved again.**
  The settings show a formula with spaces between its parts and its
  fields by their current names; a formula near 4,000 characters, or
  whose fields were renamed longer, came back longer than the 4,000
  characters a formula could hold, and saving the field was refused as
  `invalid_formula`. The 4,000 characters now count the formula without
  the spaces between its parts and with each field as one, which is the
  same however it is written. Its text, spaces and fields' names
  included, may hold 256,000 characters (`formula.text_chars`). Near the
  limit, a number or a function's name is counted as the settings write
  it: `.5` as `0.5`, `AVG` as `AVERAGE`.

## 0.21.4 - 2026-12-05

**Nothing to do before or after upgrading.** A script that read a
write's `500 internal_error` while PostgreSQL stopped or filled up reads
`503 database_unreachable` or `507 database_full` now (Fixed, below).

### Security

- **On SQL Server, a text compared by a part of it takes `[` as itself**
  (GHSA-58h5-fj6q-r5v3): a condition that contains, starts with or ends
  with a text, and a search, on a client table read from SQL Server.
  Its LIKE read `[` as the start of a set of characters, and only `%`,
  `_` and `\` were escaped: a row rule "starts with `[PUB]`" matched
  every label starting with P, U or B, and a member under it saw rows,
  or values of a field shown on some rows only, that the rule was
  written to keep from them. The other engines read `[` as itself.
- The image no longer carries glob 7.2.3, which the spreadsheet writer's
  zip library pulled in (GHSA-c6wh-w8c3-cv3g): it takes glob 14.0.6, as
  the rest of the image already did. AnyGridDB never reached the path
  the advisory fixes, a glob with an absolute pattern to ignore; image
  scanners named it.

### Fixed

- The API's documents, the tables' and Administration's, say that any
  request may be answered 431: Node refuses an address and headers
  longer than 16 KB together before the request is read, a long filter
  or list of ids included.
- `GET /api/v1/bases` and the MCP tool `list_bases` list a base reached
  through roles on some of its tables only, as when a member's role is
  given table by table: until now they left it out, while its tables
  and records answered the same token. Such a base comes with `role`
  null and no `permissions`, which say what is held on the base itself;
  its list of tables says what the token reads.
- **A write under way when PostgreSQL stops, restarts or crashes answers
  `503 database_unreachable`,** as one that finds it down does. It
  answered `500 internal_error` now and then, which reads as a fault of
  the application. What it had not committed went with the session. A
  job that loses its database so says the same, and a read of many rows
  in turn (an export) that loses it ends at once: it waited forever, and
  kept a connection of the pool. `anygriddb_database_unreachable_total`
  counts these connections too.
- **A write that PostgreSQL refuses for a full disk answers
  `507 database_full` each time it says so,** the write it was making
  when it stopped included. As it stops, PostgreSQL tells that
  statement its disk is full; the rollback that followed on the closed
  connection failed in turn, took the place of what PostgreSQL said,
  and the write answered `500 internal_error`. A write from a page,
  refused so, carried the code under the status 400. Each refusal is
  counted in `anygriddb_database_full_total`, and a job that meets one,
  or loses its database, is logged as a request is.
- **A start refused for its settings ends on the sentence that says
  why,** and a code that says it failed: a database that asked for a
  password none was given, refused the sign-in or did not answer, a
  setting of the environment, a certificate or key file that cannot be
  read or used, a files' folder that cannot be written. A stack followed
  the sentence, and for the database a second failure of its own, which
  buried the cause. `anygriddb database prepare` given a database that
  gives no connection says so in one sentence too.

## 0.21.3 - 2026-12-04

**Nothing to do before or after upgrading.** A script or client that gave
a role on a table, by an account's id, to someone the base does not
reach yet is answered `unknown_account` now: it invites that person to
the base first (Security, below).

### Security

- **A role on a table is given only to someone its base already
  reaches** (GHSA-x8c4-3h24-53fg): a role there, on the base or one of
  its tables, their own or a group's, current or ended. Anyone else is
  invited by address, as on the base's screen. Given any other id, the
  call answers as for an id that names no account. Until now someone
  who manages a base's members could give a table's role to any account
  of the instance by its id, without an invitation, and then see that
  account's address and name among the table's people.

## 0.21.2 - 2026-12-04

**Nothing to do before or after upgrading,** unless something reaches
the instance over TLS 1.2 with CBC suites alone: it is refused now
(Security, below). Fields added to one table at the same moment each
take a place of their own.

### Fixed

- **Fields added to one table at the same moment each take a place of
  their own.** Each moves the fields after its place; two at once
  deadlocked on those fields, or each missed the other's new field and
  left two in one place, so the order of the table's fields was no longer
  certain. One waits for the other now, on AnyGridDB's own tables, a
  client's table and a table of a base put in a source.
- **Listing one's jobs no longer warns in the log** that it checks a right
  it does not declare: whether a finished export or snapshot may still be
  downloaded asks the same rights as the download itself.

### Security

- **Over TLS 1.2, the instance offers only suites that authenticate what
  they encrypt:** AES-GCM and ChaCha20-Poly1305, with an ECDHE exchange.
  It also offered AES-CBC, some suites with SHA-1, as Node does by
  default. TLS 1.3 is unchanged. A client that offers nothing else over
  TLS 1.2 is refused; no browser or HTTP library of the last ten years
  is such a client. A proxy in front that forwards over HTTPS must offer
  one of these suites, as every current one does. A certificate renewed
  or replaced keeps the same list.

## 0.21.1 - 2026-12-04

**Nothing to do before or after upgrading.** A field shown on some rows
only no longer reads its value on the others on a client's SQL Server or
Oracle table that stores it as a float; a table with many formulas on a
MySQL or MariaDB source asks much less memory of its server.

### Fixed

- **A count, a footer, a chart and a page that shows some fields compute
  only the fields they read.** Each carried every field of its table,
  each formula computed and each link and lookup read, and MariaDB
  compiles them all: a footer of six figures over a table of 160
  formulas held 2.1 GB of a MariaDB source's memory, 7 MB now, and the
  count read beside each page of it some 240 MB. A table with many
  formulas on a MySQL or MariaDB source asks much less of its server.
- **A MySQL or MariaDB date and time read in a zone is read where it is
  used,** not through a subquery each time, which MariaDB holds some
  2 MB for: a page of those 160 formulas takes half the memory it took.
- **A lookup or a rollup of a list whose formula reads a number or a date
  out of text** no longer fails its table's page with a syntax error:
  the end of the formula's pattern was replaced by the link's condition.

### Security

- **A field shown on some rows only (ADR 0144) holds nothing on the
  others, on a client's table that stores it as a float:** SQL Server's
  `float` and `real`, Oracle's `FLOAT`, `BINARY_FLOAT` and
  `BINARY_DOUBLE`. A page carried the stored value on every row, those
  it said hid the field included, and a filter or a sort read it there
  too; since 0.15.2. And a field of a client's Oracle table read as a
  date, hidden from a reader, no longer answers a filter on its day,
  which read what it stores on every row. **Look at who holds such a
  rule on such a table: they could read what it hid.**

## 0.21.0 - 2026-12-04

**Before upgrading:** a script that makes, changes, lists or runs
automations or webhooks with an API token, or sets the map's tile server
with a token of the administration API, is now refused: move it to the
screens. **After:** each sealed row of a client's table gets one
`resealed` entry in its trail, and the Security entries below say what
to look at for each fault this version closes (advisory
GHSA-jpf4-7rrf-983x).

### Breaking

- **An API token no longer makes, changes, lists or runs automations or
  webhooks** (ADR 0178): they went on once it was revoked. A script that
  does is answered `access_denied`: do it from the table's screens. What
  such tokens made still runs: **look at your tables' automations and
  webhooks.** The REST API and MCP are not concerned.
- **Files, prints, links, calendars, webhooks, automations and tokens
  hold only what a role with the export lets out** (ADR 0179). For
  someone who reads more through another role, they held all of it. A
  file made before for someone in that case is no longer served: export
  it again. A script is refused a table its author may not export, and
  a table's rows are not copied for someone whose exporting roles show
  only part of them. A token reads files, comments, the trash, a base's
  activity and row counts the same way, and an automation's conditions
  read no more than it may take out.
  **Look at the public links, calendars and webhooks of people who hold
  a role without the export beside one with it.** Nothing changes for
  someone whose roles all export.
- **A token of the administration API no longer changes the map's tile
  server or its credit:** the server every map asks learns which places
  the instance's people look at, and a token gives no proof. A script
  that sets them is answered `admin_token_setting`: set them in
  Administration.

### Fixed

- The container's health check, `anygriddb health`, loads its probe
  alone: some 57 MiB for under a tenth of a second. It loaded what every
  command needs, PostgreSQL's client and each client engine's driver among
  them: some 145 MiB and a quarter of a second, every ten seconds in the
  bundled composition, beside the application and within its memory
  limit. With the application held to 320 MiB, the kernel stopped it
  while a table was being filled. The other commands load what they use
  when they are asked for.
- A migration that fails as it runs is named. The start said "database
  migration failed" and the kinds of the errors; it now says which
  migration failed with PostgreSQL's code, whether this start kept the
  migrations before it (the version that ran before then no longer
  starts on the database), and to correct the cause, which PostgreSQL's
  log names, and start again. A channel told of `migration.failed` is
  given the migration's name, where one that shows a sentence read
  "Migration startup failed", and hears it at once where the application
  migrates as the tables' owner (on a PostgreSQL of your own); it heard
  it only once the application started again. In the bundled
  composition `prepare` reaches no channel, and the event still waits for
  the application's next start.
- A MySQL or MariaDB `DATETIME` before 1970, or after 2037, was read in
  UTC where it is in the source's zone, and written so: `CONVERT_TZ`
  leaves such a value as it is, and MySQL's zone tables end in 2037. A
  birth in New York in 1955 read five hours early. The same held for a
  day, an hour or a format of such an instant in the reader's zone, and
  for a text that names its offset. Outside 1970 to 2037 the zone's
  offsets now come from the instance's own zone data (ADR 0187). A seal
  of such a value made before is compared as it was made, then sealed
  again in the source's zone, as every seal of format 2 is.
- A statement read from a MySQL or MariaDB source stays prepared on its
  server only until it has answered: up to 64 stayed on each connection,
  and MariaDB holds a prepared statement whole, hundreds of megabytes for
  a page of many formulas.

### Security

- An administrator who takes the bases of someone whose work they hand
  over, or whose account they delete, says why: the reason is on the
  change trail, and those who run the bases are told in the app and by
  mail, as for any role an administrator gives themselves (ADR 0177).
  Nobody was told. When someone else takes them, those who run the bases
  are told in the app. **Look at the change trail for bases an
  administrator took this way.**
- The links of a row follow its table's own status circuit, as its
  values do. A many-to-many link of a row whose state takes no change
  could be added or removed, from either side, unless that state was
  Locked or Signed; and a row linked to one could be deleted, which took
  the link away. Deleting it is refused, and restoring one leaves such a
  link out and counts it. **Look at the history of rows in a sealed state
  of a circuit of your own.**
- The database now holds what a sealed row shows outside its row (ADR
  0180). With the application's own database account, a many-to-many link
  of a Locked or Signed row could be added, moved or removed from either
  side, and a client's row taken out of its seal, or sealed on other
  values, with no event; `SECURITY.md` said it could not. A link a sealed
  row shows is refused to every writer, cascades included, and a client's
  seal changes only with its step on the trail. **If that account may have
  been used by someone else, compare sealed rows' links and clients' seals
  with their history.**
- A row shows its last signature whatever state its table's circuit
  names, and only while it holds the values signed. It was shown in a
  state named Signed alone, and there even when a value or a link had
  changed since: a row brought back to that state by a step that signs
  nothing showed someone's signature on values they never signed. A
  signature in a state of another name was never shown. **Look at the
  history of rows signed in a circuit of your own.**
- A write to a client's table no longer holds a connection to AnyGridDB's
  database while the client's database works on it (ADR 0182). As many
  writes at once as the pool has connections stopped the instance for
  half a minute, and a write left waiting more than a minute was
  reported failed after the client's row had changed. A write that
  changes a field kept in AnyGridDB's database and one of the client's
  is now refused if another write changed that field meanwhile.
- A spreadsheet's archive is counted as it inflates, against the same
  ceilings its directory is read against (ADR 0183). A part that declared
  less than it held was read until the parser's heap or time ran out. A
  process now reads two files at once at most: a preview past that is
  answered `imports_busy` (503, `Retry-After`), and an import waits its
  turn.
- A restore point gives a group back its role of then only if the group
  is still in the base, as it does for people (ADR 0181). A group taken
  out of the base after the point got its role, and the rows of then,
  back on the restored base. **Look at the groups of bases restored from a
  point.**
- An automation that runs when a row is deleted gives nothing its author
  could not read: not a field hidden from them, or shown to them on some
  rows only. It does nothing for an author held to some rows, since a
  deleted row can no longer be compared with their rule. **Look at what
  such automations of people with field or row rules wrote or sent.**
- A client's row is shown sealed only on values a step sealed. A state
  of a client's table that held rows could be made to seal, rows could
  be moved into a state that seals, and the first state could seal:
  those rows were shown sealed with nothing to compare, and a change
  made to them elsewhere was never told. Saving such a circuit is now
  refused (`state_holds_rows`); a state holding only rows left so before
  may stop sealing, for a step to seal them. **Look for client rows shown
  sealed whose history has no step that sealed them.**
- A seal of a client's row keeps the time of day an Oracle `DATE` holds
  behind a date field (seal format 3, ADR 0184). The seal held the day
  only: another application could change the time of a sealed row, and
  every check found the row as it was sealed. Seals made before are
  compared as they were made, then sealed again at their next check:
  **each sealed client row gets one `resealed` entry in its trail after
  the upgrade**, on every engine. A synced table's seal reads its copy,
  which holds the day only.
- An automation deleted rows for an author whose role may write rows
  and manage automations, but not delete rows. Whoever deletes now holds
  the right to delete on the table, by hand, through the API or through
  an automation they made: such an automation's run fails at its delete
  step, and says so in its history.
- A collaborator with a row rule could put back from the trash a new row
  the rule had refused them: the refused row waited in the trash in
  their name, and a restore asked no rule. Such a row now waits where
  only those without rules see it, as the decision on row rules says,
  and a row comes back only inside the row rule of whoever restores it.
- An administrator acting as a base's owner could give themselves a role
  that outlived it: an invitation to their own address, or a role given
  to a group they belong to, without the reason and the notice to the
  owners that Administration asks (ADR 0186). While acting as someone,
  nothing is now given to the administrator, and no base is created or
  copied, since it would be theirs: they stop, then give themselves a
  role in Administration.
- A file opened by its address on a row whose field its reader does not
  see there: a field one role shows on some rows and another hides on the
  rest (ADR 0144) gave its files on every row the reader reads. A file now
  opens, with its thumbnail, only on a row that shows its field.
- A file sent to a public form counted against the quotas of its base
  and of the form's author while it waited for an answer: anyone with
  the link could fill them, and the base's members could send no file
  for a day. Such a file now counts once its answer claims it, and the
  answer is refused, its files kept waiting, when the base or the
  author has no room left for them.
- Whoever manages a client's source, who never reads its password, could
  have it sent elsewhere: a source moved to another host the instance
  allows, another port or engine, a connection in clear, or a read
  replica added at a new address took the saved password there. Such a
  change now takes the password typed again (`source_password_required`),
  and the screen says so before saving.
- On a SQL Server table keyed by a `datetime`, a `money` or a `float`,
  rows whose keys differ past what the column's plain text shows
  (seconds, a third decimal, a seventh digit) shared one id. A row rule
  let a person read and write every row sharing an id with one inside
  their rule: in a table keyed by its time, every row of the same minute
  as one of theirs. A page after such a row, a link to it or a write by
  it reached the row whose value that text gives, which may not be the
  one shown. Each row is now named by its whole value; an id that
  already named its row alone stays as it was, and a watched table keeps
  its place the same way. **Look at rows written in such a table: a
  change may have gone to a neighbour.**

## 0.20.2 - 2026-12-04

**Nothing to do before or after upgrading.** With an S3 store, a large
file now downloads whole; a client that read 500 `internal_error` when the
database, its disk or the object store failed now reads what failed.

### Changed

- A request that AnyGridDB's own database gives no connection (it is
  down, refuses the sign-in, or has none left) answers
  `database_unreachable`: a 503 with `Retry-After` to the web app and the
  REST API, a tool's error on MCP. It has done nothing, and a page says
  to try again in a moment. It answered `internal_error`, as a fault
  would. `anygriddb_database_unreachable_total` counts such queries.
- A full disk says so. A file the files' volume has no room for (an
  upload, an export, a snapshot) answers `instance_storage_full`, a 507,
  and the page says the instance has no room left for files; nothing of
  it stays behind, where its type file did. A write PostgreSQL has no
  room for answers `database_full`, a 507. Both answered
  `internal_error`. The operations guide says what happens when either
  volume fills, and that PostgreSQL takes up again on its own once there
  is room.

### Fixed

- An S3 store that cannot serve (down, unreachable, silent, or answering
  that it failed) says so: an upload, a file's read and an export's
  download answer `storage_unavailable`, a 503 with `Retry-After`, and
  the page says the instance cannot reach its file storage. An upload
  answered `internal_error`, and a file's read answered 404, as if the
  file were gone. `anygriddb_storage_unavailable_total` counts such
  calls. Health's storage check answers within 10 s and names it; with a
  store that answered nothing it took two minutes, a minute to ask for
  the bucket and another to try to create it.
- With an S3 store, a file that took more than a minute to read or to
  write was cut off: a large file downloaded over a slow link, restored,
  or copied by `storage migrate` stopped part way, and a download said
  nothing of it but a broken file. A minute bounded the whole transfer.
  It now bounds how long the store keeps a transfer waiting, for its
  answer or its next bytes: a transfer goes on as long as the store keeps
  up, and as slowly as the person on the other side reads.
- The alert that a source does not answer now opens for a source that
  takes the connection and answers nothing, as a server that hangs or a
  firewall that drops does, and stays open when a source that refused
  starts to hang. It was raised only for a refused connection, so such a
  source was never told of, and an open alert closed, and said the source
  was reachable again, while it still answered nothing.

## 0.20.1 - 2026-12-04

**Nothing to do before or after upgrading.** A `POSTGRES_PASSWORD` that
holds a `$` or a space is written single-quoted in `.env`.

### Added

- `compose.managed.release.yml` runs the composition for a PostgreSQL of
  your own from the published image, pinned by version and digest, as
  `compose.release.yml` does for the bundled one: the image an operator
  can verify, where building it from a checkout was the only way.

### Changed

- `POSTGRES_PASSWORD` may hold any character: the step that prepares the
  database takes it apart from the address, as the application already
  took its own. A `/`, `?` or `#` in it stopped the start, and a `%` and
  two hexadecimal digits made PostgreSQL refuse it. `DATABASE_PASSWORD`
  (or `DATABASE_PASSWORD_FILE`) gives a password apart from
  `DATABASE_URL` wherever the address is set by hand, the composition
  for a PostgreSQL of your own included: a provider's password goes in
  `.env` as it is, single-quoted. A server that asks for a password none
  of them gave is now told as such at the start, where the driver's own
  words named no setting.
- `anygriddb trail verify` names the batches the instance sent that the
  file does not hold, before its first or after its last: what they
  carried was not checked. Before, a file cut at either end was reported
  as if it held the whole trail. Its exit code is unchanged.

### Fixed

- An instance whose tables belong to a superuser, as a volume made before
  the role was limited keeps `POSTGRES_USER`, now says so when it starts
  and in Administration › Health. It said nothing: the check read only
  the role the application signs in as, which is limited at every start,
  while the functions the application calls run as the tables' owner.

## 0.20.0 - 2026-12-04

**Before upgrading, if a PostgreSQL source's role or database sets a
`DateStyle` that does not write ISO, or an `IntervalStyle` other than
`postgres`** (`SHOW DateStyle` and `SHOW IntervalStyle`, signed in as the
source's account), and one of its tables is keyed by a single day, time
or interval: note what AnyGridDB adds to that table's rows (statuses,
signatures, its own fields). Kept under the rows' former ids, it no
longer shows on them after the upgrade (see Breaking).

### Breaking

- On a PostgreSQL source whose role or database sets a `DateStyle` that
  does not write ISO (`SQL`, `Postgres`, `German`), or an `IntervalStyle`
  other than `postgres`, a row keyed by a single day, time or interval
  takes that key's ISO text as its id: a status, a signature or a field
  AnyGridDB adds that it held under its former id no longer shows on it.
  The session now sets the styles it reads with, whatever the role sets
  (below, Fixed).

### Fixed

- AnyGridDB's own database, on a PostgreSQL server whose settings are not
  the defaults (`postgresql.conf`, `ALTER DATABASE … SET`): a `DateStyle`
  that does not write ISO left every date and time unread, and nobody
  could sign in; `standard_conforming_strings = off` refused every search;
  a default isolation stricter than read committed made requests that
  arrive together fail (guesses at a password or a code, sign-ups,
  jobs, an automation's runs), and a check made after waiting on a lock
  read what was there before the wait; a schema of the owner's name, as
  PostgreSQL advises for a role's own objects, made the first migration
  fail. Each connection now sets its zone (UTC), date style, string
  escapes, isolation and search path when it signs in.
- A client database whose server, database, account or logon trigger set
  other defaults than the usual ones read or wrote some values wrong, or
  refused them. Each session now sets what AnyGridDB reads and writes
  with, in place of what was set before it:
  - **Oracle:** another calendar (`NLS_CALENDAR`, such as the Thai
    Buddhist one) read dates with that calendar's years, wrote a day typed
    in the grid as another day, and a filter on a day found nothing.
    `CURSOR_SHARING = FORCE` refused every formula or filter that reads
    JSON (`ORA-43918`).
  - **MySQL and MariaDB:** an `init_connect` that set another character
    set (`SET NAMES latin1`) garbled accented text both ways, and one that
    set `sql_select_limit` cut the list of a source's columns, its tables
    then seen without their key. The server's SQL modes were kept beside
    AnyGridDB's, and some change what a statement means: MariaDB's
    `EMPTY_STRING_IS_NULL` emptied joined texts and a date and time just
    written. A session now runs in AnyGridDB's modes only.
  - **PostgreSQL:** a role or a database set with
    `standard_conforming_strings = off` refused every search and some
    formulas, and read others wrong. Another `DateStyle`, `IntervalStyle`
    or `bytea_output` changed how days, intervals and bytes read, and the
    id of a row keyed by one of them: a synced table refreshed by its
    change column stopped. A default isolation of `serializable` refused
    a write that waited for a row another application held
    (`source_row_busy`); it now writes once the row is free.

- An Oracle table keyed by several columns, one a `DATE` or a
  `TIMESTAMP`, refused every write to a row (`ORA-01861`), and a synced
  copy of it stopped after its first page: the row's id holds the day as
  JSON writes it, which the session's format did not read. It is read
  either way.
- Administration › Notifications did nothing for an administrator who
  had not given the proof in the last five minutes: adding, changing,
  switching, testing or removing a channel or a probe stayed waiting, its
  button greyed, for a dialog the page never showed. It asks for the
  proof as every other page of Administration does, then makes the
  change.
- An empty table offered to import a file to whoever may write its rows,
  as the import asks whoever may import: a role made to write without
  importing was offered it, then refused, and one made to import without
  writing found it in the toolbar only. The empty table offers it as the
  toolbar does.

## 0.19.0 - 2026-12-03

**Before upgrading, if `DATABASE_URL` is a pooler's address in transaction
mode,** give it the server's own address, or the pooler's in session mode:
the instance no longer starts behind one (see Breaking). **If a source
signs in with an account that administers its server or its database,**
grant that account what it reads and writes, database by database, and
revoke the global grant: the source stops connecting otherwise (see
Breaking). **Right after upgrading, if sign-in events or the change trail
go to a collector,** run `docker compose run --rm indexes`: nothing is sent
until the new indexes exist.

### Breaking

- The start and `anygriddb database prepare` stop on connections that
  keep no session (ADR 0172): behind a pooler that lends a server for
  each transaction, the instance served while what other processes sent
  never reached it, and the locks of the queue and the migrations were
  held by a server rather than by the process. **If `DATABASE_URL` is a
  pooler's address in transaction mode** (PgBouncer, a provider's pooled
  address): give it the server's own address, or the pooler's in session
  mode, before upgrading.
- A source's account that administers its server or its database is
  refused, as ADR 0026 says, now in full: on MySQL and MariaDB, any grant
  on `*.*` but `USAGE` (a global `SELECT` reads the server's accounts and
  their password hashes, a global `UPDATE` rewrites its grants); on SQL
  Server, a member of `db_owner` or an account with `CONTROL` of the
  database. Such a source stops connecting after the upgrade
  (`source_admin_account`). **Before upgrading,** grant the account what
  it reads and writes database by database (``GRANT SELECT ON `erp`.*``,
  or per table) and revoke the global grant; on SQL Server, take it out
  of `db_owner` and grant it the tables or the schema it reads.

### Added

- The trails' copy at the collectors (ADR 0174) carries, beside the
  change trail, the signatures and a client's table's trails: the writes
  asked of it, what became of each, and its rows' steps and seals.
  `anygriddb trail verify` names a signature, or a client's step, that
  the owner of the tables changed, gave another author or removed; a
  signer's name goes as a fingerprint, and an erasure of the signer is
  taken for one. The copy sends its early events again, so that these
  trails' rows from before the upgrade go too: an event of the change
  trail from before 0.6.1 may reach a collector twice. A batch holds 20
  events, so that a syslog line stays under 8 KiB. A long trail gets its
  new indexes after the start (`anygriddb database indexes`); nothing is
  sent until they exist.
- An account with no password, one its identity provider signs in or one
  with a passkey alone, signs a row or a step with its own sign-in when
  it is less than ten minutes old (ADR 0171): before, it could sign
  nothing. A step signed `step_up` still takes a code of its
  authenticator when it has one. The sign dialog asks only what the
  account can give. An administrator acting as someone no longer signs,
  even with their own password (`acting_signs_nothing`): the step is
  taken with the person's roles, and the person signs it.

### Fixed

- The SIEM webhook refused an address of a private network even once an
  administrator had allowed private networks, as Administration allows
  them for the notification channels and syslog (ADR 0140): a SIEM
  inside the organisation's network could not be named. It now takes
  one then, at its save and at each event it is sent; the machine itself
  and a cloud's metadata stay refused, and an address saved is no longer
  sent to once private networks are closed again.
- Under single sign-on only, a password sign-in on a locked
  administrator's address answered that the account was locked, while
  every other address answered that password sign-in was off: a few
  wrong passwords told which addresses administer the instance. A lock
  now answers as every address does there; the sign-in trail still says
  it was the lock (ADR 0114).
- The sign-in events sent to the HTTPS collector or to syslog were lost
  when the collector was away for more than a few seconds: each was a
  task of its own, given up after three or five tries, and nothing said
  so. Each collector now reads the sign-in trail after the last event it
  took (ADR 0175): one that is away keeps its place, and gets what it
  missed once back, in the order it was written, however long it was
  away; one down holds the other back no longer. An event may then
  arrive twice: each carries its `id`, and `occurredAt` is the time it
  was written. The events a command of `anygriddb` writes go too, from
  the instance's next run. A long sign-in trail gets its new index after
  the start (`anygriddb database indexes`); nothing is sent until it
  exists. At the upgrade, a collector that still had events waiting
  takes them from the trail. A reset link asked for, by a person or by
  `anygriddb admin recover`, now goes to the collectors too.
- A MongoDB collection whose `_id`s hold values of several types kept one
  row for two documents whose `_id`s read alike, `1` and `"1"`, or an
  ObjectId and a text of its digits: the other was left out of the copy,
  and nothing said so. Each is now a row: the first in MongoDB's order of
  types keeps the text as its id, the other takes a digest of its type
  and text, the same at every copy. No id that names one document
  changes. A copy that cannot give a document an id of its own stops with
  `source_copy_ids_taken` and keeps the one before.
- A MySQL or MariaDB table a DBA held (`ALTER TABLE`, `LOCK TABLES`) kept
  a write waiting until the lock went, and every request behind it waited
  for a connection with no end. A server, or a network, that stopped
  answering without closing anything held a read or a write on
  PostgreSQL, MySQL or MariaDB for ever. A lock on a table's definition is
  now waited for as long as one on a row (the source's limit, 10 s at
  most); a request waits 10 s at most for a free connection, as on SQL
  Server and Oracle; a statement left unanswered 5 s past the source's
  limit frees its request, and its connection is closed. On MariaDB, a
  statement past the source's limit now says it ran out of time (it said
  the query failed).
- A circuit saved without a state its client's rows were in moved them
  to another without a word on their own trail: a client row's history
  showed its last step, then another state. Each row moved is now on its
  trail, "moved the row to another state when the table's circuit
  changed", with who saved the circuit (migration 0176), as a row of
  AnyGridDB's is on the change trail. It counts as no one's step where a
  step asks two people.
- A change of someone's attributes was told to a base's owners only where
  a row rule names them (ADR 0143): a rule that gives a field on the rows
  where an attribute matches (ADR 0145), "Diagnosis on the reader's ward's
  rows", let a change of ward open a field to them with no owner told. It
  is now told there too, as a role given is.
- A restore point, a base's export and a base's copy read the base a
  statement at a time: a write made meanwhile was in some of their reads
  and not in others, and a link could name a row the snapshot did not
  hold, or a count say more rows than it wrote. They now read the whole
  base at one instant, in one read-only transaction, then copy its files.
  A snapshot holds one of `DATABASE_POOL_MAX`'s connections while it
  reads: keep `JOB_CONCURRENCY` below it.
- A restore, a copy of a base, or a base brought from a file, refused
  because its files would take its maker past the account's storage quota,
  said "This file would take your files past the storage…": the files are
  the base's, sent by anyone, and count as whoever brings them back (ADR
  0136). It now says so (`snapshot_storage_full`), and that an
  administrator raises the quota in Limits and usage, whose section of
  files says the same.
- A scheduled automation was run by the process that found it due,
  outside the queue: a process stopped then lost the run without a word,
  and a heartbeat watching the automation was pinged only when the run
  had had to wait its turn. Its run is now queued in the transaction that
  moves its next time, and runs as every queued run does: another process
  takes it if this one stops first, its log says so if it stopped midway
  (ADR 0170), and the heartbeat hears its start and its end.
- An account's data file held what the instance kept of it when the file
  was first made, and left out without a word what came after: its roles
  of Administration beyond two, its attributes, its links to an identity
  provider, its signatures, its writes and steps on clients' tables, the
  writes an administrator made acting as it, the comments it resolved,
  the automation runs it set off, its notifications, the reviews of its
  roles, the accesses it gave beyond API tokens, an administrator's
  openings of a base, and its own choices. The file holds them now, and
  every column of the store that names an account is in it or says why
  not (ADR 0173). Its key `tokens` is now `accesses`, every kind with its
  kind.
- A job taken by a process that then stopped (killed, out of memory, a
  container stopped) stayed taken four hours: a webhook's delivery or a
  row's events waited that long, and an automation's run, tried once, was
  lost without a word in its log. Each worker now holds a lock while its
  process lives, and every minute the jobs of a stopped one are released:
  run again, or, for one that may already have acted, said stopped in the
  automation's log (ADR 0170). `anygriddb_queue_jobs_released_total`
  counts them. Compose gives the process thirty seconds to stop, more
  than the twenty it takes to end what it runs: **a Compose file of your
  own** takes `stop_grace_period: 30s` on its `app` service.
- The instance's own tasks (its alerts, the copy of its trails to a
  collector, its purges, the mail it sends of its own) shared their
  workers with every base's automations, webhooks and client tables: a
  few long automations held them all, and an alert or a trail's copy
  waited for them. They now run in a lane of their own, two at a time,
  beside `WORKER_CONCURRENCY`; the worker pool opens three more
  connections to PostgreSQL.
- Dashboards of a base can be reordered from the list (move up /
  move down). They already had a position; the API and the page now
  write it.
- A formula that compares a lookup of checkboxes (or other scalars) to
  a value of that kind tests membership in the list
  (`{Alerts} = true`), instead of joining the list as text. A lookup
  stays a list even when one link points at one row: use `ARRAY_JOIN`
  or `SUM` only when a single text or number is wanted, not for that
  comparison.
- Updating a formula field no longer keeps a ghost `expr` or a copied
  `formulaSource` inside `config` when the top-level source string is
  given: a sync that round-trips the catalog cannot fight the declared
  formula.
- Creating or updating a row through tRPC with a link field beside
  other fields works, as the public API already did: link keys are
  split out of `values` before the write.
- A new dashboard widget takes the first free spot on the twelve-column
  grid (beside a figure when there is room), instead of always stacking
  under the others in a narrow column.
- A rollup or lookup filtered on a link of the linked table
  (`has_any_of` / `has_none_of` with a row id) is accepted again, and
  reading the table no longer fails with an internal error
  (PostgreSQL comparing uuid to text). The filter compiles the link as
  the page does: JSON of id and label.
- An application renewing a person's grant past the longest the instance
  lets a token live got a new token that every request then refused. A
  grant now lives that long from the person's consent, renewals included:
  a renewal ends there at the latest and says so in `expires_in`, and
  past it `/oauth/token` answers `invalid_grant`, for the application to
  ask the person again.
- Reading a table with many lookups, rollups or formulas over them no
  longer spends seconds in PostgreSQL's JIT for milliseconds of work,
  past the app's read timeout. The application pool turns JIT off on
  each connection; an operator no longer needs `postgres -c jit=off` in
  Compose.
- A base could be left with no owner able to sign in: an owner whose
  account was disabled still counted as one. Beside such an owner, the
  other could step down, leave the group that made them owner, or have
  their account erased without handing the base over. A disabled owner
  no longer counts, and their own role can still be taken away while
  someone else owns the base.
- A disabled account was still told what happened: a mail at once, as
  its preferences said, and the bell. Its digests already sent nothing. A
  disabled account is now told nothing, by any channel, until it is
  enabled again.
- A client's table watched for other applications' changes: a row
  AnyGridDB added was told again as another application's addition, so
  an automation that adds a row when one is added could start itself
  again without end; and a change another application made to a row
  AnyGridDB had just written was not told. A write now reads the watched
  column again before it commits, or, under SQL Server's Change
  Tracking, leaves its own context there: a check leaves out only the
  changes that carry it.
- A table whose opens are on the trail lost the setting in its copies:
  a copy of the table or of its base, a restore point, a snapshot. Each
  now keeps it from its first moment, and a snapshot says it; one that
  says it is read only by this version or a later one.
- A table copied from a client's database by its change column: a row
  dated ahead of that database's clock took the copy's mark past it, and
  every change made after it was missed until the next full copy; so
  was a row whose transaction committed after a pass had read past its
  date. A pass now stops at the database's clock, copies the rows dated
  ahead without moving its mark, and reads again the two minutes behind
  it, as a watch's check does. A mark an earlier version took past the
  clock starts the copy over whole.
- A day written to an Oracle `DATE` column cleared the time of day it
  held, which AnyGridDB neither shows nor changes: another application
  that read that time lost it. Writing the day now keeps it; a new row
  still starts at midnight.
- A step that asks four eyes compared its taker with whoever last moved
  the row, a circuit's change included: once another manager renamed or
  removed the state a row waited in, its first approver could approve it
  a second time. A circuit's change is now written as such on the trail,
  and four eyes looks past it to the last step taken.
- A client's source with a read replica: what decides a write, a seal or
  a write's outcome is read from its primary. A replica that had not
  caught up yet sealed a row on the values it held before, missed a
  change made to a sealed row, refused a field kept in AnyGridDB on a
  row it did not hold yet, and recorded a write that was done as
  unverified. Pages, views and exports still read the replica. **Look
  at seals taken on such a source:** a check of their seals now compares
  them with the primary, and tells those that differ.
- A change or a deletion that a client's database sets aside without an
  error (a trigger that returns nothing, a rule that does instead
  nothing) is refused, `source_write_ignored`: it was said done, and its
  history then confirmed it by reading the row as it stayed. A new row
  set aside so is refused with that code too, rather than for a key it
  could not read.
- A background task that failed for good stayed in the queue's table for
  ever, with its payload: a welcome's address, a sign-in on its way to a
  collector, a row's values, the account erased or not. It now goes 30
  days after its last attempt (`retention.failed_tasks_days`, under
  Administration › Limits), and at once at the erasure of an account it
  names.
- Single sign-on only keeps administrators a password, the way in if the
  provider fails (ADR 0053), yet it turned on with no active administrator
  holding one, and a provider could deactivate or remove the last of them
  through SCIM. It now turns on only while one has a password
  (`sso_password_admin_required`), and SCIM is refused that one as
  Administration is. An instance already in that mode stays as it is.
- An administrator acting as someone (ADR 0091) was named alone on an
  open of a table and on a print: the trail did not say whose rights were
  used, as it does for every change. Both now name the person, and an
  open of the administrator's own within the hour no longer stands for
  one made as someone else.
- A number written to a client's column with more decimals than the
  column keeps, `7.505` into a `numeric(10,2)`, is refused,
  `source_value_invalid`: the client's database rounded it without a
  word, and the value kept was not the one written. The same holds for
  a field kept in a side table or in a base held in a SQL source, past
  its ten decimals on MySQL, MariaDB, SQL Server and Oracle. A number
  with more whole digits than its column declares is refused before it
  is sent, naming its field.
- The guide's grant for a base held in a MySQL or MariaDB source,
  ``GRANT ALL ON `ag%`.*``, gave the account every database whose name
  starts with `ag`, the client's own included. **If you gave it:** give
  ``GRANT ALL ON `ag__________________________`.*`` instead (`ag` and 26 `_`, each one
  character: the names AnyGridDB gives), then revoke the first.
- An instance whose application signs in as a role of its own started on
  a database a newer version had brought further, and wrote to tables it
  did not know the shape of. It now refuses to start, as the owner's
  `prepare` does, naming the migrations it does not know; and both refuse
  a database whose migration changed after it ran.
- The guide said to drop the earlier encryption key once `keys status`
  showed only the new one, while the change trail's batches already sent
  to a collector stay signed with it, and `trail verify` then reported
  them made with a key the instance no longer holds. `keys status` now
  counts those batches and says to keep the earlier key while they are
  checked; the guide says so too.
- An XLSX export of a view past about a million rows, which an instance
  whose export ceiling is set higher allows, wrote a file no spreadsheet
  opens: a sheet holds 1,048,576 rows, its header included. Such an
  export now stops before it starts (`export_xlsx_rows`) and says to
  export as CSV or to filter the view; CSV and JSON keep the instance's
  ceiling.
- The list of addresses allowed to sign in was asked at the password
  step and at the end of a single sign-on, not at the second factor after
  them: a sign-in begun on an allowed network could be finished from any
  other, and a list made narrower meanwhile did not hold until the next
  sign-in. Each second step now asks it too.
- A call to an outside address (a webhook, an automation's, a
  notification channel, a collector) waited ten seconds for each request,
  a redirect's included, and its name's lookup was not counted: a slow
  name server or a redirect held it longer than said. The ten seconds now
  hold for the whole call, from the first lookup to the last answer.
- Three sign-ups made by anyone with someone's address used up its links
  for a day: that person's own sign-up then mailed nothing, and each link
  in their mailbox asked for a password they never chose. A sign-up's
  link now lets whoever holds the mailbox choose the password and the
  display name there (ADR 0176), as a reset link would; the password
  given at sign-up is then not kept. The mail says so.
- A table's circuit saved at the moment a step was taking a row into a
  state that seals could loosen that state: the step had not committed,
  so the state was counted empty, and the row ended in a state that no
  longer sealed, its values open to change. A save that loosens a sealed
  state now waits for the steps under way on that table, and refuses
  when one of them filled the state (migration 0179).

## 0.18.3 - 2026-12-01

**Nothing to do before or after upgrading.** Two things to look for are
below: what an interrupted task left, and imports that were tried again.

### Fixed

- A copy, a restore or an import that makes a base, or a table's copy,
  leaves nothing half made when the instance stops in the middle of it.
  What it had made stayed, and looked finished; trying again made another
  beside it. **Look for bases and tables made by a task that says it was
  interrupted:** those an earlier version left stay.
- A task whose process was thought dead and wakes up changes nothing any
  more (ADR 0168). An import tried again meanwhile had its lines added
  twice, and any task could end, or be kept running, by the one it had
  replaced. An import into a client's table may still end the batch it
  was writing.
- "Try again" finishes an import that stopped, for as long as its task is
  listed. Two hours after it was sent, its file was gone: dropping it
  again, as the message said to, added twice the lines already in. The
  file is now kept while it may be read, a week by default instead of
  two hours for an import that may be tried again (ADR 0169), and no
  longer for the others. An import that waits or runs for more than two
  hours no longer loses its file. Once it is gone, the message says to
  leave out the lines already added.
- The Airtable token of an import leaves its task when the instance
  stops in the middle of it, as when it ends.

## 0.18.2 - 2026-12-01

**Nothing to do before upgrading. Upgrade soon** (see Security). **After
it, make a restore point of each base that has a table with its own
status circuit** (see Fixed).

### Security

- The library behind live updates, `ws`, is updated past a published
  denial of service (GHSA-37g9-w4hg-h9qr, high). `glob`, which lists the
  app's files at start, is updated past another that nobody could reach
  (GHSA-qxr8-q827-836c).

### Fixed

- A base with a table that has its own status circuit can be copied, and
  a restore point made of it. Both failed as soon as one row was in a
  state the Compliance circuit does not have: **look at when the last
  restore point of such a base was made.**
- A table's copy, a base's copy, and a restore point keep each table's
  status circuit, and each row in its state (ADR 0167). A table copied
  with its rows followed the Compliance circuit, and its rows in any
  other state were drafts: an approved row could be changed in the copy.
  **Look at the copies of such tables made since 0.10.0.** A signed row
  still comes without its signature, as closed to changes as it was. In a
  copy, a step that must be taken by someone else than the last one is
  refused until a step has been taken there. A restore point that holds
  a circuit cannot be read by an earlier version.

## 0.18.1 - 2026-12-01

**Nothing to do before or after upgrading. Upgrade soon** (see
Security).

### Security

- A row follows the status circuit of the table it is in, and its event
  is filed there, whatever the session says (ADR 0166, migration 0175).
  Whoever had the application's own account on PostgreSQL could change or
  delete a signed row by naming another table. In the catalog, a table
  now keeps its id, its name and its storage, has that name alone, and
  its line stays while the table exists.

### Fixed

- The key a foreign key clears when a row is deleted is in the history
  of the row it was on. It was filed under the table of the row deleted.
  `anygriddb trash recover-links` reads both.
- Giving someone's role on a base table by table keeps its end on each
  table. The end was lost, and the role then had none: **look at the
  roles on tables of people who were to leave.** A role that has ended,
  and that the hourly purge has not removed yet, is no longer given back
  this way. Given again, it has no end and the base's owners are told;
  it kept the end that had passed, and gave nothing.

## 0.18.0 - 2026-12-01

**Before upgrading, have everyone with a role of Administration (support,
auditor, account manager, source manager) set up an authenticator app or
a passkey in their account's settings** (see Breaking). After it, they
are asked for one before they go on. **If people sign in through SAML, or
through an OIDC provider that does not send `email_verified`,** nobody new
can join through it until you turn on "This identity provider verifies
addresses", right after upgrading, if it does (see Breaking).

### Breaking

- Every role of Administration needs a second factor of its own, an
  authenticator app or a passkey, as an administrator always has
  (ADR 0163), whatever "Who needs a second factor" says. A code by email
  no longer counts for these accounts, nor does the identity provider's
  second factor, even when the instance trusts it. Until one of them has
  set a factor up, they do not work in any base, and their API tokens
  and the applications they gave access to are refused
  (`mfa_enrollment_required`). Nothing changes for anyone without a role.
  Before, these roles opened Administration with no second factor unless
  the policy asked one of them as of anyone.
- A first sign-in through a provider makes an account, or reaches one,
  only with a proved address (ADR 0164): an OIDC provider sends
  `email_verified: true`, or sends nothing and an administrator turned on
  "This identity provider verifies addresses" (`OIDC_TRUST_ADDRESSES`,
  new, off by default, migration 0173). For SAML, that choice
  (`SAML_TRUST_ADDRESSES`) now decides for new accounts too. Turn it on
  only if people cannot change their address at the provider without
  proving it. `email_verified: false` is always refused, and an account
  already bound to the provider signs in as before.
- Whoever has an address `ADMIN_EMAILS` lists stays an administrator
  (ADR 0165): taking the role away in Administration is refused
  (`set_by_environment`). Before, it was taken away and came back at the
  next start. Take the address out of `ADMIN_EMAILS` and restart first.
  The administration API and a file of people no longer make an account
  with such an address (`administrator_address`): an administrator adds
  that person in Administration.

### Security

- Every function of the database now looks the session's temporary
  tables up last (migration 0174). Some looked there first: whoever had
  the application's own account on PostgreSQL could change a signed row,
  write with no event on the change trail, and act with the rights of
  the role that owns the tables, all of which that account is kept from
  (ADR 0119). Nothing to do but upgrade. If that account's password may
  have been known to others, change it, and do not rely on the change
  trail alone for that time.
- An account manager can no longer give an account an address
  `ADMIN_EMAILS` lists, which made it an administrator at the next start
  (ADR 0165). **If `ADMIN_EMAILS` is set and you have an account manager,
  look at who the administrators are.** The role now comes with the
  address, at once, also from provisioning, and one given at a start is
  on the sign-in trail (Environment).
- An address no provider vouches for no longer makes an account, and so
  takes no invitation sent to it and no administration from
  `ADMIN_EMAILS` (ADR 0164). **Look at the accounts that came by single
  sign-on** (Administration › People › Accounts), the administrators
  first: nothing tells one made this way from the others.
- A code by email chosen before holding a role of Administration, an
  administrator's included, is still asked at sign-in until the person
  has an authenticator app or a passkey (ADR 0163). It was no longer
  asked of a member made an administrator, whose password alone then
  opened the account.

## 0.17.3 - 2026-11-30

**Nothing to do before or after upgrading. Take this version before you
move a database to another cluster (another machine, or PostgreSQL 17 to
18 with `scripts/upgrade-postgres.sh`), or right after it** (see Fixed).
The first purge of the trash after upgrading removes what was kept past
its days.

### Security

- An administrator's account is locked for an hour at most, as the
  security policy says, whatever its lock duration. It held only for
  "until an administrator unlocks it": a lock of up to 24 hours applied
  to administrators too, and could lock out the last one.
- A password or a code given again by a signed-in person is held as one
  given at sign-in, wherever it is asked (ADR 0162). To sign a row or a
  step, as for a change in Administration, to change a second factor or
  the password, or to delete the account: a wrong one counts toward the
  account's lock, a locked account's is not compared, those sent together
  take turns by account, and each one refused is on the sign-in trail
  (`proof_failed`, migration 0171) and goes to the collector. Signing
  was not held this way before. Someone whose account is locked cannot
  sign until the lock ends or an administrator lifts it.
- Requests keep their limits while PostgreSQL cannot count them
  (ADR 0161). A count that failed, or took more than two seconds, let the
  request through uncounted: while the database was busy, nothing limited
  sign-ins, public links or the API from one address. Each process now
  counts by itself, under the same limits, until PostgreSQL counts again;
  no one is refused for want of a count.

### Changed

- The API's document says in full which ids a deletion of records names:
  UUIDs separated by commas, 100 at most, or a JSON array of them. The
  server already refused any other (`invalid_row_id`).

### Fixed

- After a database is restored into another cluster (another machine, or
  `scripts/upgrade-postgres.sh`), a write sends its own events and no
  other. The new cluster counts its transactions again, and a write that
  took the number of one from before also sent that one's events to
  webhooks, automations and notifications, or sent none when a job of
  that number was still queued. A transaction is now known by its number
  and the moment it began. A restore into the same cluster was not
  concerned. **On an instance already moved this way,** look in the
  delivery journal and the automations' runs for rows nobody had just
  changed. Take this version before such a move, or right after it.
- Purging a link of many rows to many, or a field, a table or a base
  that has one, works again (migration 0170). Since 0.10.0 it always
  failed: the trash never removed them, and what a failed copy or import
  had begun stayed. What such a purge takes of locked or signed rows is
  on the change trail, by each table's own circuit.
- A table whose status circuit begins with a state other than `draft`
  takes new rows again, in that state (migration 0172). It refused every
  one (`invalid_status`), from the grid, a form, an import or the API.
  Upgrading corrects the tables already concerned.

## 0.17.2 - 2026-11-30

**Nothing to do before or after upgrading. Take this version's `scripts/`
too if you back up or restore with them** (see Fixed). At its first
start, the instance runs the daily and weekly tasks it missed.

### Security

- An IPv6 client is counted by its `/64` network in every limit of
  requests per address: sign-ins, public links and forms, mails anyone
  may ask for, and the API (ADR 0159). It was counted by its full
  address, and could use another for each request. The people of one
  IPv6 network now share its limits, as those behind one IPv4 address
  do; raise a limit in Administration › Instance › Limits and usage if
  they need more. An IPv4 address written as an IPv6 one counts as the
  same address.

### Changed

- The object store of `compose.s3.yml` is RustFS 1.0.7 (1.0.6 before).

### Fixed

- **Backups and restores take what others add to the database**
  (ADR 0160). A table in a schema another role made stopped every backup,
  and an extension an administrator created (`pg_stat_statements`, say)
  was backed up, then stopped the restore, after dropping the database
  with `--in-place`. Backups now hold all of the database, made by a role
  that reads everything and is no superuser, `anygriddb_backup`. Restores
  make the extensions again, name what only an administrator of the
  database can make again, and refuse a backup whose extensions this
  PostgreSQL lacks before anything changes. A backup made by an earlier
  version restores the same way. `scripts/upgrade-postgres.sh` moves such
  a database to PostgreSQL 18 too. **Use this version's `scripts/`: a
  restore with the earlier ones still fails.**
- A view, a table or an extension someone else makes in the `public` schema
  of AnyGridDB's database no longer keeps it from starting. Each start gives
  the application its rights on all the schema holds, and PostgreSQL refused
  one on what another role owns: a view an administrator of the database
  made for a report ("permission denied for table …"), or the extension
  `pg_stat_statements` alone ("permission denied for function …"), left
  `prepare` failed and the application down, at the next restart or upgrade.
  It is now given rights on what `POSTGRES_USER` owns, and on nothing else.
- A container given an operator's certificate from a company's own
  authority is healthy when the file holds no root, as a server sends
  none: it answered, yet read as unhealthy for good, so that
  `docker compose up --wait` failed and an orchestrator could restart it
  in a loop. A certificate that lapsed, or for another name than
  `PUBLIC_URL`'s, still reads as unhealthy, and the container's health
  log now says why (`docker inspect`), where it held nothing.
- One item of the trash that cannot be removed no longer keeps the rest.
  A table that a view made outside AnyGridDB reads, or whose source is
  away, stopped the nightly purge where it stood: the tables after it,
  every deleted base and the restore points past their date stayed, each
  night. Everything else now goes, and the task fails and says how many
  items went. Emptying a base's trash does the same. The first purge
  after upgrading removes what was kept past its days.
- A step of the hourly purge that fails no longer keeps the others from
  running: the sign-in trail, expired sessions, inactive accounts, roles
  whose end has come, reminders of access reviews, and the rest. Each
  failure is logged under its step's name, and the task still fails.
- A table whose files cannot be read no longer keeps the nightly pass
  from the tables after it: the files nothing holds in them are released,
  then removed from storage, and the pass fails with how many tables it
  could not read.
- What runs once a day or once a week, missed while the instance was
  down, runs when it starts: the change trail's purge, the cleaning of
  files, the check for a new release, and the notification digests. An
  instance turned off at those hours never ran them, and the notices
  waiting for a digest were dropped after 30 days.

## 0.17.1 - 2026-11-29

Nothing to do before or after upgrading.

### Security

- An address with no account locks as an account does on every process of
  the instance and after a restart (ADR 0158, migration 0169): its failed
  sign-ins are counted in the database, under a keyed digest of the
  address, where they were counted in each process's memory. A lock no
  longer tells whether an address has an account.

## 0.17.0 - 2026-11-29

Nothing to do before or after upgrading. A script of yours that read the
code of a refusal, about something its account holds no role on, now
reads "not found" there (see Changed).

### Changed

- A view's file holds what the page shows, as a print does (ADR 0156):
  the fields the page shows, and its own filter, order and groups when
  it holds them, a reader's own settings on a view they may not change
  included. Before, the file held the view as stored.

### Fixed

- An administrator's change of the instance's default notifications is
  on the sign-in trail, as every other setting they change is.
- Two managers making a restore point at once could leave a base with
  one more than it keeps: the ceiling is now counted again, under a
  lock of the base, as the point is written.
- The API's description of deleting records says what each id is: a
  record's UUID on AnyGridDB's own tables, the key as text on a client's
  table; any other id is refused as `invalid_row_id`, as before.
- `SECURITY.md` says which two requirements an administrator may relax,
  and where (ADR 0140), and ADRs 0131 and 0132 are amended where they
  said what the code does not do (ADR 0155).

### Security

- A second factor added to an account is on the sign-in trail ("Second
  factor added", with its kind, sent to the collectors too), and its
  person is told by mail, whatever their preferences (ADR 0157): an
  authenticator app joined or replaced, a passkey registered, a code by
  email turned on. A code by email turned off by its account is on the
  trail too, as a passkey removed is.
- What leaves a trail says so on it (ADR 0154). The sign-in trail's
  daily purge now writes how many events it took, under the
  administrator who chose how long the trail is kept ("Sign-in trail
  purged", sent to the collectors too); it is the database owner's, and
  takes nothing the instance still keeps. The application's own
  database role no longer deletes from the sign-in trail. A restore
  point made, deleted, or ended at its date is on the change trail,
  under who made or deleted it.
- An account with no role on a base or a table can no longer tell an id
  of something it holds from an id that names nothing: a view, a
  dashboard, a folder, a webhook and its deliveries, an automation, a
  comment, a public link or a restore point is answered as not found in
  both cases, as bases and tables already were. Someone with a role
  there, who lacks only the right asked, is still told "Access denied".

## 0.16.2 - 2026-11-29

Nothing to do before or after upgrading.

### Added

- A view printed whole, from its menu (ADR 0153): the browser prints it,
  or saves it as a PDF, on numbered sheets, each headed by the names of
  the fields the view shows; its rows in its order, under the headings of
  its groups, and the totals of its footer last. The first sheet says who
  printed it and when, how many rows, and the filter, sort and search
  they were read under. It prints what the page shows, a reader's own
  settings on a view they may not change included, under their field and
  row rules, at most 5,000 rows. A print asks the right to export, and is
  kept on the change trail as an export is.

## 0.16.1 - 2026-11-29

Nothing to do before or after upgrading.

### Added

- A pivot table on a dashboard (ADR 0152, migration 0166): a line for
  each value of one field and a column for each value of another, dates
  grouped by a day, a week, a month, a quarter or a year, an aggregate
  in each cell, and the totals of each line, each column and the whole
  table, computed over the rows themselves and never added up from the
  cells. Its column headers put its lines in order. It shows at most 50
  columns and the lines whose cells one read holds, and says how many it
  left out.

### Fixed

- On a client's MySQL or MariaDB table, a chart of more than 2,000 groups
  (a category with each of its series) kept any of them: it keeps the
  first by their keys, as on the other engines.

## 0.16.0 - 2026-11-29

**A script that gave or took away roles on a base with an API token is
refused: a person does it from the base's settings or Administration.**
Nothing else to do before or after upgrading.

### Changed

- No API token decides who reaches a base any more, whatever its role and
  scope: listing a base's members, giving or taking away a role, an
  invitation, a role on a table, its rules or its end ask a person
  (ADR 0151). A token reads and writes what its author's role reaches,
  as before.

### Fixed

- An API token no longer reads or answers an access review, whatever its
  scope: a review is answered by a person, as an invitation is.

## 0.15.7 - 2026-11-28

Nothing to do before or after upgrading. Those who manage a base's
members may get one more kind of notice, "Roles to review for an access
review", in the app and by mail unless they chose otherwise.

### Added

- Reviews of who has access, from Administration › People › Access
  reviews (ADR 0150, migration 0165). An administrator starts one with
  its last day, on every base or those chosen, with the roles of
  Administration or without: its lines are the roles held then. Whoever
  manages a base's members keeps or removes each role they could give
  there, never their own nor a group's they are in, from the review's page, reached from the home
  page and a notice ("Roles to review for an access review", in the app
  and by mail unless one chose otherwise), told again three days before
  the last day. An administrator answers any line, the roles of
  Administration included. Removing takes the role away at once, on the
  change trail with the review as its reason. A role changed or taken
  away meanwhile asks no answer. Closed, a review takes no answer, keeps
  where each role stood at its close, says which roles were not reviewed,
  and is kept with who answered each line and when, exported as CSV by
  whoever may export the trails.

## 0.15.6 - 2026-11-28

Nothing to do before or after upgrading. A script that reads "Who has
access" by its columns' names finds a new one, `administration`, last.

### Added

- An import that stopped, on a restart or a failure, is tried again from
  the tasks menu, and writes no row twice: one that only adds rows goes
  on after the lines it kept, one by key from its start. The tasks menu
  says how many rows it kept, a restart included. One that only adds
  rows to a client's table, or one by key that added a row with no key,
  is not tried again, as before (ADR 0149, migration 0164).

### Changed

- A table read whole (an export, an import by key, a field copied with
  its values), or a view without sorts, is read a page after the last
  row read, found by the index, where an offset walked every row before
  each page: a million rows of a generated table were read in 3.5
  seconds instead of 37. A view with sorts is read as before.
- "Who has access", the CSV file of Administration › Security, says when
  each role ends (`Ward:viewer until 2026-12-05T23:00:00.000Z`), and
  names the roles of Administration besides the administrator's, with
  their ends, in a last column of its own, `administration`.

### Fixed

- "Who has access" no longer counts a role whose end has passed, in the
  hour before the purge removes it.

## 0.15.5 - 2026-11-28

Nothing to do before or after upgrading. Where mail is set up, people
now get one more kind of mail: a week before a role of theirs ends (they
may turn it off in their notification preferences).

### Added

- A role's end is set from Administration too, where the role is given:
  an account's bases, a base's members and a group's roles on bases;
  a group's role on a table shows its end there.
- Support, an auditor, an account manager and a source manager may be
  given their role until a day: on the account's page, under "Roles of
  Administration". From the next day the role gives nothing, and the
  hourly purge removes it; the sign-in trail says when an end is set,
  taken away, and when the role ended. An administrator's role does not
  end (ADR 0147).
- A role that ends is told a week before: to the person whose role it
  is, and to whoever may change it (a base's member managers, or the
  administrators for a role of Administration), in the app and by mail
  as each chose under "A role that ends within a week". Once for each
  end: an end changed is told again (ADR 0148, migration 0163).

## 0.15.4 - 2026-11-28

Nothing to do before or after upgrading.

### Changed

- A field someone sees on some rows only reads "Hidden" on the others,
  in the grid, a row's panel and a public link's page, no longer as an
  empty value; the rows read through the app say which fields they hide
  (`ag_hidden`).

### Fixed

- A change of who may read what reaches open pages at once, whichever
  way it came: the identity provider, the administration API, a restore
  point giving roles back, or a role whose end came. Some of these were
  heard only at the next check, within half a minute; the database now
  tells every process itself (migration 0162).

## 0.15.3 - 2026-11-28

Nothing to do before or after upgrading.

### Added

- A role on a base or a table, a person's or a group's, may be given
  until a day: in the base's settings, "No end" beside the role opens
  its last day. From the next day it gives nothing, and the hourly purge
  removes it, written to the change trail as ended. An owner's role does
  not end, and a role keeps its end when it changes. Restore points and
  copies of a base keep it, and a role that ended since is not given
  back (ADR 0146).
- A rule may give a field on some of its rows only: "Diagnosis, read
  only, on the rows where Ward is the reader's Ward" lets a ward's nurses
  read every patient and the diagnosis of their own ward's alone. In a
  table's permissions, a field that is not hidden is given "On every row"
  or "On the rows that match", with its own conditions, which may name
  the reader's attributes. On another row the field is hidden, wherever
  it is read, and refused to a write (ADR 0145).

## 0.15.2 - 2026-11-28

Nothing to do before or after upgrading. **Someone reached by several
roles on one table may now see or write a field on fewer rows than
before:** on exactly the rows of the roles that give it (Security,
below).

### Added

- A timeline draws what each row comes after: choose "Comes after", a
  link of the table to itself, and an arrow runs from the end of each
  bar to the start of the bars that come after it. A row that starts
  before a row it comes after has ended is drawn apart, its arrow in red,
  and a screen reader hears it in the bar's name.
- A change of someone's attributes is told to the owners of each base
  where a row rule names one of them, as a role given is; an
  administrator's own attributes ask a reason first, as a role they give
  themselves does, and the owners read it (ADR 0143).

### Fixed

- A field's mask was written in the API's description with a `\-` that
  a validator reading patterns as Unicode refuses: only the characters
  that mean something in an expression are escaped now.

### Security

- Whoever manages a base's members could set or take away the row and
  field rules of a role they could not give, an editor's or a group's,
  and so open every row of a table to them. A table's rules are now set
  and cleared only by someone who could give the role they narrow
  (`role_beyond_reach`), as the role itself already was.
- The app's page tells the browser that it uses no camera, microphone,
  location, motion sensor, payment or device port
  (`Permissions-Policy`): a script that came in by a hole would be
  refused them too.
- Two attributions on one table gave together more than either: a
  field one of them shows, or lets someone write, on its own rows was
  seen, or written, on the rows only the other reaches. A nurse who reads
  her ward's rows whole, and every ward's rows without the diagnosis, read
  every ward's diagnosis. A field is now seen and written only on the rows
  of the attributions that give it (ADR 0144), wherever it is read: the
  page, a row, its history, formulas, lookups from other tables, filters,
  searches, counts and exports. Someone with several attributions on a
  table may see or write a field on fewer rows than before, and nobody on
  more.

## 0.15.1 - 2026-11-28

Nothing to do before or after upgrading.

### Added

- A row rule may name an attribute of the person who reads: "Ward is the
  reader's Ward" keeps each person to the rows of their own ward, and one
  rule, given to a group, serves every ward. Administration › People ›
  Attributes keeps the attributes an instance knows; each account's
  values are set on its page, or sent by the identity provider through
  SCIM's enterprise extension (`department`, `division`, `organization`,
  `costCenter`) for an attribute bound to one of them. Someone without a
  value reaches no row by such a rule, and changing a value is on the
  change trail. SCIM now keeps those four fields and returns them.

### Fixed

- A restore point gives the groups back their roles as they were at the
  point: on the base, and on each of its tables with their field and row
  rules. A restore point read the groups' roles on the base as they were
  at the restore, and left their roles on a table behind. A group deleted
  since is left out, and the report says so. A point made before this
  version gives back the base's groups as they are now, as it did.

## 0.15.0 - 2026-11-28

**Before upgrading:** check the scripts and agents that make or change
number fields through the API or MCP: a field's settings say `"min": "0"`
where they said `"nonNegative": true`, a field sent with `nonNegative` is
now refused (`invalid_column`), and a negative number in such a field is
refused as `value_out_of_range`, no longer `negative_number`. Nothing to
do on the instance: the upgrade keeps every field that refused negative
numbers refusing them.

### Breaking

- API and MCP clients: a number field that refused negative numbers now
  says it by a smallest value of 0, `"min": "0"` in its settings, where it
  said `"nonNegative": true`; a field made or changed through the API
  with `nonNegative` is refused, so send `min` instead. A value past a
  number field's bounds is refused as `value_out_of_range` (its detail
  says the bounds), no longer `negative_number`. Every field that refused
  negatives keeps doing so: the upgrade writes it as a smallest value of
  0, and a base snapshot made before is read the same way.

### Added

- A group may be given a role on a table, beside its role on a base: in a
  base's settings, under "Per-table access". It reaches each member of the
  group, and adds to what else they hold there. A group's role on a table
  takes field and row rules as a person's does: one rule for every member,
  "Me" being each of them. A group's page in Administration lists its
  roles on tables.
- A number field takes a smallest and a largest value, and a short text
  field a longest length and a pattern (`#` a digit, `A` a letter, `*`
  either, any other sign itself), in the field's dialog. They are checked
  on every write, from the grid, a form, the API, MCP or an import; a
  value already in the table stays until it is changed. The API's
  document of a base says them.

## 0.14.1 - 2026-11-28

### Changed

- A form that makes or saves something no longer greys its button until
  it is filled: sending it says what is missing, above its buttons, marks
  the field and moves the keyboard there. Sign-in, sign-up and a
  forgotten password say an empty or malformed address, an empty
  password, or a short new one in the page, not in the browser's bubble;
  signing in no longer asks the browser for twelve characters.
- A base's menu and page say "Add a table", as the navigation does.
- A timeline's month or quarter fills a wide screen: a day takes the
  width the axis gives it, never less than before, and a drag moves by
  the days it shows.

### Fixed

- The dialogs that still answered a refusal by a toast in the window's
  corner say it inside, above their buttons, and stay open for another
  try: the proof Administration asks for (a wrong password), adding a
  person, acting as someone, handing an account's work over, a field's
  settings, restoring rows from the trash, a calendar's private address,
  sending a delivery again, and the confirmations that delete or revoke
  a restore point, a webhook, a source, a dashboard, an application, a
  token, an access or a public link, or empty the trash. A view's name
  or description no longer closes its dialog on a refusal.

## 0.14.0 - 2026-11-28

**Before upgrading:** check the scripts and agents that write through the
API or MCP against this version's OpenAPI document: a key a write does not
take, or an `id` given to a new record, is now refused (`invalid_body`)
where it was dropped or replaced.

**After upgrading:** an automation whose condition (its trigger "A row
meets a condition", a branch, or a loop's filter) holds no value, or one
its field cannot take, now acts on no row, where it acted on every row.
Its runs say "Invalid filter" and name the field: open it, give the
condition its value or remove it, and save.

### Breaking

- A write to the API or through MCP is read by a strict body: a key it
  does not take, at its top or in a record, is refused (`invalid_body`)
  where it was dropped, and a create that gives a record's `id` is
  refused where the id was replaced by another. An update names each
  record by its `id`. The OpenAPI document says the same
  (`additionalProperties: false`, the fields required).

### Added

- A client database may connect without TLS when an administrator of the
  instance opts that source in and confirms the risk (ADR 0139). Verified
  TLS stays the default. The sources page keeps a warning while any such
  source exists. A source manager keeps a source in clear, or takes it
  back, but does not put one in clear. `ANYGRIDDB_SOURCES_ALLOW_PLAINTEXT`
  remains development only.
- Administration › Security › Relaxed requirements lists every requirement
  the instance relaxed, for what, by whom and since when, with the way back
  to strict (ADR 0140, migration 0159): a source in clear, and private
  networks for Administration's channels, heartbeats and collectors.
  Relaxing and going back are written to the sign-in trail
  (`relaxation_enabled`, `relaxation_disabled`) and sent to the
  collectors.
- The mail relay accepts a pasted certificate authority (or `SMTP_CA_FILE`
  when SMTP comes from the environment), so a private relay verifies
  without going clear.
- A public share may list `http://127.0.0.1` / `http://localhost` (with a
  port) among its embed origins, as OAuth redirect URIs already may.

### Changed

- Allowing private networks for Administration's channels asks to confirm
  what it opens, and is no longer a setting: `admin.updateSettings` does
  not take `notifyAllowPrivate`, and an instance that had it on keeps it,
  listed under Relaxed requirements.
- A duration sent as a JSON number past 2^53 is refused (`invalid_cell`),
  as a number field's is: it was kept as the number a double rounds it to.
- A JSON document that names a key twice in one object is refused
  (`invalid_cell`): the database kept the last value, and the first was
  lost without a word.
- An OpenSearch account that signs in and is refused a permission is told
  so, with the permission (`source_permission_missing`), where it read as
  a failed query; the sources guide names the role a reader needs.

### Fixed

- An automation's condition with no value, or a value its field cannot
  hold (a word for a number), was left out when it ran: a branch took
  "then" for every row, a loop went through every row of its table, and
  "A row meets a condition" fired for every row. Saving such an automation
  is now refused, naming the field (`invalid_filter`), and the editor says
  which condition misses its value before it sends anything. One saved
  before acts on no row: a branch or a loop fails its run, and the trigger
  fires for none.
- On AnyGridDB's own tables, `POWER` of a decimal to a whole power of none
  or more (`POWER(1.005, 7)`) is exact to its last digit, where it was
  rounded to about sixteen significant digits.
- `ARRAY_SORT` puts an empty text last, as it does a blank, on every
  engine: it came first.
- Muting the notices of a base or a table one does not reach wrote the
  mute, and an id that names nothing answered with an internal error:
  both answer alike, and nothing is written.
- The accounts list keeps its actions at its right edge (Delete was cut
  at a laptop's width), and the administration lists' headers draw their
  rule again. The unsubscribe and invitation pages take the sign-in frame,
  and their button cannot be pressed twice; the unsubscribe one says
  "Stop these emails". The API page's fields table scrolls on its own on
  a phone, a colleague's cell in the grid is read at AA contrast in both
  themes, and the navigation offers a new folder or table under the base
  the page is in only.

## 0.13.0 - 2026-11-27

**Before upgrading:** check `ADMIN_EMAILS` in `.env`: addresses separated
by commas or spaces. An entry that is not an address now stops the start,
and the log names its place in the list.

**After upgrading:** someone whose row rule holds a condition without a
value its field takes now sees no row of that table, where they saw every
row. Open the table's settings › Permissions for each member a manager
hears from: the panel names the condition to fill in or remove.

### Breaking

- `ADMIN_EMAILS` holds addresses separated by commas or spaces: an entry
  that is not one stops the start, and names its place in the list. Two
  addresses joined by a semicolon, or a word, were left out without a
  word, and made no one an administrator. At start, the log says how many
  addresses the list holds and how many accounts it made administrators.
- A filter sent to the API or through MCP (`filter` of a list of records)
  with a value its field cannot hold is refused (`invalid_filter`, naming
  the field): a word to compare with a number, a text for a checkbox, a day
  that is not one. It was left out, and the answer held rows the filter
  was sent to keep out. A condition with no value at all is still left out.

### Changed

- A test of a traces or metrics collector is refused as what it is
  (`integration_untestable`): neither has an event to send. It answered
  "Network error", and counted a failure against the collector.
- Giving a member their role on a base table by table, so that a rule may
  narrow one table, is asked first, and the question says that a table
  made later will not be theirs until someone gives it to them.
- The image takes Debian's updates when it is built: the base it is made
  on carries them only from its next release, and an update of its PAM
  libraries had been published since. Each day the image last published
  is scanned again, to tell when a version is to be made again.

### Fixed

- `scripts/backup.sh` failed whole, and kept nothing, when a file was sent
  while it copied the files: tar ends with 1 for a file that changes as it
  is read. That file is one the database, dumped first, does not name yet:
  the backup now goes on, and the next one keeps it.
- Why a delivery failed (Network error, Timeout, Unknown host, …) showed
  in English in Administration › Support, Notifications and Health,
  whatever the language: it is now translated, as a table's webhooks
  already did.
- The guides: verifying the image's attestation needs the GitHub CLI
  signed in, the offline package needs `postgres:17` for an instance on
  PostgreSQL 17, the port 3000 is named in `PUBLIC_URL` and how to publish
  on 443 with no proxy is said, and the API's tab is "Try it".
- A state of a status circuit that lets only some fields be written let
  every field be written on AnyGridDB's own tables, by the screens, the API,
  MCP and an import (migration 0157). A write to another field in that state
  is now refused (`row_locked`), as it is on a client's table. Renaming an
  option of a field the state does not list is refused while a row sits
  there, as it is while a row sits in a state that writes nothing.
- An export, a copy of a field and an import by key read a table whole up to
  100,000 rows (`copy.max_rows`), checked against PostgreSQL's estimate of
  its size. A table grown past it since its last analysis was cut there: the
  file lacked its last rows, the copy left their cells empty, and the import
  added again the rows it should have updated. Each now counts the table
  exactly and is refused past the ceiling (`export_too_large`,
  `too_many_rows`), never cut.
- A list sent as such, in a JSON file to import or to the API, was taken
  apart at its commas and semicolons: `["one", "a,b"]` became `one`, `a` and
  `b`, and the import added the options it made up. Each item is now read
  whole.
- A base file with a link or a lookup on a table it does not hold was
  imported without it, and without its values. It is now refused when it is
  sent (`invalid_snapshot`).
- Every call out of the instance in HTTPS to an address rather than a
  name failed before it connected ("Network error"): webhooks, an
  automation's calls and scripts, notification channels, an identity
  provider. Such a call now goes, checked against the address its
  certificate names.
- The events of an account an administrator makes or erases
  (`user.created`, `user.deleted`) never reached the channels subscribed
  to them: they are now queued with the change, and a failure to queue
  one is logged.
- Making an account while the mail relay does not answer failed whole
  (`internal_error`), with the account made and its link nowhere. The
  account is made, its link handed to the administrator, and the answer
  says why the mail did not go (`reason`, also in the administration
  API). Sending an invitation again does the same.

### Security

- A row rule with a condition left blank, or with a value its field cannot
  hold, was kept and hid nothing: the condition was left out, a rule of
  that one condition showed every row, and a rule of two kept only the
  other. Such a rule is now refused when it is set (`invalid_filter`), the
  table's settings say which condition misses its value before saving, and
  a rule kept before shows no row.

## 0.12.0 - 2026-11-27

**Before upgrading:** read Administration › People › Rights to review with
0.11.2. This upgrade (migration 0150) refuses until an operator accepts the
cases it lists: set `ANYGRIDDB_ACCEPT_UPGRADE=0150` in `.env`, start again,
then remove it. An instance that gives roles on tables, or field and row
rules, and runs a version before 0.11.2 upgrades through 0.11.2 first.

### Breaking

- A new public link or calendar feed ends: at the instance's longest life
  of a token (Security, "A token, a link or a feed lives at most") when
  none is chosen,
  and a link may not be made to last longer. Links and feeds made before
  keep no end until they are made again (ADR 0131). An automation's
  address does not end: it lives with its automation.
- Roles add up (ADR 0131). What someone may do on a table is what its base
  and the table give them together, by their own roles and their groups':
  a role given on a table only adds, and no longer takes away what the base
  gives. Everyone keeps exactly what they held on every existing table,
  but in the cases Rights to review listed, which the upgrade carries out:
  a table narrowed under a manager's role or a group's now gives that role
  too; someone a rule bound holds a role on each table of the base instead
  of one on the base; a base's role narrowed on some tables falls to what
  they share (one of the four, a role an administrator made of exactly
  those permissions, or one the upgrade makes, named "Floor of …").
  Rights to review goes with the cases it listed.
- A field or row rule narrows only the role it comes with: it is set on
  someone who holds a role on the table and none on its base. Setting one
  on someone the base reaches is refused (`rule_needs_table_role`).
- A role that gives a token no way in (`api.access`) no longer keeps a
  token out of a table that another role opens to it.
- Reading rows through a token or an application asks **Export**
  (`data.export`) besides **Reach by a token** (`api.access`): a table read
  a page at a time is an extraction (ADR 0131). The four shipped roles give
  both, so nobody who holds one loses anything; a made role with the way
  in and without Export no longer reads rows by a token, and still writes
  them. Tick Export on it to keep its scripts reading. The API console in
  a session reads as before.
- A token kept from deleting holds every permission but deleting rows
  (`rows.delete`), wherever it acts: it brings nothing back from the trash
  either. A script that restores rows needs a token made without that
  switch.

### Added

- Administration › Sharing › **Access** lists everything that reaches
  the instance without a session, whatever its kind: API tokens and
  applications, the tokens of the administration API and of provisioning,
  calendar feeds, public links and automations' addresses, each by its
  author, reach, end, last use and state (live, ended, revoked, or
  suspended while its author is disabled or no longer may), revoked from
  there (ADR 0131). Webhooks and automations, which act as their authors,
  have the page beside it. A base's page lists its addresses too.
- Three more shipped roles of a base (ADR 0131, migration 0154):
  **Reader** reads and comments and takes nothing out of the base;
  **Contributor** reads, comments, writes, deletes, takes a circuit's
  steps and imports, without exporting or publishing; **Validator**
  reads, comments and takes the steps a circuit gives validators. None of
  them reaches the base through a token. A circuit's step may name
  contributors and validators beside owners and editors.
- Administration › People › Roles offers **Duplicate** on every role, the
  shipped ones included: a new role of the same permissions, to change,
  since a shipped role never is (ADR 0131).

### Changed

- What acts without a session is one table, `delegated_accesses` (ADR
  0131, migration 0155): a person's API tokens, the applications they let
  in, and the tokens of the administration API and of provisioning
  (SCIM), moved row for row, ids, dates and hashes kept, nothing issued
  again. A revoked token stays, revoked, and acts on nothing; making and
  revoking a person's token or an application's grant is now on the
  change trail, never its secret. An application's renewal keeps its
  grant, with a new secret.
- Calendar feeds, public links and an automation's inbound address join
  them (migration 0156), moved row for row, ids, dates, hashes, a link's
  password and settings kept, nothing issued again. A revoked feed stays
  revoked beside a new one. An inbound address whose automation has no
  author any more, which ran nothing, is not kept. A handed-over
  automation's address follows it to its new author. Administration ›
  Trails names each access by its kind.
- Administration › People › a person's bases › **Effective rights** say
  every permission held on the base and on each table, and each
  attribution it comes from: their own or a group's, on the base or the
  table, until when, with a rule or not; a table says when its rules keep
  some rows or some fields from them (ADR 0131).
- **Rights at a past date** say what a made role gave at that date, as
  the change trail kept it, not what it gives now; their CSV ends with a
  column `permissions`, the keys of what each line's role gave.
- Administration's five roles (administrator, support, auditor, account
  manager, source manager) are attributions at the instance, as a base's
  roles are (ADR 0131, migrations 0151 and 0152): every role an account
  held is kept, and each change of one is on the change trail beside the
  sign-in trail. `ADMIN_EMAILS` and `anygriddb admin recover` give the
  administrator's role the same way.
- A group's role on a base is kept once, and reaches whoever is in the
  group when it is asked, instead of a copy for each member.
- Rights at a past date read, for a date before the upgrade, the roles as
  they stood then.
- Notices about a base go to whoever runs it, a made role that manages it
  or a group's included, and no longer to the four's owners alone.

### Fixed

- On a phone, a person's bases in Administration keep their name beside a
  role a group gives them: the role goes to the next line.
- A job a token started (an export, an import, a copy, a restore) acts by
  that token each time it runs, within what the token was given and what
  its author holds then (ADR 0131, migration 0153): a revoked or ended
  token stops it, where it went on with all its author's roles.

## 0.11.2 - 2026-11-26

Before upgrading: nothing to do. Migration 0149 runs by itself. Then read
Administration › People › Rights to review: the next minor version changes
how roles combine, and lists there, with this version, whose access it
will not keep exactly as it is.

### Added

- Administration › People › Rights to review lists, ahead of the next minor
  version, whose access that version will not keep exactly as it is (ADR
  0131, migration 0149). From then on roles add up: a role given on a table
  only adds to what its base gives, and a field or row rule narrows only the
  role it comes with. Everyone keeps what they hold on every existing table,
  but where a table's role or a rule narrows a base's role of someone who
  manages the base, or a role a group gives, and where a base's role must
  be lowered for its tables to keep what they gave. Each case says whom,
  where and what changes, so that an administrator can change it with this
  version or accept it. The next minor version's upgrade counts the same
  cases and stops until an operator accepts them; an instance that holds a
  table's role or a rule upgrades through this version first.

## 0.11.1 - 2026-11-26

Before upgrading: nothing to do. Migration 0148 runs by itself. An
administrator who had turned off the alert of a locked account in
Administration keeps it off, now in their notification preferences.

### Changed

- Whether an administrator hears of an account that locks, and how, is one
  of their notification preferences, as every other notice is; Administration's
  alerts no longer offer a second switch for it (migration 0148). An
  administrator who had turned it off there keeps it off.
- A rating or a duration on a client's floating-point column reads as a
  number field does: an infinity or a NaN reads empty and is said beside
  the value, where PostgreSQL 13 refused the whole page. A text-like field
  on MySQL's JSON or long text reads as its text, as a text did.

### Fixed

- A synced client table could lose a row from its copy when the client
  deleted another row while the copy was read: the row was told deleted to
  open grids, webhooks and automations, and came back at the next refresh.
  Each page of the copy now starts after the last row read, by its key.
- Files sent together could all be taken past a base's or an account's
  storage quota, each counted without the others. The room is now asked
  again as each file is recorded, one after the other, and a file refused
  then leaves nothing in the store.
- An import that finds rows by their key could add a row a second time,
  and an export leave one out of its file, when another row was deleted
  while they read the table: a table is now read whole as it was when the
  read began. An import line whose row was deleted meanwhile is refused on
  its own line; the rest of the import is written, where it used to stop.

## 0.11.0 - 2026-11-26

Before upgrading: an identity provider reached at the machine's own address
(localhost, 127.0.0.1) or at a cloud's metadata address is now refused, as
any call out of the instance is. Name it by an address of its network; a
provider on a private network is reached as before. Migrations 0146 and
0147 run by themselves; every limit keeps its value of 0.10.2, and no
quota is set.

### Changed

- Support, or a part of Administration given apart, asking for a change
  only an administrator makes is refused at once, no longer after a proof
  it could not use.
- An import that makes a base (a workbook, a snapshot, a base from another
  product) asks, when it runs, whether its author may still make a base: one
  queued before base creation was kept to administrators is refused.
- The identity provider (its discovery, its keys, the sign-in's exchange,
  the proof when its settings are saved), the release check and the import
  from another product are reached through the outbound service: each
  answer has a ceiling, and an address reserved for the machine or a
  cloud's metadata is refused. A provider on a private network is reached
  as before.
- Where an administrator allowed private networks, a name of that network
  (`.internal`, `.local`) is reached too, its address checked as any other.
- The grid, a row's panel and the gallery offer what a row's state lets
  change, in any circuit: a row in a state that holds it is no longer
  opened for typing, then refused by the server; it says "Row locked" at
  once, and keeps its place. Until now only compliance's locked and signed
  rows were held back on the screens.
- A seal is said in its own word: a row "changed outside AnyGridDB since it
  was sealed", whatever its state is called; the notification and its mail
  say "a sealed row".

### Added

- **A client's table takes a circuit of its own** (ADR 0137, migration
  0147): its states, its steps, what each step asks, as on AnyGridDB's own
  tables. What a state forbids, a change, some fields, a delete, is
  refused through AnyGridDB; a sealed state seals the row, and a change
  made elsewhere is found and told. A table without a key still has no
  states, and its editor says why. Compliance stays the circuit a client's
  table starts with.
- **Storage has quotas** (migration 0146, ADR 0136): what a base's files and
  an account's may hold, set in MiB in Administration › Limits and usage,
  none by default. A file past one is refused, saying which, in a cell and
  in a form alike, where it was said to be too large. A file no cell
  names any more is released: it counts no more at once, and is deleted
  once the trash would no longer bring its row back; the list of bases
  gives each base's size of what it holds.
- Administration › Limits and usage lists every limit the instance keeps,
  in three more parts (signing in, codes and links; what a cell, a formula
  and a view hold; channels, directories and calls out), each with who sets
  it: how long a link, a code or a challenge lasts is the exchange's own
  and never changes. Every value is the one the instance kept before.
- `anygriddb_undeclared_permission_total` counts the checks that asked a
  permission their way in does not declare. It should stay at 0: report one
  that does not.

## 0.10.2 - 2026-11-26

Nothing to do before upgrading: migration 0145 adds a field type.

### Added

- A field of the **row's state** in its table's circuit: added like a created
  time, it shows each row's state in the circuit's words, and filters,
  sorts and groups by it, in the circuit's order (migration 0145). A state
  still changes by a step only. The API and exports give the state's key.
- A kanban stacks by a row's state: its columns are the circuit's states,
  and a card carried to another takes the step between them, asking what
  the step asks (a reason, a signature); when no step leads there, it says
  so and the card stays.

## 0.10.1 - 2026-11-26

Nothing to do before upgrading: migrations 0143 and 0144 add two
unlogged tables of counts, and every limit keeps its value of 0.10.0
until an administrator sets it. An instance that sets `IMPORT_MAX_ROWS`
or `EXPORT_MAX_ROWS` keeps them: the variables still win.

### Added

- Administration › Instance › **Limits and usage**: every limit the instance
  keeps, where it is set, and what is used of it where it is counted (the
  most one address sent, how many were refused, the most jobs one account
  holds); counts only, never an address or an account. The requests a
  minute, per address, are set there, each within its bounds. How long the
  trash, restore points and the sign-in trail are kept is listed there too,
  and still set in Settings and Security.
- The rows one file may bring in, and one export may write out, are set in
  **Limits and usage** too, between 100,000 and 10,000,000. An instance
  that sets `IMPORT_MAX_ROWS` or `EXPORT_MAX_ROWS` keeps them: the variable
  wins, and the page shows its value with no field to change it.
- **Limits and usage** sets the jobs one person may have queued or running
  (1 to 50, 5 by default), how long finished jobs stay listed (1 to 90
  days, 7) and an export file can be downloaded (1 to 168 hours, 24), the
  live connections one account may hold (4 to 256, 64), and how fast one
  automation runs (30 to 3,000 runs a minute, 300) and how long a run may
  wait for its turn (1 hour to 7 days, a day).
- An account's live connections are counted across every process of the
  instance (migration 0144, an unlogged table), as requests are: one
  served by several processes holds the same number as one served by a
  single process. "Limits and usage" shows the most one account holds.

### Changed

- Rate limits hold across processes: requests are counted in PostgreSQL, a
  minute at a time, so an instance served by several processes refuses at
  the same number as one served by a single process (migration 0143, an
  unlogged table). The probes (`/health`, `/ready`) are not counted, and a
  count the database does not give within two seconds lets the request
  through, said in the log once a minute.

### Fixed

- A base could lose its last owner through a group: a member taken out of a
  group that owned it, the group's role changed or taken back, or the group
  deleted. Each is now refused when it would leave a base that had an owner
  with none, as a change to a person's own role already was.

### Security

- A daily or weekly digest listed what waited for a person even when they
  no longer read its table: a notice queued before their role was taken
  away, or before the table or its base went to the trash, was mailed up
  to a week later with the table's name and what happened. A digest now
  asks again, when it is sent, whether the person reads each table it
  names, and drops what they no longer do.

## 0.10.0 - 2026-11-25

**Roles an administrator made: check them after the upgrade.** A token
(an API token, MCP, an application given access) now reaches a base or a
table only through a role that gives **Reach by a token**, and every way
rows leave a base asks **Export**. Each of the four shipped roles gives
both, so nobody holding one of them loses anything. A role made in
Administration gives them only when they are ticked: in Administration ›
People › Roles, tick **Reach by a token** for each made role whose holders
use tokens or applications. A made role that gives access gives one of the
four only while it holds all that role gives, so it needs **Reach by a
token** too before it can give a viewer, a commenter or an editor.
Migration 0140; nothing to do before.

**Made roles that took circuit steps:** a step now asks **Take a circuit's
steps**, which an editor's and an owner's roles give. A made role that
wrote rows or locked them takes no step after the upgrade until it is
ticked in Administration › People › Roles. Migration 0141.

### Added

- "May validate" without editing or locking: a circuit's step can name a
  made role, and a role of reading and taking steps then takes it (ADR 0130).
- A table's status circuit is edited from the table's menu (**Status
  circuit**), by whoever manages its structure: its states, its steps, what
  each step asks and who takes it, starting from the circuit in place or a
  shipped one; rows of a state that goes are moved where the editor says.
  It replaces the template picker of the base's settings (migration 0142).
- A step through the REST API (`POST …/records/:id/transition`) and MCP
  (`transition_record`); the API's document names each table's states and
  steps. A step that asks a signature is taken in the application.
- An automation can start when a row takes a step, any or the one named; a
  webhook's payload says the states a step moved between, and its key.
- A step signed with `step_up` takes a code of the signer's authenticator as
  well as their password.

### Fixed

- A step that required fields was always refused: they were read from
  values nothing sent, not from the row.
- A signed step that also asked a reason opened the signature without the
  reason, and was refused; the dialog now asks both.
- A table of a client's database could be given a circuit whose states its
  statuses cannot hold: it keeps the compliance circuit.
- A refused step says why: a second person is needed (four eyes), the
  signature's meaning is missing, or a token cannot sign.
- A duration opened to be edited shows its seconds too: an edit started
  from the hours and minutes alone, and a change wrote the seconds away.
- On a phone, a form asks a web address and a phone number with the
  keyboard for each, as the grid does (a phone number there too), and a
  duration, typed as hours and minutes, with a keyboard that has a colon.

### Security

- A role without Export could still take rows out: its tokens read every
  row it read, and it could make a view's or a base's public link, a
  webhook, an automation that mails, calls, posts, runs a script or copies
  rows into another table, a copy of a table or a base with its rows, or
  read a restore point back as a new base. Each now asks Export, and a
  table is copied with its rows only by someone no field or row rule binds
  on it (`docs/operations.md`, "What takes rows out of a base").
- A link, a webhook, an automation or a calendar feed acts by its maker's
  roles as they are when it runs, and does nothing while its maker no
  longer holds what making it asked, or their account is disabled: it
  stays, and works again once they do. Before, a link kept showing rows,
  and a webhook kept sending them, after their maker lost the right to
  make them.

### Changed

- Operator documentation is a runbook again: the historical migration plan is
  gone, and README, operations, sources, and MCP assume Docker and TLS are
  known.

## 0.9.3 - 2026-11-25

**Upgrade with this release's Compose files and its pin, as usual. No
migration; nothing to do before or after.**

### Fixed

- A map with no basemap (no tile server named, the default) drew its rows
  on the whole globe, so the places of one region stood as one blot: it
  now frames them, and moves and zooms as a map with a basemap does.
- What the server refuses is said in the dialog that asked, above its
  buttons, rather than in a toast that could lie over Save on a laptop's
  screen: the automation editor and list, an import, a new base, a file of
  people, a source's settings and its connection test, a dashboard's
  widget, a row's signature asked again after a wrong password, and every
  prompt and confirmation, an account's erasure included.

## 0.9.2 - 2026-11-25

**Upgrade with this release's Compose files and its pin, as usual. One
migration runs as the instance starts (`0139_deliveries`): it moves the
deliveries of webhooks and of notification channels into one journal,
with their history; nothing to do before or after.**

### Changed

- **Every delivery that gave up is in one list.** Administration,
  Instance, Support lists a notification channel's failed deliveries
  beside a webhook's, filtered by what sent them, and sends one again from
  its first attempt. The pending deliveries on the health page, the
  failures on the first page of Administration, and the alert on failures
  count both.
- A notification channel's delivery keeps the fields it sends only until
  it is delivered, as a webhook's already did; both are tried again on the
  same schedule, and a delivery whose attempt a stopped worker lost is
  queued again, a channel's included.
- The API page shows a number field's example as decimal text ("42.5"),
  the form the API's document asks for.

### Fixed

- Two share links of one view or one base, made the same day, read alike
  in the list of existing links: each now says the moment it was made, and
  a view's link says when it allows copying the data.
- A row's history wrote a field's name with a space before its colon in
  English ("Status : … → Done").

## 0.9.1 - 2026-11-25

**Upgrade with this release's Compose files and its pin, as usual. One
migration runs as the instance starts (`0138_made_roles`); nothing to do
before or after. Nobody's access changes on upgrade: the four roles give
exactly what they gave.**

### Added

- **Roles you make.** Administration, People, Roles: make a role of the
  permissions of a base (read, comment, edit, delete, lock and sign rows,
  export, import, publish, shared views, dashboards, tables and fields,
  automations, webhooks, members, the base itself) and give it wherever
  the four roles are given: to a person on a base or a table, to a group,
  by invitation. A change to a role is everyone's at once; a role somebody
  holds cannot be deleted. Whoever may give access gives only roles that
  give no more than their own.
- A base's backup carries a made role by its name and permissions; the
  import gives it back where a role of that name gives exactly those, and
  leaves out whoever's role finds none, so that nobody sees more of the
  copy.

## 0.9.0 - 2026-11-25

**Upgrade with this release's Compose files and its pin, as usual. One
migration runs as the instance starts; nothing to do before or after. Read
two changes first:** support no longer acts on an account that holds a role
of Administration (an administrator does that now), and a notification
channel whose address answers a message with a 301, 302 or 303 now shows a
failure: those messages were never delivered. Point such a channel at the
address that takes them.

### Security

- **Support acts only on accounts that hold no role of Administration.**
  It could clear an administrator's second factors and, on an instance
  without mail, take the reset link of the administrator's account: the
  helpdesk could become an administrator. The same held for another
  support account and for an auditor. Support's "sign everyone out" now
  leaves those accounts signed in; an administrator's reach is unchanged.

### Added

- **Two parts of Administration an administrator gives apart.** An
  account manager adds people, changes their name and address, disables
  them, helps them sign in again, and manages the groups and who is in
  them. A source manager connects client databases and brings their
  tables into the bases it owns. Each opens only its part: neither gives
  a role of Administration or a role on a base, deletes an account, acts
  as someone, or changes a setting, and an account manager acts only on
  accounts that hold no role of Administration. Given and taken away on
  an account's page, with the proof, on the sign-in trail.

### Changed

- **Every call that leaves the instance over HTTPS is held to one set of
  rules:** webhooks, automations' calls and scripts, notification channels,
  the sign-in trail's collectors and traces. Webhooks and automations now
  also refuse a cloud's metadata names, as channels did. A script's call
  follows one redirect on the same address, as a channel's does.
- **A notification channel that answers a POST with a 301, 302 or 303 has
  failed**, and its delivery says so: it was sent again as a GET before,
  which delivered nothing and was counted as sent. A 307 or 308 on the same
  address is followed with the message.

## 0.8.0 - 2026-11-24

**Upgrade with this release's Compose files and its pin, as usual. Two
migrations run as the instance starts; nothing to do before or after. More
mail may leave through your relay:** accounts made from now on, and those
that had email on, get the notices about their work by email at once, and a
base's owners are told by email when a role is given on it. To keep the old
quiet for new accounts, set the instance's defaults in Administration,
Health, "Person notification defaults", before people sign up.

### Added

- **A table can follow another validation circuit than draft, submitted,
  locked, signed.** In a base's settings, each table takes one of three
  shipped templates: compliance (as before, and every table's default),
  simple review (in review, approved) and dual approval (two approvals by
  different people). The row's panel offers the moves the circuit allows to
  the reader's role. A template is refused while a row is in a state it
  does not have, and always while a row is sealed in one. The database
  holds these rules, as it held the four statuses: the application's own
  account may read a circuit, never change it.
- **Every notice mail carries a link that stops that kind of notice by
  email, and every digest one that stops the digest,** with no sign-in
  needed. The link is signed by the instance's keys.

### Changed

- **Each person chooses how each kind of notice reaches them.** The one
  "email me" switch becomes a choice per kind of notice (a mention, a reply,
  an assignment, an automation, a changed role, …): in the app, by email at
  once, in a daily or a weekly digest. An administrator sets the defaults
  for the instance; a person can also silence a noisy base or table. Notices
  about the account's safety and an administrator's emergency access always
  come by email and cannot be turned off. Accounts that had email off (the
  default until now) keep those notices in the app only; accounts that had
  it on, and accounts made from now on, also get them by email, until the
  person or an administrator changes it.
- **Owners of a base are told by email, too, when a role on it is given or
  an owner is named**, unless they turn that kind of notice off.

### Fixed

- **Tasks no longer offers to download an export its author may no longer
  read.** The file itself was already refused once the author's rights had
  changed; the menu still offered it.
- **A refused share link is said in the share dialog,** above Create a link,
  instead of in a message that covered the button.

## 0.7.5 - 2026-11-24

**Upgrade with this release's Compose files and its pin, as usual. No
migration. With files in an object store (`compose.s3.yml`), this is the
first 0.7 version that starts.** A stack that tried 0.7.0 to 0.7.4 that way and stayed
stopped needs one step after the upgrade: `docker compose restart db`, then
`docker compose up -d`, with the same Compose files as `up`.

### Fixed

- **An instance with its files in an object store starts again.** From 0.7.0
  the overlay `compose.s3.yml` replaced the certificates step's arguments
  without the one that makes the application's database role, so `prepare`
  stopped on `role "anygriddb_app" does not exist` and the instance never
  started.
- **Two texts in English that were written as French writes them.** The
  earlier values shown beside a setting (a base's, a table's, a view's, a
  field's, a widget's, a webhook's, an automation's) put a space before the
  colon after the setting's name, and the API page gave "Texte" as the
  example of a text field. Both now follow the reader's language.
- **The automation editor says what an automation still needs, where it is
  given.** Saved with a part missing, an email without recipient or subject,
  a call, a Slack or a Teams message without its address or its text, a
  notification to nobody, or a secret whose name or host the server refuses
  came back as a passing "Invalid input" that named nothing; an update that
  filled no field was kept, and did nothing. Each part now says why under its
  control, nested actions and secrets included, the first takes the
  keyboard, and nothing is sent. Save no longer stays greyed out, unexplained,
  until the automation has a name, and a script on an instance that runs none
  says to choose another action.
- **An address that is no address is refused as one.** A call saved with
  `https://` alone ended in an internal error: it is now refused as an
  address the instance will not call, as a private one is.
- **A read whose page was left is no longer logged as the instance busy.**
  Moving from one view to another before a read ended logged an error
  saying `reads_busy`, the code that tells an operator to give the
  container more memory. It is now `request_closed` (499), at the `info`
  level; a read refused for the memory the process holds still answers
  `reads_busy`.

## 0.7.4 - 2026-11-24

**Upgrade with this release's Compose files and its pin, as usual: nothing else
to do.** No migration. Going back to 0.7.3 afterwards, a restore point that
0.7.4 made of a base with comments can no longer be read: make again the
points you need.

### Added

- **A restore point, a copy of a base, and a copy of a table with its rows
  keep their rows' comments,** with their replies, authors, dates, edits and
  resolutions (ADR 0122). A comment by an account erased since comes back as
  the erased account's. A restore point made before this version has none to
  give back, and a version before this one cannot read a restore point of a
  base with comments. A file downloaded or brought from elsewhere still
  carries no comments: their authors are believed only in the instance's own
  copies.

### Fixed

- **The dialog that adds a field says what it still needs, where it is
  given.** A list without options, a lookup or a rollup without its link or
  the field it reads, and a button that opens no address were sent, and
  the server's refusal came back as "Invalid field" or "Invalid input",
  naming nothing. The dialog now says each one under its control, which
  takes the keyboard, and sends nothing. On a phone, where a table's grid
  draws no header, a field is added from the view's Fields list.
- **A form says what is wrong beside each field, and takes the keyboard
  there.** Sent with answers missing or refused, a public form, the form
  view and the dialog of a new row showed one message at a time, at the foot
  of the form or in a passing notice, and a required date let the browser
  stop the form without a word. Each field to correct now says why under
  itself, is marked for assistive technology, and the first one takes the
  keyboard; the foot of the form says how many there are.

## 0.7.3 - 2026-11-24

**Upgrade with this release's Compose files and its pin, as usual: nothing else
to do.** No migration.

### Added

- **A timeline's bars move under the pointer.** Dragged by its middle, a bar
  moves both its dates; by an edge, that date alone, never past the other.
  The days show while it is carried, a date that keeps a time keeps it, and
  the change is undone like any other. A press that does not move still
  opens the row; from the keyboard, a row's dates are changed in its panel.
  A bar moves only when its dates are fields the row holds.

### Fixed

- **`anygriddb trail verify` reads a collector's file of any length.** It
  read the whole file into memory first: 1.2 million events took 2.2 GiB,
  and a file of more than about 2 million (512 MiB of text) stopped with
  an error. It now reads a line at a time and keeps 24 bytes an event: 6
  million events were checked in about a minute in under 1 GiB, as written or
  in reverse order. A line too long to be a batch, or a batch whose events
  are not events, is counted as unreadable, and a forged batch number no
  longer makes it list every number in between.
- Administration counts the change trail's events still to send up to
  100,000, then says "more than": it counted the whole trail on each
  refresh (0.2 s for 6 million events, 9 ms now).

## 0.7.2 - 2026-11-24

**Upgrade with this release's Compose files and its pin, as usual: nothing else
to do.** A copy of the change trail turned on with 0.7.1 sends the whole trail
again, in the same chain: the collector may receive an event twice. The copy's
indexes are built by the upgrade on a trail of up to 100,000 events; a longer
one gets them beside the writes, under Compose with `docker compose run --rm
indexes`, needed only to use the copy.

### Security

- **An event's place in the change trail is the database's to give.** The
  application's database role could insert an event with a write order of
  its choosing, or none, and such an event would never have reached the
  collectors. Its order and transaction are now taken by the database (ADR
  0121).

### Changed

- **The copy of the change trail sends the whole trail**, oldest first, and no
  longer starts at the newest event when it is turned on. The events written
  before 0.6.1, which have no write order, go first, by date. A copy turned
  on with 0.7.1 sends everything again in the same chain: a collector may get
  an event twice. `anygriddb trail verify` checks them too. A long trail first
  needs the indexes the copy reads: `docker compose run --rm indexes` under
  Compose.

## 0.7.1 - 2026-11-24

**Upgrade with this release's Compose files and its pin, as usual: nothing else
to do.** The change trail's new index is built by the upgrade on a trail of up
to 100,000 events. A longer trail gets it beside the writes: at the start when
the application owns its tables, and under Compose with `docker compose run
--rm indexes`, needed only to turn the copy below on.

### Added

- A copy of the change trail out of the database's reach (ADR 0120). Turned
  on in Administration, Security, Change trail, each change leaves for the
  instance's collectors as a fingerprint: its id, time, action and authors,
  and a keyed digest of what it holds, never a value, in numbered and
  chained batches. `anygriddb trail verify < <file>` compares what a
  collector kept with the database and names what was rewritten there. Off
  by default: size the collector first. A long trail first needs its index:
  `docker compose run --rm indexes` under Compose.

## 0.7.0 - 2026-11-24

**Upgrade with this release's Compose files and its pin, as usual: nothing else
to do.** The stack makes the application's database role, its password and its
rights when it starts. On a PostgreSQL of your own, or with a `compose.yml` of
your own, the instance keeps signing in as the owner of its tables and says so
in Administration > Health. The operations guide gives the two steps that move
it.

### Breaking

- **The application's `DATABASE_URL` no longer names the owner of the tables.**
  A script of yours that reused it for a migration or a change of structure
  needs `POSTGRES_USER` and `POSTGRES_PASSWORD` instead.
- **A refused upgrade or a failed migration is in `docker compose logs prepare`**,
  no longer in the log of `app`, which does not start.
- **A field a locked or signed row holds a value in stays in the trash** until
  that row is unlocked, which the trail records. Purging it would have left a
  record shown as signed without what was signed.

### Security

- **The application no longer signs in as the owner of its tables.** Under
  Compose, a one-shot service, `prepare`, holds the owner's credentials, runs
  the migrations and gives the application a role of its own, `anygriddb_app`,
  with a password made once. That role cannot rewrite the change trail, the
  signatures or the sign-in trail, or change or remove a value a locked or
  signed row holds. What it can still do is written on the trail: unlock a row,
  drop a table, erase an account, purge events past the retention. It could
  also add an event or a signature in someone's name, since the application
  says who acts.
- **The retention purge and an account's erasure write their own event**, in
  the database, whatever called them. The purge takes nothing the instance's
  retention keeps.
- **The change trail answers to the role that owns it.** A setting any database
  session could write was enough to delete an event, give it to another author,
  or change the catalog with no event. It now counts only for the owner of the
  trail. The purge and an account's erasure are functions of that owner, with
  their own limits: nothing younger than a year goes, and an author leaves the
  trail only with the account's deletion.
- **A restore** refuses a free space, a size or a time limit that is not a
  number, where such a value skipped the check for room.

### Added

- **`anygriddb database prepare`** runs the migrations with the address of the
  role that owns the tables, and gives another role what the application needs
  and no table of its own. **`anygriddb database indexes`** builds the indexes
  file fields lack. An application signed in as such a role changes nothing in
  the database's structure at its start, and refuses a database that has not
  been brought to its version.
- **`docker compose run --rm indexes`** builds the index of a file field that
  has none, beside the writes. The application names one that is missing in its
  start log, and files are served correctly meanwhile.

## 0.6.1 - 2026-11-23

**Nothing to do before upgrading.** The upgrade adds one column to the change
trail, without rewriting it.

### Security

- **A long value built to slow a check.** The grants a MySQL server lists, the
  type names a client database declares, and a few other texts were read by
  patterns that took seconds on a long enough value, and held the server
  meanwhile. Each is now read in one pass.
- **The image's build** installs its package manager without running install
  scripts.

### Added

- **The grid from the keyboard.** A field's menu moves the field left or right
  and sets its width in figures, from 60 to 1200 pixels. Alt Down opens that
  menu from a cell. The cell's menu, on Shift F10, continues a series over the
  rows typed, up to a thousand at a time. The shortcuts' help lists them, with
  the keys it did not mention.

### Changed

- **Labels.** A timeline's scales are named by the span they show: Month,
  Quarter and Year, where they said Day, Week and Month. The sign-up page's
  button says "Create an account", as its title does: a script that finds the
  button by its old name needs the new one.

### Fixed

- **A row's history.** Two writes to one row that overlapped could leave an
  earlier change at the top of its history. Each change now keeps the order it
  was written in. Changes kept before this version stay behind the new ones,
  by their date.
- **Dialogs and the keyboard.** A dialog whose text overflows scrolls from the
  keyboard, the shortcuts' help on a phone included. A search of the command
  palette that finds nothing says so to a screen reader, and leaves no empty
  list.
- **The page's security policy.** Loading a page no longer sets off a violation
  of its own policy: a collector of those reports stops receiving that one.

## 0.6.0 - 2026-11-23

**Before upgrading, check what applies to you:**

- **A MySQL source on 8.0.14 or 8.0.15** is refused when it is saved or
  checked: the list of its tables reads a view those versions do not have.
  Move the server to 8.0.16 or later.
- **A PostgreSQL of your own reached with `sslmode=verify-ca` and
  `uselibpqcompat=true`** is refused at the start. Read that way, the mode
  checks the certificate's authority and not the name it was signed for. Use
  `sslmode=verify-full`.
- **Formulas:** a formula at the end of a chain of more than fifteen formulas,
  or whose unit is `ms` or a single letter with an `s`, is refused when saved;
  one already saved shows an error where it showed a blank, or computed with
  months. `IS_BEFORE` and `IS_AFTER` are blank on values that name no date,
  where they compared texts. `POWER` is blank past 65,000 digits. A rollup
  that counts values counts a zero and an unticked box. A group or a sort no
  longer tells an empty text or an emptied list from a cell never filled, and
  a formula in error reads blank whatever else it wrote.
- **Scripts that call the application's own procedures:** `catalog.grant`
  changes the role of a member of the base only. Any other address, with an
  account or without, is refused (`not_a_member`) and is invited instead
  (`catalog.invite`). A base or a table that is not there answers 403
  `access_denied`, as one the caller has no role on, where it answered 404.
- **REST API:** `limit` and `offset` are read in digits only: `limit=0x10` and
  `limit=1e3` answer 400. A path or a query that cannot be read answers 400
  with its code, where it answered 500. An update with no field of a row that
  is not there is refused, where it said the row was updated. A body that is
  no upload answers 415 on the upload routes, where they answered 413 or 406.
- **Monitoring:** a path under a prefix of the API that no route answers is a
  404, and no longer the application's page: a probe set by mistake on
  `/healthz/x` or `/readyz/x` now fails, as it should have. A read stopped by
  its time limit answers 503 `read_timeout`, where it answered 500, and every
  503 says when to ask again (`Retry-After`).

### Security

- **An answer no longer tells whether an address has an account.** Giving a
  role by address took effect at once for an address that has one, and said
  "unknown account" for one that has none. An address with no account now
  locks after the instance's count of failed sign-ins, as an account does.
- **Nor whether an id names anything, to someone with no role on it:** a base
  or a table that is not there answers as one that is.
- **A webhook automation's secret address** answers the same 404 whatever the
  body: one too large, or that was no JSON, answered 413 or 400 before the
  secret was read.
- **An address the server cannot read** (a stray percent sign) gets the
  security headers of every other answer, and no longer names the framework's
  own code nor sends the path back.
- **A forged passkey answer** (its origin, its challenge, or its relying
  party) is refused 401. It was refused as a fault of the server.

### Added

- **Calendar:** a day counts every row it does not draw, those the calendar's
  page of a thousand did not read included, and its count opens the rows of
  that day. The calendar says when its page does not hold them all.
- **The REST API's document** describes the routes that list the bases, a
  base's tables, and the document itself, a list's `timeZone`, a record's
  `fieldKey`, and the `X-Reason` a write gives. A list's parameters are
  written from the schema the list is read with.
- **MCP:** arguments a tool's schema does not take answer the short JSON with
  a code (`invalid_input`) that a tool's other refusals have.

### Changed

- **What someone else changes reaches the open screens:** a shared view made,
  renamed, ordered or removed; a member taken out of a base, who reads at once
  that it is not shared with them; a dashboard's figure after its field is
  removed.
- **A read that failed says so,** with a way to try again, where it was drawn
  as nothing: Administration's first page said that nothing needed attention,
  a public link or an invitation that it did not exist, a base's dashboards
  and its earlier changes that there were none.
- **A base's file is counted as an upload,** 120 a minute per address, with
  attachments and imports.
- **The trash of a table** lists the last delete of each row, and the comments
  of a row are its latest five hundred.
- **The guides** say how to run their commands on an install of the published
  image and what an install needs, and name every series of `/metrics`. The
  limits and the sizes they give are read against the code by a test.

### Fixed

- **A client's columns read exactly:** SQL Server's money and floats, a
  PostgreSQL `real`, a MySQL `TIME` from 32 hours on, binaries. A rowversion,
  or a text holding a nul byte, can be sealed. A seal carries the format of
  the reading that made it: an upgrade raises no alert for a row nobody
  changed, and seals it again in the current format, with an entry in its
  trail.
- **A formula the server takes is one it runs.** One whose argument was bound
  and never read (`YEAR(1)`) cost its table every read, its export, and its
  rows through the API. One row out of reach no longer fails the page.
- **Dates in formulas** compare and order as dates: `IS_BEFORE` and `IS_AFTER`
  compared texts by their letters, and `MIN` and `MAX` were blank on dates.
- **A lookup of a lookup and a rollup of a rollup** read their value. They
  were taken when saved, then read empty or zero.
- **SQL Server:** `JSON_EXTRACT` reads a value past 4,000 characters, which it
  read as blank.
- **Oracle:** a row whose formula joins texts past what a text holds there no
  longer loses the page: the join is blank on that row, and its cell says that
  the text is too long. A check typed in lower case makes its single select.
- **REST API and procedures:** the accounts sort by last sign-in; the tables of
  a source that is not there answer "unknown source" every time; an update of
  a base or a table that changes nothing no longer fails; a method no
  procedure answers (`TRACE`) is refused 405; a reason that does not decode
  (`X-Reason` with a bare percent sign) is kept as sent.
- **Screens:** a list says its ceiling of five thousand rows in a table with
  no link to nest by; with no network, a link to a page not yet loaded leaves
  the application in place, and the page comes back with the network; the
  dialog of a new row no longer offers a link it then refused the row for.
- **Trash:** a row deleted and put back many times no longer hides the other
  rows of the trash, nor makes a restore of several rows fail.
- **Scripts:** the usage written at the head of the backup, restore and
  PostgreSQL upgrade scripts is the usage that works.

## 0.5.0 - 2026-11-23

**Before upgrading, check what applies to you:**

- **PostgreSQL older than 16** is refused before the first migration, with both
  versions named. Upgrade PostgreSQL first.
- **Settings the instance cannot honor stop the start,** and nothing is
  written: a numeric setting that is not a whole number within its bounds (an
  attachment limit above 500 MiB included), an OIDC issuer over plain HTTP
  beyond this machine, and a key that does not open the TLS authority in use.
  Put back the key that sealed it, or add it to
  `AUTH_ENCRYPTION_PREVIOUS_KEYS`. Only if it is lost for good,
  `anygriddb tls reset --yes` sets the certificates aside, and the next start
  issues new authorities for every workstation to install. A new cluster
  refuses `postgres` as the application's role.
- **MySQL and MariaDB sources:** the certificate must name the host the source
  was declared with. A source on MySQL's auto-generated certificate, behind a
  tunnel, or under an alias is refused with `source_tls_failed` until its
  certificate names that host.
- **Single sign-on:** an administrator who signs in through a provider and has
  no second factor here must enrol one. A sign-on finds its account by the
  provider's subject, an ID token must be signed by a key the provider
  publishes, and a SAML assertion must be addressed to this service. Review
  the SAML bindings made before 0.4.0.
- **API tokens no longer create public links,** for a view or a base: a script
  that did is refused, and must create them from a signed-in session. A token
  still lists and revokes links. A link a token made before stays active until
  it is revoked.
- **Values written from outside** (a paste, a file, a form, an automation, the
  API's typecast) are read by the language and format declared, or refused and
  counted, where they used to be made to fit. A number whose comma could be a
  decimal or a thousands separator is refused, and the import preview asks
  what the file uses. A JSON integer past 2^53 is refused: send it as a
  string. A text past its field's limit and a rating that is not whole are
  refused. Values already stored are not rewritten.
- **Imported files:** a JSON file that is not UTF-8, a UTF-16 file, and a file
  mixing two encodings are refused instead of being imported with replaced
  characters. A carriage return alone, outside quotes, now ends a line.
- **Changing a field's type:** a value that does not fit the new type becomes
  empty, where it used to be kept or become false; the preview counts them
  first. A conversion between a date and a date and time needs a time zone.
  Past 20,000 rows it runs in the background, and the table is read-only
  meanwhile: a write answers `table_converting`. A write that read a field
  before it changed type answers `field_changed`.
- **Base files:** a file that claims a row's status or dates, or a row number
  or place too high for new rows to follow, is refused. An import reads the
  whole file again before it makes a base, which takes longer on a large one.
- **Going back:** a restore point made by this version is not read by an
  earlier one.

The upgrade replaces the trigger that dates rows and rewrites no table. On an
instance where an import had left row numbers out of range, so that its tables
took no new row, it brings those rows back beside their table's others, in
their order, and logs one warning for each table repaired. No row's content,
status, or trail changes.

A conversion that runs in the background writes one event per row in the
trail, with the source `conversion`: allow for it on a large table.

### Security

- A sign-on is held to its provider: the account is found by the provider's
  subject, and an address is read only for a first binding, which never
  reaches an account another subject holds. The person is told by mail when an
  existing account is bound, and an account with a second factor of its own is
  asked for it first.
- A session remembers the provider that opened it and ends no later than the
  provider said. OIDC back-channel logout ends the sessions a provider names.
- "Single sign-on only" holds wherever a session is made. Turning it on offers
  to end password sessions and the tokens of non-administrators.
- A MySQL or MariaDB source is checked against the host it was declared with,
  at declaration and on every pooled connection.
- Webhooks and notifications refuse one shared list of reserved and private
  addresses, which adds the special-use ranges each was missing.
- A public link no longer outlives the rights of what made it: only a
  signed-in session creates one.
- An import, a restore point, and a copy no longer let a row that was locked
  or signed be written again: a restore point and a copy keep each row's
  status, and a file from outside is not believed on it.

### Changed

- A restore point, a copy of a base, and a copy of a table with its rows keep
  each row's dates, authors, and status. A signed row comes back locked,
  without its signature, and the job says how many did. A point made by an
  earlier version still restores, as drafts.
- An automation past 300 runs a minute now runs the rest late instead of
  dropping them. A run that waited a day is dropped, and its author is told.
  `anygriddb_automation_runs_paced_total` counts runs delayed and dropped.
- A source's list of tables stops at 2,000, says so, and takes a search; a
  table past the cut is exposed, watched, and refreshed by its name.
- The preview of a field's conversion counts the values emptied and those
  written differently, shows examples, and names the views and computed
  fields that stop working.
- An import's preview says when a file is read as Windows-1252, and its
  report lists the lines a repeated key replaced.
- A start names an unreadable secret file by its error code, a test mail says
  why a relay was refused, and a superuser application role is reported in
  the log and in Health.

### Fixed

- Numbers follow the reader's decimal mark: `1,234` is no longer stored as
  1.234 in every language. A figure a float cannot hold is kept exact through
  a formula, a group, a restore from history, and the import of a JSON file.
- A date that reads two ways follows the field's order, then the language;
  otherwise it is refused, and the message names the format.
- Changing a field's type no longer writes values the new field refuses, takes
  a word for false, or cuts a text at a date or at its commas. On a large
  table it no longer ends on the statement limit, and a failure leaves the
  type, the values, and each row's last modified as they were.
- A row in the trash comes back after a conversion with what still fits, and
  says how many values did not.
- A view whose filter no longer fits its field opens with no rows and offers
  to correct it, and its public link keeps refusing rather than show more.
- A watched table of a source no longer stops at a row dated ahead of the
  engine's clock, and a table of 50 columns or more refreshes again.
- A steady flow of rows no longer stops an automation for good: dropped runs
  counted against its limit.
- An import reads lines ended by a carriage return alone, a delimiter between
  quotes, repeated headers, and a workbook formula with no stored value. A
  failed import says how many rows it had already written.
- A CSV export leaves a plain decimal bare, and JSON and workbook exports keep
  line separators, control characters, and microseconds.
- A field named like one of a snapshot line's own keys keeps its value through
  a restore point and a file.
- A private key of the instance's authorities that no key given opens is no
  longer treated as missing and replaced, which cost every workstation its
  trust. Processes that first start together on one volume settle on one
  authority.
- The managed Compose file passes the same variables as the bundled one, a
  replaced operator certificate is served within a minute, and the image no
  longer holds the TypeScript compiler.

## 0.4.2 - 2026-11-22

**Numbers pasted in the English interface may be wrong.** Until this version,
copying a number shown with a thousands separator, such as 1,234, and pasting
it into a number field stored 1.234, a thousand times less, with no message. A
figure shown rounded was also pasted rounded. Nothing distinguishes such a
value from a right one, so AnyGridDB can neither find nor repair them. If people
used the English interface and copied numbers between cells, check the figures
that matter against their source.

This version keeps a copy made inside the grid exact. **A number with a
thousands comma pasted from outside AnyGridDB, or imported, is still read as a
decimal:** 0.5.0 closes that. Until then, enter such numbers without a
separator.

**Before upgrading, check what applies to you:**

- **Locked and signed rows:** on a two-way link, a row can no longer be linked
  to or unlinked from a locked or signed row, and a row such a row links to can
  no longer be deleted. Unlock the row first.
- **Trash:** once a purge has started on an item, that item can no longer be
  restored, even if the purge failed. The next pass finishes it.
- **API clients that send what they saw:** the comparison now follows the
  field's type, so some stale writes that used to pass answer `row_conflict`.
- **Realtime:** an account holds 64 sockets per process, and a socket is closed
  past 1 MiB of unread messages. A client over a limit reconnects and reads
  again. Pages under a row or field rule reload their view when a table changes.

**After upgrading, if rows are in the trash:** links their deletion removed
before this version can be put back with `anygriddb trash recover-links
--dry-run`, then the same command without the flag.

### Security

- A socket now follows the rights its account has at present. A role taken away
  by any path ends what it hears, on every process.
- A reader under a row or field rule is told that a table moved, never which
  row or field.
- Deleting a row no longer changes a locked or signed row that links to it, and
  neither does editing a link from its other side.

### Fixed

- A cell being edited stays on its row when rows are added or removed around
  it. If its row is deleted, nothing is written elsewhere and the text is given
  back.
- A copy inside the grid keeps exact values, and a lone cell holding a quotation
  mark is no longer quoted.
- A date that does not exist, or an hour a clock change skips, is refused in a
  cell and a form instead of being moved to a nearby value.
- A paste or a file drop says how many items it could not place. A cell holds up
  to 20 files everywhere.
- A letter typed on a date or a checkbox no longer changes it, and a double
  click no longer submits a form twice.
- Links come back when a deleted row is restored, with their history. A restore
  says how many it could not put back.
- A restore confirmed during a purge of the same item is no longer lost.
- A link list past 500 can be added to and removed from. A comment needs a row
  that exists and a parent that is not deleted.
- Reading the catalog no longer holds the instance: its cost now follows the
  number of tables instead of its square.

## 0.4.1 - 2026-11-22

**Before upgrading, check what applies to you:**

- **MCP clients:** a request that carries a JSON-RPC batch now answers 400.
  Send one message a request.
- **Files through the API:** a file is served only while a cell of a live row
  holds it. Attach a file before downloading it. One taken out of its cell, or
  whose row is in the trash, answers 404 to everyone until it is put back.
- **Restores:** `scripts/restore.sh` now needs room for a second copy of the
  database and the files while it runs, and says so before changing anything;
  `--in-place` replaces the data directly when the disk cannot hold both. On a
  stack that runs an object store, a backup without that store's files is
  refused unless you pass `--keep-store-files`.
- **Scripts:** the operations scripts read `.env` as Compose does, so a
  variable set in the shell now wins over the file.
- **Long formulas:** a text a formula computes past 100,000 characters now
  reads as an error in its cell.

The first start builds an index for each file field, beside the writes. Until
it is done, people without field or row rules keep their previous access to
files. A failure is logged as `file index failed` and tried again at the next
start.

### Corrections to the notes of 0.4.0

- 0.4.0 said a write outside a row rule "changes nothing". That was not true of
  an import, which could add rows outside its author's rule, or of a creation
  whose link was refused, which left its row behind. Both are closed here.
  **If people with row rules imported files or created linked rows on 0.4.0 or
  earlier, check those tables for rows outside their rule.**
- 0.4.0 said its read limit held "for every way of reading". It did not cover a
  row's history, rows read by id, group keys, calendar feeds, or the escaping a
  response adds. It does now.

### Security

- An import now writes under its author's row rule and refuses a line outside
  it on its number, on AnyGridDB's own tables and on a client's. An import by
  key therefore works under a rule instead of being refused whole.
- A view, a widget, and a field's settings no longer tell someone what they
  say of a field hidden from them. A public link gets only the settings that
  draw its values, without a formula's source or its thresholds.
- API tokens can no longer list the account's tokens, and a token limited to
  some bases or to reading no longer restarts a job that makes a base.
- The file of a finished job follows its reader's present rights. An account's
  export stays with an administrator or the person it is about. A table's
  export stops being served when its author's field or row rules change;
  exporting again gives a current file.
- A file's details are given only for a file of the table read, and a list can
  no longer be converted into a file field.
- A page is recognised past comments, prologues and UTF-16, and a file's
  extension past trailing dots and spaces, where an administrator refuses them.
- The public API answers not found for a base in the trash.

### Fixed

- A restore that cannot finish no longer costs the instance its data. The
  backup is checked to its end and restored beside the data in service; the
  switch happens by renaming, and any failure puts back what was there and
  starts the application again.
- A restore no longer stops on another session or a background vacuum.
- A restore under a key that does not open the backup is refused before
  anything changes, with its own exit code, instead of announcing a success
  that second-factor sign-ins then fail on.
- A list of sums that is empty, unreadable, or leaves a file out is refused
  on every system.
- The backup, restore, upgrade, install, and compose scripts read `.env` as
  Compose does: a value with spaces, quotes, `&`, or parentheses no longer
  stops them, and nothing in the file is ever run. As with `docker compose`
  itself, a variable set in the shell now wins over the file. A backup stopped
  by an unreadable `.env` is reported to the instance as failed.
- `scripts/install.sh` moves quoted and `export` values as Compose reads
  them, never draws a new key for a variable `.env` names, and changes nothing
  when the password would not open the running stack's database.
- One request can no longer end the process through a row's history, a page of
  escaped characters, a long computed text, or a snapshot past its limits.
- A snapshot past 100 tables is refused before anything is written, with a
  message that says so.
- An upload that stops sending is closed after 15 seconds, and one account or
  public form can no longer take every upload slot.
- A spreadsheet's temporary files are removed with its parser, and what a
  stopped process left is purged at the next start.
- A person's limit of five active jobs holds under simultaneous requests.
- A body nested past any real input is refused before it is validated, and
  `reads_busy` answers 503 on the app's API, as it does on REST.
- `REPT` reaches its documented 10,000 characters, and says so past them
  instead of cutting at 1,000 repetitions.
- The MCP endpoint sends its rate limit headers and bounds each call.

## 0.4.0 - 2026-11-22

_Two statements below claimed more than this version did: see the corrections
in the notes of 0.4.1._

**Before upgrading, if you use SAML:** a first sign-in no longer reaches an
existing account by its address. If your identity provider verifies
addresses, turn on **This identity provider verifies addresses** in
Administration, Connections (or set `SAML_TRUST_ADDRESSES=true`). Otherwise
people whose account is not yet bound to a persistent NameID are refused.

### Security

- A person with a row rule could create a row outside it, or move one out of
  it. The rule now holds for what a row becomes: such a write is refused and
  changes nothing, on AnyGridDB's own tables and on a client's.
- Through SAML, someone at the identity provider who gave themselves the
  address of an existing account could sign in as that account. An assertion
  now reaches an existing account only when an administrator has said the
  provider verifies addresses.
- A read-only API token now changes nothing: every change is refused, a
  procedure added later included. Only an export of what it can read stays
  allowed.
- A token limited to some bases no longer reads, downloads, stops, or
  restarts the jobs of the account's other bases, and no token reaches an
  account's data export. It is also kept off the notifications and
  shortcuts, which span every base.
- No API token can see or answer the account's invitations, or make or
  remove a calendar address, which would go on serving rows once the token
  is revoked. **Calendar addresses a token already made keep working:**
  revoke them from the view's calendar settings if a token was exposed.
- A person removed from a base can no longer download an export they made
  there, and a base's snapshot file asks for the right to manage the base
  at the time of the download.
- One request can no longer end the process by reading too much, with or
  without an account. A request now holds at most 64 MiB of rows, and a
  process a quarter of its heap, for every way of reading: the app, public
  links, the REST API and MCP.

### Changed

- A page too large to hold answers `page_too_large` (400): ask for fewer rows
  or fields. When too much is being read at once, a read answers `reads_busy`
  (503) and can be tried again. A request names at most 10 calls to public
  links.

## 0.3.6 - 2026-11-21

**Before upgrading:** nothing to do. This version adds no migration.

### Added

- How to run a local model beside the instance over MCP is in the operator
  guide (`docs/mcp.md`).

### Fixed

- A dashboard widget that failed to load can be read again from its own
  control, and its icons stay clear when the panel is narrow.
- Administration's Sessions page keeps the list already read when a
  refresh fails, says how many sessions are open, and does not call an
  empty page "no session" while the total says otherwise.
- Deleting a comment asks first, and the copy says the comment is replaced
  by "Comment deleted" (it is not removed from the database).
- A refused source is worded for the person who reads it, and names the
  allow-list variable where an administrator can change it.
- A calendar day is chosen from the keyboard with one tab stop; Enter on
  an event opens it instead of making a row.
- A timeline keeps its row names in a pane beside the axis so they stay
  aligned while scrolling.
- A chart line that starts with no value still has a place for its label.

## 0.3.5 - 2026-11-21

**Before upgrading:** nothing to do. This version adds no migration.

### Added

- `anygriddb_database_reachable` says whether AnyGridDB's own database
  answers, and the guide's alert rules use it, with one on `up`.

### Fixed

- `/metrics` keeps answering while the database is down: it failed whole,
  at the moment an operator needs it. The queue's series leave for as long
  as the outage lasts, and the size keeps its last reading.
- An OAuth application's token and revocation calls have a limit of their
  own, 120 a minute per address. A backend renewing its people's grants no
  longer uses up the sign-ins of everyone behind its address.
- A comparison (`>`, `>=`, `<`, `<=`, between) finds a float too large to
  read by the value the client's database stores. On Oracle a NaN passes
  no comparison, and an infinity is the number it is.
- An Oracle formula over a large text no longer stops its table's page. A
  formula that gives a large text offers no sort, group or equality filter.

## 0.3.4 - 2026-11-21

**Before upgrading:** nothing to do. Afterwards, a notification channel
whose address redirects to another host needs its final address, and a
trace collector saved on a private address runs only while private
notification targets are allowed.

### Security

- An administrator acting as someone is held to that person's field and
  row rules on every route, and has none of an administrator's powers
  meanwhile. A job cannot be started while acting. Acting ends when the
  administrator loses that role, and an open socket follows.
- Revoking an OAuth access token ends its grant. A code not yet exchanged
  no longer survives a password change or a revocation of tokens.
- A notification channel's credentials stay with the host they were
  entered for: a redirect to another host is not followed, and moving a
  channel to another host asks for its secret again.
- A trace collector saved in Administration is held to the address checks
  of every notification channel, at each connection.
- A public link no longer names the fields it hides.

### Fixed

- A figure that needs a float too large to read is left empty: it was
  computed without that value, and showed a wrong total. Such a cell is
  no longer counted as empty.
- An Oracle table opens whatever types it holds. ROWID, XML and vectors
  read as text; LONG, BFILE and a type of the client's own say their type
  in the cell. A float too large to read keeps its first character there.
- A chart offers only the fields it can group by.
- A formula can be duplicated on any client table.

### Changed

- When a source's host is outside `ANYGRIDDB_SOURCES_ALLOWED_HOSTS`,
  Administration → Sources says what that leaves (tables that cannot be
  read, tables on their last copy, bases held there) and marks blocked
  hosts, a replica's included. Tables, bases and dashboards that depend
  on them stay visible with a clear note. Emptying the allow list is
  documented the same way in `docs/sources.md`.

## 0.3.3 - 2026-11-21

**Before upgrading:** nothing to do. If you changed your encryption key
on an earlier version and still hold the earlier key in
`AUTH_ENCRYPTION_PREVIOUS_KEYS`, leave it there until this version has
started once, then follow "Changing the encryption key" in
`docs/operations.md` from its step 4.

### Fixed

- A client's table whose engine holds uncommon types is read without
  stopping the page: a float past what a decimal can hold reads empty
  and is said beside the cell; SQL Server geography, hierarchyid, xml
  and the like, and MySQL bit and spatial types, read as text; a sum or
  mean of a whole number on SQL Server is taken as a decimal so it does
  not overflow; an Oracle CLOB is not sorted, grouped or compared by
  equality (patterns and counts still work); a figure past what the
  engine computes leaves that figure empty beside the others.
- "Duplicate field" works on a table of a client's database: the copy
  is one of AnyGridDB's own fields beside the client's rows, and holds
  what the field held. The copy was made empty, and the page read
  "Invalid row id".
- A single sign-on that is refused says why on the sign-in page (a
  disabled account, sign-up closed, maintenance, an address the provider
  did not verify), and a sign-on no longer counts in the limit on
  password attempts: ten people a minute behind one office address could
  sign in before the eleventh read a page of raw JSON.
- A view opened by a public link scrolls from the keyboard: the region
  that holds its rows takes the keyboard, and shows that it has it. A
  view drawn as cards holds nothing to focus, so more rows than the
  window shows were reached with a pointer only.
- A text no database can keep (a NUL, half a surrogate pair) is refused
  on every route, with an answer that says so rather than an internal
  error, and a mail relay's host is checked as a host name.
- The instance's log says "Server listening at https://…" when it
  starts: it wrote `http://` of a port that speaks HTTPS only.
- An export under a search works: whatever the word searched, the job
  failed. A search on a view with no field it can read finds nothing
  instead of failing.
- Email settings a mail relay refuses say why: nothing answers at
  this host and port, the connection cannot be encrypted and verified
  (no STARTTLS, a certificate the instance does not trust, a port that
  speaks no TLS), or the account is refused. Each read "Invalid email
  settings: check the host, port, and password", whichever it was.
- SCIM: a provider that changes only a given name or a family name keeps
  the other part, and reads both back (migration `0120`).
- The functions of a formula, in a field's dialog, are 24 pixels to
  press, as WCAG 2.2 asks: they were sixteen tall, in rows four pixels
  apart.
- A person sees their passkeys in their settings and removes one, as
  for a key that was lost: only an administrator could, and for all of
  the account's factors at once. With no second factor left, the backup
  codes stop working too.
- A webhook's delivery that has not been tried yet reads "Waiting to be
  sent" in its log. It read "Retry scheduled (—)", as a delivery that
  failed and waits for its next attempt does.
- A change of encryption key, as the guide gives it, keeps the instance
  up. The keys of the stack's certificates are sealed again when the
  stack starts with a new key, and `anygriddb keys status` counts them.
  They were left under the earlier key, so that taking it away made a
  new internal authority, which PostgreSQL did not serve until it was
  restarted. The commands no longer run as root.
- The backup, restore and PostgreSQL 18 scripts read a stack's name
  from its composition's own. With a `configs:` section among a stack's
  files they took a config's name for it, and looked for the stack's
  volumes under that name: a backup then held the database and, for the
  files and the authority, archives of nothing, and said it went well.
  A backup also refuses a volume that is not there, which Docker would
  make, empty. An install made by the guide has no such section.
- A request that names an API token answers for that token: one that
  was revoked or has expired is refused, even from a browser that also
  holds a session.
- MCP answers `405` to `GET` and `DELETE`, as a server with no stream and
  no session does. A `GET` held its connection open.
- An application's redirect address may not hold a fragment or an
  account.
- `scripts/backup.sh` tells the instance once of a run, by what became
  of the backup: a run that failed while a file was written was listed
  twice in Administration. A run that fails or is stopped keeps nothing
  of what it had written, where it left a folder with part of a dump;
  and what a run writes is its owner's alone from the first byte.
- On SQL Server, a field held in the old `text`, `ntext` or `image`
  types can be sorted and grouped: the rows could not be read. On
  Oracle, a link field is no longer offered for grouping, which that
  engine cannot do.
- "Duplicate field" is offered only on a table that can take the copy:
  not on a store read from a copy, nor on a table with no primary key.
- The count of rows a client's database estimates is 24 pixels to press.
- A new install's database log holds no error from the first start.
  The instance asked for the job queue's first table before making it,
  and PostgreSQL wrote the refusal at every new install:
  `relation "graphile_worker.migrations" does not exist`.
- A new install waits for its database. PostgreSQL was called healthy
  while its image was still making the cluster, on a server nothing
  reaches over the network, and AnyGridDB was started in front of it: on
  a disk slow to make a cluster it stopped and started again until the
  database was there, and `docker compose up --wait` ended on an error.
  The database is healthy once it answers on the network.
- A new install's database log holds no warning: the cluster is made
  with its access methods said, where `initdb` warned about the ones it
  chose. What PostgreSQL serves does not change.
- A field's menu, in a grid, offers what the field can do: no grouping
  by a files field, and neither a sort nor a grouping by a field that
  AnyGridDB keeps beside the rows of a live client table. Each was
  offered, the server refused it, and the rows could not be read.
- On a live client table, a kanban, a calendar and a timeline are drawn
  by fields the client's database holds, and say what they need when it
  holds none. Drawn by a field kept in AnyGridDB, each read "The rows
  could not be read", with no way to choose another field.
- Frozen columns leave the others room to scroll. "Freeze up to here"
  on a far field kept in place more columns than the window is wide:
  the others, their menus and the column that adds a field lay under
  them, and nothing scrolled them into view. As many frozen columns
  stay as the window has room for; a wider window keeps them all.
- In a grid, a control that takes the keyboard among the columns that
  scroll is brought clear of the frozen ones: it could stand under them.

## 0.3.2 - 2026-11-21

**Before upgrading:** nothing to do.

### Fixed

- On a phone a map stands over the list of its points, each as wide as
  the page. Beside its list, the map was a strip a hundred pixels wide.
- On a phone a timeline's column of names leaves the axis most of the
  page: it took more than half of it. At every width, a bar of a day or
  two is opened by a width a pointer finds: at the scale of a year it
  was four pixels wide, and that was all there was to press.
- A calendar shows a day's events whole. On a phone, or in a window
  too short for the month, a week kept the height left to it: a day's
  fourth event was cut by the day's edge and the next were not drawn,
  with nothing to say they were there. A week is now as tall as its
  fullest day, the month scrolls, and an event is 24 pixels to press.
- On a phone, the bar over a page carries the name an administrator
  gave the instance, as the navigation and the sign-in page do: it
  wrote "AnyGridDB" whatever the instance was called.
- A row's panel draws a checkbox that was never ticked as a box not
  ticked, and a rating never given as none of its stars. Each showed an
  empty line under its name, with nothing to say a click ticks or
  rates.
- A card and a line of a list draw a checkbox that is not ticked as an
  empty box: its name stood over nothing, where a switch drew "off" and
  a yes or no said "No". A view shared by a link, drawn as cards, leaves
  out a field that holds nothing, as the app's cards do: it listed
  every name, most of them over an empty place.
- Revoking a public link, of a view or of a base, and revoking an API
  token of one's own ask first, and say what stops: one click did it,
  for everyone who had the link and for whatever used the token, and
  neither is made again. Administration already asked. Their lists
  write a day as every screen does ("20/11/2026"), where they showed
  the first ten characters of an instant.
- A page of a base that is not shared with its reader says so, as the
  base's own page did: its settings, its dashboards and its API page
  stayed blank, and its activity and its tables offered to "Try again"
  what the server had refused. A table or a dashboard that is not
  there is said so too. Nothing is asked about a base or a table the
  reader's own list does not hold.
- Deleting a dashboard asks first, and says its widgets go with it:
  one click on its bin deleted it, and nothing brings a dashboard back.
  Each bin of the list is named after its dashboard. Deleting an
  automation asks first too: its steps, the secrets it keeps, and the
  record of its runs went with one click. The buttons of an
  automation's line say what they do.
- A webhook's delivery log follows its deliveries while it is open:
  it is read again every few seconds. Read once, it missed a delivery
  written a moment after its row, and went on saying "Retry scheduled"
  of one that had since been sent, until it was closed and opened
  again.
- A chart of several lines, or of several areas, names each of them in
  its legend. The names were all drawn on one corner, one over the
  other, with no mark beside them: nothing said which line was which.
- A view that is not there is said to be one: "View not found". A
  dashboard's widget whose view went to the trash, an export, a link, a
  calendar's feed and the API's `view` each answered "Row not found"
  (`no_row`; the code is now `unknown_view`). A widget that shows
  such a view says so once: its page asked for the view's rows and was
  refused, again each time a row of the table changed.
- Taking a member out of a base, from its settings, asks first: one
  click on the bin took their role and the permissions set for them on
  each table, which inviting them again does not bring back.
  Administration already asked. Each bin is named after its member. A
  pending invitation that could not be revoked says why.
- An owner who lowers their own role on a base is asked first, and
  told that only another owner can give it back: one change of the
  list in the base's settings did it at once. The page then asks for
  nothing its reader may no longer read.
- Administration's change trail lists what a change touched without
  the columns every row has. A row's creation read "ag_created_at,
  ag_created_by, the row's place, ag_status" before the fields it was
  given, and a deletion the same: who wrote and when are the line's
  own, and a row's status and place are named, in words, when they
  change.
- An account that must set up a second factor first, as a new
  instance's first administrator must, no longer asks for the lists
  every page shares before it has one. The server refused each: five
  warnings in the instance's log on the first page of a new install,
  and an error in the browser's console. Until the factor is there the
  navigation holds the account's menu alone: the search, "New base",
  Administration and the bell led to what the server refuses, and the
  account's page no longer asks for the notifications' setting.
- Adding the object store to an instance that runs
  (`-f compose.yml -f compose.s3.yml up -d`) no longer stops it. The
  stack's internal authority was made again with a new key to cover
  the new service, PostgreSQL went on serving the certificate of the
  old one, and AnyGridDB refused it and restarted without end until
  PostgreSQL was restarted by hand. The authority's certificate is now
  renewed with the key it has, when a service joins the stack and in
  its last year: what runs stays verified, and nothing needs a
  restart.
- A dialog whose action is refused says so once and stays open, and
  the instance is no longer told that a page failed. An address typed
  wrong in "Delete the account", or the proof given up before an
  account's action, was reported to the operator as a failure in a
  browser. Giving the proof up before an emergency switch showed an
  error: it now leaves things as they were, with nothing to say.
- A row is added to a view that filters on a field with nothing typed
  yet. "Filter by this field", in a field's menu, keeps the condition
  as soon as it is chosen: until a value was typed, "Add a row" was
  refused with "Invalid cell" for any field but a text, since the new
  row took the empty value of the condition. A new row now takes from
  the view's filter only what its fields accept.
- The files of the app itself no longer count in the limit of requests
  per address. A first page asks for a hundred of them: some sixty
  people behind one address, opening the app after an upgrade, used up
  the three thousand requests a minute their pages share, and the next
  were refused the scripts themselves. What a page asks of the server
  is counted as before.
- A page whose scripts do not arrive says so after a few seconds, in
  the reader's language, and offers to reload: it stayed blank, with no
  word, when a script was refused or lost on the way.
- Small controls are 24 pixels to press, as WCAG 2.2 asks: each part
  of a date as it is typed (an empty day in French, "jj", was 12 pixels
  wide), the button that folds a group in a grid, an option of a
  filter's list, and the navigation's small buttons (pin, menus). A
  link in a sentence of Administration is underlined: in the dark theme
  its colour alone did not tell it apart.
- A request that is not signed in is told so before anything is looked
  up for it. Thirty-six operations given the id of a view, a dashboard,
  a webhook, a comment, an automation, a folder, a link or a restore
  point found what it named first: their answer told a stranger whether
  the id named anything, and nothing more. The list of a new base's
  templates answered anyone, and now answers a person signed in.
- A dashboard's widget made without a place stands under the others,
  at the size of its kind, and one that is changed without a place
  keeps where it stood. The page always says where; a script that did
  not made every widget at the top-left corner, one over another, and
  moved back there a widget it only renamed.

## 0.3.1 - 2026-11-20

**Before upgrading:** nothing to do. A restore point or a backup file
made before this version holds no dashboard: make a new one once
upgraded.

### Added

- Administration says when each base was last used, in the list of
  bases and on a base's page, where each of its tables has its date
  too: the newest change or export the trails hold, the rows written
  in a client's database among them. Reading a table leaves no trace
  unless its manager records who opens it, and the page says so.
- A dashboard's figure reads the last value of a field: what the field
  holds in the row that comes last by a date or a number and, of
  several rows that share it, in the one added last. A balance is read
  on its latest day, where it took a view made to keep that row. A row
  where either field is empty is passed over.
- A base's settings set the rows a member sees on a table: every row,
  or only those that match conditions, where "Me" in a collaborator
  field keeps each person to their own rows. The rule was kept and
  enforced everywhere, and no screen set it.
- A dashboard follows its tables. Once the rows of a table change, the
  figures, the charts, and the views' rows that read it are read
  again, a moment later and once for a burst of changes. A dashboard
  read when it was opened, and went on showing what was true then.
- A base's dashboards come with it: in its backup file, in a copy of
  the base, and in a restore point. Each widget reads the new base's
  own table and view. All three came back without a single dashboard,
  and nothing said so. A widget that reads a table of a source or a
  personal view, which a file does not hold, is left out, and the
  import says how many were. A file from a base that has dashboards
  is not read by an earlier version. The base's settings now say what
  stays behind: comments, the history of changes, automations,
  webhooks, and public links.

### Fixed

- On a phone a calendar's bar goes on to a second line. The list of
  the field it places rows by was cut at the screen's edge, and
  "Subscribe" was out of reach.
- The count of bases active over thirty days takes in a base whose
  rows are written in a client's database, and leaves out a base in
  the trash: it counted neither as it should, so that it could show
  more active bases than the instance had.
- Importing a base from its file counts the members it can give
  their role back to without the person importing it, who owns the
  base they make. A file that named them alone still asked whether to
  give "the member" their role back, which did nothing.
- Deleting a webhook asks first, and says its delivery log goes with
  it: one click deleted it. In the list a webhook's channel is named
  as its form names it ("Email", not "SMTP"), its three buttons say
  what they do, and no signing secret is shown for a webhook by email,
  which signs nothing.
- A row added from the bar of a calendar or a timeline takes a day the
  view shows, today when the month or the period shown holds it and
  its first day otherwise: the view shows the row it just made. The row
  was made with no date, and neither view showed it.
- A dashboard's figure or chart measures the field its form shows.
  Once another table or another measure was picked, the form kept the
  field chosen before, and saved a widget of a field its table does not
  have, which read "Unknown field". A figure's form now asks for the
  measure, then for the field, as a chart's does; a measure lists the
  fields it can read, the number a formula or a rollup answers among
  them, and says so when the table has none.
- "View as", in a base's settings, shows the table as the member
  reads it: their role in words and the first rows, with the fields
  they may read under their labels. It gave the role's identifier and
  the fields' internal names, answered nothing until a member was
  picked by hand, and offered the table's owners, whom no permission
  restricts. A field's permission is read whole in its list, where it
  was cut. A field added after a member's permissions were saved with
  every field read and written is no longer hidden from them.
- A cell that holds several options, linked rows, or people reads as
  it is named. Its chips ran together in the page's text ("RedGreen"),
  which the cell's name ("Tags: Red, Green") does not hold: someone who
  speaks to the page says what they see.
- A base made from a template dates its sample rows from the day it
  is made: a deal that closes this week, a project under way, sessions
  tomorrow. They were written as dates, so the calendar of the events
  template already opened on an empty month, and every task would have
  been overdue a few months on.

## 0.3.0 - 2026-11-20

**Before upgrading:** an instance that declared a SQLite file as a
source deletes it first, with 0.2.0 still in place: the source's tables
from their bases, then from each base's trash, then the source itself,
in Administration ("Removed", below). The upgrade refuses to start
while one is declared, says so, and changes nothing.

### Added

- A dashboard's widget for a view shows the view's rows: the first
  twenty, with the fields the view shows, in its order, under its
  filter and its sort, as the reader may read them. A row's name opens
  the row in its table, and a link opens the view. The widget only
  pointed to the view.
- A chart's categories are put in order by their value, the largest
  first, or left in their field's own; a chart draws the first of
  them, as many as its maker says, and counts the rest. With them, a
  chart of the fifteen largest of a hundred is two settings.
- A chart groups dates by their week, month, quarter, or year, each
  named by it ("Mar 2026", "Q1 2026"), on a client's database as on
  AnyGridDB's own: it grouped them by day only, and a month needed a
  formula field.
- A chart's series that add up are drawn side by side when its maker
  says so, where they always stood one on another: what came in and
  what went out are compared, not summed.

### Changed

- A form's bar keeps what acts on the table (undo, export, import,
  automations, the row trash) and no longer shows what chooses or
  arranges rows: fields, filter, sort, colour, search, and the button
  that adds a row. A form draws no row for them to act on.

### Removed

- A SQLite file is no longer read as a source (ADR 0107). It never
  showed a table that holds a text: such a table failed to open.
  **Before upgrading**, with the version in place, an administrator
  deletes the tables of a SQLite source from their bases, then from
  each base's trash, then the source itself, in Administration. The
  upgrade refuses to start while one is declared, says so, and changes
  nothing. `ANYGRIDDB_SOURCES_ALLOWED_PATHS` and
  `ANYGRIDDB_SOURCES_SQLITE_ALLOW_MEMORY` are no longer read.

### Fixed

- A name takes the signs people write. A base, a table, a view, a
  folder, a dashboard, a widget, a group, or a person is named
  "Dépenses > 100 €" or "Revenus, par mois": a name was refused for a
  sign of money, a comma, a percent sign, a long dash, or the
  apostrophe a keyboard types. A name still holds a letter or a digit,
  and one line. An account an identity provider sends, and what an
  Airtable base brings, keep their signs too.
- Where the keyboard is shows again on the buttons that open a menu,
  the button that closes a dialog, the days of a date picker, the
  buttons that edit a field in a row's panel, a kanban's cards, and the
  handles that move a card, an option, or a widget: they drew no focus
  ring.
- Behind a session, a page is the main part of its screen for a screen
  reader, and the keyboard's first stop, "Skip to the content", leads
  to it: the way to a page was through every base and table of the
  navigation.
- The sign of a page, a table, or a list that could not be read, and
  the marks of a provisioning token that is revoked or expired, are
  drawn in the colour that warns: they were in the text's own.
- In a kanban and a gallery, Enter or Space on a card opens its row
  and nothing else. It also picked the card up: the page stopped
  answering until Escape, and a second Enter dropped the card. A click
  in the very middle of a card did the same.
- A card carried from the keyboard onto the card below it lands after
  that card, and the move is undone as any other: it stayed where it
  was.
- A row's panel takes the keyboard when it opens beside a view, and
  Escape gives it back to the card, the day, or the cell it was opened
  from. From a card, the panel was reached only past every other card
  of the view.
- In a row's panel, Escape closes the list of people to mention and
  keeps the comment being written: it closed the panel.
- While a card or a widget is carried from the keyboard, the place
  offered takes the keyboard, is named for a screen reader, and keeps
  the keyboard once the card is dropped there.
- A calendar names each day in full for a screen reader, with that
  day's rows under it.
- A gallery's cards stay as they are when a row's panel opens beside
  them: each was drawn again, its picture with it.
- A timeline opens on today when its period holds it. At the scale of
  a year it opened on January, and the rows of the autumn were out of
  sight until the page was scrolled.
- A timeline's bar too short for its row's name is drawn bare: it
  showed the name's first letter, cut. The name is at the head of the
  line, and a screen reader still hears it on the bar.
- The runs of an automation say what started each in the words of its
  dialog, "A row is created" or "Run by hand": they showed a code,
  `row_created` or `manual`, in English whatever the language.
- A date reads the same on every screen, the day first and on 24
  hours, in the language the app is read in. The lists of
  Administration (accounts, sessions, sign-ins, changes, tokens,
  links), an automation's runs, a webhook's deliveries, the trash, and
  the bell followed the browser's own habit: on one set to it, the 3rd
  of April was written 4/3 there and 03/04 in a grid.
- A dashboard's widget for a view is added with the view its list
  shows: on a table with one view, or for the first of several, it was
  refused as "Invalid view", the list showing a view that had not been
  taken.
- The role between editor and viewer is named "Commenter" wherever a
  role is chosen or shown, as invitations name it: it read "Comment",
  and in French the verb.
- In a row's history and in what a base, a view, or a field held
  earlier, a space parts what was done from when: a screen reader read
  "created19/11/2026".
- A web address or an email among a card's fields is a link again for
  the keyboard and a screen reader, on a kanban, a gallery, and a
  phone's cards: the whole card was one button around it. A card is
  named by its row, where a screen reader heard every field in the
  button's name.
- On a phone, a dashboard's widgets stand one under another, each as
  wide as the screen, and its name is read whole: a widget kept its
  share of twelve columns, a quarter of the screen for a figure.
- A dashboard's figure and a chart's values are written as the field
  they measure is: a sum, a mean, or an extreme of a field of euros
  reads `1 234,70 €`, on the chart's axis and in its table of values
  too, where it read `1 234,7`. A figure of a field's earliest or
  latest date reads as a date.

## 0.2.0 - 2026-11-17

**Before upgrading:** an instance that declared a source on the Redis
wire protocol, Cassandra, or Neo4j deletes it first, with 0.1.0 still in
place: the source's tables from their bases, then from each base's
trash, then the source itself, in Administration ("Removed", below).
The upgrade refuses to start while one is declared, says so in the
application's log, and changes nothing: 0.1.0 starts again on the same
data. Nothing else is asked of an operator.

### Added

- An automation can run a script: a few lines of JavaScript among its
  actions, which read the row, read and write rows of the base with
  their author's access, and hand values to the actions after them. A
  script runs apart from the instance, with no network and no file, and
  is stopped after 10 seconds or at 64 MiB of memory. Scripts are off
  until an administrator allows them, in Administration under Security
  (ADR 0099). A script is written in an editor that colours it, numbers
  its lines, and indents a new line as the one before.
- A script calls a public HTTPS address with `fetch`: the instance makes
  the call, as it does a webhook's. An automation keeps the secrets its
  scripts send, each for one host; a secret is typed once, never shown
  again, and never given to the script itself (ADR 0101).
- An automation started by a call to its address can also be run by
  hand, from the list of automations.
- The options of a list are put in order from the field's dialog: each
  moves a place up or down. A cell offers them in that order, and a
  kanban lays its stacks out in it.
- A change to a value someone else changed meanwhile is refused, on
  AnyGridDB's own tables as on a client's: the page says so and shows
  what the row holds. Two people changing different fields of a row are
  not stopped. Through the API, an update that sends `expected` is
  compared the same way and answers 409 `row_conflict`; one that does
  not is written as before (ADR 0103).
- The syslog collector is set in Administration, under Connections: its
  host, its port, and an authority's certificate when it needs one. It
  is saved once it took a test event, and needs no restart. A collector
  on a private network needs private networks allowed, under
  Notifications. One named in the instance's environment still wins, and
  is shown there (ADR 0105).

### Changed

- An upgrade that asks for a step first is refused before it changes
  anything: the application's log says "Upgrade refused" and what to
  do, and the version before starts again on the same data (ADR 0106).

### Removed

- The Redis wire protocol, Cassandra, and Neo4j are no longer read as
  sources (ADR 0104). **Before upgrading**, with the version in place,
  an administrator deletes the tables of those sources from their
  bases, then from each base's trash, then the sources themselves, in
  Administration: a source is not deleted while one of its tables is
  in a base or in its trash. The upgrade refuses to start while such a
  source is declared, and says so. The MongoDB wire protocol and
  OpenSearch are read as before.

### Fixed

- A value typed into a field of unique values that another row already
  holds is refused in those words, naming the field. The message spoke
  of making the field unique, and named an index.
- The steps of an automation's run are numbered by their place: the
  second action of an automation was listed as its first.
- On a table where a field asks for a reason, deleted rows come back:
  the notice of a delete, an undo, and the row trash ask for the reason,
  where the first two did nothing and the trash refused. An undo or a
  redo that cannot be done says why.
- In the row trash, each box is named by its row for a screen reader.
- A cell chosen while a fill or a paste is being saved stays chosen:
  the selection no longer jumps back to what was filled or pasted when
  the save ends.
- The colour of an option, of a button, and of a colour rule is chosen
  among swatches large enough to point at, each named in the reader's
  language, the chosen one ticked. The button that adds an option has a
  name for a screen reader.

### Operators

- Migrations 0115 to 0117 run at the first start, as every migration
  does. 0116 is the one that refuses a Redis, Cassandra, or Neo4j
  source.
- Scripts start a process of their own, four at once at most, each
  with up to 128 MiB of memory: leave the container that much beside
  what the application uses, or leave scripts off.
  `docker compose exec app anygriddb scripts check` says whether the
  process starts where the instance runs (`docs/operations.md`).
- A release is refused when a Node.js package of its image has a high
  or critical advisory with a fix, as it already was for the system's
  packages (ADR 0100).

## 0.1.0 - 2026-11-16

First public release. The GitHub Release for `v0.1.0` holds the full
operator notes; this entry records what landed last before that tag.

### Security

- Guesses at an account's password or codes take turns, and a request
  carries one credential check at most: sign-ins sent together in one
  request no longer try more passwords than the lock allows (ADR 0095).
- A public link's password travels in the request's body, never in an
  address a proxy would log.
- An application's token endpoints count toward the sign-in limit per
  address. A refresh token used twice at once gives one pair of tokens.
- The page where a person allows an application sends its answer only to
  an address the application registered.

### Added

- "About AnyGridDB", in the account menu, on the sign-in page and on
  public links' pages: the
  license, the absence of warranty, the source, and the licenses of the
  libraries the app is built with, which every instance now serves
  (`/license.txt`, `/third-party-licenses.txt`, ADR 0096).
- The image declares its own health check.
- An application finds the grant's addresses at
  `/.well-known/oauth-authorization-server` and may prove itself with
  the `Authorization: Basic` header; a client that does not is answered
  `invalid_client` (ADR 0098, `docs/integrations/oauth.md`).

### Changed

- A page far down a large table, and a page of a sorted one, are read
  several times faster on PostgreSQL: on a million rows, the page at the
  500,000th row went from 542 ms to 48 ms, and a sort from 403 ms to
  62 ms.

### Fixed

- An administrator who registered an application can be deleted; the
  application stays (migration 0113).
- Deleting an account no longer reads the whole change trail (migration
  0114).

### Operators

- Migrations 0113 and 0114 run at the first start, as every migration
  does. 0114 builds an index on the change trail: on a trail of many
  millions of events the start takes that much longer, once.
- Someone who runs a version they changed names their own repository in
  `SOURCE_URL` before building (`docs/operations.md`).
