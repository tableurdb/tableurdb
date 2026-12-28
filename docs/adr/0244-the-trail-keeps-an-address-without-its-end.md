# 0244 — The change trail keeps an address without its end, and says so

- Status: Accepted; amended by 0250
- Date: 2026-12-27
- Amends: 0223
- Relates to: 0089 (putting a value back)

## Context

What follows the `?` of an address often is a key. The change trail left it
out of a webhook's address, and nothing said that it had: the page offered to
put the earlier address back, and put it back without its key, so that the
webhook went on, refused by the service it calls.

An automation's call had the other fault. Its headers are on the trail by
name alone (ADR 0223), while its address was kept whole, key included, for as
long as the trail is.

## Decision

- **One way for both.** The trail keeps an address up to its `?`, and `?…`
  after it when something followed. The database's trigger writes it so, as it
  does for the headers.
- **What cannot be given whole is not offered.** A webhook's address that was
  cut is shown and not put back. An automation's actions take the end of an
  address from the automation as it stands, for the same address, as they take
  a header's value; when it cannot be told, the page offers nothing.
- **The entries written before stay as they are.** The trail is not
  rewritten.

## Consequences

- A change of the end of an address alone is on the trail, by who and when,
  with nothing of what changed.
- An address may hold the values of a row after its `?`: that part is not on
  the trail either. The automation itself still shows it.

This takes the place of what ADR 0223 says of an address: that the trail
keeps it.
