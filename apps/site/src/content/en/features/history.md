---
title: Every change, with who made it and when
name: History, review and signature
short: Who changed what, when and why. Reviews you define, rows that lock, signatures that stay.
order: 3
description: A row's history says who changed what, when and through what. Define a review, lock rows, sign them with a password, and put an earlier value back.
lede: "Six months later, someone asks why this value is 18.6 and not 16.8. Open the row: the answer is there."
next:
  - { text: "Next, access and sharing", to: /features/access/ }
  - { text: "What protects an instance", to: /security/ }
---

## A history nobody edits

Each entry says who changed what, when, and through what: a person, the API,
an import or an automation. A field can require a reason for each change, kept
with it.

Putting an earlier value back writes a new change. The history itself is only
ever added to. The application's own database account cannot rewrite it.

![The history of a signed sample: created, corrected from 16.8 to 18.6 with the reason, submitted, locked, then signed.](shot:history "One sample, from its creation to its signature.")

## A review you define

A table has a circuit: the states a row goes through, and the steps between
them. For each step, choose who may take it and what it asks for: fields filled
in, a reason, a different person, a signature.

Start from one of three circuits (compliance, simple review, dual approval)
and change it as you need.

![The circuit of a table: four states, what each allows, and the first of the steps between them.](shot:circuit)

## Rows that lock, signatures that stay

A sealed row refuses changes, from the grid, a file or the API. Signing asks
for the password again. The signature stays on the row, with who signed, when,
and what they meant by it.

## Undo a deletion

Rows, fields, tables, views, dashboards and bases go to a trash, for 30 days or
as long as your administrator decides. They come back with their links and their
data.

## What it does not claim

This is a tool to keep a record. It is not a certification, and it does not
make an organisation compliant by itself. No third party has audited it.
