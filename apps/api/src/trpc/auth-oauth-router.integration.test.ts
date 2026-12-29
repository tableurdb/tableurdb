/**
 * The consent page of an application (ADR 0094), through the real router
 * on a migrated database: the client it names, the bases a token of the
 * person reaches, and the one-time code a consent issues, which gives the
 * application no more than was consented.
 */
import { randomBytes } from "node:crypto";
import type { Database } from "@tableurdb/db";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { keyRing } from "../auth/key-ring.js";
import { createApiToken, findApiToken } from "../auth/tokens.js";
import { giveOnTableOnly } from "../data/sharing.test-helpers.js";
import type { Env } from "../env.js";
import { acceptFormBodies } from "../http.js";
import { registerOauthClient, revokeOauthClient } from "../oauth/clients.js";
import { codeChallengeS256 } from "../oauth/pkce.js";
import { registerOauth } from "../oauth/routes.js";
import { writeSettings } from "../settings.js";
import { createTestDatabase } from "../test-database.js";
import {
  browserFactory,
  enrollTotp,
  errorCode,
  joinBase,
  signUpProved,
} from "./caller.test-helpers.js";

const suffix = randomBytes(6).toString("hex");
const PASSWORD = "correct horse battery staple";
const REDIRECT = "http://127.0.0.1:9999/callback";

describe("an application's consent", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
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
  const owner = browser();
  const viewer = browser();
  const reader = browser();
  const tabled = browser();
  let ownerId = "";
  let viewerId = "";
  let baseId = "";
  let tableId = "";
  let otherTableId = "";
  let clientId = "";
  let clientSecret = "";
  /** The application's side: the grant's own address for its token. */
  let app: FastifyInstance;

  /** What the application posts to exchange a code, as an application does. */
  const exchange = (code: string, verifier: string) =>
    app.inject({
      method: "POST",
      url: "/oauth/token",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: REDIRECT,
        code_verifier: verifier,
        client_id: clientId,
        client_secret: clientSecret,
      }).toString(),
    });
  const tokenOf = async (code: string, verifier: string) => {
    const answer = await exchange(code, verifier);
    expect(answer.statusCode).toBe(200);
    return answer.json<{ access_token: string }>();
  };

  const account = (who: string) => ({
    email: `${who}-${suffix}@example.org`,
    displayName: who,
    password: PASSWORD,
  });

  /** A verifier of the application's own, and the challenge it sends. */
  const pkce = () => {
    const verifier = randomBytes(32).toString("base64url");
    return { verifier, codeChallenge: codeChallengeS256(verifier) };
  };

  const codesOf = async (userId: string) =>
    (
      await db
        .selectFrom("oauthAuthorizationCodes")
        .select("id")
        .where("userId", "=", userId)
        .execute()
    ).length;

  beforeAll(async () => {
    const created = await createTestDatabase("oauth_router");
    db = created.db;
    close = created.close;
    app = Fastify();
    acceptFormBodies(app);
    registerOauth(app, { db, publicUrl: "https://grid.example.org" });
    await owner.signUpFirst(account("owner"));
    await enrollTotp(owner);
    ownerId = (
      await db
        .selectFrom("users")
        .select("id")
        .where("email", "=", account("owner").email)
        .executeTakeFirstOrThrow()
    ).id;
    baseId = (await owner.call().catalog.createBase({ name: "Ledger" })).id;
    const table = (name: string) =>
      owner.call().catalog.createTable({
        baseId,
        name,
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      });
    tableId = (await table("Invoices")).id;
    otherTableId = (await table("Payroll")).id;
    await owner.call().rows.insert({ tableId, values: { title: "First" } });
    viewerId = await signUpProved(viewer, db, account("viewer"));
    await joinBase(db, { baseId, userId: viewerId, role: "viewer" });
    // A reader reads rows and lets no token in.
    const readerId = await signUpProved(reader, db, account("reader"));
    await joinBase(db, { baseId, userId: readerId, role: "reader" });
    const tabledId = await signUpProved(tabled, db, account("tabled"));
    await giveOnTableOnly(db, ownerId, tableId, tabledId, "viewer");
    const client = await registerOauthClient(db, ownerId, {
      name: "Notebook bridge",
      redirectUris: [REDIRECT],
    });
    clientId = client.clientId;
    clientSecret = client.clientSecret;
  }, 120_000);

  afterAll(async () => {
    await app.close();
    await close?.();
  });

  it("names a live client and where it sends the person back", async () => {
    expect(await viewer.call().auth.oauthClient({ clientId })).toEqual({
      name: "Notebook bridge",
      redirectUris: [REDIRECT],
      host: null,
      issuer: "https://grid.example.org",
    });
  });

  it("names no client unknown or revoked, and none to someone not signed in", async () => {
    expect(
      await viewer.call().auth.oauthClient({ clientId: "tdbc_not_a_client" }),
    ).toBeNull();
    const old = await registerOauthClient(db, ownerId, {
      name: "Old bridge",
      redirectUris: [REDIRECT],
    });
    await revokeOauthClient(db, ownerId, old.id);
    expect(
      await viewer.call().auth.oauthClient({ clientId: old.clientId }),
    ).toBeNull();
    expect(
      await errorCode(browser().call().auth.oauthClient({ clientId })),
    ).toBe("UNAUTHORIZED");
  });

  it("gives each base a token of the person reaches, whole or by its tables", async () => {
    expect(await owner.call().auth.oauthReach()).toEqual({
      bases: [{ id: baseId, name: "Ledger", tables: null }],
    });
    expect(await viewer.call().auth.oauthReach()).toEqual({
      bases: [{ id: baseId, name: "Ledger", tables: null }],
    });
    expect(await tabled.call().auth.oauthReach()).toEqual({
      bases: [
        {
          id: baseId,
          name: "Ledger",
          tables: [{ id: tableId, name: "Invoices" }],
        },
      ],
    });
    // A role that lets no token in gives the application nothing.
    expect(await reader.call().auth.oauthReach()).toEqual({ bases: [] });
  });

  it("leaves out a base in the trash", async () => {
    const archive = (await owner.call().catalog.createBase({ name: "Archive" }))
      .id;
    expect(
      (await owner.call().auth.oauthReach()).bases.map((base) => base.name),
    ).toEqual(["Archive", "Ledger"]);
    await owner.call().catalog.deleteBase({ baseId: archive });
    expect(
      (await owner.call().auth.oauthReach()).bases.map((base) => base.name),
    ).toEqual(["Ledger"]);
  });

  it("says no reach to a token, nor to someone not signed in", async () => {
    const { token } = await createApiToken(db, viewerId, "Scripts", {
      days: 1,
    });
    expect(
      await errorCode(
        browser()
          .call({ authorization: `Bearer ${token}` })
          .auth.oauthReach(),
      ),
    ).toBe("access_denied");
    expect(await errorCode(browser().call().auth.oauthReach())).toBe(
      "UNAUTHORIZED",
    );
  });

  it("issues a one-time code the application exchanges for a token held to what was consented", async () => {
    const { verifier, codeChallenge } = pkce();
    const consent = await owner.call().auth.oauthConsent({
      clientId,
      redirectUri: REDIRECT,
      codeChallenge,
      baseIds: [baseId],
      readOnly: true,
    });
    expect(consent.redirectUri).toBe(REDIRECT);
    const tokens = await tokenOf(consent.code, verifier);
    const found = await findApiToken(db, `Bearer ${tokens.access_token}`);
    expect(found?.user.id).toBe(ownerId);
    expect(found?.scope.baseIds).toEqual([baseId]);
    expect(found?.scope.readOnly).toBe(true);
    const application = browser().call({
      authorization: `Bearer ${tokens.access_token}`,
    });
    const read = await application.rows.read({ tableId, limit: 10 });
    expect(read.rows.map((row) => row.title)).toEqual(["First"]);
    expect(
      await errorCode(
        application.rows.insert({ tableId, values: { title: "Second" } }),
      ),
    ).toBe("access_denied");
    // Taken once.
    const again = await exchange(consent.code, verifier);
    expect(again.statusCode).toBe(400);
    expect(again.json()).toEqual({ error: "invalid_grant" });
  });

  it("lets an application delete rows only where the person said so", async () => {
    const scopeOf = async (asked: {
      readOnly?: boolean;
      allowDelete?: boolean;
    }) => {
      const { verifier, codeChallenge } = pkce();
      const { code } = await owner.call().auth.oauthConsent({
        clientId,
        redirectUri: REDIRECT,
        codeChallenge,
        baseIds: [baseId],
        ...asked,
      });
      const tokens = await tokenOf(code, verifier);
      const scope = (await findApiToken(db, `Bearer ${tokens.access_token}`))
        ?.scope;
      return [scope?.readOnly, scope?.allowDelete];
    };
    expect(await scopeOf({ allowDelete: true })).toEqual([false, true]);
    expect(await scopeOf({ allowDelete: false })).toEqual([false, false]);
    expect(await scopeOf({})).toEqual([false, false]);
  });

  it("gives an application only the tables a role on them reaches", async () => {
    const { verifier, codeChallenge } = pkce();
    const consent = await tabled.call().auth.oauthConsent({
      clientId,
      redirectUri: REDIRECT,
      codeChallenge,
      baseIds: [baseId],
    });
    const tokens = await tokenOf(consent.code, verifier);
    const application = browser().call({
      authorization: `Bearer ${tokens.access_token}`,
    });
    expect(
      (await application.rows.read({ tableId, limit: 10 })).rows.length,
    ).toBe(1);
    expect(
      await errorCode(
        application.rows.read({ tableId: otherTableId, limit: 10 }),
      ),
    ).toBe("access_denied");
  });

  it("issues no code for a base the person's token does not reach, nor to a wrong address or challenge", async () => {
    const { codeChallenge } = pkce();
    const asked = {
      clientId,
      redirectUri: REDIRECT,
      codeChallenge,
      baseIds: [baseId],
    };
    const readerId = (
      await db
        .selectFrom("users")
        .select("id")
        .where("email", "=", account("reader").email)
        .executeTakeFirstOrThrow()
    ).id;
    expect(await errorCode(reader.call().auth.oauthConsent(asked))).toBe(
      "access_denied",
    );
    expect(await codesOf(readerId)).toBe(0);

    const before = await codesOf(viewerId);
    for (const wrong of [
      { redirectUri: "http://127.0.0.1:9999/elsewhere" },
      { clientId: "tdbc_not_a_client" },
      // Long enough for the schema, and no S256 challenge.
      { codeChallenge: "!".repeat(43) },
    ]) {
      expect(
        await errorCode(
          viewer.call().auth.oauthConsent({ ...asked, ...wrong }),
        ),
      ).toBe("invalid_input");
    }
    expect(await codesOf(viewerId)).toBe(before);
  });

  it("issues no code to a token, to someone not signed in, nor past a policy that keeps tokens to administrators", async () => {
    const asked = {
      clientId,
      redirectUri: REDIRECT,
      codeChallenge: pkce().codeChallenge,
      baseIds: [baseId],
    };
    const { token } = await createApiToken(db, viewerId, "Scripts", {
      days: 1,
    });
    expect(
      await errorCode(
        browser()
          .call({ authorization: `Bearer ${token}` })
          .auth.oauthConsent(asked),
      ),
    ).toBe("access_denied");
    expect(await errorCode(browser().call().auth.oauthConsent(asked))).toBe(
      "UNAUTHORIZED",
    );
    const before = await codesOf(viewerId);
    await writeSettings(db, ownerId, { apiTokens: "admins" });
    try {
      expect(await errorCode(viewer.call().auth.oauthConsent(asked))).toBe(
        "api_tokens_restricted",
      );
    } finally {
      await writeSettings(db, ownerId, { apiTokens: "everyone" });
    }
    expect(await codesOf(viewerId)).toBe(before);
    expect(await errorCode(viewer.call().auth.oauthConsent(asked))).toBe("ok");
  });
});
