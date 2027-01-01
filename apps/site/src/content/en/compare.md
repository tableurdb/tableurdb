---
title: Is it the right tool?
name: Compared with other tools
description: "What TableurDB is next to a spreadsheet, a hosted base, another base you host and a database client, and when another tool suits better."
lede: "TableurDB sits between a spreadsheet and a database. Here is what it is next to the tools you may already know, and when one of them is the better choice."
next:
  - { text: "Try it on your machine", to: /install/ }
  - { text: "See what it does", to: /features/ }
---

## A spreadsheet

A spreadsheet is the better tool for a page of free calculations, where each
cell has its own formula, and for a file that one person keeps.

TableurDB is for a table several people share. A column has one type, and a
formula belongs to a whole column. Each person sees the rows and the fields
that are theirs. A change says who made it, when and why, and a row can be
reviewed, locked and signed.

A workbook comes in as a base, one table for each sheet, and any view goes
back out as Excel.

[Grid, fields and formulas](/features/grid/)

## A hosted base

A hosted service runs the base for you: there is nothing to install, and an
account is enough.

TableurDB has no such service. You run it on your own server, and the rows
stay there: each table you create is a real SQL table, which any PostgreSQL
tool can read. It is free, under the MIT licence, with no paid plan.

Coming from Airtable? A base is brought over with a token you give: its
tables, fields, rows and attached files come, up to 100,000 rows in all. The
filters of views and the calculations of rollups do not, and a report says so, as
it counts, field by field, any file left behind.

[Try and install](/install/)

## Another base you host

Other bases can be hosted too. Most are older than TableurDB, and more people
use them. Each made its choices. These are TableurDB's:

- A record you can answer for: who changed what, when and why, reviews you
  define, rows that lock, and signatures.
- Rights by row and by field, the same on the grid, on an export and through
  the API.
- The database you already run, opened where it is: PostgreSQL, MySQL,
  MariaDB, SQL Server or Oracle, with no change to the definition of a table it
  finds there.
- One version, under the MIT licence: no paid edition, and no feature held
  back.

[History, review and signature](/features/history/)

## A database client

A client is made for whoever administers a database: every table the account
may read, and SQL to write.

TableurDB is made for the colleagues who ask that person for exports. They get
a grid on the tables you choose, read-only until you say otherwise, with rights
by row and by field, and a record of who changed what. It does not replace the
client: in a database you connect, it never changes the definition of a table
it finds.

[Your existing databases](/features/databases/)

## When another tool suits better

- For free calculations on a page: a spreadsheet.
- When nobody can run a server: a hosted service. TableurDB has none.
- To work without a connection: TableurDB needs one.
- For a system that is certified, or audited by a third party: TableurDB is at
  version 0.x, and is neither.

[Security, and its limits](/security/)
