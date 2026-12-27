import { ceilingOf } from "./limits";

/** Whether a path is a sign-in page, where `next` never points. */
export function onSignIn(pathname: string): boolean {
  return pathname === "/login" || pathname === "/signup";
}

/**
 * A path of this app to come back to once signed in. Anything else goes
 * home: another site (`//host`, or `/\host`, which browsers read as
 * `//host`), text with control characters, the sign-in pages themselves,
 * which would nest `/login?next=/login?next=…` without end, and what starts
 * or ends a single sign-on, which would sign in again and again.
 */
export function safeNext(value: string | undefined): string {
  if (
    !value ||
    !value.startsWith("/") ||
    value.startsWith("//") ||
    /[\\\p{Cc}]/u.test(value)
  ) {
    return "/";
  }
  const path = value.split(/[?#]/, 1)[0] ?? "";
  return onSignIn(path) || path.startsWith("/auth/") ? "/" : value;
}

/** Longer than any page's address; short enough for a proxy's headers. */
const MAX_RETURN_PATH = ceilingOf("protocol.return_path_chars");

/**
 * The same, for a server that writes it in a `Location` header: encoded as
 * a browser would, and judged again after, since `/.//host` only then reads
 * `//host`.
 */
export function returnPath(value: unknown): string {
  if (typeof value !== "string") return "/";
  const url = new URL(safeNext(value), "https://here.invalid");
  const path = safeNext(url.pathname + url.search + url.hash);
  return path.length > MAX_RETURN_PATH ? "/" : path;
}

/**
 * The sign-in page a server sends a browser to: its second step to do, or
 * the refusal to say, and where the person was going.
 */
export function signInPage(
  said: { mfa: 1 } | { refused: string },
  next: string,
): string {
  const [[name, value] = ["", ""]] = Object.entries(said);
  const search = new URLSearchParams({ [name]: String(value) });
  if (next !== "/") search.set("next", next);
  return `/login?${search.toString()}`;
}
