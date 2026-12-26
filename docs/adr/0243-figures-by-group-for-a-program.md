# 0243 — A program asks for figures by group

- Status: Accepted
- Date: 2026-12-26
- Relates to: 0023 (exact numbers), 0110 (what a request may hold), 0131
  (reading rows and taking them out), 0152 (a pivot table on a dashboard),
  0208 (a list goes on from its last record), 0232 (what changed in a table)

## Context

The REST API and MCP gave records, one by one, and how many a request matches.
A question of how much, or of how many by state or by month, was answered by
reading every record and adding them up: a thousand a page for a program, and
for an assistant every one of them through the text it reads, where a sum is
then guessed rather than computed. The application answers the same question in
one statement, in its groups, its charts and its pivot tables.

## Decision

`GET /api/v1/tables/{tableId}/summary`, and the tool `summarize_records`.

- **Groups, figures, an order, in a query's own words.** `groupBy` names one or
  two fields, a date's with its period (`due:month`); `measures`, up to ten
  figures (`count_all,sum:amount`); `sort`, either, `-` before it for
  descending. Without `groupBy`, one group holds every record. An address holds
  the whole question, as a list's does.
- **Records are chosen as a list's are.** The same view, filter and search, the
  same time zone, and the same rights: the rows and the fields the caller
  reads, and no others. A field hidden from them is unknown, in a group, in a
  figure and in an order. It asks for the permission to take rows out, as every
  read of the API does.
- **Computed where the rows live**, in one statement for all the figures, on
  TableurDB's own tables and on a client's, each engine giving the same answer.
- **Exact.** A sum, a mean or an extreme of exact numbers is a decimal text,
  without the zeros its engine pads it with.
- **A page of groups, 1000 at most, and how many there are.** The order asked
  is followed by the groups' own, so that a page skips none and repeats none
  while the table stays as it is. What holds nothing comes last, whichever way.
- **A refusal teaches.** A figure a field does not take is answered with those
  it takes, an order with what may order: whoever writes the query by hand, an
  assistant included, has nothing else to learn from.
- **No median by group.** It would read each group's rows again. The whole
  table's is given.

A tool's `filter` may also be the group itself, not only a text that holds it:
models write one as readily as the other, and the second was refused.

## Consequences

- An assistant answers "how much by month" with one call, and with the
  figures the application shows.
- A summary read page by page while the table changes may count a record in two
  groups, or in none: each page is computed when it is asked.
- The figures are those of the application (`count_all`, `sum`, `latest`…): one
  added there is offered here, to the fields it fits.

## Alternatives

- **A body, by `POST`:** groups and figures as objects read better, but the
  address could no longer be tried from the API's page or kept by a tool that
  only reads.
- **Letting a program send SQL:** nothing would hold it to the rows and the
  fields its caller reads.
