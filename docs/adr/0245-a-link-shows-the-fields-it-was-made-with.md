# 0245 — A view's link shows no field added since, until someone says so

- Status: Accepted
- Date: 2026-12-27
- Extends: 0198 (a linked view is changed by who could make its link)

## Context

A view's public link shows the view as it is now, and a view shows every field
it does not hide. A field added to the table was therefore on each of its
links from that moment: "Salary", added for the team, was read by whoever held
an address sent months before. Nothing said so to whoever added it.

ADR 0198 has a linked view's hidden fields changed only by someone who could
have made the link. Adding a field did the same thing with the right to change
the table alone, without the right to publish.

## Decision

- **A link keeps the fields its table had when it was made**, and shows no
  other. The rest of the view is followed as before: its filter, its order,
  the fields it hides or shows again among those.
- **The sharing dialog names what waits**, link by link, and has it shown.
  Whoever may do so is whoever could have made the link: the permissions it
  asks, and no field or row rule on the table. Only the fields named on the
  screen are taken, not one added meanwhile.
- **A form that names its fields says what it asks**, and follows its list. A
  field the table requires is on every form, or no answer could be sent.
- **A link to a whole base shows the base as it is.** It was made for all of
  it, tables added since included.
- **The links there are go on showing what they show** on the day of the
  upgrade.

## Alternatives

- **Hide a new field in each linked view.** The members who use the view would
  lose the field too, and the first to show it again would publish it.
- **The date the link was made, against the field's.** A field put back from
  the trash is older than a link whose maker never saw it.
- **Ask when the field is added.** Whoever adds it may not be allowed to
  publish it, and an import or a program answers no question.

## Consequences

- A field added for the readers of a link asks for one more step.
- The change trail keeps who had a link show a field.
