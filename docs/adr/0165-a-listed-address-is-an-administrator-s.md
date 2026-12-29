# 0165 — An address ADMIN_EMAILS lists is an administrator's

- Status: Accepted; amended by 0270
- Date: 2026-11-30
- Amends: 0050 (`ADMIN_EMAILS` beside what Administration gives), 0126
  (the addresses an account manager gives)
- Relates to: 0038 (provisioning), 0083 (the environment wins), 0086 (a
  token makes no administrator), 0131 (attributions), 0164 (a proved
  address)

## Context

`ADMIN_EMAILS` names administrators by their address. A sign-up and a
first sign-on gave the role with the address, once proved. Four other
ways to give an address did not look at the list: an account made or
corrected in Administration, a file of people, the administration API and
provisioning. The next start did, and gave the role.

So an account manager, who may give no role, could give a listed address
to an account they can sign in as, and wait for a restart. An account
given such an address by an administrator stayed within their reach
until then. The role given at a start was not on the sign-in trail, and a
role an administrator had taken away came back at each one.

## Decision

1. **To give a listed address is to give the role.** Only who may make an
   administrator there gives one: in Administration, whoever holds
   `access.grant`. An account manager, the administration API, whose
   tokens give no proof, and a file of people, which makes no
   administrator, are refused (`administrator_address`).
2. **The role comes with the address, at once,** also from provisioning,
   whose provider vouches for the addresses it gives. A start still gives
   it to accounts that had their address before it was listed.
3. **It stays while the address is listed.** Taking it away is refused
   (`set_by_environment`), as for any setting the environment holds.
   Nothing else protects the account: it can be disabled, deleted, or
   given another address.
4. **Each role given this way is on the sign-in trail**, once, however
   many processes start together: by whoever gave the address, or by the
   environment at a start.

## Consequences

- **Breaking.** To take administration from someone listed, the operator
  takes the address out of `ADMIN_EMAILS` and restarts, or an
  administrator changes the account's address; then the role can go. A
  script that makes accounts through the administration API is refused a
  listed address.
- A refusal tells an account manager that an address is listed. They
  already see who the administrators are.

## Rejected

- **Reading the list only when the instance is empty.** It is also how an
  operator brings an administrator back, or names one from a
  configuration file.
- **Refusing a listed address to everyone but a start.** An administrator
  may make another, and would have to leave Administration to do it.
- **Keeping the role for the next start, and listed accounts out of an
  account manager's reach until then.** Every act on an account would
  have to ask, and one forgotten would give the role.
