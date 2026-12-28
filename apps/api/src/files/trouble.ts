import { isUnverified } from "../outbound/redact.js";

/**
 * Why the object store did not serve a call, as whoever runs the instance
 * can mend it, with the code the store or the network gave.
 */
export type StoreTrouble = {
  kind:
    | "unreachable"
    | "untrusted"
    | "no_role"
    | "refused"
    | "no_bucket"
    | "failed";
  code: string;
};

/** What a call that got no answer at all fails with: the store is down, unreachable, or cut it. */
const NO_ANSWER = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ETIMEDOUT",
  "EPIPE",
  "EPROTO",
]);

/** What the client fails with when the machine gave it no keys. */
const NO_ROLE = new Set(["CredentialsProviderError", "ProviderError"]);

function troubleOf(error: object): StoreTrouble | undefined {
  const name = "name" in error ? String(error.name) : "";
  // First: it carries the code of the machine's own service, which did not
  // answer, and the store was never called.
  if (NO_ROLE.has(name)) return { kind: "no_role", code: name };
  const code = "code" in error ? error.code : undefined;
  if (typeof code === "string") {
    if (
      NO_ANSWER.has(code) ||
      code.startsWith("ERR_SSL") ||
      // The operator's proxy did not let the call through.
      code.startsWith("EPROXY")
    ) {
      return { kind: "unreachable", code };
    }
    if (isUnverified(error)) return { kind: "untrusted", code };
  }
  if (name === "TimeoutError")
    return { kind: "unreachable", code: "ETIMEDOUT" };
  // What the store itself answered, as its client reads it.
  if (!("$fault" in error)) return undefined;
  if (name === "NoSuchBucket") return { kind: "no_bucket", code: name };
  return { kind: error.$fault === "server" ? "failed" : "refused", code: name };
}

/**
 * Why a call to the store failed, when the store is why: no answer came (it
 * is down, unreachable, or kept the call waiting past its deadline), its
 * certificate is not one this instance trusts, the machine gave no role to
 * open it with, it answered that it failed, or it refused the call, for its
 * keys, its region or its bucket. Whoever
 * sent or opened a file can do nothing about any of them. Nothing for a
 * failure of what an upload reads from.
 */
export function storeTrouble(error: unknown): StoreTrouble | undefined {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    const trouble = troubleOf(current);
    if (trouble) return trouble;
    current = "cause" in current ? current.cause : undefined;
  }
  return undefined;
}
