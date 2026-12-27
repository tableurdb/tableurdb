---
title: A spreadsheet on the database you have
name: An existing SQL database
short: Give people a grid on the tables you already have, without moving the data.
order: 3
description: Let colleagues read and correct the tables of an existing SQL database in a grid, with rights by row and field, without moving data or writing screens.
lede: "The data is in a SQL database, and colleagues ask for exports. Give them a grid on the table itself, with the rights you choose."
next:
  - { text: "See the five databases", to: /features/databases/ }
  - { text: "Connect one step by step", to: /docs/sources/ }
---

![Orders of a MySQL database shown as a grid.](shot:orders)

## No more exports by email

Colleagues filter, sort and group the live table themselves. They save the
views they use, and export only what their rights allow.

## Corrections without a screen to write

Open one column for editing, such as a status, and leave the rest read-only.
TableurDB writes a change only if the row still holds what the person saw, and
records who made it.

## Notes beside the data

Add a comment, an owner or a review status next to your columns. Your tables
are not altered: these fields live in a schema of their own.

## Your rules still apply

The connection uses an account you create, with the rights you grant and an
encrypted connection. Constraints and triggers of the database do their work,
and their refusals are shown to the person.

![The form that declares a MySQL database.](shot:source)

## What to know

Changes made by your other programs are not in TableurDB's history. The size
of your tables and their indexes decide how fast a sort or a search is, as for
any other query.
