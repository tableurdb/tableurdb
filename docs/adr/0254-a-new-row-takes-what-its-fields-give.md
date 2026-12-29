# 0254 — A new row takes what its fields give it

- Status: Accepted; amended by 0273
- Date: 2026-12-27
- Amends: 0141 (a field's rules on its values)

## Context

A field could hold a default value, a text, a number, a ticked box or an
option, through the API alone: its dialog had no control for it, and kept what
it found. The two values a new row most often needs could not be said at all:
the day it is made, and who makes it.

A default was also written where nobody looked. A field added with one filled
every row already in the table, in the same statement: no entry in the change
trail said that those rows had changed, nor who had changed them.

## Decision

- **A field's dialog sets its default**, for a text, a long text, a number, a
  checkbox and a single select, held to the field's own rules.
- **Three fields take a rule instead of a value:** a date the day the row is
  made (`today`), a date and time the instant (`now`), a collaborator the
  person who makes it (`me`). No other word is a default for them.
- **A value is the column's own default,** given by the database. **A rule is
  read by the application as it writes the row,** in one place for every way to
  make one: the grid, a form, an import, the API, MCP, an automation.
- **It is given only where nothing is said of the field.** A field said to be
  empty stays empty: a row duplicated, restored or brought in from a base's
  file keeps its blanks.
- **The day is read in the writer's time zone,** as a filter reads "today" on a
  date without a time, whatever zone the field's settings name; in UTC for a
  caller that has none, the API and an automation with no schedule.
- **`me` is the account the row is made under,** the one its "Created by" shows:
  an automation's author for the rows it makes. The visitor of a public form is
  nobody of the base, and the field stays empty. So does it for an account that
  has no role on the base.
- **It is the field's setting, not the writer's word.** It is given in a field
  its writer may only read, or not see; a rule of rows is then asked of the row
  as it is, so that whoever sees their own rows alone may add one.
- **A day its field refuses is not given** (one past its latest). The row is
  made without it, or refused where the field is required: a form then asks for
  that field, and the app fills the row before it is added, as for one that has
  no default.
- **A form no longer forces a required field that fills itself** on whoever
  answers it. It may still ask for it.
- **A field added with a default leaves the rows there as they are.** Its
  default is for the rows made after it.

## Consequences

- A window that fills a row before it is added opens on these values, and says
  that an instant is taken when the row is added.
- A program that counted on a new field's default to fill the rows there writes
  them itself: a change with an author.
- A field turned into another type loses a default its new type has no word for.

## Rejected

- **The column's default as an expression** (`CURRENT_DATE`). The database
  knows neither the writer's day nor who they are, and an import or a restored
  file would be dated of its own day.
- **A fixed day, or a person by name.** The day is wrong from the next one, and
  a person leaves; a row template (ADR 0228) holds either.
- **Filling the rows there, with an entry for each.** Adding a field would write
  every row of the table, sealed ones refused; changing a field in the rows one
  chooses does it on purpose.
- **A default on a client's table.** Its database gives its own.
