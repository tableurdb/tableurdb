import { cutTo, AppError, OUTBOUND_FAILURES } from "@tableurdb/core";
import { ProxyFailed } from "./proxy.js";

const BODY_SHOWN = 2_048;

/** Strings long enough to be a credential, wherever they sit in a value. */
export function secretStrings(value: unknown): string[] {
  if (typeof value === "string") return value.length >= 8 ? [value] : [];
  if (Array.isArray(value)) return value.flatMap(secretStrings);
  if (value !== null && typeof value === "object") {
    return Object.values(value).flatMap(secretStrings);
  }
  return [];
}

/** Replaces credential text in what an address answered. */
export function withoutSecrets(
  text: string,
  secrets: readonly string[],
): string {
  let out = text;
  // The longest first: one that starts another would leave its end.
  for (const secret of [...secrets].sort((a, b) => b.length - a.length)) {
    if (secret.length < 8) continue;
    out = out.split(secret).join("••••");
  }
  return out;
}

/**
 * What takes the secrets a call may have sent out of a text of its answer, as
 * they are or as an address, JSON or a form writes them. A text that is one
 * and nothing else goes however short it is; inside another, those of fewer
 * than eight characters are left, or they would take words apart.
 */
export function secretsOut(
  secrets: readonly string[],
): (text: string) => string {
  const whole = new Set(secrets);
  const written = [...new Set(secrets.flatMap(asWritten))];
  return (text) => (whole.has(text) ? "••••" : withoutSecrets(text, written));
}

/** A secret as an answer may write it. */
function asWritten(secret: string): string[] {
  const json = JSON.stringify(secret).slice(1, -1);
  const address = encodeURIComponent(secret);
  const lower = address.replace(/%[0-9A-F]{2}/g, (byte) => byte.toLowerCase());
  return [
    secret,
    json,
    json.replaceAll("/", String.raw`\/`),
    address,
    lower,
    address.replaceAll("%2F", "/"),
    lower.replaceAll("%2f", "/"),
  ];
}

/** The same, cut to what is shown or stored of a response. */
export function redactSecrets(
  text: string,
  secrets: readonly string[],
): string {
  return cutTo(withoutSecrets(text, secrets), BODY_SHOWN);
}

/** What TLS says of a certificate this instance cannot verify. */
const UNVERIFIED: ReadonlySet<unknown> = new Set([
  "CERT_HAS_EXPIRED",
  "CERT_NOT_YET_VALID",
  "CERT_SIGNATURE_FAILURE",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
]);

/** Whether a call failed because the certificate it met is not verified. */
export function isUnverified(error: unknown): boolean {
  const code =
    error instanceof Error ? (error as { code?: unknown }).code : undefined;
  return (
    UNVERIFIED.has(code) ||
    (typeof code === "string" && code.startsWith("ERR_TLS"))
  );
}

/**
 * Whether an address was refused for its name alone, which no DNS answers
 * for: whoever mistyped it is not told to allow private networks.
 */
export function isUnknownHost(refusal: unknown): boolean {
  const cause = refusal instanceof Error ? refusal.cause : undefined;
  const code = cause instanceof Error && "code" in cause ? cause.code : "";
  return code === "ENOTFOUND" || code === "EAI_AGAIN";
}

/**
 * A failure an administrator can read. The message of an unknown error
 * is not used: it often quotes the address, and some addresses are secrets.
 */
export function outboundFailureText(error: unknown): string {
  const said = OUTBOUND_FAILURES;
  if (error instanceof AppError && error.code === "invalid_outbound_target") {
    return said.blocked;
  }
  if (error instanceof AppError && error.code === "sealed_unreadable") {
    return said.sealed;
  }
  if (!(error instanceof Error)) return said.network;
  if (error.message === "Timeout") return said.timeout;
  if (error.message === "Answer too large") return said.tooLarge;
  if (/^HTTP \d{3}$/.test(error.message)) return error.message;
  if (error instanceof ProxyFailed) {
    return error.status === undefined
      ? said.proxy
      : `HTTP ${String(error.status)} (proxy)`;
  }
  const code = (error as { code?: unknown }).code;
  if (code === "EBLOCKED") return said.blocked;
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return said.unknownHost;
  if (code === "ECONNREFUSED") return said.refused;
  if (isUnverified(error)) return said.tls;
  return said.network;
}
