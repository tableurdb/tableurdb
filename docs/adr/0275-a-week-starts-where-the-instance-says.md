# 0275 — A week starts on the day the instance says

- Status: Accepted
- Date: 2026-12-29
- Relates to: 0273 (an instance has a time zone), 0086 (the settings a token may
  change)

## Context

A week started on a Monday everywhere TableurDB cuts one: "this week" in a
condition, a chart's groups, the page of a calendar. Much of the world starts it on
a Sunday, and part of it on a Saturday. There, a Sunday's orders were counted with
the week that ended, and the calendar on the screen was not the one on the wall. The
small calendar a date is picked from followed the language of the reader, so that
two calendars of one page could disagree.

## Decision

- **One setting, `weekStart`,** beside the time zone: `monday`, `sunday` or
  `saturday`. Monday until another is said: an instance that is there already
  changes nothing.
- **It holds for everyone and through every door:** conditions, charts and groups
  by week, `IS_SAME(…, "week")`, calendars, public links, the calendar a date is
  picked from; the REST API and MCP too. An account does not choose its own: a
  figure two people look at is one figure.
- **A week is named by its first day,** as before: `2026-02-22` where it was
  `2026-02-23`.
- **`WEEKNUM` stays the ISO number,** whose weeks start on a Monday by definition,
  and `WEEKDAY` its place from Sunday. `WORKDAY` counts from Monday to Friday.
- **The day's place in its week is moved, never the date.** A date moved by two days
  before it is cut would leave the calendar of an engine on its last days, 31
  December 9999, which rows hold to say "no end". Only PostgreSQL, whose calendar
  goes further, moves the date.

## Consequences

- Changing the setting moves what "this week" keeps and how charts are cut, for
  everyone, at the next read by the server. A page already open may draw its
  calendars from the former day until it is loaded again. Nothing stored changes.
- A program that reads sums by week by the API sees them cut elsewhere once an
  administrator changes it. 0273 keeps the API in UTC because each screen has a zone
  of its own, and none is the instance's: here all of them agree, and an answer that
  did not would contradict the page beside it. `GET /settings` says which day it is.
- A rule of rows on "this week" follows it, whoever asks.

## Rejected

- **The reader's language.** `en-US` is what many browsers say wherever they are,
  and a chart would be cut two ways for two members of one team.
- **A choice for each view or each base.** Two charts side by side would count
  different weeks under one name.
- **The seven days.** Three cover the calendars in use; another is one word more in
  a list the day someone asks.
