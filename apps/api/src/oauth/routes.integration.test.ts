/**
 * The addresses an application talks to (ADR 0094, ADR 0098), over HTTP
 * and against a real database.
 */
import { giveInstanceRole } from "../auth/instance-roles.test-helpers.js";
import { randomBytes } from "node:crypto";
import type { Database } from "@tableurdb/db";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findApiToken } from "../auth/tokens.js";
import { insertBase } from "../data/schema-ops.js";
import { acceptFormBodies } from "../http.js";
import { writeSettings } from "../settings.js";
import { createTestDatabase } from "../test-database.js";
import { keepApplication, registerOauthClient } from "./clients.js";
import { issueAuthorizationCode } from "./flow.js";
import { codeChallengeS256 } from "./pkce.js";
import { registerOauth } from "./routes.js";

const suffix = randomBytes(6).toString("hex");
const redirectUri = "http://127.0.0.1:9999/callback";
const verifier = `v_${"d".repeat(43)}`;

describe("oauth over HTTP", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let app: FastifyInstance;
  let person = "";
  let baseId = "";
  let clientId = "";
  let clientSecret = "";

  beforeAll(async () => {
    const created = await createTestDatabase("oauth_routes");
    db = created.db;
    close = created.close;
    const people = await db
      .insertInto("users")
      .values([
        {
          email: `oauth-http-admin-${suffix}@example.org`,
          displayName: "Admin",
        },
        {
          email: `oauth-http-person-${suffix}@example.org`,
          displayName: "Person",
        },
      ])
      .returning("id")
      .execute();
    await giveInstanceRole(db, people[0]?.id ?? "");
    person = people[1]?.id ?? "";
    baseId = (await insertBase(db, person, { name: "Granted" })).id;
    const client = await registerOauthClient(db, people[0]?.id ?? "", {
      name: "Notebook bridge",
      redirectUris: [redirectUri],
    });
    clientId = client.clientId;
    clientSecret = client.clientSecret;
    app = Fastify();
    acceptFormBodies(app);
    registerOauth(app, { db, publicUrl: "https://grid.example.org" });
  }, 120_000);

  afterAll(async () => {
    await app.close();
    await close?.();
  });

  async function code(): Promise<string> {
    const issued = await issueAuthorizationCode(db, person, {
      clientId,
      redirectUri,
      codeChallenge: codeChallengeS256(verifier),
      baseIds: [baseId],
      readOnly: true,
    });
    return issued.code;
  }

  const basic = (secret = clientSecret) =>
    `Basic ${Buffer.from(`${clientId}:${secret}`).toString("base64")}`;

  function post(
    url: string,
    fields: Record<string, string>,
    authorization?: string,
  ) {
    return app.inject({
      method: "POST",
      url,
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        ...(authorization ? { authorization } : {}),
      },
      payload: new URLSearchParams(fields).toString(),
    });
  }

  it("publishes where the grant's addresses are", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/.well-known/oauth-authorization-server",
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      issuer: "https://grid.example.org",
      token_endpoint: "https://grid.example.org/oauth/token",
      code_challenge_methods_supported: ["S256"],
      client_id_metadata_document_supported: true,
    });
  });

  it("says whom to ask for access to the MCP endpoint, under the instance's name", async () => {
    const asked = async (path: string) => {
      const response = await app.inject({
        method: "GET",
        url: `/.well-known/oauth-protected-resource${path}`,
      });
      expect(response.statusCode).toBe(200);
      return response.json<Record<string, unknown>>();
    };
    expect(await asked("/mcp")).toEqual({
      resource: "https://grid.example.org/mcp",
      resource_name: "TableurDB",
      authorization_servers: ["https://grid.example.org"],
      bearer_methods_supported: ["header"],
    });
    await writeSettings(db, person, { instanceName: "The ledger" });
    expect(await asked("")).toMatchObject({
      resource: "https://grid.example.org",
      resource_name: "The ledger",
    });
    await writeSettings(db, person, { instanceName: null });
  });

  it("asks a person only for what it gives, and tells the application the rest", async () => {
    const challenge = codeChallengeS256(verifier);
    const goesTo = async (asked: Record<string, string>) => {
      const answer = await app.inject({
        method: "GET",
        url: "/oauth/authorize",
        query: {
          client_id: clientId,
          redirect_uri: redirectUri,
          code_challenge: challenge,
          state: "s 1&x",
          ...asked,
        },
      });
      expect(answer.statusCode).toBe(302);
      const to = new URL(String(answer.headers.location), "https://here.test");
      return [
        to.origin + to.pathname,
        to.searchParams.get("error"),
        to.searchParams.get("state"),
        // What the page is told, and allows nothing.
        ...(to.searchParams.has("refused")
          ? [to.searchParams.get("refused")]
          : []),
        // Whose answer it is (RFC 9207).
        ...(to.searchParams.has("iss") ? [to.searchParams.get("iss")] : []),
      ];
    };
    const ISSUER = "https://grid.example.org";
    const consent = ["https://here.test/oauth/consent", null, "s 1&x"];
    expect(await goesTo({})).toEqual(consent);
    expect(
      await goesTo({ response_type: "code", code_challenge_method: "S256" }),
    ).toEqual(consent);

    const wrong = [redirectUri, "invalid_request", "s 1&x", ISSUER];
    expect(await goesTo({ response_type: "token" })).toEqual([
      redirectUri,
      "unsupported_response_type",
      "s 1&x",
      ISSUER,
    ]);
    // Access to this instance, whichever door is named, and to no other.
    for (const resource of ["", "/", "/mcp", "/api/v1"]) {
      expect(await goesTo({ resource: `${ISSUER}${resource}` })).toEqual(
        consent,
      );
    }
    for (const resource of [
      "https://elsewhere.example/mcp",
      "https://grid.example.org.elsewhere.example/mcp",
      "http://grid.example.org/mcp",
      "grid",
    ]) {
      expect(await goesTo({ resource })).toEqual([
        redirectUri,
        "invalid_target",
        "s 1&x",
        ISSUER,
      ]);
    }
    expect(await goesTo({ code_challenge_method: "plain" })).toEqual(wrong);
    expect(await goesTo({ code_challenge: "short" })).toEqual(wrong);
    expect(await goesTo({ code_challenge: "" })).toEqual(wrong);

    // The machine's own loopback, at the port the program took.
    expect(
      (
        await goesTo({
          response_type: "token",
          redirect_uri: "http://127.0.0.1:51234/callback",
        })
      ).slice(0, 2),
    ).toEqual(["http://127.0.0.1:51234/callback", "unsupported_response_type"]);

    // An address nobody registered is never gone to: the page says so, and
    // allows nothing. Nor is one of an application that introduces itself,
    // known here or not: who asks has not signed in.
    const page = [...consent, "unsupported_response_type"];
    expect(
      await goesTo({
        response_type: "token",
        redirect_uri: "https://elsewhere.example/callback",
      }),
    ).toEqual(page);
    expect(
      await goesTo({ response_type: "token", client_id: "tdbc_nobody" }),
    ).toEqual(page);
    const introduced = "https://app.example.org/oauth/client.json";
    const theirs = {
      client_id: introduced,
      resource: "https://elsewhere.example/mcp",
    };
    const told = [...consent, "invalid_target"];
    expect(await goesTo(theirs)).toEqual(told);
    await writeSettings(db, person, { applicationHosts: ["app.example.org"] });
    await keepApplication(db, {
      clientId: introduced,
      name: "Notebook assistant",
      redirectUris: [redirectUri],
    });
    expect(await goesTo(theirs)).toEqual(told);
    // A word of the asker's own does not take the refusal away.
    const twice = await app.inject({
      method: "GET",
      url: `/oauth/authorize?refused=&client_id=x&response_type=token`,
    });
    expect(String(twice.headers.location)).toMatch(
      /&refused=unsupported_response_type$/,
    );
  });

  it("exchanges a code for a client that proves itself by header, then renews and revokes by body", async () => {
    const exchanged = await post(
      "/oauth/token",
      {
        grant_type: "authorization_code",
        code: await code(),
        redirect_uri: redirectUri,
        code_verifier: verifier,
      },
      basic(),
    );
    expect(exchanged.statusCode).toBe(200);
    expect(exchanged.headers["cache-control"]).toBe("no-store");
    const tokens = exchanged.json<{
      access_token: string;
      refresh_token: string;
    }>();
    expect(
      (await findApiToken(db, `Bearer ${tokens.access_token}`))?.user.id,
    ).toBe(person);

    const renewed = await post("/oauth/token", {
      grant_type: "refresh_token",
      refresh_token: tokens.refresh_token,
      client_id: clientId,
      client_secret: clientSecret,
    });
    expect(renewed.statusCode).toBe(200);
    const next = renewed.json<{
      access_token: string;
      refresh_token: string;
    }>();

    const revoked = await post("/oauth/revoke", {
      token: next.refresh_token,
      client_id: clientId,
      client_secret: clientSecret,
    });
    expect(revoked.statusCode).toBe(200);
    expect(await findApiToken(db, `Bearer ${next.access_token}`)).toBeNull();
    // A token already gone answers the same.
    expect(
      (await post("/oauth/revoke", { token: next.refresh_token }, basic()))
        .statusCode,
    ).toBe(200);
  });

  it("answers invalid_client to a client that does not prove itself, and invalid_grant to a wrong code", async () => {
    const wrongSecret = await post(
      "/oauth/token",
      {
        grant_type: "authorization_code",
        code: await code(),
        redirect_uri: redirectUri,
        code_verifier: verifier,
      },
      basic("tdbs_wrong"),
    );
    expect(wrongSecret.statusCode).toBe(401);
    expect(wrongSecret.json()).toEqual({ error: "invalid_client" });
    expect(wrongSecret.headers["www-authenticate"]).toBe('Basic realm="oauth"');

    const bearer = await post(
      "/oauth/token",
      { grant_type: "refresh_token", refresh_token: "tdbr_x" },
      "Bearer tableurdb_not_a_client",
    );
    expect(bearer.statusCode).toBe(401);

    const wrongCode = await post(
      "/oauth/token",
      {
        grant_type: "authorization_code",
        code: "tdbo_unknown",
        redirect_uri: redirectUri,
        code_verifier: verifier,
      },
      basic(),
    );
    expect(wrongCode.statusCode).toBe(400);
    expect(wrongCode.json()).toEqual({ error: "invalid_grant" });

    const revokeRefused = await post(
      "/oauth/revoke",
      { token: "tdbr_x" },
      basic("tdbs_wrong"),
    );
    expect(revokeRefused.statusCode).toBe(401);
  });

  it("refuses a secret sent twice, and a grant it does not give", async () => {
    const twice = await post(
      "/oauth/token",
      {
        grant_type: "refresh_token",
        refresh_token: "tdbr_x",
        client_secret: clientSecret,
      },
      basic(),
    );
    expect(twice.statusCode).toBe(400);
    expect(twice.json()).toMatchObject({ error: "invalid_request" });

    // A token for another instance is not one this one gives.
    const elsewhere = await post(
      "/oauth/token",
      {
        grant_type: "refresh_token",
        refresh_token: "tdbr_x",
        resource: "https://elsewhere.example/mcp",
      },
      basic(),
    );
    expect([elsewhere.statusCode, elsewhere.json()]).toEqual([
      400,
      { error: "invalid_target" },
    ]);

    const password = await post(
      "/oauth/token",
      { grant_type: "password", username: "a", password: "b" },
      basic(),
    );
    expect(password.statusCode).toBe(400);
    expect(password.json()).toEqual({ error: "unsupported_grant_type" });
    // No cache keeps an answer of the grant, a refusal included.
    expect(password.headers["cache-control"]).toBe("no-store");

    // Revoking asks the same of the client.
    const revokeTwice = await post(
      "/oauth/revoke",
      { token: "tdbr_x", client_secret: clientSecret },
      basic(),
    );
    const revokeUnread = await post(
      "/oauth/revoke",
      { token: "tdbr_x" },
      "Bearer tableurdb_not_a_client",
    );
    expect([
      [revokeTwice.statusCode, revokeTwice.json()],
      [
        revokeUnread.statusCode,
        revokeUnread.json(),
        revokeUnread.headers["www-authenticate"],
      ],
    ]).toEqual([
      [400, { error: "invalid_request" }],
      [401, { error: "invalid_client" }, 'Basic realm="oauth"'],
    ]);
  });
});
