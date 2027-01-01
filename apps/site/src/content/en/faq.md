---
title: Questions people ask
name: Questions and answers
description: "Is TableurDB free, is it hosted, where is the data, does it replace a spreadsheet, which databases work, is it ready for production? Short answers."
lede: Short answers. The documentation has the long ones.
next:
  - { text: "Read the documentation", to: /docs/ }
  - {
      text: "Ask another question",
      to: "https://github.com/tableurdb/tableurdb/issues",
    }
---

## Is it free?

Yes. TableurDB is open source under the MIT licence, for a company as for
anyone else. There is no paid version and no feature held back.

## Do you host it?

No. You install it on your own machine or server. There is no online service,
and no account to create with us.

## Can I install it without Docker?

Yes. [Podman](/docs/operations/with-podman/) runs the same Compose files.
On a Linux machine with systemd and no container engine, TableurDB runs as
a [service built from the release](/docs/operations/without-a-container/).
People use it in a browser, on any system.

## Where is my data?

In a PostgreSQL database that comes with TableurDB, or in your own database if
you connect one. Each table you create is a real SQL table.

## Does it replace a spreadsheet?

For a shared table with rows and columns, yes. For a page of free calculations,
where each cell has its own formula, a spreadsheet is still the better tool:
here, a formula belongs to a whole column.
[Next to the other tools you know](/compare/).

## Which databases can I connect?

PostgreSQL, MySQL, MariaDB, SQL Server and Oracle.
[From which versions](/features/databases/).

## Will it change my existing tables?

It never changes the definition of a table it finds. It changes rows only if
the database and an administrator both allow it.

## Is it ready for production?

It is young, at version 0.x. It is tested on each change, upgrades and restores
included, but no third party has audited it, and an update may ask you to do
something. Try it with your own data and make backups.

## How many rows can it hold?

The grid reads a table page by page, so its size does not have to fit in the
browser. Speed depends on your machine and your indexes. An import or an
export takes up to a million rows by default.

## Which languages does it speak?

English, French, German, Spanish and Portuguese. The documentation is in
English.

## Does it work on a phone?

Yes, in the browser: navigation folds, and a table can be read as cards. It
needs a connection. There is no application to install.

## Is it accessible?

The grid, forms and panels work from the keyboard, and automatic checks of WCAG
2.2 AA run on the main screens. [What we know of the limits](/docs/accessibility/).

## Can I leave?

Yes. Export any view as CSV, JSON or Excel, or a whole base as one file. Your
tables are also readable with any PostgreSQL tool.

## Who makes it?

Issa Sanogo, with the source code, its decisions and its known limits in the
open [on GitHub](https://github.com/tableurdb/tableurdb).
