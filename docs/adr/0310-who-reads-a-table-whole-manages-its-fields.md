# 0310 — Who reads a table whole manages its fields

- Status: Accepted
- Date: 2026-12-31
- Amends: [0131](0131-attributions.md) (a rule narrows what an attribution gives), [0211](0211-a-member-may-open-some-views.md) (so does a list of views)
- Relates to: [0016](0016-field-and-row-rules-in-the-engine.md) (field and row rules), [0128](0128-made-roles.md) (made roles), [0198](0198-changing-a-shared-view-or-webhook.md) (what a link shows is changed by who could make it)

## Context

A made role may give "Tables and fields" on a table, and a rule may keep part of that table from
the same person: some rows, some fields, all but a few views. The two did not go together. How a
field is worked out, which one names the rows, what an earlier version of it held decide what
everyone reads: other members, and whoever opens a link somebody else made. Someone was asked to
settle that for all without seeing what they settled.

Each way to change a field asked its own question of what the person could not see, and each new
one had to remember to.

## Decision

- **A rule that keeps rows, fields or views from someone keeps the table's fields from them too.**
  `schema.manage` is left out of what their role gives on that table (`effectiveTableRole`), so the
  server and the screens read the same answer: fields, circuits, locked views, the trash of the
  table's fields. A rule on the fields counts whatever it says of each: it hides those added
  after it.
- **The other tables are as before.** Someone who reads a table whole manages its fields, though a
  rule keeps them from part of a table it links to. A lookup or a rollup that they make names no
  field hidden from them there (`unknown_column`).
- **What others let out stays as they chose it.** Where somebody else's link, feed, dashboard,
  webhook or automation shows a field, counts it or filters on it, how it is worked out is changed by
  someone who could let the same out by the same way: who reads whole every field its values are
  drawn from, holds the export, and what that way asks (`publish` for a link, nothing more for a
  feed). A field that is drawn from what they may let out is theirs to change, wherever another
  table looks it up.
- **So is what reaches there without saying anything of the field:** one a table comes to require,
  which a form then asks, or to hold each value once, which a form's refusal then confirms; a rule
  of its rows (0233), whose refusal says what it reads to whoever answers a form; a state its rows
  are given by a circuit that is redrawn, or a field that a state comes to let be written, where a
  link has a row completed; the zone a day is read in, and the type of a field that somebody else's
  figure counts or groups by, since a date grouped by month tells each hour once it is a text; an
  option another takes the place of; and what an automation writes into a field, which whoever could
  not write it there, nor share it, does not settle.
- **A filter tells what it reads.** The rows that come and go by it answer a question on the field:
  whoever changes one that somebody else's filter reads could give its values too, not the rows
  alone.
- **One function says what a change writes,** for the change and for what is asked of it
  (`columnAsAsked`), and each setting of a field declares what it says of its values: one that is
  added does not compile until it does.
- **What comes back from the trash is asked the same:** a field or a table, with the links that lead
  to it, and a view or a dashboard whose links open again. One's own deletion is undone as it was
  done, unless somebody else changed what the base shares in between, by the change trail.
- **A calendar feed keeps the day it began with.** Where its view names none, it told the first date
  of the table, whichever that became. It takes the one its view names, else the one its calendar
  was drawn by when the address was made or the day last chosen, and tells nothing once that one is
  gone: a new address, or another choice, begins again with the day the calendar shows. So for the
  field that names its rows: once the one chosen is gone they go by their number, never by another
  field. Its view's filter, dates and title are changed, and its view brought back from the trash,
  by whoever sees the whole table and may export it (`view_fed`).
- **Nothing takes the place of a field deleted for good.** A calendar keeps the mark of its day and
  of its title, and a form whose only field it was keeps one, on its author's screen too: a form
  that names none asks them all.

## Consequences

- An owner, or anyone who may give access to the table, is never narrowed: nothing changes for the
  four roles, of which only the owner manages fields.
- A person who builds a table and must not see one of its fields has that field put in a table of
  its own, linked to this one, and kept from them there.
- Saving a field's window without changing how it is worked out is no change of it, nor is a type
  that takes every value as it is (a text made a long text).
- A webhook or a script given a whole row has all its table holds already: only what brings the
  values of other rows (a link, a lookup, a rollup), or comes back, is one more.
- A link that is over tells nobody anything, and is not asked about. Whoever made it chooses anew
  when they extend it, on the fields as they are that day.
- What stops by itself, a webhook that fails for days, is written in its maker's name and is no act
  of theirs: it does not keep someone from undoing their own deletion.
- The question is asked before the change is written, not under its lock: a link made in between is
  its maker's choice on the field as it was a moment earlier.
- A rule of rows given to somebody else may read a field whose formula, options or states change: it
  is not asked here. Whoever manages the fields reads the table whole, and could tell them.

## Rejected

- **A question at each way in.** It is what there was, and a list that long is never whole.
- **No rule for whoever manages fields,** as for whoever manages access. Rules that hold today
  would have opened, on the day of an upgrade, what they keep.
