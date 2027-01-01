/**
 * OAuth authorization code + PKCE (ADR 0094), against a real database.
 */
import { giveInstanceRole } from "../auth/instance-roles.test-helpers.js";
import { randomBytes } from "node:crypto";
import { keyRing } from "../auth/key-ring.js";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { reachOf } from "../auth/access.js";
import { createApiToken, findApiToken } from "../auth/tokens.js";
import { withAudit } from "../data/audit-context.js";
import { eraseAccount } from "../data/erasure.js";
import { insertBase, insertTable } from "../data/schema-ops.js";
import { giveOnTableOnly } from "../data/sharing.test-helpers.js";
import { listBases, listTables } from "../public-api/operations.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { revokeAllTokens, revokeUserTokens } from "../admin-control.js";
import { createTestDatabase } from "../test-database.js";
import { errorCode as refusal } from "../trpc/caller.test-helpers.js";
import {
  listOauthClients,
  registerOauthClient,
  revokeOauthClient,
} from "./clients.js";
import {
  exchangeAuthorizationCode,
  issueAuthorizationCode,
  purgeOauthGrants,
  refreshAccessToken,
  revokeGrantToken,
} from "./flow.js";
import { sha256Hex } from "./hash.js";
import { codeChallengeS256 } from "./pkce.js";
import { tokenReach } from "./reach.js";

const suffix = randomBytes(6).toString("hex");

describe("oauth authorization code", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let admin = "";
  let person = "";
  let baseId = "";
  let clientId = "";
  let clientSecret = "";
  const redirectUri = "http://127.0.0.1:9999/callback";

  beforeAll(async () => {
    const created = await createTestDatabase("oauth_flow");
    db = created.db;
    close = created.close;
    const people = await db
      .insertInto("users")
      .values([
        {
          email: `oauth-admin-${suffix}@example.org`,
          displayName: "Admin",
        },
        {
          email: `oauth-person-${suffix}@example.org`,
          displayName: "Person",
        },
      ])
      .returning("id")
      .execute();
    await giveInstanceRole(db, people[0]?.id ?? "");
    admin = people[0]?.id ?? "";
    person = people[1]?.id ?? "";
    baseId = (await insertBase(db, person, { name: "Granted" })).id;
    const client = await registerOauthClient(db, admin, {
      name: "Notebook bridge",
      redirectUris: [redirectUri],
    });
    clientId = client.clientId;
    clientSecret = client.clientSecret;
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("exchanges a consent for a bearer that finds the person, then refreshes and revokes", async () => {
    const verifier = `v_${"a".repeat(43)}`;
    const { code } = await issueAuthorizationCode(db, person, {
      clientId,
      redirectUri,
      codeChallenge: codeChallengeS256(verifier),
      baseIds: [baseId],
      readOnly: true,
    });

    const first = await exchangeAuthorizationCode(db, {
      clientId,
      clientSecret,
      code,
      redirectUri,
      codeVerifier: verifier,
    });
    expect(first.token_type).toBe("Bearer");
    expect(first.access_token.startsWith("tdb_")).toBe(true);

    const found = await findApiToken(db, `Bearer ${first.access_token}`);
    expect(found?.user.id).toBe(person);
    expect(found?.scope.baseIds).toEqual([baseId]);
    expect(found?.scope.readOnly).toBe(true);

    const second = await refreshAccessToken(db, {
      clientId,
      clientSecret,
      refreshToken: first.refresh_token,
    });
    expect(await findApiToken(db, `Bearer ${first.access_token}`)).toBeNull();
    const renewed = await findApiToken(db, `Bearer ${second.access_token}`);
    expect(renewed?.user.id).toBe(person);
    // A renewal is the same grant with a new secret: one access.
    expect(renewed?.scope.tokenId).toBe(found?.scope.tokenId);

    await revokeGrantToken(db, {
      clientId,
      clientSecret,
      token: second.refresh_token,
    });
    expect(await findApiToken(db, `Bearer ${second.access_token}`)).toBeNull();
    // Revoked, the grant stays, with its refresh token, and renews nothing.
    const kept = await db
      .selectFrom("delegatedAccesses")
      .select(["kind", "revokedAt"])
      .where("id", "=", found?.scope.tokenId ?? "")
      .executeTakeFirst();
    expect(kept?.kind).toBe("application");
    expect(kept?.revokedAt).not.toBeNull();
    await expect(
      refreshAccessToken(db, {
        clientId,
        clientSecret,
        refreshToken: second.refresh_token,
      }),
    ).rejects.toThrow();
  });

  const verifier = `v_${"b".repeat(43)}`;

  /** A code the person consented to, for the client registered above. */
  function consent(bases: string[] = [baseId]) {
    return issueAuthorizationCode(db, person, {
      clientId,
      redirectUri,
      codeChallenge: codeChallengeS256(verifier),
      baseIds: bases,
    });
  }

  function exchange(
    code: string,
    change: Partial<Parameters<typeof exchangeAuthorizationCode>[1]> = {},
  ) {
    return exchangeAuthorizationCode(db, {
      clientId,
      clientSecret,
      code,
      redirectUri,
      codeVerifier: verifier,
      ...change,
    });
  }

  function renewGrant(
    tokens: { refresh_token: string },
    client: { clientId: string; clientSecret: string } = {
      clientId,
      clientSecret,
    },
  ) {
    return refreshAccessToken(db, {
      clientId: client.clientId,
      clientSecret: client.clientSecret,
      refreshToken: tokens.refresh_token,
    });
  }

  /** Whether an access token still opens anything. */
  async function works(tokens: { access_token: string }) {
    return (await findApiToken(db, `Bearer ${tokens.access_token}`)) !== null;
  }

  /** Grants of the person the sign-in trail says ended for a replay. */
  async function replaysOnTrail(): Promise<number> {
    const row = await db
      .selectFrom("authEvents")
      .select((eb) => eb.fn.countAll<string>().as("n"))
      .where("action", "=", "tokens_revoked")
      .where("detail", "=", "oauth_replay")
      .where("userId", "=", person)
      .executeTakeFirstOrThrow();
    return Number(row.n);
  }

  it("ends a grant from its access token too, for this client alone", async () => {
    const grant = await exchange((await consent()).code);
    const other = await registerOauthClient(db, admin, {
      name: "Another bridge",
      redirectUris: [redirectUri],
    });
    await revokeGrantToken(db, {
      clientId: other.clientId,
      clientSecret: other.clientSecret,
      token: grant.access_token,
    });
    expect(
      await findApiToken(db, `Bearer ${grant.access_token}`),
    ).not.toBeNull();

    await revokeGrantToken(db, {
      clientId,
      clientSecret,
      token: grant.access_token,
    });
    expect(await findApiToken(db, `Bearer ${grant.access_token}`)).toBeNull();
    expect(
      await refusal(
        refreshAccessToken(db, {
          clientId,
          clientSecret,
          refreshToken: grant.refresh_token,
        }),
      ),
    ).toBe("invalid_input");
  });

  it("takes back a code not yet exchanged with an account's tokens", async () => {
    const one = await consent();
    await revokeUserTokens(db, admin, person);
    expect(await refusal(exchange(one.code))).toBe("invalid_input");
    const two = await consent();
    await revokeAllTokens(db, admin);
    expect(await refusal(exchange(two.code))).toBe("invalid_input");
  });

  it("refuses a consent for an address the client did not register, or a base the person does not read", async () => {
    expect(
      await refusal(
        issueAuthorizationCode(db, person, {
          clientId,
          redirectUri: "https://elsewhere.example/callback",
          codeChallenge: codeChallengeS256(verifier),
          baseIds: [baseId],
        }),
      ),
    ).toBe("invalid_input");
    const hidden = await insertBase(db, admin, { name: "Not theirs" });
    expect(await refusal(consent([hidden.id]))).toBe("access_denied");
  });

  it("gives a base reached through some of its tables, and never more than a personal token of that base reaches", async () => {
    const mixed = await insertBase(db, admin, { name: "Mixed" });
    const table = async (baseId: string, name: string) =>
      (await insertTable(db, admin, { baseId, name, columns: [] })).id;
    const open = await table(mixed.id, "Open");
    await table(mixed.id, "Closed");
    await giveOnTableOnly(db, admin, open, person, "viewer");
    // What the page shows and what the consent asks are one answer.
    const reach = await tokenReach(db, person);
    expect(reach.find((base) => base.id === mixed.id)).toEqual({
      id: mixed.id,
      name: "Mixed",
      tables: [{ id: open, name: "Open" }],
    });
    expect(reach.find((base) => base.id === baseId)?.tables).toBeNull();

    const grant = await exchange((await consent([mixed.id])).code);
    const personal = await createApiToken(db, person, "Script", {
      baseIds: [mixed.id],
    });
    const deps = {
      db,
      bus: recordingBus().bus,
      publicUrl: "https://grid.example.org",
      keys: keyRing(randomBytes(32)),
      log: () => undefined,
    };
    const reached = async (token: string) => {
      const found = await findApiToken(db, `Bearer ${token}`);
      if (!found) throw new Error("no token");
      const actor = {
        user: found.user,
        scope: found.scope,
        bindings: (await reachOf(db, { token: found.scope, userId: person }))
          .bindings,
      };
      return {
        bases: (await listBases(deps, actor)).bases.map((base) => base.id),
        tables: (await listTables(deps, actor, mixed.id)).tables.map(
          (item) => item.name,
        ),
        elsewhere: await refusal(listTables(deps, actor, baseId)),
      };
    };
    const granted = await reached(grant.access_token);
    expect(granted).toEqual({
      bases: [mixed.id],
      tables: ["Open"],
      elsewhere: "not_found",
    });
    expect(granted).toEqual(await reached(personal.token));

    // A role on a table that lets no token in gives nothing to consent to,
    // nor does a table in the trash.
    const shut = await insertBase(db, admin, { name: "Shut" });
    await giveOnTableOnly(
      db,
      admin,
      await table(shut.id, "Kept"),
      person,
      "reader",
    );
    const binned = await insertBase(db, admin, { name: "Binned" });
    const thrown = await table(binned.id, "Thrown");
    await giveOnTableOnly(db, admin, thrown, person, "viewer");
    await withAudit(db, { userId: admin }, (tx) =>
      tx
        .updateTable("dataTables")
        .set({ deletedAt: new Date() })
        .where("id", "=", thrown)
        .execute(),
    );
    const offered = (await tokenReach(db, person)).map((base) => base.id);
    expect(offered).not.toContain(shut.id);
    expect(offered).not.toContain(binned.id);
    expect(await refusal(consent([shut.id]))).toBe("access_denied");
    expect(await refusal(consent([binned.id]))).toBe("access_denied");
    expect(await refusal(consent([mixed.id, shut.id]))).toBe("access_denied");
  });

  it("refuses an exchange with a wrong secret, verifier, address or client, and leaves the code to its owner", async () => {
    const { code } = await consent();
    expect(await refusal(exchange(code, { clientSecret: "tdbs_wrong" }))).toBe(
      "invalid_input",
    );
    expect(
      await refusal(exchange(code, { codeVerifier: `v_${"c".repeat(43)}` })),
    ).toBe("invalid_input");
    expect(
      await refusal(
        exchange(code, { redirectUri: "http://127.0.0.1:9999/other" }),
      ),
    ).toBe("invalid_input");
    expect(await refusal(exchange(code, { clientId: "tdbc_unknown" }))).toBe(
      "invalid_input",
    );
    expect((await exchange(code)).token_type).toBe("Bearer");
  });

  it("refuses a code past its time", async () => {
    const { code } = await consent();
    await db
      .updateTable("oauthAuthorizationCodes")
      .set({ expiresAt: new Date(Date.now() - 1_000) })
      .where("usedAt", "is", null)
      .execute();
    expect(await refusal(exchange(code))).toBe("invalid_input");
  });

  it("refuses to register an address a code must not go back to", async () => {
    for (const uri of [
      "https://app.example.org/back#part",
      "https://app.example.org/back#",
      "https://someone:secret@app.example.org/back",
      "https://someone@app.example.org/back",
      "https://:secret@app.example.org/back",
      "http://app.example.org/back",
      "javascript:alert(1)",
    ]) {
      await expect(
        registerOauthClient(db, admin, {
          name: "Refused",
          redirectUris: [uri],
        }),
      ).rejects.toMatchObject({ code: "invalid_input" });
    }
  });

  it("ends the grant a code gave when the code is given again, its renewals included, and says so once on the trail", async () => {
    const { code } = await consent();
    const renewed = await renewGrant(await exchange(code));
    const before = await replaysOnTrail();

    expect(await refusal(exchange(code))).toBe("invalid_input");
    expect(await works(renewed)).toBe(false);
    expect(await refusal(renewGrant(renewed))).toBe("invalid_input");
    expect(await replaysOnTrail()).toBe(before + 1);
    // With a wrong verifier too, a code used is a code given twice; the
    // grant has ended already, and the trail says it once.
    expect(
      await refusal(exchange(code, { codeVerifier: `v_${"c".repeat(43)}` })),
    ).toBe("invalid_input");
    expect(await replaysOnTrail()).toBe(before + 1);
  });

  it("ends what a code gave when it is exchanged twice at once", async () => {
    const { code } = await consent();
    const answers = await Promise.allSettled([exchange(code), exchange(code)]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    const given = answers.find((answer) => answer.status === "fulfilled");
    expect(given?.value.access_token.startsWith("tdb_")).toBe(true);
    expect(await works(given?.value ?? { access_token: "" })).toBe(false);
  });

  it("ends the grant when a refresh token is given again after its renewal, whoever renewed first", async () => {
    const first = await exchange((await consent()).code);
    const second = await renewGrant(first);
    const before = await replaysOnTrail();

    expect(await refusal(renewGrant(first))).toBe("invalid_input");
    expect(await works(second)).toBe(false);
    expect(await refusal(renewGrant(second))).toBe("invalid_input");
    expect(await replaysOnTrail()).toBe(before + 1);
  });

  it("ends the grant when a refresh token is used twice at once", async () => {
    const first = await exchange((await consent()).code);
    const answers = await Promise.allSettled([
      renewGrant(first),
      renewGrant(first),
    ]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    expect(await works(first)).toBe(false);
    const kept = answers.find((answer) => answer.status === "fulfilled");
    expect(kept?.value.refresh_token.startsWith("tdbr_")).toBe(true);
    expect(await works(kept?.value ?? { access_token: "" })).toBe(false);
    expect(
      await refusal(renewGrant(kept?.value ?? { refresh_token: "" })),
    ).toBe("invalid_input");
  });

  it("ends nothing for a code or a refresh token it does not know, nor for another client's", async () => {
    const { code } = await consent();
    const first = await exchange(code);
    const second = await renewGrant(first);
    const registered = await registerOauthClient(db, admin, {
      name: "Neighbour bridge",
      redirectUris: [redirectUri],
    });
    const other = {
      clientId: registered.clientId,
      clientSecret: registered.clientSecret,
    };
    const before = await replaysOnTrail();

    expect(await refusal(renewGrant(first, other))).toBe("invalid_input");
    expect(
      await refusal(
        exchangeAuthorizationCode(db, {
          clientId: other.clientId,
          clientSecret: other.clientSecret,
          code,
          redirectUri,
          codeVerifier: verifier,
        }),
      ),
    ).toBe("invalid_input");
    expect(
      await refusal(renewGrant({ refresh_token: `tdbr_${"x".repeat(43)}` })),
    ).toBe("invalid_input");
    expect(await refusal(exchange(`tdbo_${"x".repeat(43)}`))).toBe(
      "invalid_input",
    );
    expect(await works(second)).toBe(true);
    expect(await replaysOnTrail()).toBe(before);
  });

  it("keeps a code used and a refresh token replaced through the hourly purge while their grant lives, and forgets them once it ends", async () => {
    const { code } = await consent();
    const fromCode = await exchange(code);
    const first = await exchange((await consent()).code);
    const second = await renewGrant(first);
    await purgeOauthGrants(db);

    expect(await refusal(exchange(code))).toBe("invalid_input");
    expect(await works(fromCode)).toBe(false);
    expect(await refusal(renewGrant(first))).toBe("invalid_input");
    expect(await works(second)).toBe(false);

    await purgeOauthGrants(db);
    const left = await db
      .selectFrom("oauthRefreshTokens")
      .select((eb) => eb.fn.countAll<string>().as("n"))
      .where(
        "tokenHash",
        "in",
        [first, second, fromCode].map((tokens) =>
          sha256Hex(tokens.refresh_token),
        ),
      )
      .executeTakeFirstOrThrow();
    expect(left.n).toBe("0");
  });

  it("refuses a refresh token past its time, and deletes what ran out", async () => {
    const tokens = await exchange((await consent()).code);
    const { code: unused } = await consent();
    await db
      .updateTable("oauthRefreshTokens")
      .set({ expiresAt: new Date(Date.now() - 1_000) })
      .execute();
    await db
      .updateTable("oauthAuthorizationCodes")
      .set({ expiresAt: new Date(Date.now() - 1_000) })
      .execute();
    expect(
      await refusal(
        refreshAccessToken(db, {
          clientId,
          clientSecret,
          refreshToken: tokens.refresh_token,
        }),
      ),
    ).toBe("invalid_input");
    await purgeOauthGrants(db);
    const left = await db
      .selectNoFrom((eb) => [
        eb
          .selectFrom("oauthAuthorizationCodes")
          .select((b) => b.fn.countAll<string>().as("n"))
          .as("codes"),
        eb
          .selectFrom("oauthRefreshTokens")
          .select((b) => b.fn.countAll<string>().as("n"))
          .as("refreshTokens"),
      ])
      .executeTakeFirstOrThrow();
    expect(left).toEqual({ codes: "0", refreshTokens: "0" });
    expect(await refusal(exchange(unused))).toBe("invalid_input");
  });

  it("renews a grant within the life the instance gives a token, counted from the consent", async () => {
    const day = 86_400_000;
    /** A grant the person consented to `age` ago. */
    const grantOf = async (age: number) => {
      const tokens = await exchange((await consent()).code);
      const found = await findApiToken(db, `Bearer ${tokens.access_token}`);
      await db
        .updateTable("delegatedAccesses")
        .set({ createdAt: new Date(Date.now() - age) })
        .where("id", "=", found?.scope.tokenId ?? "")
        .execute();
      return tokens;
    };
    const renew = (tokens: { refresh_token: string }) =>
      refreshAccessToken(db, {
        clientId,
        clientSecret,
        refreshToken: tokens.refresh_token,
      });
    // A day left of the 365 the instance gives: the renewal ends with it,
    // and says so.
    const near = await renew(await grantOf(364 * day));
    expect(near.expires_in).toBeGreaterThan(day / 1_000 - 60);
    expect(near.expires_in).toBeLessThanOrEqual(day / 1_000);
    expect(
      await findApiToken(db, `Bearer ${near.access_token}`),
    ).not.toBeNull();
    // Past them: no renewal, as no request would take the token it gave.
    expect(await refusal(renew(await grantOf(366 * day)))).toBe(
      "invalid_input",
    );
  });

  it("stops a revoked client: its tokens go, and it takes no new consent", async () => {
    const other = await registerOauthClient(db, admin, {
      name: "Short-lived",
      redirectUris: [redirectUri],
    });
    const { code } = await issueAuthorizationCode(db, person, {
      clientId: other.clientId,
      redirectUri,
      codeChallenge: codeChallengeS256(verifier),
      baseIds: [baseId],
    });
    const tokens = await exchangeAuthorizationCode(db, {
      clientId: other.clientId,
      clientSecret: other.clientSecret,
      code,
      redirectUri,
      codeVerifier: verifier,
    });
    await revokeOauthClient(db, admin, other.id);
    expect(await findApiToken(db, `Bearer ${tokens.access_token}`)).toBeNull();
    expect(
      await refusal(
        issueAuthorizationCode(db, person, {
          clientId: other.clientId,
          redirectUri,
          codeChallenge: codeChallengeS256(verifier),
          baseIds: [baseId],
        }),
      ),
    ).toBe("invalid_input");
  });

  it("keeps a client when the administrator who registered it is deleted", async () => {
    const registrar = await db
      .insertInto("users")
      .values({
        email: `oauth-registrar-${suffix}@example.org`,
        displayName: "Registrar",
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await giveInstanceRole(db, registrar.id);
    const theirs = await registerOauthClient(db, registrar.id, {
      name: "Outlives its author",
      redirectUris: [redirectUri],
    });
    await eraseAccount(db, registrar.id, undefined);
    expect((await listOauthClients(db)).map((client) => client.id)).toContain(
      theirs.id,
    );
  });
});
