import { isErrorCode, type ErrorCode } from "@tableurdb/core";
import { pagePerson } from "./page-person";

/**
 * A request that got no answer: the network gone, the instance
 * restarting. `fetch` says so with a `TypeError`, as the page's own
 * faults do; this one is told apart from them.
 */
export class Unreached extends Error {
  constructor(options?: { cause?: unknown }) {
    super("The server could not be reached", options);
    this.name = "Unreached";
  }
}

const send = pagePerson.asking((input, init) => fetch(input, init));

/**
 * `fetch` for the instance's own routes, whose failure is an `Unreached`. A
 * request given up on purpose stays an `AbortError`; an answer of any status
 * is returned.
 */
export async function reach(
  input: string,
  init?: RequestInit,
): Promise<Response> {
  try {
    return await send(input, init);
  } catch (cause) {
    if (cause instanceof Error && cause.name === "AbortError") throw cause;
    throw new Unreached({ cause });
  }
}

/**
 * A request the server refused before any procedure ran: its rate limit,
 * a body past its size, a write that came from another site. The server
 * says it as its HTTP routes say a refusal, a code and what it is about.
 */
export class RefusedBeforeCall extends Error {
  constructor(
    readonly code: ErrorCode,
    readonly detail?: string,
  ) {
    super("The server refused the request");
    this.name = "RefusedBeforeCall";
  }
}

/** What an HTTP route's refusal says, read from an answer's body. */
function refusalIn(body: unknown): RefusedBeforeCall | undefined {
  if (!body || typeof body !== "object") return;
  if (!("error" in body) || typeof body.error !== "string") return;
  if (!("code" in body) || typeof body.code !== "string") return;
  // A code this page does not know yet is still the server's refusal.
  if (!isErrorCode(body.code)) return new RefusedBeforeCall("request_rejected");
  const detail =
    "detail" in body && typeof body.detail === "string"
      ? body.detail
      : undefined;
  return new RefusedBeforeCall(body.code, detail);
}

/**
 * A fetch for the procedures' client, which reads its own envelope and
 * nothing else: a refusal made before any procedure ran was to it an
 * answer it could not read, and to the person a connection lost ("Check
 * your connection") when their address had only sent too much in a
 * minute. Such a refusal is thrown here, and reaches the caller as the
 * cause of the client's own error, where `errors.ts` finds its code. Any
 * other answer is the client's to read: a procedure's result or its
 * refusal, in the envelope; a proxy's page, which is no answer of the
 * server's.
 */
export function hearRefusals(
  send: typeof fetch,
): (url: RequestInfo | URL, init?: RequestInit) => Promise<Response> {
  return async (url, init) => {
    const response = await send(url, init);
    if (response.ok) return response;
    const body: unknown = await response
      .clone()
      .json()
      .catch(() => null);
    const refusal = refusalIn(body);
    if (refusal) throw refusal;
    return response;
  };
}
