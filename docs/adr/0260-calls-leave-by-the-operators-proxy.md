# 0260 — Calls leave by the operator's proxy

- Status: Accepted
- Date: 2026-12-28
- Amends: 0125 (one outbound service), 0135
- Relates to: 0030 (every connection encrypted), 0214 (files in a store)

## Context

Many organisations let a server leave their network through a proxy alone.
There, webhooks, automations' calls, single sign-on by a provider on the
internet, an object store and the release check all failed, and no setting
helped: the outbound service opened its own sockets, to addresses it had
looked up itself, on a network whose DNS often names nothing of the outside.

## Decision

- **One setting names the proxy,** `TABLEURDB_OUTBOUND_PROXY`, an `http://` or
  `https://` address with a name and password when it asks for them (or a file,
  `TABLEURDB_OUTBOUND_PROXY_FILE`). Another,
  `TABLEURDB_OUTBOUND_PROXY_EXCEPT`, names the hosts reached without it, in the
  words of the sources' own list (names, `*.` domains, addresses, ranges). A
  mistyped one stops the start, its password never quoted.
- **Every HTTPS call out asks it for a tunnel** (`CONNECT`) and speaks TLS with
  the target inside, the certificate verified as without it (ADR 0030). The
  proxy learns a name and a port. The outbound service's one agent chooses the
  way as a connection is made: the service's calls, downloads, the object
  store's client and the traces' exporter all hold it, and know nothing of it.
- **What stands on this side is reached directly:** a name without a dot (a
  service of the stack), a private or reserved address, and what the operator
  left out.
- **Addresses are still checked here.** A name this side knows is held to the
  same rules, before the call and as the connection is made: a name of the
  private network is refused by way of the proxy as it is without. A name this
  side does not know, or not within two seconds, is left to the proxy, which
  alone can find it. It is not looked up again for a minute: a lookup nobody
  answers holds one of the process's few threads.
- **A failure says whose it is:** "Proxy unreachable", or the status it
  answered, `HTTP 407 (proxy)`.
- **Mail, client databases and the syslog collectors do not take it:** they are
  not HTTPS, stand on the organisation's own network, and most proxies refuse
  their ports.

## Rejected

- **Reading `HTTPS_PROXY` and `NO_PROXY`.** Set for another program on the
  same machine, they would change where an instance's calls go without its
  operator having asked, and each tool reads the second its own way.
- **Asking the proxy for the address checked here,** so that nothing is looked
  up twice: a proxy that allows by name, the most common rule, refuses an
  address.
- **Going directly to a name found private.** On some networks the way there is
  the proxy too. The operator says which with one list.

## Consequences

- For a name only the proxy finds, what it may reach is the proxy's to refuse:
  the operator's guide says to close the organisation's own addresses there.
  Without a proxy nothing changes.
- A password in an `http://` address crosses the network to the proxy as such
  proxies have it, unencrypted. An `https://` address encrypts it.
- A proxy that opens the encryption to read it signs with an authority of the
  organisation's: `NODE_EXTRA_CA_CERTS` trusts it, as for any other.
