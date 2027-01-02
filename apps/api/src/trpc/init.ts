import { AsyncLocalStorage } from "node:async_hooks";
import { nestsPast } from "./input-depth.js";
import "@fastify/cookie";
import {
  AppError,
  invalidInputAt,
  PAGE_PERSON_HEADER,
  unwritableTextAt,
  UNATTENDED_HEADER,
  type MadeNames,
} from "@tableurdb/core";
import { initTRPC, TRPCError } from "@trpc/server";
import { assertNotInMaintenance } from "../auth/access.js";
import type { Factors } from "../auth/factors.js";
import { findLoginChallenge, MFA_COOKIE } from "../auth/challenge.js";
import { inTurn } from "../auth/guess-turns.js";
import { findApiToken, namesApiToken } from "../auth/tokens.js";
import {
  type FoundSession,
  SESSION_COOKIE,
  findSession,
  pageOfAnother,
  renewSession,
  sessionCookieOptions,
} from "../auth/session.js";
import { type Acting, runActing } from "../data/acting-context.js";
import { type Declaration, runDeclared } from "../access/declaration.js";
import type { SessionUser } from "../auth/session.js";
import type { Context } from "./context.js";
import { publicFailure } from "../data/pg-error.js";
import { describeTRPCError, toTRPCError } from "./map-error.js";
import { measureProcedure } from "../observability.js";
import { madeNamesFor } from "../settings.js";
import { tokenRefusal } from "./token-rule.js";

export const t = initTRPC
  .context<Context>()
  .meta<Declaration>()
  .create({
    errorFormatter({ shape, error }) {
      const reason = describeTRPCError(error);
      return {
        ...shape,
        message:
          reason.code === "internal_error"
            ? "Internal error"
            : // What a schema said of the input stays in the server's log.
              reason.code === "invalid_input"
              ? "Invalid input"
              : shape.message,
        data: {
          ...shape.data,
          stack: undefined,
          // What the client translates (ADR 0013); the message is for logs.
          reason: {
            code: reason.code,
            detail: reason.detail,
            record: reason.record,
            field: reason.field,
          },
        },
      };
    },
  });

/** What a page read and sends back to compare, as a client's database holds it. */
const READ_BACK: ReadonlySet<string> = new Set(["expected", "seen"]);

/**
 * The base of every procedure: a public error thrown anywhere in a body
 * reaches the client with its status and code, never as an internal one.
 */
export const baseProcedure = t.procedure.use(
  async ({ ctx, next, path, type, getRawInput, meta }) => {
    try {
      const raw = await getRawInput();
      if (nestsPast(raw)) throw toTRPCError(new AppError("invalid_input"));
      const unwritable = unwritableTextAt(raw, READ_BACK);
      if (unwritable) throw toTRPCError(invalidInputAt(unwritable));
      // Who calls is read once, here, and held for the call, and for the
      // calls it makes of its own for the same request (a first page's
      // read asks its parts). A caller built without a request (a test of
      // error mapping) is no one.
      const request = ctx.req as typeof ctx.req | undefined;
      const caller = request
        ? (callerHeld(ctx) ?? (await callerOf(ctx)))
        : null;
      if (
        caller?.session &&
        pageOfAnother(ctx.req.headers, caller.session.user)
      ) {
        ctx.res.header(PAGE_PERSON_HEADER, "another");
        throw new TRPCError({ code: "UNAUTHORIZED" });
      }
      // A token's scope, asked per call: the calls of one request may
      // differ in what they are. A token that no longer works is refused
      // later, by `requireUser`, and a public procedure does not ask.
      const refusal =
        caller?.bearer && tokenRefusal(caller.bearer.scope, type, path);
      if (refusal) {
        ctx.req.log.warn("access denied");
        throw toTRPCError(new AppError(refusal));
      }
      // Timed and traced per procedure, under its HTTP request (ADR 0018).
      const run = () =>
        measureProcedure(
          path,
          ctx.req,
          () =>
            holdCaller(ctx, caller, () =>
              runActing(actingOf(caller), () =>
                runDeclared(
                  path,
                  meta ?? {},
                  // A mutation goes to its end, whoever still waits for it.
                  () =>
                    type === "query" && ctx.readBudget
                      ? ctx.readBudget.during(() => next())
                      : next(),
                  (message) => {
                    ctx.req.log.warn(message);
                  },
                ),
              ),
            ),
          (result) =>
            !result.ok &&
            result.error.code === "INTERNAL_SERVER_ERROR" &&
            publicFailure(result.error.cause) === null,
        );
      const subject = request
        ? await guessSubject(ctx, path, meta, await getRawInput())
        : null;
      const result = await (subject === null ? run() : inTurn(subject, run));
      const failure =
        !result.ok && result.error.code === "INTERNAL_SERVER_ERROR"
          ? publicFailure(result.error.cause)
          : null;
      if (failure) throw toTRPCError(failure);
      return result;
    } catch (error) {
      const failure = publicFailure(error);
      throw failure ? toTRPCError(failure) : error;
    }
  },
);

/**
 * A procedure, with what it asks said where it is defined
 * (`access/declaration.ts`): `trpc/declared.integration.test.ts` refuses
 * one that does not.
 */
export function asking(declaration: Declaration) {
  return baseProcedure.meta(declaration);
}

/**
 * Who a request names: an API token, or else the session its cookie
 * holds. Each is read once a call (`callerOf`), with what the call then
 * asks of it: whose rights, the renewal.
 */
type Caller = {
  bearer: Awaited<ReturnType<typeof findApiToken>>;
  session: FoundSession | null;
};

const heldCaller = new AsyncLocalStorage<{
  ctx: Context;
  caller: Caller | null;
}>();

function callerOf(ctx: Context): Promise<Caller> {
  return sharedLookup(ctx, "caller", async () => {
    const authorization = ctx.req.headers.authorization;
    return namesApiToken(authorization)
      ? { bearer: await findApiToken(ctx.db, authorization), session: null }
      : {
          bearer: null,
          session: await findSession(ctx.db, ctx.req.cookies[SESSION_COOKIE]),
        };
  });
}

function holdCaller<T>(ctx: Context, caller: Caller | null, fn: () => T): T {
  return heldCaller.run({ ctx, caller }, fn);
}

/**
 * Who the call under way read for this request, when there is one: never
 * what a call read for another request.
 */
function callerHeld(ctx: Context): Caller | null | undefined {
  const held = heldCaller.getStore();
  return held?.ctx === ctx ? held.caller : undefined;
}

/** Who this call's request names, as the call read it when it started. */
async function callerNow(ctx: Context): Promise<Caller> {
  return callerHeld(ctx) ?? (await callerOf(ctx));
}

/** A token never acts as someone. A session does, for this call only. */
function actingOf(caller: Caller | null): Acting | null {
  const user = caller?.session?.user;
  return user?.actingAs
    ? { actorId: user.id, personId: user.actingAs.id }
    : null;
}

/** The session the call's cookie names, when the call is not a token's. */
export async function callSession(ctx: Context): Promise<FoundSession | null> {
  return (await callerNow(ctx)).session;
}

/**
 * The second factors of the account this call is for, as the statement
 * that found its session or its token read them: the policy's gate asks
 * nothing more. None when the request names no one.
 */
export async function callFactors(ctx: Context): Promise<Factors | undefined> {
  const { bearer, session } = await callerNow(ctx);
  return (bearer ?? session)?.factors;
}

/**
 * What a sign-in guesses at, so that such guesses take turns
 * (`auth/guess-turns`): the address it names, or the account its second
 * step is for, read from the sign-in under way and never from what the
 * call sends. The proofs of a signed-in person take their account's turn
 * where they are compared (`auth/proofs`); no other call guesses at an
 * account.
 */
async function guessSubject(
  ctx: Context,
  path: string,
  meta: Declaration | undefined,
  input: unknown,
): Promise<string | null> {
  if (path === "auth.login") {
    const email =
      typeof input === "object" && input !== null && "email" in input
        ? input.email
        : undefined;
    return typeof email === "string" ? `email:${email.toLowerCase()}` : null;
  }
  if (meta?.exception !== "secondFactor") return null;
  const challenge = await findLoginChallenge(
    ctx.db,
    ctx.req.cookies[MFA_COOKIE],
  );
  return challenge ? `account:${challenge.userId}` : null;
}

/**
 * The procedures of one request start together (a page sends its queries
 * as one batch), and each asks who is calling. While that lookup is in
 * flight they share it; once it has answered, the next one asks again, so
 * nothing is read from an answer older than the lookup itself.
 */
const inFlight = new WeakMap<Context, Map<string, Promise<unknown>>>();

export function sharedLookup<T>(
  ctx: Context,
  key: string,
  run: () => Promise<T>,
): Promise<T> {
  const lookups = inFlight.get(ctx) ?? new Map<string, Promise<unknown>>();
  inFlight.set(ctx, lookups);
  const pending = lookups.get(key);
  if (pending) return pending as Promise<T>;
  const lookup = run().finally(() => {
    lookups.delete(key);
  });
  lookups.set(key, lookup);
  return lookup;
}

export function requireUser(ctx: Context): Promise<SessionUser> {
  return sharedLookup(ctx, "user", () => findUser(ctx));
}

async function findUser(ctx: Context): Promise<SessionUser> {
  const { bearer, session } = await callerNow(ctx);
  if (bearer) {
    await assertNotInMaintenance(ctx.db, bearer.user);
    ctx.tokenScope = bearer.scope;
    return bearer.user;
  }
  if (!session) {
    ctx.req.log.warn("access denied");
    throw new TRPCError({ code: "UNAUTHORIZED" });
  }
  await assertNotInMaintenance(ctx.db, session.user);
  await extendSessionCookie(ctx, session);
  return session.user;
}

/**
 * Slides the idle timeout and re-sends the cookie with the new expiry. Not
 * for a call the page made with nobody at it: a screen left open, which
 * reads its lists again by itself, would never sign its person out.
 */
export async function extendSessionCookie(
  ctx: Context,
  session: FoundSession,
): Promise<void> {
  if (ctx.req.headers[UNATTENDED_HEADER] !== undefined) return;
  const token = ctx.req.cookies[SESSION_COOKIE];
  const next = await renewSession(ctx.db, session);
  if (next && token) {
    ctx.res.setCookie(SESSION_COOKIE, token, sessionCookieOptions(next));
  }
}

/** The names TableurDB makes up for this request, in the app's language. */
export function requestNames(ctx: Context): Promise<MadeNames> {
  return madeNamesFor(ctx.db, ctx.req.headers["accept-language"]);
}
