# 0293 — A form ends as it was answered

- Status: Accepted
- Date: 2026-12-30

## Context

A form said one thing to everyone once it was answered, and led everyone to one address.
Someone whose file is incomplete read the same thanks as someone whose place is booked.

## Decision

- **A form has endings beside its own message:** each a condition on the answers, a
  message and an address. The first whose condition is met is said. No one's is met: the
  form's own message is said, as before.
- **An ending stands alone.** It takes neither the message nor the address of the form: one
  without an address leads nowhere, which is often why it is there.
- **The server chooses it,** once the answer is written, and sends that one. The page of a
  public link holds none of the others, which may say who is refused and why.
- **An ending that cannot be read as it was written is never said:** one without a
  condition, or whose condition names a field the form or its link does not ask, or that
  was deleted, or holds a part without a value, or that its field's new type does not
  take. While such a field is in the trash or hidden from a reader, a mark stands in its
  place, so that what is left is not read as the whole. A condition of a field in that state is left out and the field shown, since
  a question too many costs little; an ending said to the wrong person costs more. The
  settings say it under the ending.
- **What was asked and then hidden reads as empty,** as for the form's other conditions.

## Rejected

- **A text with conditions inside** (`{{#if …}}`). A language to learn, and one address for
  all.
- **Choosing it in the page.** Every ending would be sent to every visitor.
- **An automation that answers.** It runs after the page has said thank you.

## Consequences

- Twenty endings at the most.
- The conditions of a form are kept in three places (its fields, its sections, its
  endings). What renames an option or forgets a field goes through one function,
  `withFormConditions`.
