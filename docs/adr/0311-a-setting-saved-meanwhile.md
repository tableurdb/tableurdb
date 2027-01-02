# 0311 — A setting is never saved over a colleague's unknowingly

- Status: Accepted
- Date: 2027-01-01
- Relates to: [0103](0103-a-write-compared-with-what-was-seen.md) (a row's write is
  compared with what its author saw),
  [0247](0247-a-creation-sent-again.md) (a creation sent again makes nothing twice)

## Context

A value typed in a row has been compared with what its author saw since 0103. What a base is made
of was not: the settings of a view or of its form, a dashboard, an automation were sent whole from
the page's copy, as it stood when it was opened. Two people who set one of them at once were both
told it was saved, and the first one's work was gone. A field just hidden from a public link could
show on it again.

## Decision

- **A save sends only what its author changed.** The settings of a view go one by one, and those
  that hold several (a form's texts, the width of each column, the figure under each, the fields
  hidden) go part by part: `null` takes a part out. What a form asks and how it ends are lists
  whose items have a key each (the field, the section, the ending): a change names the items, and
  what it changes of each, under `items`, and their `order` apart, only where it moved one. An
  item added meanwhile stays after the one it followed, and one taken out is not brought back by a
  change of its words. So a name, a place and a switch go alone too.
- **A view is written only as it was read.** What is written is worked out from the view stored,
  and begun again, the rights asked included, when someone else wrote it in between. Nobody is
  refused: what each of them set is kept.
- **What is saved whole names what its editor was opened on** (`opened`): an automation, by when it
  was last saved; what a widget draws, and the filters of a dashboard, by what the page was given
  of them. The server compares it under the lock of the write, as it would show it to whoever
  saves, so that nothing is told of a field hidden from them. When it is no longer so, it refuses
  (`saved_meanwhile`, 409) and writes nothing. A save sent again, its answer lost, finds what it
  saved and is not refused. An undo and an earlier version put back name what they replace too.
- **Nobody is told that someone else did what they did themselves.** An editor's save waits for the
  switch of the same automation, and goes on from what it left. The page remembers what it sent
  with no answer: where that is what is stored, the next save, whatever it says, replaces it.
- **Arrangements of a dashboard go one at a time,** each worked out from the places the one before
  left. One that names a widget deleted meanwhile passes over it, and carries the others.
- **Whoever is refused chooses.** What they typed stays on screen, beside two buttons: save theirs
  over the other, or drop it and read the other.
- **A name or a place is never a reason to refuse.** Dashboards are arranged together: a widget
  that someone's arrangement covers, because their page did not know of it, goes to the first free
  place.
- **A caller that does not say what it was opened on is not refused,** as for a row's write.
- **The page names what it makes.** An automation, a widget and a webhook take an `id` as their
  editor opens, a comment, a view and a base as they are sent. Sent again because its answer was
  lost, it is the one already there, by the same author and in the same place: the automation is
  saved as it now is, its webhook at a new address since the first was shown to nobody; a webhook
  of the table is saved as it was last sent, and signed with a new secret for the same reason; the
  widget is drawn as it was last sent, and stays where it was put; the comment, the view and the
  base are given back, and nobody is told of a comment twice. An id that is someone else's is
  refused like any that cannot be used.

## Consequences

- A list whose items have no key of their own (a sort, a filter, the rules of colours) is one
  setting, and so is the order of what a form asks: two people who change the same one at once
  still leave the last. So do two who word the same text.
- Two people who change two widgets of one dashboard, or its filters and a widget, never meet. Two
  who change one automation do, whatever part each changed: its steps only mean something together.
- An automation switched on or off meanwhile counts as changed: someone who paused it may have had
  a reason to. Saving one leaves its switch as it is.
- A step of a dashboard's undo that is refused is dropped, so that those before it can be undone.

## Rejected

- **Merging two versions of an automation.** Steps read what those before them give: two halves
  that each worked may make a whole that nobody wrote.
- **A lock while someone edits.** It is held by whoever left their page open.

## Amendment, 2027-01-01: every other setting

Every mutation the server answers was read for what it writes from a page's copy. The same two
ways hold each of those that could lose something.

**Sent part by part,** written into what is stored, one save after the other:

| What                                                                   | Its parts                                                                                              |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| The limits of the instance                                             | each limit; `null` puts the shipped value back                                                         |
| The other settings of the instance                                     | each setting; each address, domain or application of a list, each text of the mail and of the identity |
| A made role                                                            | its name, each permission; the role they make together is checked whole                                |
| The channels of one's own notices, and those a new account starts with | each channel of each kind                                                                              |
| An account, a group                                                    | its name, its address; its name, its description                                                       |
| A model of row                                                         | its name, each field; empty takes the field out                                                        |
| What a client database's table lets be written                         | each of the three rights                                                                               |
| A webhook                                                              | its name, its address, its events, its fields, its condition, its headers                              |
| A client database's table, copied or watched                           | how often, in which mode, by which column, how many refreshes between two whole copies                 |
| A field                                                                | its name, its description, each of its switches (required, unique, with a reason)                      |

**Saved whole, and named by what its editor was opened on,** since its parts only mean something
together:

| What                                                                      | Named by                                                                                        |
| ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| The rules of a table for a person or a group, taken off too               | the rules as the page was given them                                                            |
| The mail relay, each identity provider, each collector, a client database | when it was last saved: a secret kept goes with the address it was typed for, and with no other |
| A channel of the instance's notices                                       | what the page was given of it: its deliveries touch it too                                      |
| The type and the settings of a field, its options among them              | what the page was given of them                                                                 |
| The status circuit of a table                                             | the states and the steps as the page was given them                                             |

In both, an editor is opened on what it showed when the first of it was typed: a list read again
under it, which a colleague changed since, is not what its author had on screen.

The options of a list are the exception to choosing: saved over a colleague's, they keep those the
colleague added and the names they gave, since an option taken out takes its values out of every
row. The options an import finds join those the field holds by then.

What a field was opened on is compared in the line its table's changes wait in, with what the
change before left. A conversion made in the background keeps it, and asks again as it begins,
tried again included. So does an earlier version put back, with what may refuse it: the rules that
read the field, and the names its options have by then. The list of a table made for an import takes
the file's options there too, and goes without the one it started from only where nobody used it.

A circuit goes over the one its editor has just read, and over no other. Two people who each add a
state give it the same key, since a key is made before the name is typed: under another name, the
colleague's is another state. It goes, and its editor is asked where the rows in it go, as for any
state taken out; what they added takes a key of its own, a step as a state does.

What holds a secret is not recognised by reading it, since the page is not given the secret: a
colleague who changed that alone would be taken for oneself. A save whose answer was lost is sent
again before the next one. It goes through where it is exactly what is kept, its secret included,
and the next one replaces it; otherwise someone else saved since, and the author is asked. The
question stands beside the button that was pressed.

**Left as they are,** because there is nothing in them to lose:

- One choice, made in one gesture, which the next one replaces: a role given and its last day, a
  switch, a language, an attribute of a person, how often a base takes a restore point, the logo,
  the order of a list.
- What is taken away by its name, once confirmed: whatever it has become is taken away.
- What its author alone sets: their own comment, their calendar's address, their pins.
