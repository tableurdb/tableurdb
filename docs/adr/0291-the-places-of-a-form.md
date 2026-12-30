# 0291 — A form takes so many answers, or one from each person

- Status: Accepted
- Date: 2026-12-30
- Extends: [0261](0261-a-public-link-for-signed-in-people.md) (a link for signed-in
  people)

## Context

A form's maker could say between which dates it takes answers, and nothing else. A
workshop has twenty places, a vote one ballot for each person: the maker watched the
table, closed the link by hand, and wrote to those who came too late. Nothing kept what a
form had taken either: the change trail names the link, but is purged, and says nothing
of a row that was deleted since.

## Decision

- **Two settings of the form:** how many answers its links take, all of them together
  (1 to 10,000), and one answer from each person. Both hold for whoever adds a row
  through a link. Rows that people of the base add in the app, and those a link
  completes, take no place.
- **Every answer a link takes is noted,** in a table of its own (`form_answers`): the
  form, its row, and who answered where the link asks it. It is noted without a limit
  too, so that one set later counts what was taken before. Those of before this version
  are read once in the change trail.
- **They are counted in the write itself,** under a lock of the form's own, held until
  the row is written: two people who send the last answer at once are not both taken. A
  form without a limit takes no lock. An answer sent twice under one key (a reply lost)
  is known first, and keeps the place it had.
- **A row deleted gives its place back,** and takes it again if it is put back: the
  places are those of the rows there are. A client's table is not asked for its rows; an
  answer that its database refused takes none.
- **One from each person asks who they are.** The form's links then open for signed-in
  people alone, those made before too, and each answer carries the name of who sent it.
- **The link says why:** full, or answered already. It says so before a file is sent, and
  offers none of the rows of a linked table. An answer begun is kept when the form is
  full, since a place may come back.
- **How many are taken is read by whoever may change the form,** beside the setting.

## Rejected

- **Knowing a person by a cookie, or by their address.** The first is cleared in one
  gesture; the second shuts out the forty people of one office. Either would say "one
  answer from each person" of something else.
- **A closed form when the number is reached, rather than one that counts.** Somebody who
  gives up a place would leave it empty until the maker opens the form again.
- **Counting the rows the table holds.** A table has rows its form did not bring, and
  several forms.
- **Asking it on the link.** 0261 left "who opens this link" to the link alone. It still
  is there: this asks something else, one answer from each, of which signing in is what
  it takes. The sharing dialog says so in the place of the choice.

## Consequences

- One migration: the table, and one reading of the trails.
- In a frame, a form that takes one answer from each person works in a site of the
  instance's own domain only, as any link for signed-in people (0261).
- An instance whose rule for links is "Only for signed-in people" still asks it of each
  link: the form's setting, which may be taken off, does not stand for it.
- A copy of a form, or of its base, begins with no answer taken.
- An account erased leaves its answers their places, without its name.
