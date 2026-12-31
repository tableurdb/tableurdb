import rateLimit, { normalizeIP } from "@fastify/rate-limit";
import type { FastifyInstance } from "fastify";
import { publicErrorBody } from "./http.js";
import { requestLimited, requestLimitsCounted } from "./observability.js";
import type { Patience } from "./patience.js";
import {
  AppError,
  ceilingOf,
  limitIn,
  type LimitValues,
  type SettableLimitId,
} from "@tableurdb/core";

export type RateBucket =
  | "auth"
  | "oauth"
  | "signOn"
  | "share"
  | "formAnswer"
  | "api"
  | "upload"
  | "formUpload"
  | "report"
  | "app";

/** The limit of the catalogue each bucket is counted against (ADR 0132). */
export const BUCKET_LIMITS = {
  auth: "rate.auth",
  oauth: "rate.oauth",
  signOn: "rate.sign_on",
  share: "rate.share",
  formAnswer: "rate.form_answer",
  api: "rate.api",
  upload: "rate.upload",
  formUpload: "rate.form_upload",
  report: "rate.report",
  app: "rate.app",
} as const satisfies Record<RateBucket, SettableLimitId>;
requestLimitsCounted(Object.values(BUCKET_LIMITS));

/** Requests allowed per minute and per client address, by bucket, as shipped. */
export const RATE_LIMITS: Record<RateBucket, number> = {
  auth: ceilingOf("rate.auth"),
  // An application's backend, which renews the grants of all its people
  // from one address. Its secret is long and random, not a password to
  // guess: what this holds back is the work of checking it.
  oauth: ceilingOf("rate.oauth"),
  // The way to an identity provider and back: two requests a sign-in, and
  // the people of an office, behind one address, arrive together.
  signOn: ceilingOf("rate.sign_on"),
  share: ceilingOf("rate.share"),
  // Answers to public forms: each writes a row, and sets off what follows one.
  // Counted with what a link shows, a program sent as many as a page reads.
  // Room is left for a class that answers together from one address.
  formAnswer: ceilingOf("rate.form_answer"),
  api: ceilingOf("rate.api"),
  upload: ceilingOf("rate.upload"),
  // Files sent to public forms, by people who have no account: an answer
  // carries a few, and each is held a day if no answer comes (ADR 0062).
  formUpload: ceilingOf("rate.form_upload"),
  // Failures pages report: a page that fails in a loop stops here.
  report: ceilingOf("rate.report"),
  app: ceilingOf("rate.app"),
};

/**
 * The calls anyone can send without a session, or with a sign-in half
 * made, that check a password, a code or a secret link, or that mail one:
 * the tight limit per address is for them.
 */
const SIGN_IN_CALL =
  /^(auth\.(login|signup|totp\.verify|backup\.verify|email\.(send|verify)|webauthn\.authenticate\w*|invitation|acceptInvitation|erase|changePassword|requestPasswordReset|resetLink|resetPassword|confirmSignup))$/;

/**
 * The proofs a signed-in person gives before a factor or the address of
 * their account changes, or before Administration: guesses too, held by the account's lock rather than by
 * the address, since each needs the session.
 */
const PROOF_CALL =
  /^(auth\.(totp\.confirm|email\.(begin|disable)|address\.(begin|confirm)|webauthn\.(registerBegin|remove))|admin\.stepUp)$/;

/**
 * Whether a call checks a password, a code or a secret link. A request
 * names at most one such call.
 */
function checksCredential(procedure: string): boolean {
  return SIGN_IN_CALL.test(procedure) || PROOF_CALL.test(procedure);
}

/** The procedures a tRPC address names: a batch separates them by commas. */
function trpcCalls(url: string): string[] {
  const path = url.split("?")[0] ?? url;
  if (!path.startsWith("/trpc/")) return [];
  return decodeURIComponent(path.slice("/trpc/".length)).split(",");
}

/** What a public form's page sends an answer by. */
const ANSWER_CALL = "share.submit";

/** More than a public page ever asks for at once. */
const MAX_SHARE_CALLS = ceilingOf("request.link_calls");

/** Whether a request names more public-link calls than any page sends. */
export function tooManyShareCalls(url: string): boolean {
  return (
    trpcCalls(url).filter((call) => call.startsWith("share.")).length >
    MAX_SHARE_CALLS
  );
}

/**
 * Whether a request answers a public form more than once: a batch would count
 * once against the limit, and write a row for each.
 */
export function tooManyAnswers(url: string): boolean {
  return trpcCalls(url).filter((call) => call === ANSWER_CALL).length > 1;
}

/** How many of a request's calls check a credential. */
export function credentialCalls(url: string): number {
  return trpcCalls(url).filter(checksCredential).length;
}

export function rateBucket(method: string, url: string): RateBucket {
  const path = url.split("?")[0] ?? url;
  if (path.startsWith("/trpc/")) {
    const calls = trpcCalls(url);
    if (calls.some((call) => SIGN_IN_CALL.test(call))) return "auth";
    if (calls.includes(ANSWER_CALL)) return "formAnswer";
    // A sign-up's link is a token a page opens, as a public share is.
    if (
      calls.some(
        (call) => call.startsWith("share.") || call === "auth.signupLink",
      )
    ) {
      return "share";
    }
    return "app";
  }
  // No password is checked there: the provider does it.
  if (path.startsWith("/auth/")) return "signOn";
  // An application's secret is checked at these two (ADR 0094).
  if (path === "/oauth/token" || path === "/oauth/revoke") return "oauth";
  // Public addresses a token opens, as public shares are.
  if (path.startsWith("/hooks/") || path.startsWith("/ical/")) return "share";
  if (
    path.startsWith("/api/v1/") ||
    path.startsWith("/scim/") ||
    path === "/mcp"
  )
    return "api";
  if (path.startsWith("/api/shares/") && method === "POST") return "formUpload";
  if (
    (path.startsWith("/api/attachments") ||
      path.startsWith("/api/import/") ||
      path === "/api/snapshot/upload") &&
    method === "POST"
  )
    return "upload";
  if (path === "/api/client-errors") return "report";
  return "app";
}

/**
 * Whether a request reads a file of the app's build (`/assets`, each under
 * a name that changes with its content). They are not counted: a first
 * page asks for a hundred of them, so the people behind one address,
 * opening the app after an upgrade gave every file a new name, used up
 * what their pages may then ask of the server, and were refused the
 * scripts themselves. Sent from the disk as they are, they ask nothing a
 * limit protects.
 */
export function buildFile(method: string, url: string): boolean {
  return (
    (method === "GET" || method === "HEAD") &&
    (url.split("?")[0] ?? url).startsWith("/assets/")
  );
}

/** The probes that say whether the process runs and the database answers. */
const PROBES = new Set(["/health", "/healthz", "/ready", "/readyz"]);

/**
 * Whether a request asks whether the instance runs. Not counted: counting
 * asks the database, and `/health` must answer while it does not, or the
 * container is restarted for the database's fault.
 */
export function probe(url: string): boolean {
  return PROBES.has(url.split("?")[0] ?? url);
}

/** One window of counting: a minute. */
const RATE_WINDOW_MS = 60_000;

/** What one IPv6 client is given at least: it may use any address of it. */
const IPV6_CLIENT_PREFIX = 64;

/**
 * The address a request is counted under (ADR 0159): an IPv4 address,
 * however it is written, or the network of an IPv6 one. Counted by its
 * full address, an IPv6 client would send each request from another and
 * never reach a limit. A connection already closed has no address.
 */
export function countedAddress(address: string | undefined): string {
  return address ? normalizeIP(address, IPV6_CLIENT_PREFIX) : "none";
}

/**
 * Counts each address's requests by kind, a minute at a time. Given a
 * store, in it: the instance's is PostgreSQL (ADR 0132), so every process
 * counts the same requests and a limit holds however many serve; and the
 * windows that ended are removed each minute. A test's server counts in
 * its own memory.
 */
export async function registerRateLimit(
  app: FastifyInstance,
  shared?: {
    store: NonNullable<Parameters<typeof rateLimit>[1]>["store"];
    prune: (timeWindow: number) => Promise<void>;
    /** What Administration set ("Limits and usage"), read through a cache. */
    values: () => Promise<LimitValues>;
    /** How long a request waits for them: as long as for its count. */
    patience: Patience;
  },
): Promise<void> {
  let set: LimitValues = {};
  if (shared) {
    let pruning: ReturnType<typeof setInterval> | undefined;
    app.addHook("onReady", (done) => {
      pruning = setInterval(() => {
        shared.prune(RATE_WINDOW_MS).catch((error: unknown) => {
          app.log.warn({ err: error }, "rate windows not pruned");
        });
      }, RATE_WINDOW_MS);
      pruning.unref();
      done();
    });
    app.addHook("onClose", (_instance, done) => {
      clearInterval(pruning);
      done();
    });
  }
  await app.register(rateLimit, {
    ...(shared ? { store: shared.store } : {}),
    timeWindow: RATE_WINDOW_MS,
    allowList: (request) =>
      buildFile(request.method, request.url) || probe(request.url),
    keyGenerator: (request) =>
      `${countedAddress(request.ip)}:${rateBucket(request.method, request.url)}`,
    max: async (request) => {
      const bucket = rateBucket(request.method, request.url);
      if (!shared) return RATE_LIMITS[bucket];
      // Settings that cannot be read, or not in the time a count is
      // waited for, leave the limits as last read, or as shipped: a
      // database that says nothing would hold the request here for a
      // statement's whole limit, before the wait its own work then meets.
      set = await shared.patience.hear(shared.values).catch(() => set);
      return limitIn(BUCKET_LIMITS[bucket], set);
    },
    // Counted, so that an operator sees whom a limit turns away before
    // anyone says so: many people behind one address, or a client run wild.
    onExceeded: (request) => {
      requestLimited(BUCKET_LIMITS[rateBucket(request.method, request.url)]);
    },
    // Refused under a code of its own, as every refusal is: whoever reads
    // the answer (the app, an API's client, SCIM's) tells a request to
    // send again later from one that would be refused whenever sent. The
    // plugin has already written, in `Retry-After`, when the minute ends.
    errorResponseBuilder: () => new AppError("rate_limited"),
  });
  // One guess a request: a batch naming several credential checks would
  // count once above and try them all.
  app.addHook("onRequest", async (request, reply) => {
    if (
      credentialCalls(request.url) > 1 ||
      tooManyShareCalls(request.url) ||
      tooManyAnswers(request.url)
    ) {
      return reply.code(400).send(publicErrorBody(400));
    }
  });
}
