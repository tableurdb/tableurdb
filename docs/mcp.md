# Connecting an AI (MCP)

An assistant that speaks the [Model Context
Protocol](https://modelcontextprotocol.io) can read and write the rows of
an instance, with the access you give it. TableurDB holds no model and calls
none (ADR 0040): the assistant is yours, and comes to the instance.

Two ways: the address alone, for an assistant that signs you in by itself, or a token
you make and hand to it.

## By its address alone

Give the assistant `https://<instance>/mcp` and nothing else. It opens the instance in
your browser, where you sign in, choose the bases it reaches, and whether it only
reads. No token is copied, and it renews its access by itself until the longest the
instance lets a token live.

An administrator first allows the host the assistant introduces itself from, once for
everyone: Administration, Connections, Applications, **Applications that introduce
themselves**.

| Assistant          | Host                                                     | What to give it                                                               |
| ------------------ | -------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Claude Code        | `claude.ai`                                              | the two commands below                                                        |
| Claude, on the web | `claude.ai`                                              | the address, as a custom connector; the instance must be reachable from there |
| Visual Studio Code | `vscode.dev`                                             | the address, with **MCP: Add Server**                                         |
| Another            | the host of its client id, which its documentation gives | the address                                                                   |

```bash
claude mcp add --transport http tableurdb https://grid.example.org/mcp
claude mcp login tableurdb
```

The access is among your tokens (Account settings), named after the assistant: revoke
it there. How it works, for whoever writes one:
[Applications (OAuth)](integrations/oauth.md).

## With a token

### 1. Make it

Account settings, **API tokens**: a name, how many days it lives, the
bases it reaches. It is shown once.

- **Read only** is ticked. Leave it so until you know how your assistant
  uses its tools.
- Without it, the token writes. It deletes rows only if **Allow deleting
  rows** is ticked as well.
- A token never does more than you may: your roles, and the rules on
  fields and rows, hold for it as they do for you.

An administrator can keep tokens to administrators: Administration, Policy,
**Who can create API tokens**. The tokens others made stop working while it
is so.

For an assistant or a job that several people rely on, make it an account of
its own: an administrator, in Administration, Accounts, **Add a program**. It
holds the roles you give it and no more, signs its changes with its own name,
and goes on when the person who set it up leaves.

### 2. Tell the assistant

The address is `https://<instance>/mcp` (Streamable HTTP). In the
application, a base's menu, **API and documentation**, **MCP (AI)** gives
the lines below with your instance's address in them.

For Claude Code:

```bash
claude mcp add --transport http tableurdb https://grid.example.org/mcp \
  --header "Authorization: Bearer tableurdb_…"
```

For Cursor, and other clients whose file takes an address:

```json
{
  "mcpServers": {
    "tableurdb": {
      "url": "https://grid.example.org/mcp",
      "headers": { "Authorization": "Bearer tableurdb_…" }
    }
  }
}
```

For Claude Desktop, and other clients that only start a program,
`mcp-remote` connects the two. It needs Node.js on the assistant's machine:

```json
{
  "mcpServers": {
    "tableurdb": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "https://grid.example.org/mcp",
        "--header",
        "Authorization:${AUTHORIZATION}"
      ],
      "env": { "AUTHORIZATION": "Bearer tableurdb_…" }
    }
  }
}
```

A model you run yourself (Ollama, for one) is reached the same way, through
the client you run it with.

## If the instance made its own certificate

The assistant refuses the connection ("self-signed certificate in
certificate chain") until it knows the instance's authority (ADR 0029).
Download `https://<instance>/tls/authority.crt`, then start the assistant
with `NODE_EXTRA_CA_CERTS=/path/authority.crt`, add that variable to `env`
in the last file above, or put the authority in the system's own store.

## What it can do

| Tool                      | Does                                                    | Over REST                                |
| ------------------------- | ------------------------------------------------------- | ---------------------------------------- |
| `list_bases`              | The bases the token reaches, with its role on each      | `GET /api/v1/bases`                      |
| `list_tables`             | A base's tables, their fields and their views           | `GET /api/v1/bases/:baseId/tables`       |
| `get_openapi`             | A base's OpenAPI 3.1 document                           | `GET /api/v1/bases/:baseId/openapi.json` |
| `list_records`            | A page of rows, through a view, a filter, a sort, words | `GET /api/v1/tables/:tableId/records`    |
| `get_record`              | One row                                                 | `GET …/records/:id`                      |
| `summarize_records`       | Counts, sums, means and extremes, by group              | `GET /api/v1/tables/:tableId/summary`    |
| `list_changes`            | What changed in a table since a place, for a kept copy  | `GET /api/v1/tables/:tableId/changes`    |
| `list_comments`           | What people said of a row, by thread                    | `GET …/records/:id/comments`             |
| `create_records`          | Up to 100 rows                                          | `POST …/records`                         |
| `update_records`          | Up to 100 rows, each by its id                          | `PATCH …/records`                        |
| `update_matching_records` | Up to 1000 rows a filter matches, their number given    | `POST …/records/matching/update`         |
| `save_records`            | Up to 100 rows, each found by a key field or created    | `POST …/records/by-key`                  |
| `transition_record`       | One step of a row's status circuit                      | `POST …/records/:id/transition`          |
| `undo_change`             | One write it made, taken back whole                     | `POST …/changes/:change/undo`            |
| `add_comment`             | A comment on a row, on one of its fields, or an answer  | `POST …/records/:id/comments`            |
| `resolve_comment`         | A thread resolved, or opened again                      | `POST …/comments/:id/resolve`            |
| `delete_records`          | Up to 100 rows by id                                    | `DELETE …/records`                       |
| `delete_matching_records` | Up to 1000 rows a filter matches, their number given    | `POST …/records/matching/delete`         |

`list_tables` names the views of each table your roles open, and what each is
for where someone wrote it. A view's id, given as `view` to `list_records`,
reads the rows its filter keeps, in its order.

A page of `list_records` says in `next` what to send as `after` for the one
that follows, and null after the last. Read without a sort, a table loses no
row between two pages when others are deleted meanwhile. With a sort, or by groups,
it may: a program that must miss none reads without either.

`summarize_records` answers how many and how much, by state, by month, by
client or in all: the instance computes it over every row that matches, where
an assistant would read them all and add them up itself. It takes the view, the
filter and the words `list_records` takes, and counts the rows and the fields
your roles let you read.

To know which record it was, `list_records` keeps the first ones of each group,
with `groupBy` and `perGroup`: the last order of every client, the three latest
notes of each case. They come by pages, as any list does.

`list_changes` is for keeping a copy of a table. Called without `since`, it
gives the place of now; after a whole read, each call from the `next` of the
one before gives the rows added or changed, as they are now, and the ids of
those gone. It is refused to a token that reads some rows of the table only,
and on a client's table.

`update_matching_records` and `delete_matching_records` write every row a view,
a filter or words match, without reading them first: give the same values to
all, or move them all to the trash. The assistant counts them before
(`summarize_records`, the same filter), tells you how many, and sends that
number as `expected`. When another number matches by then, nothing is written,
and the refusal says how many do. The answer gives their `count`, not their ids,
and one `undo_change` takes the whole back.

`undo_change` takes back one of the assistant's own writes. Each write answers
a `change`; given back, the rows it changed take their values back, those it
created go to the trash, and those it deleted come back. It is done whole or
not at all, and refused once someone has changed what the write left: their
work is never lost to it. A step of a circuit, and a client's table, are not
undone this way.

`list_comments` and `add_comment` read and write what is said of a row, or of
one of its fields: an assistant answers where people already talk. A comment
is in your name, and tells those it names, those who spoke in the thread and
those who follow the row, as if you had written it on the page. The files a
comment carries are named; none is sent this way.

A read-only token is offered the first eight. One that may not delete is
offered all but the last two.

A write goes the way the grid's does: it is refused on a locked or signed
row, recorded on the trail under your name, and seen at once by whoever has
the table open. A step that asks for a signature is taken in the
application, since a token proves nothing of who holds it.

Nothing but rows and what is said of them is written: tables, fields, views, members, settings and
Administration are out of reach, and so is SQL.

## When something is refused

The refusal gives the assistant what it needs to correct itself: a filter
that is not one is answered with the shape it should have, a field with the
operators it takes, a step with those that are open.

A tool that fails answers HTTP 200 with `isError: true` and a JSON text:
`code`, `error` and, where there is more to say, `detail`. A batch refused for
one of its records says which in `record`, its place from 0. A tool the token
is not offered is a JSON-RPC error, `-32602`.

| Answer                | What it means                                                                                                                              |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 401 `unauthenticated` | The token is wrong, revoked or past its days, or tokens are kept to administrators. A session cookie and an `tdba_…` token are refused too |
| 405                   | The client opened the address with `GET`: it is set to the older SSE transport, and wants Streamable HTTP                                  |
| 429                   | More requests in a minute from one address than the instance takes, REST included: 600, unless an administrator changed it                 |

## Before you give it personal data

What the assistant reads goes to the model it runs on. Keep the model on
your own network for rows that must not leave it, give the token only the
bases it needs, and let your client ask you before each write.
