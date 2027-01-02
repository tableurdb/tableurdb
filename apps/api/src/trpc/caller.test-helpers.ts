/**
 * Calls the real tRPC router as browsers would, for integration tests on a
 * migrated database: each browser keeps its own cookie jar, behind one
 * client address.
 */
import { randomBytes } from "node:crypto";
import { AppError, type Role } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import type { FastifyReply, FastifyRequest } from "fastify";
import { vi } from "vitest";
import { hashPassword } from "../auth/argon2.js";
import { keyRing } from "../auth/key-ring.js";
import { mintInstallToken } from "../auth/installation-token.js";
import { createSession, SESSION_COOKIE } from "../auth/session.js";
import { createApiToken } from "../auth/tokens.js";
import { decodeBase32, totpCode } from "../auth/totp-code.js";
import { setMemberRole } from "../data/members.js";
import type { Env } from "../env.js";
import type { FileStore } from "../files/index.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import type { Context } from "./context.js";
import { appRouter } from "./router.js";

export const TEST_IP = "203.0.113.7";

/**
 * What most tests make browsers with: an environment of a fresh key and a
 * made-up address, and a hub of sockets that closes none.
 */
export function plainBrowsers(db: () => Database) {
  const env = {
    AUTH_ENCRYPTION_KEY: keyRing(randomBytes(32)),
    PUBLIC_URL: "https://grid.example.org",
  } as unknown as Env;
  const hub = {
    closeUser: () => 0,
    closeAllBut: () => 0,
    closeSession: () => 0,
  };
  return browserFactory({ db, env, hub });
}

export function browserFactory(deps: {
  db: () => Database;
  env: Env;
  hub: Context["hub"];
  ip?: string;
  /** The bus requests publish on; by default, one that records and tells no one. */
  bus?: () => Context["bus"];
}) {
  return function browser() {
    const jar: Record<string, string> = {};
    const log = { warn: vi.fn(), info: vi.fn(), error: vi.fn() };
    /** A request's context, as the server makes one for each. */
    const context = (headers: Record<string, string> = {}): Context => {
      const req = {
        cookies: jar,
        headers,
        ip: deps.ip ?? TEST_IP,
        log,
      } as unknown as FastifyRequest;
      const res = {
        // A cleared cookie is an empty one, as the browser would send none.
        setCookie: (name: string, value: string) => {
          jar[name] = value;
        },
        header: () => res,
      } as unknown as FastifyReply;
      return {
        db: deps.db(),
        bus: deps.bus?.() ?? recordingBus().bus,
        req,
        res,
        env: deps.env,
        files: { driver: "disk" } as unknown as FileStore,
        hub: deps.hub,
        sources: {
          allows: () => false,
          allowedHosts: [],
          allowPlaintext: false,
        },
        tls: () => null,
      };
    };
    const call = (headers: Record<string, string> = {}) =>
      appRouter.createCaller(context(headers));
    /**
     * The instance's first account, made as its operator makes it: the
     * token asked for as `tableurdb install-token` does, then the sign-up
     * with it (ADR 0080). On an instance that has an account already, a
     * plain sign-up.
     */
    const signUpFirst = async (input: {
      email: string;
      displayName: string;
      password: string;
    }) => {
      const made = await mintInstallToken(deps.db());
      return call().auth.signup({
        ...input,
        ...(made ? { installToken: made.token } : {}),
      });
    };
    return { jar, call, context, log, signUpFirst };
  };
}

export type TestBrowser = ReturnType<ReturnType<typeof browserFactory>>;

/**
 * An account whose address is proved, signed in in this browser: what a
 * sign-up and the link it mails make (ADR 0058), without the mail. For
 * tests whose subject is not the sign-up itself; `auth.signup` makes the
 * first account of an instance at once.
 */
export async function signUpProved(
  page: TestBrowser,
  db: Database,
  input: { email: string; displayName: string; password: string },
): Promise<string> {
  const hash = await hashPassword(input.password);
  const id = await db.transaction().execute(async (tx) => {
    const user = await tx
      .insertInto("users")
      .values({
        email: input.email.toLowerCase(),
        displayName: input.displayName,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await tx
      .insertInto("passwordHashes")
      .values({ userId: user.id, hash })
      .execute();
    return user.id;
  });
  await page
    .call()
    .auth.login({ email: input.email, password: input.password });
  return id;
}

/**
 * Makes an account for each name `ids` holds, `<name>-<suffix>@example.org`,
 * with a token of a day, and writes both where a file's tests read them.
 */
export async function makeTokenHolders<Name extends string>(
  db: Database,
  ids: Record<Name, string>,
  tokens: Record<Name, string>,
  suffix: string,
): Promise<void> {
  for (const name of Object.keys(ids) as Name[]) {
    const { id } = await db
      .insertInto("users")
      .values({ email: `${name}-${suffix}@example.org`, displayName: name })
      .returning("id")
      .executeTakeFirstOrThrow();
    ids[name] = id;
    tokens[name] = (await createApiToken(db, id, name, { days: 1 })).token;
  }
}

/**
 * Puts an account in a base at once, in its owner's name: what an
 * invitation accepted makes, without the invitation. For tests whose
 * subject is not how one joins.
 */
export async function joinBase(
  db: Database,
  input: { baseId: string; userId: string; role: Role },
): Promise<void> {
  const owner = await db
    .selectFrom("attributions")
    .select("userId")
    .where("scope", "=", "base")
    .where("scopeId", "=", input.baseId)
    .where("role", "=", "owner")
    .where("userId", "is not", null)
    .executeTakeFirstOrThrow();
  await setMemberRole(db, owner.userId ?? "", input);
}

/** "ok", or the code a call failed with: an AppError's, or tRPC's. */
export async function errorCode(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return "ok";
  } catch (error) {
    if (error instanceof AppError) return error.code;
    const cause = (error as { cause?: unknown }).cause;
    if (cause instanceof AppError) return cause.code;
    const reason = (error as { code?: string }).code;
    return reason ?? "unknown";
  }
}

/**
 * Turns on TOTP for the signed-in account and returns its secret. A code
 * for the next sign-in must be of a later step: see `nextTotp`.
 */
export async function enrollTotp(browser: TestBrowser): Promise<string> {
  const begun = await browser.call().auth.totp.begin();
  await browser.call().auth.totp.confirm({
    secret: begun.secret,
    code: totpCode(decodeBase32(begun.secret), Date.now()),
  });
  return begun.secret;
}

/** A code of the next step, which a sign-in after enrolling accepts. */
export function nextTotp(secret: string): string {
  return totpCode(decodeBase32(secret), Date.now() + 30_000);
}

/** The six-digit code a second-factor mail holds, alone on its line. */
export function emailOtpFromMail(text: string): string {
  const match = /^(\d{6})$/m.exec(text.replace(/\r/g, ""));
  if (!match?.[1]) throw new Error("no code in the mail");
  return match[1];
}

/**
 * A person's own session in a test browser, as the screens hold one: what
 * no token may do, deciding who reaches a base (ADR 0151), is asked so.
 */
export async function signedInBrowser(
  browsers: ReturnType<typeof browserFactory>,
  db: Database,
  userId: string,
): Promise<TestBrowser> {
  const browser = browsers();
  browser.jar[SESSION_COOKIE] = (await createSession(db, userId)).token;
  return browser;
}

/**
 * Calls as each person's own session, opened once for each: what no
 * token may do (ADR 0151) is asked so, by their id.
 */
export function sessionCalls(
  browsers: ReturnType<typeof browserFactory>,
  db: () => Database,
) {
  const opened = new Map<string, TestBrowser>();
  return async (userId: string) => {
    const known = opened.get(userId);
    const browser = known ?? (await signedInBrowser(browsers, db(), userId));
    opened.set(userId, browser);
    return browser.call();
  };
}
