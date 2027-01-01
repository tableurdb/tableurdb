---
title: Let the table do the rest
name: Automations, API and assistants
short: React to a change, call other tools, and open the same rows to a program or an assistant you run.
order: 6
description: Automations, signed webhooks, a REST API with its OpenAPI document, an n8n node, and an MCP server for the assistant you run, under the same rights.
lede: A program follows the same rules as a person. It reads what its token may read, and what it changes is in the history.
next:
  - { text: "Read about webhooks", to: /docs/integrations/webhooks/ }
  - { text: "Try it on your machine", to: /install/ }
---

## Automations

Start when a row is added, changed, deleted or meets a condition, when a form
is sent, a button pressed, a webhook received, a figure passes a value, or at a
set time. Then write rows, send an email or a dashboard's figures, notify
people, post to Slack or Teams, or call an HTTPS address, with a key kept
sealed, and use what it answers. Wait until a client has answered, three days at
most, then remind them. Add conditions and loops, or a script if your
administrator allows them.

Try an automation before you switch it on: it says, step by step, what would
hold and what would fail. It writes nothing, sends nothing, and makes only the
calls that read. Each run is kept 30 days with how each of its steps went. One
that failed goes on from the step that stopped it.

An imported file starts none: its rows arrive in one go.

[How to run an automation](/docs/guide/#run-an-automation)

![An automation: when a sample's verdict changes, two people are told.](shot:automation)

## REST API

Each base has its own API and its OpenAPI 3.1 document. The page in the
application lists the fields and lets you try a request. Tokens reach only the
bases you name, for reading or for writing.

![The API page of a base: each field with its key, its type and an example.](shot:api)

## Webhooks

Tell another program when the rows and the fields you choose change. Each call is signed, following the Standard Webhooks convention.
Failed calls are tried again for a day, and can be sent again by hand, all at
once after an outage.

## n8n

A node for n8n signs in with OAuth, reads and writes records, and starts a
workflow when rows change. It is in the source repository, and is installed in
your n8n.

## An assistant you run

TableurDB has an MCP server: an assistant you choose can read and write rows,
with a token you give it and never more rights than yours. A token can be
read-only, or refuse deletions. TableurDB contains no AI model and calls none.

[How to connect one](/docs/assistants/)

## For whoever keeps it running

Health pages, Prometheus metrics, OpenTelemetry traces, logs to your collector,
and an administration API for your scripts. The
[documentation](/docs/operations/) covers each.
