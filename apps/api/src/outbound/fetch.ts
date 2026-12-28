/**
 * The outbound service as a `fetch`, for a library that takes one (an
 * OpenID client, a key set): every call it makes is one `requestOutbound`,
 * with its address checked, its answer capped and its time bounded.
 */
import type { Agent } from "node:https";
import { getCACertificates } from "node:tls";
import { hasOutboundProxy, OutboundAgent } from "./proxy.js";
import {
  type OutboundCall,
  requestOutbound,
  type OutboundMethod,
} from "./request.js";

const METHODS: ReadonlySet<string> = new Set([
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "HEAD",
]);

/** Statuses whose answer has no body, which a `Response` refuses one for. */
const EMPTY: ReadonlySet<number> = new Set([101, 204, 205, 304]);

export type OutboundFetchOptions = {
  /** A private address only when an administrator has named the target. */
  allowPrivate: boolean;
  /** The most of an answer that is read. */
  maxBytes: number;
  timeoutMs?: number;
  /**
   * A private authority, as PEM, that may have signed the target's
   * certificate: trusted beside the system's, never in their place.
   */
  authority?: string | null;
  /** How a test reaches its own listener as a public host. */
  through?: Pick<OutboundCall, "ca" | "resolve" | "lookup" | "agent">;
};

/** The authorities a certificate is verified by when one is added. */
export function authoritiesWith(authority: string): string[] {
  return [...getCACertificates("default"), authority];
}

/**
 * The agent of a library that opens its own connections (the object store's
 * client), when its own would not do: an authority of the operator's signs
 * what it reaches, or a proxy stands on the way. An agent, never the options
 * of one: the store's client sends a body of 2 MiB or more, for which it
 * asks the store to continue first, through an agent of its own making,
 * which would know neither.
 */
export function agentFor(authority: string | undefined): Agent | undefined {
  if (!authority && !hasOutboundProxy()) return undefined;
  return new OutboundAgent({
    keepAlive: true,
    maxSockets: 50,
    ...(authority ? { ca: authoritiesWith(authority) } : {}),
  });
}

/** A `fetch` whose every call goes through the outbound service. */
export function outboundFetch(options: OutboundFetchOptions): typeof fetch {
  const ca = options.authority ? authoritiesWith(options.authority) : undefined;
  return async (input, init) => {
    const request = new Request(input, init);
    if (!METHODS.has(request.method)) {
      throw new TypeError(`${request.method} is not sent out`);
    }
    const body = request.body === null ? undefined : await request.text();
    const sent = requestOutbound({
      url: request.url,
      method: request.method as OutboundMethod,
      headers: Object.fromEntries(request.headers),
      ...(body === undefined ? {} : { body }),
      maxBytes: options.maxBytes,
      allowPrivate: options.allowPrivate,
      ...(ca ? { ca } : {}),
      ...options.through,
      ...(options.timeoutMs === undefined
        ? {}
        : { timeoutMs: options.timeoutMs }),
    });
    const answer = await (request.signal.aborted
      ? Promise.reject(request.signal.reason as Error)
      : new Promise<Awaited<typeof sent>>((resolve, reject) => {
          const stop = () => reject(request.signal.reason as Error);
          request.signal.addEventListener("abort", stop, { once: true });
          sent.then(resolve, reject).finally(() => {
            request.signal.removeEventListener("abort", stop);
          });
        }));
    return new Response(EMPTY.has(answer.status) ? null : answer.body, {
      status: answer.status,
      headers: answer.headers,
    });
  };
}
