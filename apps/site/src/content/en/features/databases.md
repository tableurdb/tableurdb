---
title: Open the database you already run
name: Your existing databases
short: Read and edit PostgreSQL, MySQL, MariaDB, SQL Server and Oracle tables where they are.
order: 5
description: Open PostgreSQL, MySQL, MariaDB, SQL Server or Oracle tables as a spreadsheet. The rows stay where they are and your tables are never altered.
lede: People get a spreadsheet, your database keeps its rows. TableurDB does not change the definition of a table it finds there.
next:
  - { text: "Connect a database step by step", to: /docs/sources/ }
  - { text: "Next, automations and API", to: /features/automation/ }
---

![Orders read from a MySQL database, shown as a grid with the name of each customer.](shot:orders "A MySQL table. Its foreign key shows the customer's name.")

## Five engines

| Database   | From version |
| ---------- | ------------ |
| PostgreSQL | 13           |
| MySQL      | 8.0.16       |
| MariaDB    | 10.6         |
| SQL Server | 2017         |
| Oracle     | 19c          |

Filters, sorts, groups, formulas and charts run in that database. Where two
engines differ, [the guide](/docs/sources/) says so. On Oracle, tests run on
23ai only.

## Two people decide

Your database administrator creates an account with the rights you agree on,
and turns encryption on. A TableurDB administrator declares the connection and
chooses the tables. An account with administrator rights on the database is
refused.

![The connection to a MySQL database: its engine, host, database and account.](shot:source)

## Reading first, writing if you say so

Tables are read-only until the database grants the right to write and an
administrator turns it on, for changes, new rows and deletions apart. A change
is written only if the row still holds what the person saw.

## Add what is missing

People can add fields beside your columns, such as a note, a status or an
owner. They are kept apart, never in your tables. Rows can be reviewed and
signed too, even in a table that is read-only.

## When other programs write too

TableurDB can watch a table and show changes made elsewhere, then tell
automations and webhooks. Changes made by other programs are not in its
history: it records what goes through it.

If live queries are not welcome, it reads a copy refreshed as often as you say,
or a read replica.
