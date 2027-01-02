/**
 * Paths whose last part is a secret: a public share, a file sent to a
 * public form, an invitation, a password reset, a sign-up's link, a
 * calendar feed, a webhook automation's address.
 */
const SECRET_PREFIXES = [
  "/s/",
  "/api/shares/",
  "/invite/",
  "/reset/",
  "/signup/",
  "/notify/unsubscribe/",
  "/ical/",
  "/hooks/automations/",
];

/**
 * A record of the API named in its path: by the key of a client's table,
 * which may be an address, a name or a number someone is known by.
 */
const RECORD = /^(\/api\/v1\/tables\/[^/]+\/records\/)[^/]+/;

/**
 * A request's address as logs keep it: the secret part of a path that has
 * one masked, a record's key too, and no query string, which carries tRPC
 * inputs (share tokens, searches) and other people's words.
 */
export function logUrl(url: string): string {
  const query = url.search(/[?#]/);
  const path = query === -1 ? url : url.slice(0, query);
  const rest = query === -1 ? "" : "?…";
  const prefix = SECRET_PREFIXES.find((item) => path.startsWith(item));
  if (prefix) return `${prefix}…${rest}`;
  return `${path.replace(RECORD, (_, records: string) => `${records}…`)}${rest}`;
}

/**
 * A refused request by the route it matched, as Administration shows it:
 * its address may hold a secret, a name or a number anywhere, a route holds
 * none. One that matched no route, or one that takes anything, is told by
 * the words it shares with those the server has.
 */
export function routeNames(procedures: readonly string[] = []) {
  const words = new Set<string>(["", ...procedures]);
  /** A batch of the pages' calls names several procedures in one part. */
  const told = (part: string) =>
    part
      .split(",")
      .map((word) => (words.has(word) ? word : "…"))
      .join(",");
  return {
    /** A route the server has (Fastify's `onRoute`). */
    learn(route: string): void {
      for (const part of route.split("/")) {
        if (!/[:*]/.test(part)) words.add(part);
      }
    },
    of(url: string, route: string | undefined): string {
      if (route !== undefined && route !== CALLS && !route.includes("*")) {
        return route;
      }
      const [path = ""] = url.split(/[?#]/, 1);
      return path.split("/").map(told).join("/");
    },
  };
}

/** The route of every call the pages make: which one is its last part. */
const CALLS = "/trpc/:path";
