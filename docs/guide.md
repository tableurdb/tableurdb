# Using TableurDB

For someone who already has an account. To install an instance, follow
[`operations.md`](operations.md). To connect a database you already run,
follow [`sources.md`](sources.md). To change the software, start at
[`CONTRIBUTING.md`](../CONTRIBUTING.md).

The interface is in English, French, German, Spanish, and Portuguese. Pick
one, and a light or a dark theme, from the menu of your name.

## Edit rows

A base holds tables. Open a table and it is a grid: add a row, type in a
cell, filter, sort, and group. Copy and paste with a spreadsheet, fill a
value down a selection, and undo. Drag the corner of two cells or more down,
and the numbers, dates, or numbered names they begin go on. A paste the table refuses says which row
is at fault, by its number in the view.

An undo takes back what you did, and nothing of what someone else has done since.
A value they have changed stays as they left it, and so does a row you added that
they have filled in, linked or commented, or one you moved that they have moved
since: the page says which. An option renamed in between is the same value, under
its new name, and a field renamed or converted is nobody's work on your row.

A click chooses a cell, which stays on its row and its field while others add,
delete or move some. An address, an e-mail or a phone number opens from the cell
already chosen, by one more click, or at once with Ctrl (⌘ on a Mac) held. A
checkbox is ticked by a click on its box, and a double click edits any other cell.

Lines copied and pasted on more cells than they fill are repeated, as long as
they fit them whole; otherwise they are pasted once, which the page says. Lines
pasted past the last row add rows, which take what the view's filter asks for
where you pasted nothing; the page says how many the view does not show all the
same. **Copy with the field names**, in a cell's menu, puts the names of the
fields over what it copies.

Two cells or more make a table in a message or a document. Its dates are written
year first, `2026-03-04 09:05`, whatever the field shows, so that no spreadsheet
takes the day for the month. A text that a spreadsheet would run as a formula
has an apostrophe in front, there as in an export.

A file pasted or dropped on a cell of a field of files joins those the cell
holds. What holds no text, such as a picture, changes nothing in the other
fields.

Whoever may change a table's fields adds an option to a list where they need
it: type it in the cell and choose **Create**. A paste that holds options the
list lacks names them first, and either makes them, pastes the rest without
them, or, closed, does nothing. Anyone else is told which values the list does
not have.

Ctrl H (⌘ ⇧ H on a Mac) replaces a text by another in the cells you
selected, in one field, or in every text field of the view. It shows what
it is about to change first, counts the cells you may not change and
leaves them, and is undone in one step.

Tick rows by the box that takes the place of their number: with Shift, a box
ticks every row from the last one ticked. **Change a field** then gives them
all one value, or empties it, in one step to undo.

A field can fill itself in: **Default value**, in its dialog, is what a new
row takes when nothing else is said of it, a text, a number, a ticked box or an
option. A date can take the day the row is added, a date and time the moment,
and a collaborator whoever adds the row. Every way of adding a row gives them:
the grid, a form, an import, the API, an automation. Someone answering a public
form is nobody of the base, and the collaborator stays empty. The day is the one
it is where whoever adds the row is; for a program, where the instance is, and
for an automation, where it reads the day. Rows already in the table do not change.

Rows that start alike take a template: the menu beside **Add a row** lists
those of the table, and a row's own menu makes one from it. Everyone who adds
rows can use it.

What you see is one query, run in the database that holds the rows.
Formulas, lookups, and rollups are computed there, so a filter or a sort
on them is the database's own. A formula names a field in braces,
`{Price} * 1.2`, and the functions it may call are listed in
[`formulas.md`](formulas.md).

A formula that reads true or false can be a rule of its rows: tick **Refuse
a row where this reads false** in its dialog, and `{Ends} >= {Starts}`
refuses a row that ends before it starts, whoever writes it and from where
(the grid, a form, an import, the API). The refusal shows the formula's name,
so name it as the sentence people should read: "Ends after it starts". A row
where the formula reads nothing, because a field it needs is empty, is not
refused. Rows already in the table stay until someone changes one of the
fields the rule reads; filter a view on the formula to find them. A rule
reads the fields of its own row, not a link nor today's date, and is for
TableurDB's own tables. The day or the hour it takes from a date and time is
told where the instance is, whoever writes. A rule can hold a text to a regular expression:
`OR(IS_BLANK({Code}), REGEX_MATCH({Code}, "^[A-Z]{2}-[0-9]{4}$"))` takes
`AB-1234` or nothing. Without `IS_BLANK`, an empty text is refused too: it
does not match.

A date and time is shown in the zone of whoever reads it. When it belongs to
a place, a meeting in Tokyo or a store's hours, choose that place in the
field's dialog, under **Time zone**: everyone then sees it and types it there,
and filters, groups, charts, calendars and timelines count its days there.
"Today" is today there too. Formulas keep to the reader's clock.

A filter on a date and time also counts by the clock: "is within" the past 30
minutes or the next 2 hours, "is before" now for what is overdue, "is before"
N hours ago for what has waited too long. It counts from the moment the rows
are read: an open view moves on when it is read again.

## Propose a change

Someone who may comment on a row and not edit it can still say what it
should hold. Open the row, then Proposals, then "Propose a change": change
the fields as they should be and say why. Nothing is written in the row.

Those who may edit the row are told. One of them opens it and accepts, and
the values are written as their own change, or declines with a word. You
are told either way, and can take a proposal back while it waits. A
computed field, a link or a file cannot be proposed.

A row with a proposal waiting carries a mark beside its number in the grid,
with their count: it opens the row on its proposals. Data › Proposed changes
lists the table's proposals that wait, the oldest first; open one to answer
it.

## Comment on a row, or on one of its cells

Right-click a cell and choose "Comment on this cell", or press Shift F2: the
row opens on what is said of that cell, ready for you to write. Type `@` to
name someone, who is told. Over the comments, "About" chooses between one
field and the whole row, where each comment says which field it is on.

A comment carries files, ten at most: paste a capture of the screen, drop a
file, or choose "Add a file". Whoever reads the comment reads them, and it takes
no right to write in the table. They go when the comment is deleted, or
corrected without them.

A cell keeps a marked corner while a thread on it is open. Resolve the thread
once it is settled: the mark goes, the comments stay in the row.

A comment on a field is read by those who may see that field, and by nobody
else, even someone it names.

You are told when someone answers you or names you. To hear of everything said
of a row, press **Follow** over its comments; press it again to stop. How you
are told is your choice, under "Reply" in your notifications.

## Choose the row to link

A link's list names each row by its table's primary field and shows three more
under it: the first that say something in a few words, such as a city, a
company or a date. Two rows of the same name are told apart by them, and typing
one finds its row, after those whose name matches. To have a row say more
wherever it is named, make a formula its table's primary field, such as
`{Name} & ", " & {City}`.

Type a name that no row has, and "Create" adds a row of that name to the other
table, then links it. Where that table requires other fields, you are asked for
them first. It is offered to those who may add rows there.

## Know when a field last changed

A field **Last modified time** tells when a row last changed, and **Last modified
by** who changed it. To follow some fields alone, tick them under **Fields followed**:
since when an order has this status, who last touched its price. Sort by it to see
what has waited the longest.

A row keeps nothing until one of these fields changes: those already in the table
stay empty until then. Someone who may not read a field it follows sees it empty.
What a formula or a lookup shows, and a link to several rows, are not followed.

## Write a formatted text

A long text can be drawn with its formatting: edit its field and choose
**Formatted text (Markdown)** under **Display**. In a row you open, the text
then shows its titles, lists and links. A cell, a card and a printed page have
no room for them, and show the text without its marks.

| You type                       | A row you open shows   |
| ------------------------------ | ---------------------- |
| `# Title`, `## Smaller title`  | a title                |
| `**bold**`, `*italic*`         | words in bold, slanted |
| `~~gone~~`                     | words struck out       |
| `- one`, `1. one`              | a list                 |
| `- [ ] to do`, `- [x] done`    | a task, ticked or not  |
| `> quoted`                     | a quote                |
| `[words](https://example.org)` | a link                 |
| `---` on a line of its own     | a rule                 |

A line ends where you ended it. The text is kept as you typed it: that is what
the editor, a copy, an export and the API give. HTML shows as the text it is,
a picture as a link to it, and a link whose words hold the address of another
site (`https://…` or `www.…`) than the one it opens as you typed it. A
paragraph with more than 200 marks of bold, italics or struck words keeps them
as typed. So does a table of hundreds of columns whose lines are left short, and
the whole of a text past 20,000 characters, which only a column of your own
database holds.

## Open the rows a link names

The arrow beside a link, in a row's panel, opens the rows it names in their
own table, and no others; so does "Open these rows in …" in the menu of a
cell. The table's views, figures, files and prints are then of these rows. A
bar above them says which row they are linked to, and gives the whole table
back. The address keeps that choice: send it to someone who may read both
tables.

## See who changed a value

Open a row and its history. Each entry says who changed what, when, and
through what: a person, the API, an import, a form, or an automation, with
the reason they gave.

For one value alone, right-click its cell and choose "History of this cell",
or choose the field in "About", over the row's history.

A link that was taken away keeps the name of the row it led to, if you
may read that row. Putting an earlier value back writes a new change. It
does not rewrite the history.

## Review, lock, and sign

Each table has a circuit: the states a row goes through, who may take
each step, which fields that step needs filled, whether someone else must
take it, and whether it asks for a signature. A step that is refused says
why in the dialog that asked for it, which keeps your reason.

TableurDB refuses a change to a sealed row. The signature stays on the
row, with who signed it, when, and the meaning they gave.

![A signed row: its state, who signed it, when, and what the signature means, above its fields and its history.](images/signed-row.png)

The circuit itself is edited with the table: the states, what each allows,
and the steps between them.

![The circuit of a table: four states, Draft, Submitted, Locked and Signed, with what each allows, and the first of the steps between them.](images/status-circuit.png)

## Choose a view

The same rows can be a grid, a form, a kanban, a gallery, a list, a
calendar, a timeline, or a map. A view can be personal, or locked so
others keep the filter and the fields you set.

Save a view to open that arrangement of the table again.

**A calendar** places each row on the day of a date field; give it a second
date as its "End" and a row is on every day from one to the other. "Scale"
shows a month, a week or a day. A week starts on the day an administrator sets
under **Administration**, **Settings**, for "this week" in a condition and for
charts too: Monday, Sunday or Saturday. "Hide weekends" leaves a month and a
week their five other days, and counts beside them the rows that are on a
weekend alone: press that count to see them. By the week or by the day, a date
and time runs down the page by its hours: drop a row where it should start, or
press an hour twice to add one there. With an "End", drag the right edge of a
row's last day, or its lower edge along the hours, to make it last longer or
less; drag over free days, or down free hours, to add a row that takes them.
"Subscribe" gives you a private address that a calendar application reads.
Each event says the name and the dates of its row; choose there the field that
says where it is, and those told in its description.

**A timeline** draws each row as a bar along the days. "Scale" shows a year, a
quarter or a month, or four weeks from the current one, whatever month they
end in; the arrows move those by two. A bar carried to an edge has the
timeline scroll under it. Grouped by person, by room or by machine, it is
their schedule: drag a bar down to another one's lines to hand the row over,
and sideways, in the same move, to change its days. "Collapse all" leaves a
line for each, with the days they have taken and a number where they have
several rows at once: a bar goes to a folded group too. "Comes after" names a
link to rows of the same table: an arrow then goes from each row to those that
come after it, red where one starts before the other has ended. Drop a bar
later, and the timeline offers to move what comes after it, each after the one
before it and for as long as it lasts, the rows the view leaves out too.

On a calendar and a timeline, a row that only has its end, a delivery or a
deadline, is on that day, with a dashed edge, and is carried by it. A row
without a date is on no day: the bar of the view counts those, and lists them
beside the days. Drop one on a day to give it that date, or a row of the days
on the list to take its dates off. Rest the pointer on a row, or reach it from
the keyboard, to read its dates and the fields chosen under "Details".

"Row title" names the rows of a calendar, a timeline, a map or a list by
another field than the primary one.

"Group", in the bar of a grid, a gallery or a timeline, puts its rows under a
header for each value of a field, folded and unfolded by a click. What you fold
there, or in a list, stays folded for you on this browser until you sign out.
A row opened by its address unfolds what holds it, a kanban's column included,
for that visit alone.
"+" in a header adds a row to its group, and a row dropped on the header, or
beside a row of the group, joins it: its fields take the group's values. The
figure chosen under a field of a grid, on its last line, is told of each group
too.

**A kanban** puts its cards in columns. "Columns by", in its bar, says which
field makes them: a single select, a person, or a link to one row. By a
person, everyone of the base has a column, and a card dropped in one is
theirs; by a link, each row your cards are linked to has one. A kanban draws
200 columns, those that hold cards first. "Figures" puts a sum, an average or
a count at the head of each column, of all its rows. "Lanes by" names a second
field: the columns are drawn once more under each of its values, for each
person or each project. A card dropped in another lane takes that value too, in
one step to undo; dropped on a lane's name, it stays in its column. Each lane
tells under its name the figures chosen for the columns, over all its rows.
Press the name to fold the lane, for you alone: its figures stay. A public link
has the lanes too while it shows their field, but for those of people: a link
names no one. By state, a card that changes columns takes a step of the circuit,
which Undo does not take back: it says so, and leaves the card where it is, its
lane included.

Drag a card by its handle, or press "⋯" beside it to send it to
another column, one off the screen or hidden included, or to the top or the
bottom of its own. "Add a card" asks for a title: press Enter to add it and
type the next one, or "Add and open" to fill in the rest. "Cover" shows a
picture of the row's files on each card. "⋯" at the head of a column, or beside
the name of a lane, hides it, or shows it alone: the view's filter then leaves
its rows out, on the view's link too, and brings them back once the condition is
taken away.

On a card of a kanban or a gallery and on a line of a list, press a choice, a
person, a linked row, a date or a rating to change it there, and a box to tick
it: the row stays closed. "⋯" lists the fields shown, those that are empty too,
which are left out beside the others. A text is written in the row's panel.

**A list** puts each row under another by a link to a row of the same table, the
one chosen under "Rows under". "+" on a line asks for the title of a row under
it: press Enter to add it and type the next one, Escape to stop. "Add a row",
at the end of the list, does the same under no row. Drag a line to put its row
elsewhere: on the middle of another it goes under it, on an edge beside it. "⋯"
on a line moves its row a step at a time, as Alt+Shift and an arrow do. A view
that sorts keeps the order of its sort: there, a row is only put under another.

The row open in the panel is marked in its view, and the arrows at the top of
the panel go to the row before and after it as the view draws them. "Enlarge"
gives the panel the whole view, to read a long text with its comments beside it.

To fill a row from the keyboard, open a field of its panel: Tab keeps what you
typed and opens the next field you may change, Shift+Tab the one before. Escape
leaves the value as it was; a long text you had begun to change is offered back,
to copy. Files dropped on a field of files are added to it.

"Sort" orders a view by up to ten fields, one after another. Empty cells come
last, from A to Z as from Z to A; "A → Z, empty first" brings them to the top,
to fill what is missing.

What you change on a shared view changes it for everyone who opens it: its
filter, its sort, its groups, the fields it shows. To look for something without
moving the page under the others, choose "Set it for me alone" under one of these
tools. The bar then says "For you alone", and what you set stays on your screen
through the other views and back, until you leave the table. From there, save it
for everyone, keep it in a copy of the view, or go back to the saved view.

To set a view as another already is, open its menu and choose "Take another
view's settings". The parts that differ are listed: the fields shown, the
filter, the sort, the groups, the widths, the colours, the totals, and what
draws the rows where both are of one kind. Untick those to leave as they are.
The view keeps its name, its description and its links; a public link to it
shows what it now lets out. A part of the other view that names a field deleted
since, or one you do not see, is not offered: you would take it without that.

The search over a view keeps the rows that hold each word typed, whichever
field each is in: `dupont paris` finds the Dupont of Paris. Neither case nor
accents count: `societe` finds `Société`. Words between quotes are found
together, in their order: `"north sea"`. More than five words are looked for
as one sentence. A date is found by its year, or by more of it as the database
writes it: `2026`, `12-24`, `2026-12-24`.

The command palette (Ctrl K, or ⌘ K on a Mac) opens a base or a table by
its name, a view of the base you are in by its own, and finds a row by a
word in it, in the tables you may read. A base and a view are found by a word
of their description too, after those whose name matches.

## See how the tables are linked

"Tables and links", on a base's page and in its menu, draws its tables and
the links between them. A line starts at the field that makes the link: three
strokes where it holds several rows, one where it holds a single row. Point at
a table, and its links stand out; press its name to open it.

A base of many tables is easier to read around one of them: choose it in
"Show". The address keeps that choice. "Every field" lists the others beside
those that link the tables. Below, each link is told in words. You see the
tables and the fields you may read, as everywhere else.

## Copy a table

A table's menu, in the navigation, has **Duplicate structure** and **Duplicate
with rows**: the copy lands beside it, with the settings of its first shared
view, its statuses, its comments and its files. The copy's files are its own: they
count in the storage of its base, and in yours. When there is no room there for all
of them, none is copied, and the task says so; when the room is taken by someone else
meanwhile, those copied by then stay. A signed row comes without its signature. A filter of that view goes too, unless it asks for a field the copy does
not have.

**Copy to another base…** makes the copy in another base whose tables you may
change: to put a finished year aside, or start from another team's register.
Links to other tables become text there, the names they showed, and the fields
that read through them are left out: the task's result names them. So is a link
to a table you may not export. A person who has no access to that base is left
out of its **Collaborator** fields; the authors of rows and comments keep their
names. Whoever reads that base reads the rows copied, their files and their comments, so it
takes the right to export them, and the trail says who did it.

To move a table, copy it, look at the copy, then delete the first: the trash
keeps it.

## Gather bases in a workspace

A workspace holds bases and teams, and the navigation lists your bases
under it. Open it by its name there. Being in a workspace opens no base:
only a role on a base, or on one of its tables, does.

Its owners name it, see who is in it, and keep its teams. Someone joins by
being given a role on one of its bases. A team is a group of that
workspace: a base's owner gives it a role from the base's settings, and
whoever joins or leaves the team gains or loses that role.

A new base goes into the workspace you choose when you name it. An owner of
a base moves it later from the base's settings, into another workspace they
own: the teams of the one it leaves lose their roles on it. A workspace
that holds no base, the trash included, can be deleted.

## Decide who sees what

Roles are given on a base, or on one table, to a person or to a group:
owner, editor, commenter, viewer, or a role an administrator makes from
the same permissions.

A rule can hide a field, keep it read-only, or limit which rows a person
reaches. It holds everywhere that person reads: the grid, an export, and
the API. "Today", in a rule on rows, is the day it is where the instance is,
whatever the time zone of whoever reads. A shared view that filters, sorts or groups by a
field hidden from someone reads it as empty for them, and says above its rows that they, or
their order, may not be those others see; so does one that places its rows by such a field,
a board or a calendar. Someone whose role is on one table alone can also be kept to some
of its shared views: they reach the rows and the fields those views show,
and nothing else of the table. Such a view's filter and hidden fields are
then changed only by someone who manages the table's members. What they set on
it themselves, a sort or a column hidden, is for them alone, until they leave the
table; a view they add is their own.

Someone a rule keeps from part of a table, some rows, a field or some views,
does not change its fields, even where their role gives **Tables and fields**:
how a field is worked out decides what everyone reads. A rule that only keeps a
field read-only counts too, as it hides the fields added after it. To have someone build a
table without one of its fields, put that field in a table of its own, linked to
this one, and hide it there.

## Share by a link

A view, a form, or a whole base can also be opened by a link, with a
password and a date it stops working. A base's link leaves out its files and the tables of a
connected database. A shared form adds rows, and lets each
person correct their own answer if you choose so. A
shared view and a shared base are read-only. A shared calendar is drawn
as its calendar, by the month, the week or the day, and a shared timeline as its
bars, over the length its reader chooses, as long as the view shows the date
their rows are placed by. A row without a date is on neither. A shared kanban is
drawn as its columns, as long as the view shows the field it stacks by. A shared
grid, gallery or timeline is drawn under its groups, those whose field the view
shows, and a timeline's arrows are drawn when the view shows the link they come from.
On each of them a row opens on all the link shows of it, its long texts whole.
A link names nobody: a field of people is not on it, nor are the groups it makes. A
kanban by person or by state is given as cards.

Whoever made a link changes it without sending another: "Change", beside it in
the sharing dialog, gives it another password or takes it off, moves its end,
past or to come, and says whether its data is copied and which sites embed it.
Its address stays. Another password is asked of everyone, those who gave the
last one included, as soon as their page reads anything more; what they had
begun to answer waits for them. A link shows what the person who made it reads, so nobody
else changes it; whoever may publish the view still revokes it.

"Only for signed-in people" keeps a link to those who have an account on the
instance. They need no role on the base: they see what the link shows, and
nothing more. A form opened that way tells who answers that their name is kept,
and each answer is recorded under it instead of yours. In a site that embeds the
link, it works only when that site is on the same domain as the instance: a
browser signs nobody in inside another domain's page.

A link can be shown in the pages of a site. Name the site when you make the link, in
**Sites that may embed it**, then press **Copy the embed code** and paste it in the site's
page. A form or a dashboard takes the height it needs there, and the page goes to what comes
next in it: a step, a refusal, the thanks. A site that takes no script in its pages, or hides
its address from its frames, keeps the frame alone, 600 pixels high, which scrolls. No other
site can show the link.

A field you add to a table is not on the links its views already have: the
sharing dialog names it and offers to show it. A form that names its own
fields, and a field the table requires and does not fill in itself, need no such
step. A link to a whole
base shows the base as it is.

## Make a form

A form is a view of its table: "New view", beside the views, then the type "Form". Tick
the fields it asks, under "Form fields", put them in order, and give each the words of a
question; one can be required, or shown only after a given answer. "Share view", in the
form's own menu, makes the link you send, and each answer is a row of the table.

Once an answer is sent, the form says its **Message after submit**, or leads to
the address of **Redirect after submit**. Both may hold what the answer brings:
`{{name}}` puts in what was answered to the field `name`, the table's automatic
number goes by its field's own name, and `{{record_id}}` is the identifier the
API names the row by. "Your request is no. {{number}}" gives the visitor a
reference to keep, and `https://example.org/pay?request={{record_id}}` goes on to
a payment that knows which row it is for. The form's settings list the names. A
file, a linked row and a collaborator are not among them, and an answer never
chooses the site: only what follows its name.

A long form can be parted in sections. In its settings, the button beside a field
begins one there: give it a title, a text, or both. A section can show on a condition,
with every field under it, as a field can; it always shows when its table requires one
of them. Tick **Begins a step** and the form is asked page by page: the visitor goes on
once the step is answered, comes back to an earlier one without losing anything, and
sends it all at the end. A section with a text and no field explains, or thanks.

A form can end in several ways. Under its message, **Add an ending** and choose when it
is said: _When Budget is over 10,000_, a message of its own, or an address to go to. The
first ending whose condition the answers meet is said in place of the form's message, so
put the most precise one first. An ending is never said when a part of its condition can
no longer be read: it has no value, its field was deleted or is asked no more, or changed
type. Its settings say so.

A form can stop by itself. **Answers its links take at most**, in its settings,
closes it once it has them, all its links together: the twenty places of a workshop.
A row you delete gives its place back, and the settings say how many are taken; in a
connected database, whose rows are not looked for, a row deleted keeps its place. **One
answer from each person** has the links ask to sign in, which is how a person is known,
and take one answer from each account. The rows you and your colleagues add in the app
are not counted, nor are those a link completes.

Before you send its link, press **Try this form**: you see it as a link you make now would
show it, with the settings on your screen. An answer is checked as a real one is, down to
the values another row already holds, and you read what the visitor would be told or the
address they would be led to. No row is added, no number is taken, no automation runs. In a
connected database the trial stops before it: its own rules, and those that say which rows
you may write, may still refuse an answer.

An answer begun on a shared form and not sent is kept in the visitor's tab: it
is there when they read the page again or come back to it within 30 minutes. The
form's settings can have it kept on their device instead, for seven days: leave
that off where several people share a device. The form tells the visitor as soon
as they answer something, and "Start over" erases what they typed. Files are not
kept.

A field of files can say which it takes, in its settings: images, PDF, text
documents, spreadsheets, presentations, audio, video. The form tells the visitor
under its button, their device offers those first, and any other is refused as
it arrives. A PDF and a PNG, JPEG, GIF or WebP image are told by what the file
holds; everything else, another image included, by the end of its name, which
proves nothing of what is inside. The same holds in the table, for an import and
for the API. Files put there before stay, and an undo brings them back.

A form can ask for rows of another table: which client, which slot, which
products. Tick the link among the form's fields. Whoever opens the form's link
then searches those rows by their names, and reads nothing else of them; the
field's settings say whether it offers every row, those of a view, or those that
match a filter. The rows offered are those you read and may share: once you no
longer may, the form stops asking. To send a form about one client, fill the
field in its address, `?prefill_client=<id>`, with the row's id, the one an open
row's own address ends with, and add `&hide_client=true` for the visitor not to
see it.

A form can also complete a row you already have: a supplier's missing number, a
candidate's last paper. Open the row, choose "Have it completed by a link…" in
its menu, then the form, and send the link. Whoever opens it finds the form
filled in with what the row holds, and what they send changes that row, under
your name; no row is added. They see the fields the form asks, less those you
may not change there, and can add files but not open or remove those already in
place. If someone changed a field meanwhile, they are told what it holds now
before they replace it. The link serves again until its end or until you revoke
it, and the same window says when it was last answered.

Whoever sends an answer can also correct it themselves: give, in the form's settings, the **Days
an answer may be corrected**, seven at most. Once it is sent, the page offers **Correct your
response**, which opens the form filled in with what the row holds, and what they send there
changes that row. The offer is on that page alone; the address it opens can be kept, and serves
until those days are over. It asks what the form's link asks, a password or their account, and
closes with it. It is made only where whoever made that link may export the table's rows, and
not where the form leads to another address, nor in a table of a connected database. Only the
questions the form names are shown. A form that is full still takes a correction; one that has
closed no longer does. An automation that starts on an answer does not start again.

## Follow figures on a dashboard

A dashboard puts the figures of a base on one page: a number, a chart, a pivot table, the
first rows of a view, a text. The database works them out over every row, and whoever reads
one sees what their own rights leave of it. Press "Dashboards", in the menu of a base, name
one, then "Add a widget".

A new dashboard starts empty, or from a table: choose it as its "Starting point", or open the
table and take "Make a dashboard" in its "Data" menu. It then holds how many rows there are,
what the numbers come to, the rows by month, by each list, rating, tick box and person, and how the
numbers spread, as many as fit a page. They are figures like any others: change, move or
remove them. For a form, start from its table: each answer is a row there.

A chart by date draws the days, weeks or months without a row
too, at zero for a count or a sum and empty for a mean. A widget worked out from
a field hidden from you says so, and shows nothing. The first rows of a view that reads such a
field say that others may see different ones.

A figure may be of a period, this month or this week, told by a date of its table. It
then goes as far as today, and says what it was in the period before as far as the same
day, and how far it is from it: "12 % less". Choose, in its settings, whether it is
compared with the period before or with the same one a year before, and whether going up
is good news. A period chosen for that date in the dashboard's filters takes the place of
its own.

A figure or a chart may have a goal: type it in the widget's settings, as the figure is
written, and name it if it is a budget or a quota. The figure says how much of it is
reached; a chart of columns, bars, lines or areas draws a broken line at it. The goal of a
month is shown for a month: not for the year, nor for days chosen by hand.

A dashboard holds texts among its figures: add a widget of type "Text". Its title alone
is a heading over the widgets that follow; under it you may say what is to be known of
them, in Markdown: bold, a list, a link. The dashboard's filters leave it alone, and its
public link shows it.

Where a chart or a pivot table groups dates, "Dates grouped by" stands beside the
dashboard's filters: look at the same figures by the day, the week, the month, the quarter
or the year. Like a filter, it is your choice alone, and stands in the page's address. A
pivot table with dates both ways, months across years, stays as it is, and a public link
does not offer it: it gives no more detail than the dashboard is set to.

Where one of the dashboard's filters reads what a figure is grouped by, the figure
chooses in it. Press a bar, then "Filter by “Region”: North", and the whole dashboard
follows; the same bar takes it off. In a pivot table or a chart's table of values, press
the name of the line.

A figure opens the rows it is worked out from: press a number, a bar, a cell of a
pivot table, a step of a funnel, or the plot of a curve above a date. The table
opens on those rows alone, says which they are, and takes you back to the
dashboard or shows all the rows of the view. They are the same in every view of the
table, and what you print, sum or export there is kept to them. From the keyboard, a chart's values are links in its table of values.

A dashboard left open reads its figures again every five minutes, and when you
come back to it. The time under its name is when the oldest of them was read, or since when
the server has not answered; when some figures alone are late, each says it under itself.
The button with two arrows reads them all again, and the one beside it gives them the whole
screen. A table read from a copy is as old as its copy, which the page dates. For a screen on
a wall, open the dashboard's public link there: nobody needs to stay signed in.

Two people may set up one dashboard at once. Each widget stays where it is put, and one
that another comes to cover goes to the next free place. Where someone else saved the same
widget or the same filters while you had them open, yours are not saved over theirs: the
window says so, keeps what you typed, and asks which of the two to keep. So do an automation,
the permissions of a table for someone, and, in Administration, a connection, a channel and a
client database.

In the list of a base's dashboards, "Duplicate" makes one again beside itself, with its
filters and its widgets, and without its public links. A dashboard deleted goes to the
base's trash with its widgets; its public links answer again once it is restored.

A dashboard is opened by a link too: "Share", at the top of its page. Whoever
opens it sees the metrics, the charts and the pivot tables as you do, chooses in
the dashboard's filters, and reads no row. A widget that lists rows, one that
reads a field of people, and an extension are left out: the dialog names each
before you make the link. The figures are read again every five minutes, so the
page can stay on a screen, or in a page of your own site if you name that site
in the link. A filter gives a figure of what it keeps: with one by client,
anyone reads the total of each client.

## Import and export

Bring rows in from a CSV, a TSV, a JSON file, an Excel workbook, or a
calendar (`.ics`), and
send a view back out as CSV, JSON, or Excel. A workbook can also be made
a base, one table for each sheet.

**Download the view's files**, in the "Data" menu of a view that shows a field
of files, gives them all in one archive: the invoices of the month, the scans of
one client. They are those of the rows the page shows, under its filter and its
search. Each is named after its row, `Invoice 12 - scan.pdf`, in a folder for
each field when the view shows several.

A workbook's times have no time zone. They are written as the grid shows
them, and read the same way: in the field's own time zone if it has one,
otherwise in yours. In the hour that comes twice when clocks go back, the
second passage is written as a text with its offset, `2026-10-25 02:30 +01:00`,
so that it comes back as it was. So is a date before March 1900, or past the end
of 9999 on your clocks: a spreadsheet has no such day.

A cell of a workbook brings what it shows: a time alone, `8:30` or `26:15`,
is a duration; `20%` is 20, as when it is typed; a code keeps its zeros,
`01000`; a formula brings the result the file holds. An exported workbook
shows durations, percentages and amounts as the grid does, in cells that
still add up. CSV and JSON carry the stored value, a duration in seconds. A
workbook's cell holds 32,767 characters: the export says how many texts were cut
there, and CSV and JSON keep them whole.

A calendar gives one row per date: a meeting held every week is a row for
each of its weeks, up to a year ahead. The tasks the file may also hold are
left out. Its columns are always the same, the last one an identifier. Import
the calendar again with that field as the key, and the rows already there are
updated instead of added twice.

When two imports update the same table by a key, the second starts once the
first has ended. An import that only adds rows does not wait.

A row with a value its field cannot take is rejected, and the others are
written. **Download the rejected rows** gives them back as a CSV, with the
file's own columns and what is wrong with each: correct it, and import it
again. It is on the import's result and in the tasks menu for a day, unless an
administrator set another time, for who made the import alone.

A table can follow a file or a calendar that has an address. Import it from its
link: once its rows are in, choose the column that finds each row again, and how
often to read it. A row found is updated, another is added, and a row gone from
the file stays in the table, or goes to the trash if you choose so. A cell changed by hand in a field the file fills
takes the file's value again at the next reading. What follows is an automation
of the table, where it is changed, paused, or deleted.

**A base comes from Airtable** when you make a new one: under "Or import a base",
"from Airtable" takes its address and a token you create there, which is forgotten
once the import ends. Its tables, fields, links and rows come, up to 100,000 rows in
all, and the files of its attachment fields with them. Many files take time: the
import goes on in the tasks menu, and can be cancelled there. Wait for its end before
you work in the base: a table stays empty until its files have come, and a cancel
removes the base with whatever was added to it. The files count toward the storage
quotas. Without "Copy the attached files", only their names come, as text.

What did not come over as it was is listed with the import's result: the filters
of the views and the calculations of rollups, which Airtable does not give, and
the files left there, counted by field with the first ten names and the reason:
too large, of a kind the instance refuses, past the twenty a cell holds, past a
quota, or not to be read. Read it before you close the base in Airtable: those
files are there alone.

## Go back to an earlier state

A restore point keeps what a base holds: its rows with their dates and
authors, links, files, comments, views, dashboards, and who has access. Its
automations, its webhooks and its public links are not in it: the base read back
has none. Nor are the views people keep for themselves, the changes proposed that
nobody has answered, the history of its rows, and who follows them. Whoever
manages the base makes one in its settings, under **Restore points**, before an
import or any change they are not sure of.

A base also makes them by itself: choose **Every day** or **Every week**, the
time, and how many to keep. Past that number the oldest goes, and those made by
hand stay. When nothing has changed since the last point, none is made: the
seven kept are seven different states of the base. When one cannot be made,
whoever asked for them is told, and the page says why.

**Restore as a new base** makes another base beside this one, which is not
changed: compare the two, and take back what you need. It takes the right to
export the base. A point ends after the time the instance keeps them, thirty
days unless an administrator chose another. Each takes the room of the whole
base, files included.

To put back a single row or a cell, open its history instead; what was deleted
is in the trash. What was there comes back as it was, whatever limits its field
was given since, and under the name its option has now.

Before a field is deleted, the dialog names what uses it: the views and forms,
the automations that will not run without it, the dashboards, the webhooks, the
access rules. All of it takes the field up again once it is restored from the
trash. A field that a formula, a lookup or a rollup reads is not deleted: the
dialog names those to change first. What you may not read is counted, not named.

## Run an automation

An automation starts when something happens on a table, then does what
its author asked: change a row, create or delete one, send mail, notify
people, call an HTTPS address, post to Slack or to Teams, import a file
from an address, make a link that has the row completed, wait, take a branch, go
through other rows, run a script, call another automation, or answer the program
that called it.

Open the table, then **Rules**, then **Automations**. Name it, choose
when it starts, and what it does. A text can take a field of the row as
`{{amount}}`, and so can the address of a call, after its host. The button beside a
text, **Insert a value**, lists what it can take there by name: the row's fields, what
the actions before it give, and what the last **Try** was answered. The one you
choose goes where the caret is. Save it switched off to keep it without running it; switch
it on when it is ready. **Try**, beside **Save**, takes the automation as it
is on screen, saved or not, and a row of the table. It says, step by step, what
it would write, whom it would tell, where it would send or call, and what would
fail: nothing is written or sent. A call that only reads, by GET, is made, five
times at most, so that you see what it answers. After an update, the texts say the
values it would have written. What only the write works out is shown by its name, as
`{{total}}`: a formula that reads them, a field that brings them through a link, a column
that a connected database computes. A script works with what was last read of those, and a
condition looks at the row as it still is. What a trigger of a connected database changes is
known in the run alone. **Run now** runs it once, for real: it writes, sends, and calls.

**Duplicate**, beside an automation, starts another from it, with the same
steps, for you to change. The copy stays off until you switch it on. The values
of its secrets are typed again, and one that a webhook starts gets an address of
its own.

An automation, and each of its actions, takes a description: why it is there,
for whoever changes it next.

A button may act on some rows alone: its settings take a condition on the fields
of its row, such as a status that is "Submitted" or an approver who is "Me",
whoever presses. Elsewhere it is greyed, and says why when it is pressed. It may
also ask a question first: "Send the contract to the client?". The condition is
read again as the button is pressed, whole, even where it names a field hidden
from whoever presses: they are then told that the row does not meet it, and no
more. Once a field it names is deleted, the button acts on no row until the
condition is set again. Before a button that opens an address, a condition is a
reminder: nothing is run that it could hold back. A condition is written, and
changed, by someone who reads all it reads: a field that looks up a salary kept
from them is refused as the salary is. When a script fails behind it, what the
script wrote is told only to its automation's author, as whom it reads, and to
whoever reads the whole base: the others are told to ask an owner of the base.

**Press a button**, over the grid once rows are ticked, presses it on them all,
one after the other: it says first how many do not meet its condition, how far
it is, and at the end how many failed, the first ten by their name. Stopped on
its way, it says how many it did. Past the runs a minute its automations may
take, it waits for the next one, the page left open. Should the connection drop,
it says on how many rows the button may have run without an answer.

It may start when a row is created, changed, deleted, or first meets a
filter; when a single select goes from one of its options to another, such as
back from "Done"; when a form is submitted; when a button on a row is clicked;
when a row takes a step of its circuit; when a row or one of its cells is
commented on, or a thread there resolved; when a figure of the table passes a value;
on a schedule, from every five minutes to one day of the month, or its last; when
another automation calls it; or when another program posts to its own secret address. One that watches changes can
start on a row created too, and may name the fields it waits for. A formula is one of
them when it reads nothing but the fields of its own row: a change of one of those starts
the automation if the formula gives something else since. A lookup, a rollup, a formula
that reads one of them, a link or today's date, the row's state, and when or by whom the
row was last changed are not offered, and the form says so: other rows, the clock or the
instance change them, and no change of the row tells of it. Wait for the fields they are
made from, in their own table where they are in another. On a client's table, which keeps
no former value, a change of a field the formula reads starts it whatever the formula gives,
and a change made in the client's own database starts it whatever the field, since which
one is not known. A webhook waits for a field the same way. A row that meets the filter
already, when the automation is saved or switched on, does not start it:
it starts when a row comes to meet it. A deleted row put back is not a new
one, and starts none of these. An imported file starts none either: its rows
arrive in one go. Give them a button to click, or an automation on a schedule
that looks for them. A client's table does not offer the
change from one option to another, whose values it does not keep: there, wait
for a row changed, or for one that meets a filter. The secret address answers
202 to a JSON body, and 404 to what it cannot read, or to anything while the
automation is switched off.

**A figure passes a value** watches a count, a sum, a mean or any other figure a grid's
footer gives, of all the rows or of those that meet a condition: the stock that falls below
1,000, ten open requests. Write the value as the figure is written, 7:30 for a duration. The
automation starts once, as the figure passes, and again only after it has come back; one
past its value already, as it is saved or switched on, does not start it. The figure is the
one its author reads. It is read within a minute of a change of the table's rows, and every
15 minutes otherwise, for a day that comes or a client's own write; less often when it takes
long to work out. There is no row to act on: tell someone, create a row, call an address,
and write the figure as `{{figure}}`. Beside the automation, the list says when it was last
read, or since when it cannot be.

Whoever holds that address can start the automation. **What a call proves itself with**
asks more: a signature as [Standard Webhooks](https://www.standardwebhooks.com) writes
it, which the webhooks of another instance carry; a signature of the body, its
HMAC-SHA256 in a header you name; or a value in a header, such as
`Authorization: Bearer …`. Give the secret the other program gave you, or make one and
copy it there. A call without its proof is answered 401 and starts nothing, and the
automation says when one was last refused. Choose the first where you can: a signed call
more than five minutes old is refused, so that one seen in passing cannot be sent again
later.

"Today" is a day somewhere: an automation reads it, and tells the hours of its
texts, in the time zone of its schedule, or in the instance's, which an
administrator sets under **Administration**, **Settings**; a field that keeps a
time zone of its own comes first. `{{today}}` is that day, `{{today_plus_14}}`
two weeks later and `{{today_minus_7}}` a week before, up to 9999 days: a due
date in the row it makes, a deadline in the mail it sends. A field of that name
comes first. `{{now}}` gives a date the day it is there, and a date and time the
moment; a day alone, put in a date and time, is its midnight there. What a call
or a script wrote keeps the day it was written with.

One that starts on a comment writes `{{comment_text}}`, `{{comment_by}}` and
`{{comment_field}}` in its texts: what is said (the names of its files when it
says nothing), who said it or resolved the thread, and the field it is about.
Its author is told of no comment on a row or a field they may not read, and a
comment changed afterwards starts nothing.

To ask people for what a row lacks, start with the action **Make a link to
complete the row**: choose a form of the table, whose fields you chose, and how
long the link opens. A mail after it writes `{{form_link}}` where the address goes, and each row gets a
link of its own, inside a loop too. Whoever opens it finds the form filled in
with what the row holds, and their answer changes the row, under the name of
whoever made the automation, or under their own when the link is for signed-in
people. To go on from there, make another that starts when
a form is submitted, and choose **An answer that completes a row**. An open row
lists its links, and revokes them; they leave the list 90 days after they end.

To send a dashboard's figures each Monday, start on a schedule with the action **Read a
dashboard**, and follow it with a mail, a message to Slack or Teams, or a notification that
writes `{{dashboard_text}}`: the dashboard's address, then its figures as a text, each with the
one before and its goal when it has them, and the first lines of its charts and pivot tables.
They are read as the automation runs, with what its author may see and export: a figure they may
not read is said not shown, and one that fails, not read. Where the dashboard has filters,
choose in them to send only what they keep, such as the North and last week: the text says so,
and its address opens the dashboard with the same choices. An automation stops, and tells its
author, once a filter it chooses in is taken off, loses a field, or keeps nothing any more:
choose again there. That holds when someone else presses **Run now** too. From then on, only the
automation's author, or someone who sees the whole base and may export its rows, adds a widget
to that dashboard, changes what one shows, or changes the filters.

**Wait** leaves the actions after it for later: some minutes, hours or days, a
year at most. "Ask, and three days on, remind whoever has not answered" is a
mail, a wait of three days, then **If… then… otherwise…** on the field the
answer fills. Tick **Go on as soon as the row matches** not to wait for nothing: the
run goes on as soon as the row meets the condition you give, and at the latest once its
time is up; the same condition after the wait tells one from the other, "thank them, or
remind them". A date can be waited for so, "due is today": the condition is looked at as
soon as the row changes, within a minute of an import, and every quarter of an hour
besides. What comes after the wait reads the row as it is then, and the
automation as it is then too: a text corrected meanwhile is the one that is
sent. A day counts from one hour to the same hour, to the minute. The run stays
one line under **Runs**, "Waiting", with the moment it goes on; **Stop** ends it
there, and **Stop the 12 runs that wait** every one that waits. Nothing more is done when the
row has been deleted, when the wait has been taken out of the automation, or
when the automation is switched off as the wait ends: the run says which. Up to
10,000 runs of an automation wait at once. Those of a table in the trash go on
once it is back. What a call, a script, a link or a dashboard gave is kept, sealed, until the
run goes on, and no longer; when someone else saves the automation meanwhile, a
run that holds what a call was answered, or what a script, a link or a dashboard gave, ends
there, and says so. So does one started by hand, once someone other than its
starter has changed what the automation does: the rest would be done in the
starter's name. An
automation that answers its caller does not wait, nor does a branch or a loop.

**Create a row** and **Update the row** fill fields of links too. Such a field takes a
row's identifier, or its title: `{{record_id}}` is the row the action is about,
`{{client}}`, a field of links, the rows it leads to, and `{{body_customer}}` the client
whose name a call brings. Several are set apart by commas. A title is found among the rows
the field offers, whatever its capitals; when no row goes by it, or several do, the action
fails and links nothing. The rows given take the place of those that were linked; left
empty, the field leads to none.

What comes after **Update the row** reads the row as it is then, its formulas included: a
mail placed before it says the values from before, and one placed after it the new ones,
in a loop too. When the row is no longer there by then, or may no longer be read, the run
ends there, as after a wait, and a loop goes on with its next row. A row that the run
itself deletes is told as it was last.

The row that **Create a row** makes is there for the actions after it:
`{{created_record_id}}` links another row to it, `{{created_record_url}}` is its address,
in a mail for instance. "When an order is won, create its project, link the two, and write
to the team where it is" is three actions. When several make one, the last made is meant.

**Call a URL** asks another service, or tells it, by the method its
documentation gives: `GET` reads, `POST` makes, `PUT` and `PATCH` change,
`DELETE` deletes. A body is JSON or text as you write it, or a form
(`name={{name}}&status={{status}}`), whose values are encoded; left empty, it is
the row as JSON, except for `GET` and `DELETE`, which then send none. The actions
after the call can write what it was answered: `{{http_status}}`, `{{response}}`
for its text, and, when it is JSON, each of its fields: `{{response_id}}`,
`{{response_customer_email}}` for one inside another, `{{response_items_0_price}}`
for the first of a list. **Try** makes a `GET` for real, and lists the first twenty
it gave. To fill a row from another service, call it, then **Update the row** with
these values; to try a call that writes, use **Run now**.

Four levels of an answer are read, ten entries of a list, 10,000 characters of its
text and 4,000 of a field. Past 256 kB it is cut: its fields can no longer be told,
and an action that writes one fails rather than write nothing; ask the service for
less, by the address. A second call's answer takes the place of the first's; a field
of the row that has such a name comes first; and a call inside a loop is for that
row alone. An answer that is not a success stops the run, unless you ask otherwise,
below. A secret of the automation
that the service says back is taken out of its answer, unless it is shorter than
eight characters and in the middle of a text.

A mail is sent to ten people at most, those it is copied to included: they see
each other's address. It leaves from the instance's own address, which nobody
may read: give in **Replies go to** the one address that answers it, or a field
that holds it, such as `{{owner_email}}`. A row that leaves either empty is
mailed all the same. The copies leave once the mail is taken for one it is
written to: refused by all of those, it fails and copies nobody. It carries the
files its row holds in the fields you tick, twenty and 10 MB at most: past that
the mail does not leave, and the run says so.

What several automations do alike is written once. Make one that starts when
**Another automation calls it**, and give the others the action **Call another
automation**: it runs about the same row, or about each row of a loop, in its
own turn and with the access of whoever made it. The one that calls goes on
without waiting. It fails at that step once the other is deleted or switched
off, and the list says so before.

An automation that another program starts can answer it. **Answer the call** is
its last action: a status, and a text such as
`{"number":"{{script_number}}","for":"{{body_name}}"}`, sent as JSON when it is
some. The program waits while the automation runs, 30 seconds at most. It gets
500 when the run failed, 504 when the automation took longer, and 429, with when
to ask again, when too many calls come at once.

The list says how each automation fares: when it ran or failed last, and
when a schedule runs next. Each run is listed under the automation: when, on
which row, what started it, whether it succeeded, failed, or was skipped, who
started it, and how each of its steps went; one that stopped in the middle of
other rows names the row it stopped at. A failed run also tells its author, once a day
at most for each automation. So does one that started by itself, for a row or at its time
for instance, and that a stop of the instance cut: it is not run again, since it may have
done a part of its work. One that somebody waited for, by **Run now**, a button or a call
that is answered, is not in the list when it is cut: whoever waited for it gets no answer.
Runs are kept 30 days.

An automation runs with the access of whoever saved it last. When that person's account
is switched off, or they lose the right to write the table's rows, it stops: the list says
so on its line, and whoever may take it over, reading all it names and allowed to save it,
is told within the hour. Read what it does, then save it: it runs with your access from
then on. It is the same for a webhook, whose maker must read the rows and be allowed to
export them.

**Runs** lists what an automation has done, the last first, with how long each run took,
from its start to its end: its waits are in it, and the time it stood failed before it
went on. **Show** keeps those that failed, those that went on after an action
that failed, or those that wait; **Show more**, at the end of the list, reads further
back.

Once what stopped a run is put right, **Go on from action 3**, under a run that failed,
does that action once more, then those after it. What was done before is not done
again: no second mail, no second order. In a loop, it takes the row that failed, then
the rows left that its filter still keeps, and says how many it leaves out. Under several, **Go on with the 12 runs that failed** does it for all of
them at once, after an outage for instance. If the action may have got through all the
same, a mail server that stopped answering for one, or in part, a script that had
begun to write, look there first. It is possible
for 14 days, for the last 1,000 runs of an automation that failed, and as long as the
actions already done stay as they were: correct, add or remove what comes from there
on. Each acts as it did, the history says who had it go on, and a run started by hand is
taken up by whoever started it. When the automation has run on the same row since, its
button pressed again or the row changed again, what was left may be done already: such a
run is left out when they all go on, and goes on by itself once you have looked. One that
finds another under way on its row waits for it to end. Under
**Show**, **Those that failed and may go on** finds them, however old.
What a call, a script or a link had given is kept for it, sealed, until then; what was
given to its author goes to nobody else, so that such a run goes on only while the
automation is theirs, or once they have saved it again. One that answers its caller keeps
nothing: the caller knows, and calls again.

**Run again**, under a run that failed or was skipped, starts another on the same row,
from the first step and with your own access: it names the steps that will be done
twice. A run that a call, a comment, or a deleted row started has no such button.

A call, a message to a channel or a mail that nobody took is sent again by
itself, twice at most: the other end answers that it takes no more for now (429
or 503, a mail server's "not now"), or it is not reached. The run waits as long
as it is asked to, 30 seconds in all, and its step says how many times it tried.
Any other failure stops the run at once: an answer that never came may hide an
order already placed. A `GET`, which orders nothing, is tried again then too.

A failure need not stop everything. Under an action, **If it fails, go on with
what follows** does the next one all the same: a message to a channel that is
closed does not keep the row from being updated. Under **For each row of…**, **If a row
fails, leave it there and go on with the next** keeps one bad address from
depriving the ninety after it. Under a condition, what comes after it goes on. What
a call that failed was answered can be used by the next action, `404` in
`{{http_status}}` for one: a message says it, or **Update the row** writes it in a
field that a condition after it reads. A link that could not be made is empty. The run
then succeeds, and is marked in the history with how many actions failed, each with its
reason. A field of links that was to lead to a row that was not made is the exception: the
action fails, and the field keeps the rows it has. **Its author is not told**: leave the box empty where somebody must know.

The run stops all the same when a condition or a loop cannot be read, when every row of
a loop failed, when the instance itself is at fault, and once its failures have held it
for more than a minute in all.

An action can be **set aside** without being lost: a mail held back while its text is
written again, a call to a service that is closed. The runs pass over it, inside a
condition or a loop too, and the list says how many are aside. Nothing it lacks holds the
others back meanwhile: a field it names may have gone, or scripts be turned off, and the
rest runs. Written or changed while it is aside, it is held to its names alone, a table or
a field that you see; put back, to all the rest. What it gave to the texts after it is missing
while it is aside, and saving says so. When a run failed there, set the action aside,
then have the run go on: it takes up with the next one.

A secret belongs to one automation and to one host, or to none when it is what a call
to the automation proves itself with. Its value is never
shown again after it is saved. A header of a call, or a script, writes
`{{secret.NAME}}`; the instance puts the secret in, and only towards that
host. The script itself never sees the value.

Scripts stay off until an administrator allows them, under
**Administration**, **Security**, **Scripts in automations**. A script
runs apart from the instance, opens no file and no connection of its own,
and is stopped after 10 seconds.

## A database you already run

TableurDB can show the tables of a PostgreSQL, MySQL, MariaDB, SQL Server,
or Oracle database, and read and write their rows where they live. It
does not change the definition of a table it finds there.

Connecting one is a task of an administrator, or of a source manager, with
the person who runs that database: [`sources.md`](sources.md).

## From a program

A base has a REST API, and an OpenAPI document of its own, tried from the
base's **API and documentation** page. The same page gives the address of
the MCP server, for an assistant you run: [`mcp.md`](mcp.md).

A token made in your settings acts as you, and stops with your account. For a
job that must go on without you, ask an administrator to **Add a program**, in
Administration, Accounts: an account of its own, with its own tokens, whose name
stands beside what it changes. Give it a role in a base as you do a person, by
the address its page shows; it cannot own one.

`GET /api/v1/bases/{baseId}/tables` gives the tables a token reads, their
fields, and their views. `?view=<id>`, on a table's records, keeps those the
view's filter keeps, in its order: a list arranged on screen is read by a
program without writing its filter again.

`?sort=-due,title` orders them, `-` for the greatest first. The records where a
field is empty come last, or first with `:empty_first` after it:
`?sort=due:empty_first`.

With `&fieldKey=label`, a program names fields as the table shows them. In a list
of fields, a label that holds a comma goes between double quotes, with the sign or
the word that goes with it: `?fieldKey=label&fields="Amount, net",Title&sort="-Amount, net"`,
encoded as any address is.

A filter too long for an address goes in a body: `POST …/records/query` and
`POST …/summary/query` take what the same reads take in their query, as JSON,
`filter` as the group itself. They change nothing, and a token that only reads
may send them.

A creation whose answer never came back is sent again without fear when it
was named: `Idempotency-Key: <a UUID>` on `POST …/records`, and on
`POST …/records/{recordId}/comments`. The same request under the same key, within
seven days, adds nothing and answers the rows of the first and its `change`, or its
comment, with `Idempotency-Replayed: true`. The other writes need no key: sent
again, a change writes the same values, records saved by a key field find
their rows, and a deletion is refused.

A file is sent apart, then put in a row. `POST /api/attachments?tableId=…`, a
form (`multipart/form-data`) that holds one `file`, answers its `key`; a write
puts `["<key>"]` in a field of files. With `&field=<name>`, a file that field
does not take is refused at once. `GET /api/attachments/<key>` reads the file
back, with the same token.

A program that needs totals does not read every row to add them up:
`GET /api/v1/tables/{tableId}/summary?groupBy=due:month&measures=count_all,sum:amount&sort=-sum:amount`
answers the figures of each group, computed over every row that matches. One
or two fields make the groups, a date's by day, week, month, quarter or year,
each named by its first day, a week by the one the instance starts it on;
without `groupBy`, the whole table is one. `view`, `filter` and `search`
choose the rows as they do for a list. A sum, a mean or an extreme of exact
numbers comes as a text, which keeps every digit.

To know which row it was, a list keeps the first ones of each group:
`GET /api/v1/tables/{tableId}/records?groupBy=client&perGroup=1&sort=-date`
answers the last order of every client, by pages as any list. `groupBy` is written
as a summary's, and `perGroup` says how many rows of each group, a thousand at
most, in the order `sort` asks. A script's `records.list` takes them too.

A program that keeps a copy of a table asks what changed since it last
asked: `GET /api/v1/tables/{tableId}/changes`. Called once without `since`, it
answers `next`, the place of now. The program then reads the table whole, and
from there sends each answer's `next` back as `since`: it is given the rows
added or changed, as they are now, and the ids of those gone, and asks again
at once while `more` is true. Whatever passed while it was down is told when
it comes back, for a year. `410 changes_lost` means the copy starts again: a
field was added or changed, or the database was restored from a backup. A
caller who reads some rows of the table only is refused, and so is a client's
table, which changes in the client's database.

A write answers `change`. Sent to
`POST /api/v1/tables/{tableId}/changes/{change}/undo`, it takes that write back,
whole or not at all: the rows it changed take their values back, those it
created go to the trash, those it deleted come back. It is refused once someone
has changed what the write left, or linked another row to one it created, and
only the account that made a write may undo it.

What is said of a row is read and written there too: `GET` and `POST` on
`…/records/{recordId}/comments`. A comment of a program is in the name of the
account whose token it uses. It may answer a thread (`replyTo`), be about one
field (`field`), and name people, `@[Ada](<account id>)`, who are told. It may
carry files, with or without a `text`: each is sent as one for a row is, with
`&for=comment`, and its key goes in `files`. `POST
…/comments/{commentId}/resolve` closes the thread. With a webhook told of
comments, a ticket kept elsewhere and its row share one conversation: the
event's `source` is `api` for what a program wrote, so that it does not answer
itself.

A webhook tells another program when rows change, as they do:
[`integrations/webhooks.md`](integrations/webhooks.md). The other ways out
of an instance (mail, metrics, health, applications) are listed in
[`integrations/`](integrations/).
