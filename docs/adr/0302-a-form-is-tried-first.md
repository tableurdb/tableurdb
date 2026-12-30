# 0302 — A form is tried before it is sent

- Status: Accepted
- Date: 2026-12-30
- Extends: 0136, 0291, 0293

## Context

A form has steps, conditions, limits and several endings. To see whether they hold, its
maker filled it in and sent it: a row to delete, a number gone, a mail to the team, a call to
the supplier's service. Nor is the form of the app the one a visitor sees: it asks for the
people of the base, and its links offer more of a row than its name.

## Decision

- **"Try this form", beside it, opens the page its visitors see,** drawn by the same code: the
  fields a link gives and no other, its steps, its limits, what it says at the end. It reads
  the settings of the screen, saved yet or not, and follows them as they change.
- **An answer is written as any other, then taken back.** It goes through the same checks,
  those of the database with them: a value another row holds, a rule of the table, the
  maker's own rules. The transaction is then undone: no row, no line in the trail, no place
  taken, no webhook and no automation, which all live in that transaction (ADR 0125).
- **It draws no number.** One drawn is never given back, and five trials would have left five
  holes. The next one is read, so that a rule on the number of rows says what it would say,
  and read again if a row that stays has just taken it.
- **It is the form a link made now would show.** A link sent before may show less, one that
  someone else made may show other fields: each link has its maker's rights. The rows a field
  offers are looked for by their names alone, as a visitor's are.
- **It is written as its visitors' would be.** An answer to a public form is its maker's row.
  Where the form takes one answer from each person, the row belongs to whoever answers: the
  one tried is nobody's, so that a rule "their own rows" refuses it as it would refuse theirs.
- **Its end is said, and not gone to.** An address is written out. What only a row has, its
  identifier and its numbers, stays between braces.
- **What closes the form holds back no trial:** its dates, its places. The page says that its
  link takes no answer now.
- **It is for whoever may set the form and add its rows,** by `catalog.formToTry` and
  `catalog.tryAnswer`, and `catalog.tryLinkRows` for the rows a field offers. It tells them
  nothing that a row they would add does not.

## On a client's table

The trial stops before the client's database. Its numbers, its triggers and its locks are not
ours to use for nothing. What the form asks and what each field takes is checked. What is
read on a row once written is not: the rules of that database, and the rule that says which
rows its maker may write. The page says so.

## Rejected

- **A trial by the form's link.** Whoever holds the link could have asked, leaving no trace,
  whether a value is taken.
- **Checking without writing.** The rules of the database would have been left out, or written
  a second time.
- **A row marked as a trial.** It would have had to be kept out of every count, view, export
  and automation, and deleted one day.

## Consequences

- A link kept to signed-in people by its own setting, and not by the form's, is tried as a
  public one.
- A file given to a trial is kept as any file no row has: it goes with those (ADR 0136).
