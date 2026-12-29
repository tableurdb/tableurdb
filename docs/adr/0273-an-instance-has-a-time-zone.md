# 0273 — An instance has a time zone

- Status: Accepted
- Date: 2026-12-29
- Amends: 0233 (a rule that refuses a write reads the day in UTC), 0254 (the day
  a new row takes from a writer that names no zone)
- Relates to: 0072 (the instance's voice in its mail), 0086 (the settings a token
  may change)

## Context

A page reads the day in the zone of its browser. Where nobody's browser asks,
TableurDB read it in UTC: an automation's "today", the date a program's row was
given, the calendar a phone subscribes to, the hours of the instance's mail. In
Paris, what ran between midnight and two in summer was dated the day before,
in the row it wrote and in the mail it sent, and a reminder "due today" left a
day late. Only an automation on a schedule named a zone, and only for its hour:
its conditions and its dates were read in UTC all the same.

## Decision

- **One setting, `defaultTimeZone`,** beside the default language: an IANA zone,
  UTC until it is said. The administration API reads and changes it.
- **The browser that makes the first account gives it.** Whoever sets an instance
  up is mostly where it serves. An instance that is there already stays in UTC.
- **It is a last resort, never an override.** A field that keeps a zone of its
  own comes first, then the zone the caller names, then a schedule's for its
  automation, then the instance's. What a person reads on screen does not change.
- **An automation keeps one zone for all it does:** its conditions, the formulas
  of the rows it reads, the rows it makes, its scripts' and its imports'
  included, the hours of its texts. A button's
  condition is read where its presser is, as the page drew it.
- **A rule reads the day there, whoever asks:** the rows a role keeps to, those a
  field is shown on, the views a member may open, what a formula refuses. The zone
  a reader names shapes what they see, never what they may: a page and the write
  that follows it hold to the same rows.
- **An instant written in a date is the day it falls on** in that zone, `{{now}}`
  or a field's. Its first ten characters were taken, which are UTC's day. A day
  written in a date and time is its midnight there. What a call or a script gave
  is left as it was written: `2026-12-07T00:00:00+01:00` is the 7th for its
  sender, and stays it.
- **A text does not name the zone somebody chose,** a field's, a schedule's or
  the instance's, as a schedule's never did: "Your visit, 14:00" is read where it
  is due. In UTC, which nobody chose, the hour says so.
- **The instance's mail names how far from UTC its hours are,** "GMT+1" or
  "UTC+1" as the language writes it: its reader may be elsewhere.
- **Its daily and weekly digests leave at eight in the morning there,** Monday's
  for the week. They left at eight in UTC, the middle of the night in Los
  Angeles. The queue asks each hour, and sends on that one: one missed while the
  instance was down leaves once it is back.

## Consequences

- Changing the setting moves what the next runs read as today. Nothing already
  written is dated again.
- A read by the REST API, by MCP or by a webhook stays in UTC unless the caller
  names a zone: it is a contract, and a setting changed on a screen must not move
  what a program receives.
- A setting changed moves by some hours the rows a rule on "today" keeps, for
  everyone at once.

## Rejected

- **The zone of the server's machine.** A container's is UTC, and a restore
  elsewhere would change what a base does.
- **A zone for each base, or each account.** Nobody asked, and each automation
  would have to say whose it follows. A field, or a schedule, keeps its own.
