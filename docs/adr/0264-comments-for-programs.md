# 0264 — A program reads and writes what is said of a row

- Status: Accepted
- Date: 2026-12-28
- Extends: 0040 (the MCP server), 0248 (what is said of a cell)
- Relates to: 0131 (what leaves through a token), 0257 (who follows a row)

## Context

The work on a row is talked over in its comments. A webhook told of them
(`comment`, `comment_resolved`), and nothing could answer: a ticket kept in
another tool and its row held two conversations, and an assistant that read a
row did not know what had been said of it.

## Decision

- **The REST API lists a row's comments, adds one, and resolves a thread;** the
  MCP server has a tool for each. A comment carries the names the webhook gives
  it already (`id`, `replyTo`, `field`, `text`), with who wrote it and when.
- **A program comments in the name of its token's account.** It takes the right
  to comment on the row, and a token that writes. A comment on a field is read
  and answered by whoever is shown that field on that row, as on the page.
- **Reading them is an extraction,** as reading the row is (ADR 0131): it takes
  the right to export.
- **The same people are told, by the same code:** those it names, those who
  spoke in the thread, those who follow the row. One function writes a comment,
  whoever asks for it.
- **The event says `source: api`,** where a comment of the page says `web`: a
  program told of comments leaves its own aside, and does not answer itself.
- **A deleted comment is not listed.** The page keeps its place in the thread;
  a program would only have an empty text to skip.

## Consequences

- An assistant may tell people something. The tool says to write only what its
  person asked for, and a read-only token is not offered it.
- Changing or deleting a comment stays on the page: its author's own act, that
  no integration has asked for.

## Rejected

- **An author named by the program** ("on behalf of"). A comment would say that
  someone wrote what they did not.
- **The comments within each record of a list.** Every read would pay for them,
  and few want them.
