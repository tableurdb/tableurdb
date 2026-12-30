# 0289 — An automation links rows, and names the one it makes

- Status: Accepted
- Date: 2026-12-30
- Extends: [0282](0282-a-calls-answer-goes-to-the-actions-after-it.md) (what an
  action gives those after it)

## Context

An automation filled the cells of a row and none of its fields of links. "When an order is
won, create its project, linked to it" could be written up to the comma. What was left was
a script, which an administrator must first allow, to do by the API what the action beside
it nearly did. And once a row was made, nothing after it could name it: no mail said where
it was, no other row led to it.

## Decision

- **"Create a row" and "Update the row" fill fields of links.** The rows written take the
  place of those the field led to, as the API's do; written empty, it leads to none. The
  write goes through the row service like any other: the author's rights on both sides,
  the rows the field offers, the statuses, the trail.
- **A text names a row by its identifier, or by its title.** `{{record_id}}` is the row
  the action is about; `{{client}}`, another field of links, gives its rows and not their
  names; a list, from a script or a call, gives each. A call that brings a client's name
  finds the client.
- **A title is read whole first, then as a list.** "Acme, Inc." is one client before it is
  two. Keys alone are read one by one, so that the comma of one cuts no other.
- **A link is never guessed.** A title that no row goes by fails the action, and so does
  one that several share; neither makes a row that nobody asked for. Written in other
  capitals it is found, unless a row is written exactly so.
- **Only rows its author reads and the field offers are looked for,** by title or by
  identifier. One they may not read is answered as one that does not exist.
- **The row an action makes is given to those after it:** `{{created_record_id}}` and
  `{{created_record_url}}`, the last one made. A second row can lead to the first. A field
  of the row that has such a name comes first. What a loop's row made ends with it.
- **A field of links is never emptied for want of that row.** Its creation failed and the
  run went on: a text writes nothing in its place, but a field of links would lose the
  rows it has. The action fails, and says which field.
- **It is kept as a call's answer is:** while a run waits, only where a text writes it;
  held for whom it ran as; and left out of the summary of the row that a call without a
  body sends.
- **A trial says which rows would be linked, by their titles,** and fails where a run
  would. It makes no row, and shows by its key what would come of one.

## Consequences

- An automation that finds a client by name reads the client's table once more. A table
  named by a formula of text is found so too; one named by a date, by identifier alone.
- In a client's table, a link is the key its own row holds: the fields that show it from
  the other side are not filled so.
- What names the row is its identifier and its address, none of its fields: a number it
  was given is read by an automation of its own table.

## Alternatives considered

- **Making the row a title does not find,** as some tools do: a slip of the pen would be a
  new client, found a month later.
- **Giving every field of the row made.** Each automation would then follow the fields of
  every table it writes to, when they are renamed or deleted. Left until it is asked for.
- **Naming each action's result by its place** (`{{2.id}}`): the texts would change when an
  action is moved.
