/**
 * What a reverse proxy the operator declared may send in clear (ADR 0199).
 *
 * A proxy on the same machine, or on the stack's own network, has already
 * answered the browser over HTTPS. Where the operator says so, it forwards
 * to the instance's port over HTTP/1.1 in clear, with no certificate to
 * trust or to leave unchecked. Two things are asked, each of every request:
 * that its connection comes from a declared proxy, and that the proxy says
 * people asked it over HTTPS (`X-Forwarded-Proto: https`). Anything else is
 * answered as plain HTTP always was, with a redirect: a browser that types
 * the port's own address, from a machine the declared range happens to
 * hold, is sent to HTTPS like any other.
 */
import type { IncomingMessage, Server as HttpServer } from "node:http";
import type { Http2SecureServer } from "node:http2";
import type { Socket } from "node:net";
import { nearbyProxy } from "../trust-proxy.js";

export type PlainProxy = {
  /** Whether a connection from `address` is a declared proxy's. */
  declares: (address: string | undefined) => boolean;
  /**
   * Told of a proxy whose request was redirected, which it can only send
   * again: one declared that does not say it was asked over HTTPS
   * (`unsaid`), or one that says so and is not declared (`undeclared`).
   */
  redirected?: (
    why: "unsaid" | "undeclared",
    address: string | undefined,
  ) => void;
};

/** What the log says to do of a proxy that was redirected. */
const REDIRECTED = {
  unsaid:
    "a request in clear from a declared proxy's address did not say it was asked over HTTPS: it was redirected. If it is your proxy's, have it send `X-Forwarded-Proto: https` (docs/operations.md, Behind a reverse proxy).",
  undeclared:
    "a proxy forwarded in clear from an address TABLEURDB_TRUSTED_PROXIES does not hold, or a public one: it was redirected. Declare that address if it is your proxy's (docs/operations.md, Behind a reverse proxy).",
  off: "a proxy forwarded in clear, which this instance does not take: it was redirected, and each of its requests will be. If it is your proxy's, have it forward over HTTPS, or declare its address in TABLEURDB_TRUSTED_PROXIES and set TABLEURDB_PROXY_ALLOW_PLAINTEXT=true (docs/operations.md, Behind a reverse proxy).",
};

/**
 * The proxies the settings let forward in clear: none unless they say so.
 * One that does all the same is told to the log either way, once for each
 * reason: its every request would say it again.
 */
export function proxyInClear(
  settings: {
    PROXY_ALLOW_PLAINTEXT: boolean;
    TRUSTED_PROXIES: readonly string[];
  },
  warn: (address: string | undefined, message: string) => void,
): PlainProxy {
  const allowed = settings.PROXY_ALLOW_PLAINTEXT;
  const said = new Set<string>();
  return {
    declares: allowed ? nearbyProxy(settings.TRUSTED_PROXIES) : () => false,
    redirected: (why, address) => {
      if (said.has(why)) return;
      said.add(why);
      warn(address, REDIRECTED[allowed ? why : "off"]);
    },
  };
}

/** What the listener asks of a connection in clear. */
export type PlainConnections = {
  /** Serves `socket` when it is a declared proxy's, and says whether it did. */
  take: (socket: Socket) => boolean;
  /** Reads the first lines of one that is redirected. */
  leave: (head: string, address: string | undefined) => void;
};

/**
 * One word alone: a list tells of hops the instance knows nothing about.
 * Of a socket, some proxies say its own scheme, `wss`, and others `https`.
 */
function askedOverHttps(request: IncomingMessage, socket = false): boolean {
  const said = String(request.headers["x-forwarded-proto"]).toLowerCase();
  return said === "https" || (socket && said === "wss");
}

/**
 * Hands `server` the requests and the sockets a declared proxy sends in
 * clear, as if they had come to it over TLS: the same handler, the same
 * clocks. `plain` reads them, and listens to nothing itself; `redirect`
 * writes what one that may not be served is answered.
 */
export function servePlainProxy(
  server: Http2SecureServer,
  plain: HttpServer,
  proxy: PlainProxy,
  redirect: (target: string, host: string | undefined) => string,
): PlainConnections {
  const refuse = (request: IncomingMessage, socket: Socket): void => {
    proxy.redirected?.("unsaid", socket.remoteAddress);
    socket.end(redirect(request.url ?? "/", request.headers.host));
  };
  plain.on("request", (request, response) => {
    if (askedOverHttps(request)) server.emit("request", request, response);
    else refuse(request, request.socket);
  });
  plain.on("upgrade", (request, socket: Socket, head) => {
    if (!askedOverHttps(request, true)) refuse(request, socket);
    else if (!server.emit("upgrade", request, socket, head)) socket.destroy();
  });

  // One that cannot be read is refused by the listener's own rule.
  plain.on("clientError", (error, socket) => {
    if (!server.emit("clientError", error, socket)) socket.destroy();
  });

  // Its clock for a request's headers and its count of the connections at
  // rest start and stop with the listener.
  server.on("listening", () => plain.emit("listening"));
  server.on("close", () => plain.close());
  // A listener that also speaks HTTP/1.1 has it, which its type leaves out.
  const closing = server as Http2SecureServer &
    Pick<HttpServer, "closeIdleConnections">;
  const closeIdle = closing.closeIdleConnections.bind(server);
  closing.closeIdleConnections = () => {
    closeIdle();
    plain.closeIdleConnections();
  };

  return {
    take: (socket) => {
      if (!proxy.declares(socket.remoteAddress)) return false;
      plain.emit("connection", socket);
      return true;
    },
    leave: (head, address) => {
      if (/\r\nx-forwarded-proto:[ \t]*(?:https|wss)\b/i.test(head))
        proxy.redirected?.("undeclared", address);
    },
  };
}
