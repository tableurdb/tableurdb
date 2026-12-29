/**
 * An application that introduces itself by an address (ADR 0276), from the
 * page that asks a person to the end of its grant, through the real router
 * and the grant's own addresses, on a migrated database. The document at
 * its address is the test's.
 */
import { randomBytes } from "node:crypto";
import type { Database } from "@tableurdb/db";
import Fastify, { type FastifyInstance } from "fastify";
import { sql } from "kysely";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { keyRing } from "../auth/key-ring.js";
import { findApiToken } from "../auth/tokens.js";
import type { Env } from "../env.js";
import { acceptFormBodies } from "../http.js";
import { forgetApplications } from "../oauth/applications.js";
import { holdLiveClient } from "../oauth/clients.js";
import { codeChallengeS256 } from "../oauth/pkce.js";
import { registerOauth } from "../oauth/routes.js";
import { createTestDatabase } from "../test-database.js";
import {
  browserFactory,
  enrollTotp,
  errorCode,
  joinBase,
  signUpProved,
} from "./caller.test-helpers.js";

const asked = vi.hoisted(() => vi.fn());
vi.mock("../outbound/index.js", async (original) => ({
  ...(await original<object>()),
  requestOutbound: asked,
}));

const suffix = randomBytes(6).toString("hex");
const PASSWORD = "correct horse battery staple";
const HOST = "app.example.org";
const ADDRESS = `https://${HOST}/oauth/client.json`;
const OTHER = "https://other.example.net/client.json";
const VERIFIER = randomBytes(32).toString("base64url");
/** What the program listens on: the port is the one it found free. */
const BACK = "http://localhost:51234/callback";

describe("an application that introduces itself by an address", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let app: FastifyInstance;
  const env = {
    AUTH_ENCRYPTION_KEY: keyRing(randomBytes(32)),
    PUBLIC_URL: "https://grid.example.org",
  } as unknown as Env;
  const hub = {
    closeUser: () => 0,
    closeAllBut: () => 0,
    closeSession: () => 0,
  };
  const browser = browserFactory({ db: () => db, env, hub });
  const admin = browser();
  const person = browser();
  let personId = "";
  let baseId = "";

  const account = (who: string) => ({
    email: `${who}-${suffix}@example.org`,
    displayName: who,
    password: PASSWORD,
  });

  const allow = (hosts: string[]) =>
    admin.call().admin.updateSettings({ applicationHosts: hosts });

  const consent = (change: { clientId?: string; redirectUri?: string } = {}) =>
    person.call().auth.oauthConsent({
      clientId: ADDRESS,
      redirectUri: BACK,
      codeChallenge: codeChallengeS256(VERIFIER),
      baseIds: [baseId],
      readOnly: true,
      ...change,
    });

  /** What the application posts, which proves itself by nothing. */
  const post = (path: string, fields: Record<string, string>) =>
    app.inject({
      method: "POST",
      url: `/oauth/${path}`,
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        client_id: ADDRESS,
        ...fields,
      }).toString(),
    });
  const exchange = (code: string, change: Record<string, string> = {}) =>
    post("token", {
      grant_type: "authorization_code",
      code,
      redirect_uri: BACK,
      code_verifier: VERIFIER,
      resource: "https://grid.example.org/mcp",
      ...change,
    });
  const renew = (refreshToken: string) =>
    post("token", { grant_type: "refresh_token", refresh_token: refreshToken });
  type Tokens = { access_token: string; refresh_token: string };
  const granted = async () => {
    const answer = await exchange((await consent()).code);
    expect(answer.statusCode, answer.body).toBe(200);
    return answer.json<Tokens>();
  };
  const works = async (tokens: Tokens) =>
    (await findApiToken(db, `Bearer ${tokens.access_token}`)) !== null;
  const says = (change: Record<string, unknown> = {}) =>
    asked.mockImplementation(({ url }: { url: string }) =>
      Promise.resolve({
        status: 200,
        headers: {},
        body: JSON.stringify({
          client_id: url,
          client_name: "Notebook assistant",
          redirect_uris: ["http://localhost/callback"],
          token_endpoint_auth_method: "none",
          ...change,
        }),
      }),
    );

  beforeAll(async () => {
    const created = await createTestDatabase("oauth_introduced");
    db = created.db;
    close = created.close;
    app = Fastify();
    acceptFormBodies(app);
    registerOauth(app, { db, publicUrl: env.PUBLIC_URL });
    await admin.signUpFirst(account("admin"));
    await enrollTotp(admin);
    await admin.call().admin.stepUp({ password: PASSWORD });
    baseId = (await admin.call().catalog.createBase({ name: "Ledger" })).id;
    personId = await signUpProved(person, db, account("person"));
    await joinBase(db, { baseId, userId: personId, role: "viewer" });
  }, 120_000);

  beforeEach(() => {
    forgetApplications();
    asked.mockReset();
    says();
  });

  afterAll(async () => {
    await app.close();
    await close?.();
  });

  it("is refused until an administrator allows its host, and nobody is called", async () => {
    expect(
      await errorCode(person.call().auth.oauthClient({ clientId: ADDRESS })),
    ).toBe("application_host_refused");
    expect(await errorCode(consent())).toBe("application_host_refused");
    await allow([HOST]);
    expect(
      await errorCode(person.call().auth.oauthClient({ clientId: OTHER })),
    ).toBe("application_host_refused");
    // Nor for someone who has not signed in.
    expect(
      await errorCode(browser().call().auth.oauthClient({ clientId: ADDRESS })),
    ).toBe("UNAUTHORIZED");
    await app.inject({
      method: "GET",
      url: "/oauth/authorize",
      query: { client_id: ADDRESS, redirect_uri: BACK, response_type: "token" },
    });
    expect(asked).not.toHaveBeenCalled();
  });

  it("is named on the page that asks, with its host, and leaves nothing until it is allowed", async () => {
    expect(await person.call().auth.oauthClient({ clientId: ADDRESS })).toEqual(
      {
        name: "Notebook assistant",
        redirectUris: ["http://localhost/callback"],
        host: HOST,
        issuer: "https://grid.example.org",
      },
    );
    expect(await admin.call().admin.oauthClients.list()).toEqual([]);
    for (const redirectUri of [
      "http://localhost:51234/elsewhere",
      "http://127.0.0.1:51234/callback",
      "https://elsewhere.example/callback",
    ]) {
      expect(await errorCode(consent({ redirectUri }))).toBe("invalid_input");
    }
    expect(await admin.call().admin.oauthClients.list()).toEqual([]);
  });

  it("is given a token for its code and its verifier, with no secret, and renews it once", async () => {
    const { code } = await consent();
    // What it said when it was allowed, before anything is exchanged.
    expect(await admin.call().admin.oauthClients.list()).toMatchObject([
      {
        clientId: ADDRESS,
        host: HOST,
        name: "Notebook assistant",
        revokedAt: null,
      },
    ]);
    const secret = await exchange(code, { client_secret: "tdbs_made_up" });
    expect([secret.statusCode, secret.json()]).toEqual([
      401,
      { error: "invalid_client" },
    ]);
    const verifier = await exchange(code, { code_verifier: "w".repeat(43) });
    expect([verifier.statusCode, verifier.json()]).toEqual([
      400,
      { error: "invalid_grant" },
    ]);
    // The address the person was sent to, its port included.
    expect(
      (await exchange(code, { redirect_uri: "http://localhost:4/callback" }))
        .statusCode,
    ).toBe(400);

    const first = await exchange(code);
    expect(first.statusCode).toBe(200);
    const tokens = first.json<Tokens>();
    const found = await findApiToken(db, `Bearer ${tokens.access_token}`);
    expect([found?.user.id, found?.scope.baseIds]).toEqual([
      personId,
      [baseId],
    ]);

    const second = await renew(tokens.refresh_token);
    expect(second.statusCode).toBe(200);
    expect(await works(second.json<Tokens>())).toBe(true);
    // Given again, one of the two who hold it is not the application.
    expect((await renew(tokens.refresh_token)).statusCode).toBe(400);
    expect(await works(second.json<Tokens>())).toBe(false);
  });

  it("is kept once, as it described itself the last time it was allowed", async () => {
    await granted();
    forgetApplications();
    says({ client_name: "Notebook assistant 2" });
    await granted();
    expect(await admin.call().admin.oauthClients.list()).toMatchObject([
      { clientId: ADDRESS, name: "Notebook assistant 2" },
    ]);
  });

  it("is asked again of nobody once revoked, until an administrator lets it back", async () => {
    const tokens = await granted();
    const [client] = await admin.call().admin.oauthClients.list();
    const clientId = client?.id ?? "";
    const { code } = await consent();
    await admin.call().admin.oauthClients.revoke({ clientId });
    expect(await works(tokens)).toBe(false);
    // As a code nobody was given: its address is no secret, and whoever
    // sends it learns nothing of who is in use here.
    for (const answer of [
      await renew(tokens.refresh_token),
      await exchange(code),
      await exchange(code, { client_id: OTHER }),
    ]) {
      expect([answer.statusCode, answer.json()]).toEqual([
        400,
        { error: "invalid_grant" },
      ]);
    }
    expect(
      await person.call().auth.oauthClient({ clientId: ADDRESS }),
    ).toBeNull();
    expect(await errorCode(consent())).toBe("invalid_input");

    await admin.call().admin.oauthClients.restore({ clientId });
    // What was ended stays so, and what was asked before is asked again.
    expect((await exchange(code)).statusCode).toBe(400);
    expect(await works(await granted())).toBe(true);
    expect(await works(tokens)).toBe(false);
    expect(
      await errorCode(admin.call().admin.oauthClients.restore({ clientId })),
    ).toBe("no_row");
    expect(
      await db
        .selectFrom("authEvents")
        .select("detail")
        .where("action", "=", "settings_changed")
        .where("detail", "like", "oauth_client%")
        .orderBy("id")
        .execute(),
    ).toEqual([
      { detail: "oauth_client_revoked" },
      { detail: "oauth_client_restored" },
    ]);
  });

  it("loses what it was given when its host is no longer allowed", async () => {
    const tokens = await granted();
    const { code } = await consent();
    // Another host beside it changes nothing.
    await allow([HOST, "other.example.net"]);
    expect(await works(tokens)).toBe(true);

    await allow(["other.example.net"]);
    expect(await works(tokens)).toBe(false);
    expect((await renew(tokens.refresh_token)).statusCode).toBe(400);
    expect((await exchange(code)).statusCode).toBe(400);
    expect(await admin.call().admin.oauthClients.list()).toEqual([]);

    await allow([HOST]);
    expect((await exchange(code)).statusCode).toBe(400);
    expect(await works(tokens)).toBe(false);
    expect(await works(await granted())).toBe(true);
  });

  it("is given nothing by a process that has not heard yet that its host is gone", async () => {
    const { code } = await consent();
    // Another process took the host out: this one knows it in a few seconds.
    await db
      .updateTable("instanceSettings")
      .set({ value: JSON.stringify([]) })
      .where("key", "=", "applicationHosts")
      .execute();
    expect((await exchange(code)).statusCode).toBe(400);
    expect(
      await db
        .selectFrom("oauthAuthorizationCodes")
        .select("usedAt")
        .orderBy("expiresAt", "desc")
        .limit(1)
        .executeTakeFirst(),
    ).toEqual({ usedAt: null });
    await allow([HOST]);
    expect((await exchange(code)).statusCode).toBe(200);
  });

  it("loses a grant being given while it is revoked", async () => {
    await granted();
    const [client] = await admin.call().admin.oauthClients.list();
    const clientId = client?.id ?? "";
    let revoked: Promise<unknown> = Promise.resolve();
    let ended = false;
    await db.transaction().execute(async (tx) => {
      expect(await holdLiveClient(tx, clientId)).toBe(true);
      revoked = admin
        .call()
        .admin.oauthClients.revoke({ clientId })
        .then(() => {
          ended = true;
        });
      await vi.waitFor(async () => {
        const waiting = await sql<{ count: string }>`
          select count(*) from pg_stat_activity
          where wait_event_type = 'Lock' and datname = current_database()
        `.execute(db);
        expect(Number(waiting.rows[0]?.count)).toBeGreaterThan(0);
      });
      expect(ended).toBe(false);
    });
    await revoked;
    await db.transaction().execute(async (tx) => {
      expect(await holdLiveClient(tx, clientId)).toBe(false);
    });
    await admin.call().admin.oauthClients.restore({ clientId });
  });

  it("is asked who it is for one person's question at a time, and never for a token", async () => {
    let answer: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    asked.mockImplementation(async ({ url }: { url: string }) => {
      await held;
      return {
        status: 200,
        headers: {},
        body: JSON.stringify({
          client_id: url,
          client_name: "Notebook assistant",
          redirect_uris: ["http://localhost/callback"],
        }),
      };
    });
    const said: string[] = [];
    const answers = Array.from({ length: 20 }, async (_, at) => {
      said.push(
        await errorCode(
          person.call().auth.oauthClient({
            clientId: `https://${HOST}/clients/${String(at)}.json`,
          }),
        ),
      );
    });
    // Every question has come before the first is answered: those that wait
    // for their turn say nothing yet, and the others are told at once.
    await vi.waitFor(
      () => {
        expect(said).toHaveLength(15);
      },
      { timeout: 10_000 },
    );
    expect(new Set(said)).toEqual(new Set(["too_many_attempts"]));
    expect(asked).toHaveBeenCalledTimes(1);
    answer();
    await Promise.all(answers);
    expect(said.slice(15)).toEqual(["ok", "ok", "ok", "ok", "ok"]);
    expect(asked).toHaveBeenCalledTimes(5);

    const { access_token: token } = await granted();
    expect(
      await errorCode(
        browser()
          .call({ authorization: `Bearer ${token}` })
          .auth.oauthClient({ clientId: ADDRESS }),
      ),
    ).toBe("access_denied");
  });
});
