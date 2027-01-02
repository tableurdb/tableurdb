/**
 * What went wrong reaching a source, as an administrator can fix it; never
 * the driver's own text, which may quote an account or a name.
 */
import { isIP } from "node:net";
import { AppError } from "@tableurdb/core";

/** Node's codes for a certificate it refuses, but those in ERR_TLS. */
const TLS_CODES = new Set([
  "SELF_SIGNED_CERT_IN_CHAIN",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "CERT_HAS_EXPIRED",
  "CERT_NOT_YET_VALID",
  "CERT_SIGNATURE_FAILURE",
  "CERT_CHAIN_TOO_LONG",
  "CERT_REVOKED",
  "CERT_REJECTED",
  "CERT_UNTRUSTED",
  "INVALID_CA",
  "INVALID_PURPOSE",
  "PATH_LENGTH_EXCEEDED",
  "UNABLE_TO_GET_ISSUER_CERT",
  // Ours, for a key or a signature too weak, which Node leaves unnamed.
  "CERT_TOO_WEAK",
  // Any other reason to refuse one.
  "UNSPECIFIED",
]);

/** A server that answers a TLS hello with something else speaks none. */
const NO_TLS_CODES = new Set([
  "ERR_SSL_WRONG_VERSION_NUMBER",
  "ERR_SSL_PACKET_LENGTH_TOO_LONG",
  "ERR_SSL_UNEXPECTED_EOF_WHILE_READING",
]);

/** It speaks a TLS too old to be taken: 1.2 is the least. */
const OLD_TLS_CODES = new Set([
  "ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION",
  "ERR_SSL_UNSUPPORTED_PROTOCOL",
]);

const NETWORK_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EPIPE",
  // Nobody answered the call, as behind a firewall that drops it.
  "ETIMEDOUT",
]);

/**
 * OpenSSL's words for it, and the code for each: where the server's answer
 * arrives while the driver writes, Node names the write (`EPROTO`), and a
 * driver may write a code of its own over Node's.
 */
const OLD_TLS_MESSAGES: ReadonlyArray<readonly [RegExp, string]> = [
  [/alert protocol version/i, "ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION"],
  [/unsupported protocol/i, "ERR_SSL_UNSUPPORTED_PROTOCOL"],
];

/** The code of a TLS too old to be taken, read from an error's message. */
export function oldTlsCode(message: string): string | undefined {
  return OLD_TLS_MESSAGES.find(([words]) => words.test(message))?.[1];
}

/** Node's words for a TLS hello a server cut short: it speaks none. */
const NO_TLS_MESSAGE = "before secure TLS connection was established";

/**
 * Every error code along an error's causes, the outermost first, with those
 * of each address tried when a name has several.
 */
export function codesOf(error: unknown): string[] {
  const codes: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 8 && current; depth += 1) {
    if (typeof current !== "object") break;
    const tried: unknown[] =
      current instanceof AggregateError ? current.errors : [];
    for (const item of [current, ...tried]) {
      if (!item || typeof item !== "object") continue;
      if (!("code" in item) || typeof item.code !== "string") continue;
      const message = item instanceof Error ? item.message : "";
      codes.push(
        message.includes(NO_TLS_MESSAGE)
          ? "ERR_SSL_UNEXPECTED_EOF_WHILE_READING"
          : item.code === "UNSPECIFIED"
            ? (certificateCode(message) ?? item.code)
            : item.code === "EPROTO"
              ? (oldTlsCode(message) ?? item.code)
              : item.code,
      );
    }
    current = "cause" in current ? current.cause : undefined;
  }
  return codes;
}

/** Node's words for a certificate it refuses, and the code for each. */
const CERTIFICATE_MESSAGES: ReadonlyArray<readonly [RegExp, string]> = [
  [/self[- ]signed certificate in/i, "SELF_SIGNED_CERT_IN_CHAIN"],
  [/self[- ]signed certificate/i, "DEPTH_ZERO_SELF_SIGNED_CERT"],
  [/verify the first certificate/i, "UNABLE_TO_VERIFY_LEAF_SIGNATURE"],
  [/get (local )?issuer certificate/i, "UNABLE_TO_GET_ISSUER_CERT_LOCALLY"],
  [/certificate has expired/i, "CERT_HAS_EXPIRED"],
  [/certificate is not yet valid/i, "CERT_NOT_YET_VALID"],
  [/does not match certificate/i, "ERR_TLS_CERT_ALTNAME_INVALID"],
  [/(key|digest algorithm) too weak/i, "CERT_TOO_WEAK"],
];

/**
 * The code of a refused certificate read from its message, for a driver
 * that writes its own code over Node's.
 */
export function certificateCode(message: string): string | undefined {
  return CERTIFICATE_MESSAGES.find(([words]) => words.test(message))?.[1];
}

/**
 * A server that lets no such connection in from where TableurDB calls: no
 * line of `pg_hba.conf` for it, no account for this host. The address is
 * the one the server saw, which its administrator has to allow; nothing
 * else of its message is kept.
 */
export function addressRefused(error: Error): AppError {
  const address = error.message
    .split(/[\s"'«»“”‘’„,;()[\]]+/)
    .find((word) => isIP(word) !== 0);
  return address
    ? new AppError("source_address_refused", address, { cause: error })
    : new AppError("source_address_refused", { cause: error });
}

/**
 * The failure of a connection, told from the system's error codes along
 * the error's causes: an untrusted certificate, a server without TLS, a
 * host that does not answer. Null when it is none of them.
 */
export function connectionError(error: unknown): AppError | null {
  if (error instanceof AppError) return error;
  for (const code of codesOf(error)) {
    if (TLS_CODES.has(code) || code.startsWith("ERR_TLS")) {
      return new AppError("source_tls_failed", code, { cause: error });
    }
    if (NO_TLS_CODES.has(code)) {
      return new AppError("source_tls_unavailable", { cause: error });
    }
    if (OLD_TLS_CODES.has(code)) {
      return new AppError("source_tls_too_old", { cause: error });
    }
    if (code === "ESOCKETTIMEDOUT") {
      return new AppError("source_timeout", { cause: error });
    }
    if (NETWORK_CODES.has(code))
      return new AppError("source_unreachable", code, { cause: error });
  }
  return null;
}
