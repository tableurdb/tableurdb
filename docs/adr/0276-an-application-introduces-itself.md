# 0276 — An application introduces itself, from a host an administrator allows

- Status: Accepted
- Date: 2026-12-29
- Amends: 0094, 0098
- Relates to: 0040 (MCP), 0092 (where the instance may call)

## Context

ADR 0094 lets an application ask a person for access once an administrator
registered it: a name, the addresses it comes back to, an id and a secret to copy.
ADR 0098 added the document that says where the addresses are, and left an
application that registers itself for the day a need showed.

Assistants are that need. A person gives theirs the address of the MCP endpoint and
expects a page to open, where they sign in and choose. Three things stood in the way:

- The endpoint refused a call without a token and did not say whom to ask
  (RFC 9728, which the protocol requires): an assistant knew the address and could go
  no further.
- An assistant that runs on a person's machine waits for the answer on the port it
  found free, and the address had to be registered with its port.
- It has no secret to be given. What it can do is publish what it is: a document at
  an HTTPS address, which is its client id (OAuth Client ID Metadata Document). The
  protocol prefers it to registration, which it now deprecates.

## Decision

- **An administrator allows hosts, not applications:** `applicationHosts`, empty by
  default. An application whose id is an address on one of them may ask people for
  access. What 0094 holds to stays: nobody asks before an administrator named what is
  trusted.
- **The document is read when a person is asked,** never before they signed in, over
  HTTPS on the public network, bounded in size and time, and kept five minutes. Its id
  must be its address, character for character; a proof other than none, a name that
  could mislead, or no address to come back to is refused.
- **Such an application holds no secret.** What binds a code to it is its verifier
  (PKCE, required since 0094); its renewal works once, and given twice ends the
  grant.
- **The page says who asks and where the answer goes:** the host the application
  introduced itself from and, when the answer goes to a program on the person's
  computer, that they should allow it only if they have just started it. Any program
  of that computer can wait there: the instance cannot tell them apart.
- **It keeps its place in the list** once somebody allowed it. An administrator
  revokes it as any other, and can let it ask again; taking its host out of the list
  ends what was granted to all of that host's, codes not exchanged yet included. A
  grant is given under the application's lock, its host read then: none slips past an
  administrator who ends them.
- **A stranger learns nothing of it.** Its id is an address anyone knows. The grant's
  addresses answer one unknown here as they answer a wrong code, and a request that
  cannot be served is told to the person, on the page, rather than sent back to the
  application before anyone signed in.
- **The endpoint says whom to ask:** its 401 names
  `/.well-known/oauth-protected-resource/mcp`. The answers of the grant say whose they
  are (`iss`, RFC 9207), and an access asked for another instance's address is refused
  (`resource`, RFC 8707).
- **An address on the machine's own loopback is matched without its port,** for a
  registered application too (RFC 8252, section 7.3).
- **The consent page asks about deletion.** "Read only" unticked used to give the
  right to delete rows without saying so; it is now a choice of its own, off at first,
  as for a token made by hand. A token kept from deleting rows does not delete what
  holds them either: a field, a table, a base, a restore point, the trash.

## Consequences

- An instance that allows no host says all the same that an application may introduce
  itself: the page then opens and names the host its administrator would allow. Told
  otherwise, the protocol's own client stops on an error that names nothing.
- The instance calls the hosts named here and no other, with the address of the
  application and nothing of the person or the bases.
- An application on a private network, or on a port of its own, is registered with a
  secret as before.
- One token opens the REST API and the MCP endpoint, within the bases, the rights and
  the time the person gave. An access asked for one of the two is not kept from the
  other.

## Rejected

- **Letting any host in.** The page would name an application nobody vouched for, and
  its name is its own to choose. A list of hosts costs an administrator one line.
- **Dynamic client registration.** Anyone could write rows into the instance's list
  before anybody signed in, under any name, and the protocol is leaving it.
- **A proof by key** (`private_key_jwt`). An assistant on a person's machine has none
  to keep, and those met so far declare none. It can be added beside this one.
- **Showing the application's logo.** It would come from its host, or be kept here to
  be judged; the name and the host say what is needed.
