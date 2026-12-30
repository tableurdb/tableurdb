# 0292 — A form is parted in sections, and asked by steps

- Status: Accepted
- Date: 2026-12-30

## Context

A form was one list of fields. Past a dozen, whoever answers sees a wall: nothing says
what the next questions are about, and leaving out the ten that concern companies alone
took the same condition ten times.

## Decision

- **A section is an item of the form's list,** beside its fields: a title, a text, both or
  neither, a condition. It heads the fields that follow it, until the next one. Its place
  is its place in the list, so that moving a field past it puts the field in it.
- **Its condition is theirs.** A section that is not shown asks none of its fields, which
  are then neither required nor written, and read as empty for the conditions that
  follow. The browser and the server decide it with the same function, as for a field.
- **A section may begin a step.** The visitor goes on once what the step asks is answered
  as the form wants it, and comes back freely. Everything is sent once, at the end: the
  server is told of no answer begun (0256), and checks them all together.
- **What the conditions read is what will be sent:** `12,000` typed in English is twelve
  thousand on the page as on the server, and what cannot be read yet is empty.
- **A section taken out by someone who does not see all its fields leaves them its
  condition,** or they would be asked of everybody.
- **Only what is shown makes a step.** One whose questions are all left out is not
  turned, and the count of steps follows the answers.
- **An answer refused at the end takes the visitor to its step.**
- **A field the table requires is always asked:** the section that holds it shows
  whatever its condition, which its settings say. One the form does not list is asked
  before the first section that may be hidden.

## Rejected

- **Jumps** ("if yes, go to step 4"). Two ways to leave a question out, one of which can
  loop or skip what is required. A condition on the section says the same, read in one
  place.
- **The sections in a list of their own, each naming its first field.** A field moved or
  deleted would take the section with it.
- **A page for each question.** Steps give it to whoever wants it, one section a field.
- **Sending each step as it is answered.** The server would hold answers nobody sent.

## Consequences

- A program that reads a form's settings finds items without `column` in `form.fields`.
  Forms made before have none.
- Fifty sections at the most.
- The dialog of a new row and a proposed change stay in one piece: they show the table's
  fields, not a form's.
