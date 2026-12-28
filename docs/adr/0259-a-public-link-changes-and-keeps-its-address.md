# 0259 — A public link changes, and keeps its address

- Status: Accepted
- Date: 2026-12-28
- Extends: 0043 (the instance's rule for public links), 0131 (every access has
  an end), 0245 (what a link shows)

## Context

A public link was made or revoked, and nothing between. To move its end by a
month, or to change a password too many people had, its maker revoked it and
sent another address to everyone who had the first, sites that frame it
included. Links were made to last as long as the instance allows, and their
passwords were never changed.

## Decision

- **Its password, its end, its copying and its sites change; its address does
  not.** What is not named stays as it is.
- **Its author alone changes it.** A link shows what its author reads. Someone
  else who took its password off, or had it live longer, could read through it
  what a rule keeps from them. They may still revoke it, which shows nothing to
  anyone. The author needs, that day, the permissions that making it asks.
- **Another password is asked of those who gave the last one.** The proof a
  visitor holds is of the password it was given for, and is worth nothing under
  another.
- **An end that has passed is moved too.** The link opens again. A revoked link
  never does.
- **The instance's rule holds**: no password taken off where links ask one, no
  end beyond the longest life, nothing changed where links are off.
- **The trail says when a link's password was given, and when it was taken
  off** (`password_changed_at`), never the password, even hashed. One change is
  one line, whatever it changes.
- **No API token changes a link**, as none makes one.

## Alternatives

- **Whoever may publish changes any link.** Simpler to say, and the way around
  a row rule described above.
- **Others may only tighten a link** (a password, a nearer end). Whoever sets a
  password knows it: on a link whose address they have, it opens to them.
- **Keep the proofs already given** until their time. Changing a password too
  many people have would then take half a day to do anything.

## Consequences

- One migration: a column, its constraint, and the triggers of links apart from
  those of the other accesses.
- Whoever has a protected link open during the upgrade types its password once
  more: the proofs of before are not of a password.
