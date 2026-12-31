/**
 * What a request refused for its address's rate is told, by each door of
 * the server as it starts: the refusal's own code and when to ask again,
 * in the shape that door's clients read. Told as any refused request, it
 * was given up by a client that would have waited; told in a shape its
 * client did not read, it was taken for a server that did not answer.
 */
import { randomBytes } from "node:crypto";
import type { Database } from "@tableurdb/db";
import type { FastifyInstance, InjectOptions } from "fastify";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { giveInstanceRole } from "./auth/instance-roles.test-helpers.js";
import { readEnv } from "./env.js";
import { createFileStore } from "./files/index.js";
import type { RateBucket } from "./rate-limit.js";
import { recordingBus } from "./realtime/recording-bus.test-helpers.js";
import { createScimToken } from "./scim/tokens.js";
import { createApp } from "./server.js";
import { createTestDatabase } from "./test-database.js";

describe("a request past its address's rate", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let app: FastifyInstance;

  beforeAll(async () => {
    const created = await createTestDatabase("rate_limited");
    db = created.db;
    close = created.close;
    const env = readEnv({
      DATABASE_URL: created.url,
      AUTH_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
      PUBLIC_URL: "https://grid.example.org",
    });
    app = await createApp({
      env,
      db,
      bus: recordingBus().bus,
      files: createFileStore(env),
    });
    await app.ready();
  }, 120_000);

  afterAll(async () => {
    await app.close();
    await close?.();
  });

  /**
   * An address that has sent all a kind of request may send: its count
   * written as the store keeps it, for this minute and the next, so that
   * a test sends no hundreds of requests and does not depend on the
   * minute turning under it.
   */
  const spend = (address: string, bucket: RateBucket) =>
    sql`
      insert into rate_windows ("key", window_start, hits)
      select ${`${address}:${bucket}`},
             date_bin(interval '1 minute', now(), timestamptz 'epoch') + step,
             1000000
        from (values (interval '0'), (interval '1 minute')) as steps (step)
      on conflict ("key", window_start) do update set hits = excluded.hits
    `.execute(db);

  const json = { "content-type": "application/json" };
  const DOORS: Array<[string, RateBucket, InjectOptions]> = [
    [
      "a sign-in",
      "auth",
      { method: "POST", url: "/trpc/auth.login", headers: json, payload: "{}" },
    ],
    ["a page's read", "app", { method: "GET", url: "/trpc/session.current" }],
    ["the tables' API", "api", { method: "GET", url: "/api/v1/bases" }],
    [
      "the tools an assistant calls",
      "api",
      { method: "POST", url: "/mcp", headers: json, payload: "{}" },
    ],
    [
      "an application's token",
      "oauth",
      { method: "POST", url: "/oauth/token", headers: json, payload: "{}" },
    ],
    [
      "a provider's own logout",
      "signOn",
      {
        method: "POST",
        url: "/auth/oidc/backchannel-logout",
        headers: json,
        payload: "{}",
      },
    ],
    [
      "an answer to a public form",
      "formAnswer",
      {
        method: "POST",
        url: "/trpc/share.submit",
        headers: json,
        payload: "{}",
      },
    ],
    [
      "a file sent to a table",
      "upload",
      { method: "POST", url: "/api/attachments?tableId=none" },
    ],
  ];

  it.each(DOORS)(
    "is told so by its code, with when to ask again: %s",
    async (_door, bucket, request) => {
      const remoteAddress = `203.0.113.${String(DOORS.findIndex(([, , r]) => r === request) + 10)}`;
      // Within its rate the request is answered for what it is.
      const within = await app.inject({ ...request, remoteAddress });
      expect(within.statusCode).not.toBe(429);
      await spend(remoteAddress, bucket);
      const past = await app.inject({ ...request, remoteAddress });
      expect(past.statusCode).toBe(429);
      expect(past.json()).toEqual({
        error: "Too many requests from this address",
        code: "rate_limited",
      });
      const wait = Number(past.headers["retry-after"]);
      expect(wait).toBeGreaterThanOrEqual(1);
      expect(wait).toBeLessThanOrEqual(60);
      // Another address is another count.
      const other = await app.inject({
        ...request,
        remoteAddress: "203.0.113.200",
      });
      expect(other.statusCode).toBe(within.statusCode);
    },
  );

  it("is a 429 to an identity provider's client too, in SCIM's own words", async () => {
    const admin = (
      await db
        .insertInto("users")
        .values({ email: "admin@example.org", displayName: "Admin" })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    await giveInstanceRole(db, admin);
    const { token } = await createScimToken(db, admin, "provider");
    const request = {
      method: "GET",
      url: "/scim/v2/Users",
      headers: { authorization: `Bearer ${token}` },
      remoteAddress: "203.0.113.30",
    } as const;
    expect((await app.inject(request)).statusCode).toBe(200);
    await spend(request.remoteAddress, "api");
    const past = await app.inject(request);
    // A provider's client sends again after a 429; a 400 said to it that
    // the request itself was wrong, and to give it up.
    expect(past.statusCode).toBe(429);
    expect(past.headers["content-type"]).toContain("application/scim+json");
    expect(past.json()).toEqual({
      schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"],
      status: "429",
      detail: "Too many requests",
    });
    expect(Number(past.headers["retry-after"])).toBeGreaterThanOrEqual(1);
  });

  it("is said on the sign-in page to a person on their way to their provider", async () => {
    const request = {
      method: "GET",
      url: "/auth/oidc/start",
      remoteAddress: "203.0.113.31",
    } as const;
    const within = await app.inject(request);
    expect(within.headers.location).not.toBe("/login?refused=rate_limited");
    await spend(request.remoteAddress, "signOn");
    const past = await app.inject(request);
    expect(past.statusCode).toBe(303);
    expect(past.headers.location).toBe("/login?refused=rate_limited");
    const going = await app.inject({ ...request, query: { next: "/t/abc" } });
    expect(going.headers.location).toBe(
      "/login?refused=rate_limited&next=%2Ft%2Fabc",
    );
  });
});
