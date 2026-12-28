/**
 * The operator's proxy (ADR 0260): on a network an instance leaves only
 * through one, a call of the outbound service asks it for a tunnel
 * (`CONNECT`) and speaks TLS with its target inside. The proxy learns the
 * target's name and port, never the address asked nor what is said.
 */
import { request as httpRequest } from "node:http";
import {
  Agent,
  request as httpsRequest,
  type RequestOptions,
} from "node:https";
import { isIP, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import { connect as tlsConnect, type ConnectionOptions } from "node:tls";
import { ceilingOf } from "@tableurdb/core";
import type { HostList } from "../host-list.js";
import { isPrivateAddress, isReservedAddress } from "../special-addresses.js";

export type OutboundProxy = {
  /** `http://` or `https://`, with the name and password it asks, if any. */
  url: URL;
  /** The hosts reached without it. */
  except: HostList;
};

/** The time a tunnel has to open, the handshake inside it included. */
const TUNNEL_MS = ceilingOf("timeout.outbound_ms");

let proxy: OutboundProxy | null = null;

/** The proxy of this process, named once, when it starts. */
export function useOutboundProxy(named: OutboundProxy | null): void {
  proxy = named;
}

/** Whether calls leave through a proxy, but those it is told to leave out. */
export function hasOutboundProxy(): boolean {
  return proxy !== null;
}

/**
 * What a host is compared by: lower case, without the brackets of an IPv6
 * address, nor the dot that may end a name and changes nothing of it.
 */
export function comparedHost(host: string): string {
  return host.replace(/^\[|\]$|\.$/g, "").toLowerCase();
}

/**
 * Whether a call to `host` goes through the proxy. What only this side of
 * it can reach does not: a name without a dot (a service of the stack), an
 * address of this machine or of a private network, and what the operator
 * left out.
 */
export function goesThroughProxy(host: string): boolean {
  if (proxy === null) return false;
  const name = comparedHost(host);
  const family = isIP(name);
  const near =
    family === 0
      ? !name.includes(".")
      : isPrivateAddress(name, family) || isReservedAddress(name, family);
  return !near && !proxy.except.holds(name);
}

/** How long a name is looked up on this side before the proxy has it. */
const ASKED_MS = 2_000;
/** How long a name nobody here knew is not asked again. */
const UNKNOWN_MS = 60_000;
/** The most of those names that are kept, the oldest leaving first. */
const UNKNOWN_KEPT = 1_000;
const unknownHere = new Map<string, number>();

/**
 * What this side of the proxy says of a name, or null when it knows
 * nothing of it: such a network often names nothing of the outside, and the
 * proxy finds it. An address refused (`EBLOCKED`) is refused here, so that
 * a name of the private network is not reached by way of the proxy either.
 * A lookup nobody answers holds one of the process's few threads for
 * seconds: a name unknown is not asked again at each call.
 */
export async function askedHere<T>(
  host: string,
  ask: () => Promise<T>,
): Promise<T | null> {
  const until = unknownHere.get(host);
  if (until !== undefined && until > Date.now()) return null;
  unknownHere.delete(host);
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((done) => {
    timer = setTimeout(() => done(null), ASKED_MS);
  });
  const said = ask().catch((error: unknown) => {
    if ((error as { code?: unknown } | null)?.code === "EBLOCKED") throw error;
    return null;
  });
  const found = await Promise.race([said, late]).finally(() => {
    clearTimeout(timer);
  });
  if (found !== null) return found;
  const oldest = unknownHere.keys().next();
  if (unknownHere.size >= UNKNOWN_KEPT && !oldest.done) {
    unknownHere.delete(oldest.value);
  }
  unknownHere.set(host, Date.now() + UNKNOWN_MS);
  return null;
}

/** The proxy did not open the tunnel: out of reach, or it answered no. */
export class ProxyFailed extends Error {
  readonly code: string;

  constructor(
    /** What it answered; nothing when it did not. */
    readonly status?: number,
    options?: ErrorOptions,
  ) {
    super(
      status === undefined
        ? "The outbound proxy was not reached"
        : `The outbound proxy answered ${String(status)}`,
      options,
    );
    this.name = "ProxyFailed";
    this.code = status === undefined ? "EPROXY" : `EPROXY_${String(status)}`;
  }
}

/** What the proxy's address says of who asks, as its header. */
function credentials(url: URL): Record<string, string> {
  if (!url.username && !url.password) return {};
  const pair = `${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`;
  return {
    "proxy-authorization": `Basic ${Buffer.from(pair).toString("base64")}`,
  };
}

/** A connection to `target` (`host:port`) that the proxy carries. */
function openTunnel(
  url: URL,
  target: string,
  signal: AbortSignal,
): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const encrypted = url.protocol === "https:";
    const asking = (encrypted ? httpsRequest : httpRequest)({
      method: "CONNECT",
      host: url.hostname.replace(/^\[|\]$/g, ""),
      port: url.port || (encrypted ? 443 : 80),
      path: target,
      headers: { host: target, ...credentials(url) },
      agent: false,
      signal,
    });
    asking.on("connect", (answer, socket: Socket, early: Buffer) => {
      const status = answer.statusCode ?? 0;
      if (status < 200 || status >= 300) {
        socket.destroy();
        reject(new ProxyFailed(status));
        return;
      }
      if (early.length > 0) socket.unshift(early);
      resolve(socket);
    });
    asking.on("error", (error) => {
      reject(new ProxyFailed(undefined, { cause: error }));
    });
    asking.end();
  });
}

/** TLS with the target inside a tunnel, its certificate verified as any is. */
function secure(options: RequestOptions, socket: Socket): Promise<Duplex> {
  return new Promise((resolve, reject) => {
    const secured = tlsConnect({ ...options, socket } as ConnectionOptions);
    const failed = (error: Error) => {
      secured.destroy();
      reject(error);
    };
    const closed = () => failed(new Error("Timeout"));
    secured.once("error", failed);
    // Cut before it was done: the tunnel's time is out.
    secured.once("close", closed);
    secured.once("secureConnect", () => {
      secured.off("error", failed);
      secured.off("close", closed);
      resolve(secured);
    });
  });
}

async function throughTunnel(
  url: URL,
  options: RequestOptions,
): Promise<Duplex> {
  const host = String(options.host);
  // The lookup of a call holds what it may reach, as it does at a socket
  // that connects by itself.
  const { lookup } = options;
  if (lookup && isIP(host) === 0) {
    await askedHere(
      host,
      () =>
        new Promise<true>((resolve, reject) => {
          lookup(host, { all: true }, (error) => {
            if (error) reject(error);
            else resolve(true);
          });
        }),
    );
  }
  const target = `${isIP(host) === 6 ? `[${host}]` : host}:${String(options.port ?? 443)}`;
  const limit = AbortSignal.timeout(TUNNEL_MS);
  const socket = await openTunnel(url, target, limit);
  const cut = () => socket.destroy();
  limit.addEventListener("abort", cut, { once: true });
  try {
    return await secure(options, socket);
  } finally {
    limit.removeEventListener("abort", cut);
  }
}

/**
 * The agent of every call out: Node's own, but where the proxy stands
 * between. Which way a connection takes is chosen as it is made, so that
 * whoever holds the agent has nothing to know of it.
 */
export class OutboundAgent extends Agent {
  override createConnection(
    options: RequestOptions,
    callback?: (error: Error | null, stream: Duplex) => void,
  ): Duplex | null | undefined {
    if (proxy === null || !goesThroughProxy(String(options.host))) {
      return super.createConnection(options, callback);
    }
    throughTunnel(proxy.url, options).then(
      (stream) => callback?.(null, stream),
      (error: unknown) => {
        // Node's agent reads no stream beside an error.
        (callback as ((error: Error) => void) | undefined)?.(
          error instanceof Error ? error : new ProxyFailed(),
        );
      },
    );
    return undefined;
  }
}
