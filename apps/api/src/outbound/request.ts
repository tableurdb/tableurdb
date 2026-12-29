import { lookup as dnsLookup } from "node:dns";
import {
  type Agent as HttpsAgent,
  request as httpsRequest,
  type RequestOptions,
} from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { AppError, ceilingOf } from "@tableurdb/core";
import { OutboundAgent } from "./proxy.js";
import {
  assertOutboundTarget,
  hostName,
  isOutboundBlocked,
  redirectWithinOrigin,
  type OutboundResolve,
  type ResolvedAddress,
} from "./target.js";

export const OUTBOUND_TIMEOUT_MS = ceilingOf("timeout.outbound_ms");

const REDIRECT = new Set([301, 302, 303, 307, 308]);

export type OutboundMethod =
  "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD";

export type OutboundCall = {
  url: string;
  method: OutboundMethod;
  headers?: Record<string, string>;
  body?: string;
  /** The most of an answer that is read. */
  maxBytes: number;
  /**
   * An answer longer than `maxBytes`: refused (the default), or cut there,
   * read to its end and the rest thrown away, for a caller that keeps only
   * its status and a few words of it to show.
   */
  tooLarge?: "refuse" | "cut";
  /**
   * False: a redirect is an answer like another, for a caller to whom the
   * address says who speaks. Otherwise one is followed, on the same origin.
   */
  followRedirect?: boolean;
  /** A private address only when an administrator has said so. */
  allowPrivate?: boolean;
  /** Authority PEM for verifying the peer (tests pin their own CA). */
  ca?: string | Buffer | Array<string | Buffer>;
  /** DNS used when asserting the target (tests). */
  resolve?: OutboundResolve;
  /**
   * DNS used for the socket. Defaults to one that re-checks the same
   * rules, so a name cannot resolve public at assert time and private
   * at connect time.
   */
  lookup?: LookupFunction;
  /**
   * Override how the socket is made (tests pin an agent that dials a
   * local listener while lookup still claims a public address).
   */
  agent?: HttpsAgent | false;
  createConnection?: RequestOptions["createConnection"];
  timeoutMs?: number;
};

/**
 * Where a caller may reach beyond the public network, and how a test
 * reaches its own listener: the rest of a call is the service's.
 */
export type OutboundReach = Pick<
  OutboundCall,
  "allowPrivate" | "resolve" | "lookup" | "agent" | "ca"
>;

export type OutboundAnswer = {
  status: number;
  headers: Record<string, string>;
  body: string;
  /** Whether it was longer, and cut where the caller asked. */
  cut?: boolean;
};

/**
 * A lookup that only yields addresses already checked. Tests pin a list
 * that stands for what DNS returned at connect time (rebinding).
 */
export function lookupAddresses(
  addresses: readonly ResolvedAddress[],
  allowPrivate: boolean,
): LookupFunction {
  return (_hostname, options, callback) => {
    if (
      addresses.length === 0 ||
      addresses.some((entry) =>
        isOutboundBlocked(entry.address, entry.family, allowPrivate),
      )
    ) {
      callback(
        Object.assign(new AppError("invalid_outbound_target"), {
          code: "EBLOCKED",
        }),
        "",
        0,
      );
      return;
    }
    if (typeof options === "object" && options.all) {
      callback(null, [...addresses]);
      return;
    }
    const first = addresses[0];
    callback(null, first?.address ?? "", first?.family ?? 4);
  };
}

/**
 * DNS for the socket: the addresses checked are the ones it connects to.
 */
export function outboundLookup(allowPrivate: boolean): LookupFunction {
  return (hostname, options, callback) => {
    dnsLookup(
      hostname,
      { all: true, order: "verbatim" },
      (error, addresses) => {
        if (error) {
          callback(error, "", 0);
          return;
        }
        lookupAddresses(addresses, allowPrivate)(hostname, options, callback);
      },
    );
  };
}

function readLimited(
  response: NodeJS.ReadableStream,
  limit: { maxBytes: number; cut: boolean },
  abort: (error: Error) => void,
): Promise<{ body: string; cut?: boolean }> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let cut = false;
    let settled = false;
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      abort(error);
      reject(error);
    };
    response.on("data", (chunk: Buffer) => {
      if (settled) return;
      if (limit.cut) {
        const kept = chunk.subarray(0, Math.max(0, limit.maxBytes - size));
        size += kept.length;
        cut ||= kept.length < chunk.length;
        if (kept.length > 0) chunks.push(kept);
        return;
      }
      size += chunk.length;
      if (size > limit.maxBytes) {
        fail(new Error("Answer too large"));
        return;
      }
      chunks.push(chunk);
    });
    response.on("end", () => {
      if (settled) return;
      settled = true;
      const body = Buffer.concat(chunks).toString("utf8");
      resolve(cut ? { body, cut } : { body });
    });
    response.on("error", (error: Error) => fail(error));
  });
}

function collectHeaders(
  raw: NodeJS.Dict<string | string[] | undefined>,
): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(raw)) {
    if (value === undefined || Object.keys(headers).length >= 50) continue;
    headers[name] = (Array.isArray(value) ? value.join(", ") : value).slice(
      0,
      2_000,
    );
  }
  return headers;
}

type OnceResult = OutboundAnswer & { location: string | undefined };

/**
 * The sockets kept open between calls, as Node's own agent keeps them, in
 * one pool for each address policy: a socket's address is checked when it
 * is made, and one made where private networks are allowed would otherwise
 * serve, by its name and port alone, a call that refuses them.
 */
const SOCKETS = {
  private: new OutboundAgent({
    keepAlive: true,
    scheduling: "lifo",
    timeout: 5_000,
  }),
  public: new OutboundAgent({
    keepAlive: true,
    scheduling: "lifo",
    timeout: 5_000,
  }),
};

function requestOnce(
  url: URL,
  call: OutboundCall,
  allowPrivate: boolean,
): Promise<OnceResult> {
  const timeoutMs = call.timeoutMs ?? OUTBOUND_TIMEOUT_MS;
  const body = call.body;
  const headers = call.headers ?? {};
  return new Promise((resolve, reject) => {
    const outgoing = httpsRequest(
      url,
      {
        method: call.method,
        lookup: call.lookup ?? outboundLookup(allowPrivate),
        agent:
          call.agent !== undefined
            ? call.agent
            : allowPrivate
              ? SOCKETS.private
              : SOCKETS.public,
        ...(call.createConnection
          ? { agent: false as const, createConnection: call.createConnection }
          : {}),
        ca: call.ca,
        timeout: timeoutMs,
        // A name, never an address: TLS names no IP (RFC 6066), and Node
        // refuses one before it connects. An address is checked against
        // the certificate as it is.
        ...(isIP(hostName(url)) === 0 ? { servername: url.hostname } : {}),
        headers: {
          ...headers,
          ...(body === undefined
            ? {}
            : { "content-length": String(Buffer.byteLength(body)) }),
        },
      },
      (response) => {
        const raw: unknown = response.headers.location;
        const location = Array.isArray(raw)
          ? raw.find((item): item is string => typeof item === "string")
          : typeof raw === "string"
            ? raw
            : undefined;
        readLimited(
          response,
          { maxBytes: call.maxBytes, cut: call.tooLarge === "cut" },
          (error) => outgoing.destroy(error),
        ).then(
          (read) =>
            resolve({
              status: response.statusCode ?? 0,
              headers: collectHeaders(response.headers),
              ...read,
              location,
            }),
          reject,
        );
      },
    );
    // Said at once: a request whose connection is still being made, as one
    // through the operator's proxy, says it was stopped once that is done.
    const timer = setTimeout(() => {
      const late = new Error("Timeout");
      reject(late);
      outgoing.destroy(late);
    }, timeoutMs);
    outgoing.on("close", () => clearTimeout(timer));
    outgoing.on("timeout", () => outgoing.destroy(new Error("Timeout")));
    outgoing.on("error", reject);
    // As bytes: Node writes the headers of a call whose body is text in that
    // text's UTF-8, and an accented value would reach the other end garbled.
    outgoing.end(body === undefined ? undefined : Buffer.from(body));
  });
}

/**
 * The request a redirect is followed with, or null when it is not. A 307
 * or a 308 keeps the method and the body. A 301, 302 or 303 turns the
 * request into a GET without its body, so only a GET or a HEAD follows
 * it: a POST that was answered with one was not delivered, and saying the
 * page it points at answered would claim it was.
 */
function followWith(status: number, call: OutboundCall): OutboundCall | null {
  if (status === 307 || status === 308) return call;
  if (call.method === "GET" || call.method === "HEAD") {
    return { ...call, method: "GET", body: undefined };
  }
  return null;
}

/**
 * Waits for `work` until `deadline`, and fails with "Timeout" past it. A
 * lookup that is cut goes on in the background: what it answers is no
 * longer read.
 */
export function before<T>(
  deadline: number,
  work: () => Promise<T>,
): Promise<T> {
  const left = deadline - Date.now();
  if (left <= 0) return Promise.reject(new Error("Timeout"));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Timeout")), left);
    work().then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

/**
 * One HTTPS request, address pinned against SSRF and DNS rebinding, at
 * most one redirect on the same origin (checked again), body capped. The
 * certificate is verified (ADR 0030, 0125). The call's time limit holds
 * for the whole of it: each lookup, the request, and a redirect's.
 */
export async function requestOutbound(
  call: OutboundCall,
): Promise<OutboundAnswer> {
  const allowPrivate = call.allowPrivate === true;
  const deadline = Date.now() + (call.timeoutMs ?? OUTBOUND_TIMEOUT_MS);
  // A request closes its socket at what is left of the call's time.
  const once = (url: URL, step: OutboundCall) => {
    const left = deadline - Date.now();
    if (left <= 0) return Promise.reject(new Error("Timeout"));
    return requestOnce(url, { ...step, timeoutMs: left }, allowPrivate);
  };
  const url = await before(deadline, () =>
    assertOutboundTarget(call.url, { allowPrivate, resolve: call.resolve }),
  );
  let response = await once(url, call);
  const follow =
    call.followRedirect !== false && REDIRECT.has(response.status)
      ? followWith(response.status, call)
      : null;
  if (follow && response.location && response.location.length < 2_000) {
    const within = redirectWithinOrigin(url, response.location);
    if (within !== null) {
      const next = await before(deadline, () =>
        assertOutboundTarget(within, { allowPrivate, resolve: call.resolve }),
      );
      response = await once(next, { ...follow, url: within });
    }
  }
  return {
    status: response.status,
    headers: response.headers,
    body: response.body,
    ...(response.cut ? { cut: true } : {}),
  };
}

/**
 * Posts a body and answers the status and the headers, as a delivery needs:
 * the answer's text is read to its end and not kept.
 */
export async function postOutbound(
  url: string,
  body: string,
  headers: Record<string, string>,
  reach: OutboundReach = {},
): Promise<Omit<OutboundAnswer, "body">> {
  const { status, headers: told } = await requestOutbound({
    url,
    method: "POST",
    headers,
    body,
    maxBytes: 0,
    tooLarge: "cut",
    ...reach,
  });
  return { status, headers: told };
}
