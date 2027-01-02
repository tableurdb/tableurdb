/**
 * One port, HTTPS only (ADR 0029). A browser that asks for `http://` on
 * it gets a redirect to `https://` and nothing else: no page, no cookie
 * (they are all `Secure`), no data. The first byte of a connection tells
 * them apart: a TLS handshake starts with 0x16, an HTTP request with a
 * letter. A proxy the operator declared may be served in clear instead,
 * where they said so (`plain-proxy.ts`, ADR 0199).
 *
 * Over TLS the port speaks HTTP/2 to whoever offers it, and HTTP/1.1 to
 * the rest: a socket, a script, a proxy (ADR 0196).
 */
import { ceilingOf } from "@tableurdb/core";
import {
  constants,
  createSecureServer,
  type Http2SecureServer,
  type Http2ServerRequest,
  type Http2ServerResponse,
} from "node:http2";
import { createServer, type IncomingMessage } from "node:http";
import type { Socket } from "node:net";
import type { SecureVersion, Server } from "node:tls";
import { getHeapStatistics } from "node:v8";
import { closeInOrder } from "./orderly-close.js";
import {
  servePlainProxy,
  type PlainConnections,
  type PlainProxy,
} from "./plain-proxy.js";

/**
 * The suites offered: TLS 1.3's, and over TLS 1.2 only those that
 * authenticate what they encrypt, each with a key of its own exchange
 * (AES-GCM, ChaCha20-Poly1305; the ANSSI's guide to TLS). Node's own list
 * adds AES-CBC, some with SHA-1, which no browser of the last ten years
 * needs. ECDSA and RSA both: an operator's certificate may be either.
 */
const CIPHERS = [
  "TLS_AES_256_GCM_SHA384",
  "TLS_CHACHA20_POLY1305_SHA256",
  "TLS_AES_128_GCM_SHA256",
  "ECDHE-ECDSA-AES256-GCM-SHA384",
  "ECDHE-RSA-AES256-GCM-SHA384",
  "ECDHE-ECDSA-CHACHA20-POLY1305",
  "ECDHE-RSA-CHACHA20-POLY1305",
  "ECDHE-ECDSA-AES128-GCM-SHA256",
  "ECDHE-RSA-AES128-GCM-SHA256",
].join(":");

/** What the HTTPS server is given at its start (`serveCertificate` after). */
function serverTls(certificate: { key: string; cert: string }): {
  key: string;
  cert: string;
  minVersion: SecureVersion;
  ciphers: string;
} {
  return {
    key: certificate.key,
    cert: certificate.cert,
    minVersion: "TLSv1.2",
    ciphers: CIPHERS,
  };
}

/**
 * Serves `certificate` from now on, with the same versions and suites: a
 * context set again with a key and a certificate alone goes back to
 * Node's own suites.
 */
export function serveCertificate(
  server: Server,
  certificate: { key: string; cert: string },
): void {
  server.setSecureContext(serverTls(certificate));
}

/** Requests one connection carries at once over HTTP/2. */
const REQUESTS_AT_ONCE = ceilingOf("connections.requests_at_once");
/** An HTTP/2 connection that carries nothing for this long is closed. */
const IDLE_CONNECTION_MS = ceilingOf("timeout.idle_connection_ms");
/** A request not received whole after this long is cut. */
const REQUEST_RECEIVED_MS = ceilingOf("timeout.request_received_ms");

/**
 * What one connection may hold of answers waiting to leave, in megabytes:
 * as much as the process has. Past its own count, 10 MB unless told, Node
 * refuses every new request of the connection: a page whose heavy answer
 * comes down a slow line lost all its others, and so did everyone a proxy
 * serves over the same connection. What answers hold is counted already,
 * for the whole process, and refused in words (`ReadBudget`).
 */
const HELD_MEGABYTES = Math.ceil(getHeapStatistics().heap_size_limit / 1e6);

/** A request as the listener hands it over: HTTP/2's, or HTTP/1.1's. */
type Received = Http2ServerRequest | IncomingMessage;

/** What HTTP/1.1's own server answers a request that took too long. */
const TOO_LATE = "HTTP/1.1 408 Request Timeout\r\nConnection: close\r\n\r\n";

/** The clock of each request still being received, to stop it. */
const clocks = new WeakMap<object, () => void>();

/** Whether a request announced no body: there is nothing to wait for. */
function bodyless(request: Received): boolean {
  if ("stream" in request) return request.stream.endAfterHeaders;
  return (
    request.headers["content-length"] === undefined &&
    request.headers["transfer-encoding"] === undefined
  );
}

/** Whether all of a request has come, read by its handler or not. */
function arrivedWhole(request: Received): boolean {
  if ("stream" in request) return request.stream.state.remoteClose === 1;
  return request.complete;
}

/**
 * Cuts a request that is not received whole after `ms`: over HTTP/2 its
 * own stream, the connection kept; over HTTP/1.1 its connection, with
 * the answer that protocol's server gives. Once received, its answer
 * takes the time it takes.
 *
 * HTTP/1.1's server has such a clock of its own, which no request can be
 * let off, and HTTP/2's has none: this one counts for both.
 */
function boundReception(
  request: Received,
  response: { headersSent: boolean },
  ms: number,
): void {
  if (bodyless(request)) return;
  const late = setTimeout(() => {
    if (request.destroyed || arrivedWhole(request)) return;
    if ("stream" in request) {
      request.stream.close(constants.NGHTTP2_CANCEL);
      return;
    }
    const { socket } = request;
    if (socket.writable && !response.headersSent) {
      socket.end(TOO_LATE, () => socket.destroy());
    } else socket.destroy();
  }, ms);
  const stop = (): void => {
    clearTimeout(late);
  };
  clocks.set(request, stop);
  request.once("close", stop);
}

/**
 * Lets `request` arrive at its own pace: a file being sent is held to its
 * own rule (its silence, its size, a slot), not to the time a request is
 * given, which a large file on a slow line passes while still coming.
 */
export function stopReceptionClock(request: object): void {
  clocks.get(request)?.();
}

/**
 * The instance's listener for `certificate`: HTTP/2 where the client
 * offers it in the TLS handshake, HTTP/1.1 otherwise, and a redirect for
 * plain HTTP. A browser draws a page from some twenty files and reads:
 * over HTTP/1.1 it asks for six at a time, each round a round trip; over
 * HTTP/2 they leave together on one connection.
 *
 * A connection holds at most `REQUESTS_AT_ONCE` requests at once (the
 * rest wait, as the protocol has it), and one that carries nothing for
 * `IDLE_CONNECTION_MS` is closed once its requests have ended. An answer
 * that waits to leave refuses no other (`HELD_MEGABYTES`). A request
 * is received whole within `REQUEST_RECEIVED_MS` over either protocol,
 * unless its handler stops that clock (`stopReceptionClock`). Its closing
 * waits for nobody who no longer answers (`closeInOrder`).
 *
 * `proxy`, when there is one, is served in clear as well.
 */
export function createListener(
  certificate: { key: string; cert: string },
  handler: (request: Http2ServerRequest, response: Http2ServerResponse) => void,
  waits: {
    idleMs?: number;
    receivedMs?: number;
    goodbyeMs?: number;
    underWayMs?: number;
  } = {},
  proxy?: PlainProxy,
): Http2SecureServer {
  const idleMs = waits.idleMs ?? IDLE_CONNECTION_MS;
  const receivedMs = waits.receivedMs ?? REQUEST_RECEIVED_MS;
  const server = createSecureServer(
    {
      ...serverTls(certificate),
      allowHTTP1: true,
      settings: { maxConcurrentStreams: REQUESTS_AT_ONCE },
      maxSessionMemory: HELD_MEGABYTES,
    },
    handler,
  );
  // HTTP/1.1's own clock for a whole request is off: `boundReception`
  // counts instead. Its clock for a request's headers stays.
  Object.assign(server, { requestTimeout: 0 });
  server.prependListener("request", (request: Received, response) => {
    boundReception(request, response, receivedMs);
  });
  server.on("session", (session) => {
    session.setTimeout(idleMs, () => {
      session.close();
    });
  });
  redirectPlainHttp(
    server,
    proxy &&
      servePlainProxy(
        server,
        // A request is counted by `boundReception` here too; a connection
        // at rest is kept as long as one over HTTP/2, for a proxy to take
        // up again.
        createServer({ requestTimeout: 0, keepAliveTimeout: idleMs }),
        proxy,
        redirectToHttps,
      ),
  );
  closeInOrder(server, waits);
  return server;
}

/** At most this much of a plain request is read to find its host. */
const HEAD_LIMIT = 8 * 1024;
/** A connection that says nothing for this long is closed. */
const SNIFF_TIMEOUT_MS = ceilingOf("timeout.first_bytes_ms");

const HOST = /^[a-z0-9.-]+(?::\d{1,5})?$|^\[[0-9a-f:.]+\](?::\d{1,5})?$/i;
const TARGET = /^\/[\x21-\x7e]*$/;

/**
 * What the server logs once it listens. The framework writes the scheme
 * from its own options, which know nothing of the HTTPS server it was
 * handed: it said `http://` of a port that answers plain HTTP with a
 * redirect and nothing else.
 */
export function listeningText(address: string): string {
  return `Server listening at ${address.replace(/^http:/, "https:")}`;
}

/** The response to a plain HTTP request, from its first lines. */
export function plainResponse(head: string): string {
  const [line = "", ...headers] = head.split("\r\n");
  const [, target = "/"] = line.split(" ");
  const host = headers
    .find((header) => /^host:/i.test(header))
    ?.slice(5)
    .trim();
  return redirectToHttps(target, host);
}

/**
 * A permanent redirect to the same host and path over HTTPS, or 400 when
 * the request names no valid host.
 */
function redirectToHttps(target: string, host: string | undefined): string {
  if (!host || !HOST.test(host) || !TARGET.test(target)) {
    return "HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
  }
  return `HTTP/1.1 308 Permanent Redirect\r\nLocation: https://${host}${target}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`;
}

function answerPlain(socket: Socket, proxies?: PlainConnections): void {
  let head = "";
  const onData = (chunk: Buffer) => {
    head += chunk.toString("latin1");
    const end = head.indexOf("\r\n\r\n");
    if (end === -1 && head.length < HEAD_LIMIT) return;
    socket.off("data", onData);
    const read = head.slice(0, end === -1 ? HEAD_LIMIT : end);
    proxies?.leave(read, socket.remoteAddress);
    socket.end(plainResponse(read));
  };
  socket.on("data", onData);
  socket.resume();
}

/**
 * Makes `server` answer plain HTTP on its own port with a redirect, but
 * for the connections `proxies` takes. Its TLS handling stays as it was:
 * the first byte is put back, and Node's TLS socket reads it from there.
 */
function redirectPlainHttp(server: Server, proxies?: PlainConnections): void {
  const handlers = server.listeners("connection") as Array<
    (socket: Socket) => void
  >;
  server.removeAllListeners("connection");
  server.on("connection", (socket: Socket) => {
    const ignore = () => undefined;
    socket.on("error", ignore);
    socket.setTimeout(SNIFF_TIMEOUT_MS, () => socket.destroy());
    const sniff = () => {
      const first = socket.read(1) as Buffer | null;
      if (first === null) {
        socket.once("readable", sniff);
        return;
      }
      socket.setTimeout(0);
      socket.unshift(first);
      if (first[0] === 0x16) {
        socket.off("error", ignore);
        for (const handler of handlers) handler.call(server, socket);
        return;
      }
      if (proxies?.take(socket)) socket.off("error", ignore);
      else answerPlain(socket, proxies);
    };
    sniff();
  });
}
