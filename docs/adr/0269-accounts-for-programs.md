# 0269 — An account for a program

- Status: Accepted
- Date: 2026-12-29
- Amends: 0079 (API tokens), 0126 (delegated administration), 0131 (one table
  of role assignments)

## Context

A token acts as whoever made it. A nightly import, a connector or an assistant
therefore ran on a person's rights: too wide, since the person holds more than
the job needs; under their name on the trail, where the job's rows and theirs
could not be told apart; and until they left, when their account was disabled
and the import stopped with it. The way round was an account made for the job,
with a mailbox and a password that somebody kept.

## Decision

- **A program is an account** (`users.program`), made by an administrator with
  a name and its first roles. It holds roles on bases and tables, belongs to
  groups, is under the rules of rows and fields, is reviewed and appears on the
  trail exactly as a person's account does: nothing that decides what an account
  reads or writes knows the difference.
- **What it may not do is refused at the few doors that lead there,** with
  `program_account`: it opens no session, so it signs in by no means, sets no
  password and is not acted as; it receives no mail; it holds no role of
  Administration; it owns no base or workspace and takes over nobody's. In a
  group that owns a base, it holds there what an editor does.
- **Its address is no mailbox:** `<name>-<mark>@programs.invalid`, a domain that
  exists nowhere. The column stays required and unique, an owner gives a role
  by that address, and a check of the database holds the two together. No person
  is given an address of that domain, by an administrator, a directory or a
  provider.
- **An administrator makes its tokens,** on its page, each shown once, limited
  to some bases, to reading or to not deleting as a person's are. The trail of
  sign-ins says who made them. A person's tokens stay their own: nobody else
  makes one.
- **The second factor asked of everyone is not asked of it,** nor is it disabled
  for not signing in. Where only administrators may create tokens, its tokens
  work: an administrator made them.

## Consequences

- It goes on when whoever set it up leaves. Disabling it stops all it does at
  once, and nothing else.
- An address given a role by an owner is a program's or is an invitation: a
  program has nobody to accept, and is in the base at once.
- It counts as no person in the instance's figures, as no owner a base or a
  workspace must keep, and as nobody who answers an access review.
- Whoever gives a program a role on a base trusts its administrators with it:
  they make its tokens, and could read with one what the program reads. The
  base's owners were told of the role, and the trail of sign-ins names who made
  each token.
- Ending password access, once sign-in moved to a provider, leaves its tokens:
  no password ever opened it.
- An instance that takes accounts from an identity provider makes its programs
  here: SCIM does not see them.

## Rejected

- **A token that belongs to a base,** with a role of its own. Every check would
  have learnt a second kind of holder, and a job that reads two bases would have
  needed two.
- **A token that outlives its maker.** Whose rights it holds once they are gone
  has no good answer.
- **Letting a program administer, or own a base.** A key kept in a job's settings
  would give away the instance, and no one would be there to answer for the
  base.
