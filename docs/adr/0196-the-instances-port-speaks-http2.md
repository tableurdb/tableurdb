# 0196 — The instance's port speaks HTTP/2

- Status: Accepted (amends 0029)
- Date: 2026-12-10

## Context

AnyGridDB serves HTTPS itself, on one port (ADR 0029), and spoke
HTTP/1.1 there. A browser opens at most six connections to such a server
and asks for one thing on each at a time. A table opened for the first
time is drawn from some twenty files of code and half a dozen reads: they
left in rounds of six, and each round is a round trip to the server.

An instance behind a proxy that speaks HTTP/2 to browsers never paid for
that. The one the Compose file starts has no proxy: every instance set up
the simple way did.

On generated rows (a table of 200), nothing in the browser's cache, a
table's first row was drawn after 327 ms with 20 ms between the browser
and the server, 555 ms with 50 ms, and 994 ms with 100 ms.

## Decision

- **The port offers HTTP/2 in the TLS handshake, and HTTP/1.1 to whoever
  does not ask for it.** The same port, certificate, protocol versions
  and suites as before (ADR 0029); plain HTTP on it still gets a redirect
  and nothing else. A browser's requests then leave together on one
  connection.
- **A socket stays on HTTP/1.1.** A browser opens it on a connection of
  its own, offering HTTP/1.1 alone, and is answered as before. Sockets
  are not offered over HTTP/2.
- **One connection carries at most 100 requests at once**
  (`connections.requests_at_once`); the protocol makes the rest wait
  their turn. One that carries nothing for two minutes is closed
  (`timeout.idle_connection_ms`). Every request is still counted by its
  client's address, as before: a connection is no way around a limit.
- **A request is received whole within five minutes, over either
  protocol** (`timeout.request_received_ms`). HTTP/2 has no clock for
  that, and a body sent a byte at a time would hold its place for ever;
  the HTTP/1.1 server has one of its own, which no request can be let
  off. The listener counts for both: a request past its time is cut
  (over HTTP/2 its connection kept, over HTTP/1.1 answered 408); once
  received, its answer takes the time it takes.
- **A file being sent is held to its own rule instead:** cut when
  nothing of it has come for 15 s, or less than 64 KiB in a minute,
  bounded by its size and by a slot, never by its length in time. Under
  HTTP/1.1's own clock a file that took more than five minutes failed,
  whatever its pace.
- **Nothing is pushed.** The server sends what was asked for.
- **No setting turns it off.** A client or a proxy that speaks HTTP/1.1
  alone is served as it was, by the same code.
- **What reads the connection under a request tells the two apart:**
  - the address a request was sent to is its `:authority` over HTTP/2,
    which has no `Host`: a session's write is taken from a page opened by
    that address, and refused from any other, as over HTTP/1.1;
  - an upload that stops sending is cut on its own request, not on the
    connection, which carries the page's other requests;
  - a client that left is told by its request's stream.
- **A body that stops with its connection ends, for whoever reads it
  over HTTP/2, as a whole one does.** Nothing is taken of it all the
  same: a length announced and not reached is refused, half a JSON
  document does not parse, and a form without its last line fails the
  file it was sending.

## Rejected

- **Leaving HTTP/2 to a proxy.** The instance the guide sets up first has
  none, and is the one that waited.
- **Fewer, larger files, to fit six connections.** A page would load code
  it does not need, a new version would empty more of the cache, and the
  reads would still wait behind the code.
- **HTTP/3.** It needs UDP through every firewall on the way and a server
  the platform does not yet give as stable.
- **Sockets over HTTP/2.** One connection less a tab, for a second way to
  open a socket that proxies and clients support unevenly.
- **A switch to turn HTTP/2 off.** A second way to run, which the tests
  would have to hold too, for a protocol every browser has spoken for
  years.

## Consequences

- On the same generated rows, a table's first row is drawn after 282 ms
  with 20 ms between the browser and the server, 443 ms with 50 ms, and
  774 ms with 100 ms. The sign-in page asks for four files and does not
  change; nor does anything on a network where a round trip is a
  millisecond or two.
- A page that reads many things at once (a dashboard, each widget its own
  read) no longer waits for six at a time.
- A proxy in front may forward in either protocol; the socket's upgrade
  is HTTP/1.1, as before.
- `apps/api/src/tls/listener.ts` makes the listener;
  `http2.integration.test.ts` plays a session's reads and writes, a file
  sent and read back, the app's files, a token on the REST API and on
  MCP, a socket, requests cut on their way, a client that leaves and the
  server's close, over a real HTTP/2 connection.
