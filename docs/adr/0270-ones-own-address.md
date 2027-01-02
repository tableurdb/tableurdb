# 0270 — A person moves their own account to another address

- Status: Accepted
- Date: 2026-12-29
- Amends: 0165 (a listed address is not left while it is listed)
- Relates to: 0038 (a directory provisions accounts), 0044 (the domains a
  sign-up may use), 0058 (a sign-up proves its address), 0073 (the proof before
  a change), 0085 (a code by email), 0269 (the addresses of programs)

## Context

A name changes, a domain is replaced, someone signed up with the wrong mailbox.
Only an administrator could correct an account's address: they typed it without
its mailbox having proved anything, and in a small team the administrator is
often the person who waits. An address is what a reset link is mailed to, and
what an owner types to give a role: it cannot be a field one edits.

## Decision

- **A code mailed to the new address moves the account.** It is one more of the
  codes of ADR 0085: six digits, ten minutes, five guesses, one a minute and
  five an hour, counted whatever is given back. The address is kept with the
  code, and never asked again: what is confirmed is what was proved.
- **The proof is the one deleting one's account asks:** the password, the
  authenticator's code when there is one, a sign-in less than ten minutes old
  where neither says enough. A refused one counts toward the lock. It is taken
  once the mail may leave, for this code as for a second factor's: what proves
  once is not spent on a refusal.
- **An address that has an account is told so by mail, and to nobody else.** The
  page answers the same, as a sign-up does.
- **What the instance decides of addresses holds:** the domains a sign-up may
  use, the programs' own. An address `ADMIN_EMAILS` lists goes only to who is an
  administrator already, and is refused once the code is given, so that asking
  says nothing of the list.
- **The mailbox left behind is told, and the account no longer answers to it:**
  the links and codes mailed there end with the change, an administrator's
  correction included. A directory's change ends them too, and tells nobody.
- **An address `ADMIN_EMAILS` lists is not left while it is listed,** by the
  person, an administrator or a directory that moves the account, nor by whoever
  deletes it, the person included: free, it would make an administrator of
  whoever signs up with it. The operator takes it out first. Disabling the
  account, or a directory that removes or deactivates it, leaves the address
  with it, and is never refused for it.
- **An administrator still corrects any address** no directory keeps, and alone
  does where something else than the person's password finds the account: where
  it has none, where sign-in goes through a provider only, where a directory is
  connected, provisioned here or not yet, and where a SAML provider names people
  by an address alone. Moved away, the account would be made a second time at the
  next sign-in, and closing the second would leave the first open. So too where
  no mail is set up. The server says who changes it, and the page asks.

## Consequences

- Sessions, tokens, roles and second factors stay: the account is the same.
- A pending invitation stays with the address it was sent to.
- Someone let in from outside the instance's domains cannot move to another
  address outside them: an administrator does it.
- The sign-in trail says the address changed, by whom, never from what to what.
- An account that never signed in through an instance's other provider is made
  anew there if its provider names the address it left: the person's to know.
- Codes that take no guess any more are deleted within the hour or so after their
  own: one may hold the address of someone who has no account.

## Rejected

- **A link in the mail rather than a code.** Opened on another device, it asks
  for the session again; and a link followed by a mail filter confirms alone.
- **A code to the old address as well.** Its mailbox is often the one that was
  lost, and the password already says who asks.
- **Saying that an address is taken.** Anyone with an account would read, one
  address after the other, who has one here.
