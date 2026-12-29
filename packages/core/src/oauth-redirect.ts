import { ceilingOf } from "./limits";

const HTTPS_OR_LOOPBACK =
  /^(https:\/\/.+|http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/.*)?)$/i;

/**
 * Whether an application may be sent back to this address with a code
 * (RFC 6749, 3.1.2): HTTPS, or HTTP on the machine's own loopback; no
 * fragment, and no account named in it. A backslash is refused: a
 * browser reads it as the end of the host.
 */
export function isRedirectAddress(address: string): boolean {
  if (
    address.length > 2_000 ||
    address.includes("\\") ||
    address.includes("#") ||
    !HTTPS_OR_LOOPBACK.test(address) ||
    !URL.canParse(address)
  ) {
    return false;
  }
  const url = new URL(address);
  return url.username === "" && url.password === "";
}

const LOOPBACK = /^(?:127(?:\.\d+){3}|(?:.+\.)?localhost\.?|\[::1\])$/;

/**
 * Whether an address leads to the machine the browser runs on, by HTTP or by
 * HTTPS: every name under `localhost` does.
 */
export function isLoopbackAddress(address: string): boolean {
  return URL.canParse(address) && LOOPBACK.test(new URL(address).hostname);
}

/** A loopback address without its port, which its program takes as it can. */
function withoutPort(address: string): string {
  const url = new URL(address);
  url.port = "";
  return url.href;
}

/**
 * Whether an application registered the address it asks to be sent back to:
 * character for character, but for the port of the machine's own loopback,
 * which a program takes among those that are free when it starts (RFC 8252,
 * section 7.3).
 */
export function isRegisteredRedirect(
  asked: string,
  registered: readonly string[],
): boolean {
  if (!isRedirectAddress(asked)) return false;
  if (registered.includes(asked)) return true;
  if (!isLoopbackAddress(asked)) return false;
  return registered.some(
    (address) =>
      isLoopbackAddress(address) && withoutPort(address) === withoutPort(asked),
  );
}

/** The longest address an application introduces itself by. */
export const APPLICATION_ADDRESS_MAX_LENGTH = ceilingOf(
  "application.address_characters",
);

/**
 * The host of an application that introduces itself by an address (ADR
 * 0276): where it publishes what it is. Null for a name that is no such
 * address: it is HTTPS, holds a path, and is written as a browser writes
 * it, so that one document has one name; no port, account, query or fragment.
 */
export function applicationHost(clientId: string): string | null {
  if (
    clientId.length > APPLICATION_ADDRESS_MAX_LENGTH ||
    !clientId.startsWith("https://") ||
    !URL.canParse(clientId)
  ) {
    return null;
  }
  const url = new URL(clientId);
  const plain =
    url.href === clientId &&
    url.pathname !== "/" &&
    url.port === "" &&
    url.username === "" &&
    url.password === "" &&
    !/[?#]/.test(clientId);
  return plain ? url.host : null;
}

/** A host name in lower case, `app.example.org`: no port, no address. */
export const HOST_NAME =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/**
 * The hosts typed one per line or between commas, each once: a whole
 * address pasted there gives its host.
 */
export function typedHosts(text: string): string[] {
  const typed = text
    .split(/[\n,]+/)
    .map((line) => line.trim().toLowerCase())
    .filter((line) => line !== "");
  return [
    ...new Set(
      typed.map((line) =>
        line.startsWith("https://") && URL.canParse(line)
          ? new URL(line).hostname
          : line,
      ),
    ),
  ];
}

/** The addresses typed one per line, each once. */
export function redirectAddresses(text: string): string[] {
  const typed = text.split("\n").map((line) => line.trim());
  return [...new Set(typed.filter((line) => line !== ""))];
}
