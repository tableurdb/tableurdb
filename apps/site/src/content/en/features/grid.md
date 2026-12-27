---
title: A spreadsheet that reads the database
name: Grid, fields and formulas
short: Edit cells, filter, sort, group, and compute, on tables that hold real types. 31 kinds of field, 94 functions.
order: 1
description: Edit SQL tables in a grid with the keys you know. 31 kinds of field, links between tables, 94 formula functions, all computed by the database.
lede: Type in a cell, paste from a spreadsheet, fill a value down, undo. What you see is one query, run by the database that holds the rows.
next:
  - { text: "Next, views and dashboards", to: /features/views/ }
  - { text: "Read the guide", to: /docs/guide/ }
---

![A grid of water samples grouped by verdict: each sample, the day it was taken, and what was measured. One value above the limit stands out in red.](shot:grid "Samples grouped by verdict. A rule paints a value above 50 mg/L.")

## The keys you know

Move with the arrows, select a range and read its sum, copy and paste with a
spreadsheet, fill down, undo and redo. Freeze columns, colour rows, and paint
a cell when a condition is met.

If someone else changed a value while you were typing, your change is refused
and the cell shows what the row now holds. Nobody overwrites a value they
never saw.

## Fields with a type

A date is a date and an amount is a number, not a text that looks like one.
There are 31 kinds: text, number, date, duration, choice, person, file, web
address, place, rating, automatic number and more. A field can be required,
unique, or kept between two limits.

Changing a field's type shows first which values would be lost.

## Tables that point to each other

Link a sample to its site once, and show the site's name, count its samples,
or keep the highest value measured there. The link opens the row it names.

## Formulas run where the rows are

94 functions, checked as you write. The database computes them, so a filter or
a sort on a formula reads the whole table, not the rows on the screen.

[The 94 functions, each with an example](/docs/formulas/)

![A stock table where a formula ticks the products to reorder, and a rule paints their stock in yellow.](shot:formulas "The last column is a formula: the stock is under its reorder point.")

## Bring your files, take them back

Import CSV, TSV, JSON or Excel, or paste rows. TableurDB finds the types, lets
you match each column, and lists the lines it refused with the reason. A
workbook can become a base, one table for each sheet.

Any view goes back out as CSV, JSON or Excel. A whole base goes out as one
file, with its rows, links and attachments.

![The first step of an import: drop a file, give a link, or paste rows.](shot:import)
