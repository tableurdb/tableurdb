# 0261 — A public link may be for signed-in people only

- Status: Accepted
- Date: 2026-12-28
- Extends: 0043 (the instance's rule for public links), 0254 (what a new row
  takes of its maker), 0259 (a link's author changes it)

## Context

A form or a list meant for the whole organisation had two ways to reach it. A
role on the base, given to everyone, shows the base to people who have only to
answer a question. A public link opens for whoever holds its address: it is
forwarded, and a form's answers say nobody's name but that of whoever made the
link. A password is shared as easily as the address, and names no one either.

## Decision

- **A link may be kept to the people signed in to the instance**
  (`signed_in_only`), whether it shows a view, a form or a whole base. They
  need no role there: the link still reads and writes with its author's rights,
  under their rules.
- **Who opens it is asked at every reading,** before the link's password, and
  of a file sent to its form too. A session answers, held to what the instance
  asks of anyone who works in it: a second factor, no maintenance. An API token
  does not, since it is a program's, not a person's.
- **An answer to such a form is written in the name of who sent it.** The
  change trail, "Created by" and a collaborator field that takes who adds the
  row name them; the last one only when they have a role on the base, as the
  field's rule says. The form tells them so before they answer. The answer's
  files are theirs, quota included.
- **The instance may ask it of every link:** "Only for signed-in people" joins
  the rule for public links (`publicLinks: signed_in`). The links that are not
  stop opening at once, and open again if the rule changes. The rule "Only with
  a password" still means a password: where anyone may sign up, signed in is
  anyone.
- **The link stays a way out.** Making it asks `publish`, and `data.export` for
  rows, as any other: the people it opens for may have no role on the base.

## Rejected

- **A setting of the form.** It would have left out views and bases, and put
  one question, who opens this link, in two places.
- **A list of people or groups on the link.** That is what roles and groups
  are for, and a second list to keep in step with them.
- **Naming the signed-in person on every link's answers.** Someone who opens a
  link open to anyone was not told that their name is kept.

## Consequences

- One migration: a column, false on every link there is, its constraint, and
  the links' trigger, which now follows it.
- In a frame, the browser sends the session's cookie to a site of the same
  domain only (`SameSite=Strict`): such a link embedded in a site of another
  domain asks to sign in without end. It is told in the guide.
- What reads a link takes a door (`LinkDoor`), which says who asks: a new way in
  that forgets to does not compile.
