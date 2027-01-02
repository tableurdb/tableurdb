/**
 * What lets another system in, from Administration, through the real
 * router on a migrated database: OAuth clients registered, listed and
 * revoked with every grant they hold (ADR 0094), and the tokens an
 * identity provider provisions with (ADR 0038). Whoever manages the
 * instance's settings does it; an auditor reads; support, an account
 * manager and a person outside Administration are refused.
 */
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findApiToken } from "../auth/tokens.js";
import { withAudit } from "../data/audit-context.js";
import { previewOauthClient } from "../oauth/clients.js";
import {
  exchangeAuthorizationCode,
  issueAuthorizationCode,
} from "../oauth/flow.js";
import { codeChallengeS256 } from "../oauth/pkce.js";
import { scimActor } from "../scim/tokens.js";
import { adminBench } from "./admin-bench.test-helpers.js";
import {
  enrollTotp,
  errorCode,
  signUpProved,
  type TestBrowser,
} from "./caller.test-helpers.js";

const PASSWORD = "correct horse battery staple";
const NOWHERE = "00000000-0000-4000-8000-00000000abcd";
const CALLBACK = "http://127.0.0.1:9999/callback";
const VERIFIER = `v_${"a".repeat(43)}`;

describe("what lets another system in, from Administration", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let admin: TestBrowser;
  let owner: TestBrowser;
  let auditor: TestBrowser;
  let support: TestBrowser;
  let manager: TestBrowser;
  const ids = { admin: "", owner: "", base: "" };
  const { suffix, browser, account, start } = adminBench(
    "admin_oauth_scim",
    PASSWORD,
  );

  /** Everyone refused a part of Administration, for a change or a read. */
  const refused = () => ({
    change: [auditor, support, manager, owner],
    read: [support, manager, owner],
  });

  beforeAll(async () => {
    const bench = await start();
    ({ db, close, admin } = bench);
    ids.admin = bench.adminId;
    owner = browser();
    ids.owner = await signUpProved(owner, db, account("owner"));
    await enrollTotp(owner);
    ids.base = (await owner.call().catalog.createBase({ name: "Ledger" })).id;
    auditor = browser();
    const auditorId = await signUpProved(auditor, db, account("auditor"));
    await enrollTotp(auditor);
    await admin.call().admin.setAuditor({ userId: auditorId, auditor: true });
    support = browser();
    const supportId = await signUpProved(support, db, account("support"));
    await enrollTotp(support);
    await admin.call().admin.setSupport({ userId: supportId, support: true });
    await support.call().admin.stepUp({ password: PASSWORD });
    manager = browser();
    const managerId = await signUpProved(manager, db, account("manager"));
    await enrollTotp(manager);
    await admin.call().admin.setInstanceRole({
      userId: managerId,
      role: "account_manager",
      granted: true,
    });
    await manager.call().admin.stepUp({ password: PASSWORD });
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  describe("OAuth clients", () => {
    let client = { id: "", clientId: "", clientSecret: "" };

    it("registers a client whose secret shows once, listed by its name and addresses", async () => {
      client = await admin.call().admin.oauthClients.create({
        name: "Notebook bridge",
        redirectUris: ["https://app.example.org/callback", CALLBACK, CALLBACK],
      });
      expect(client.clientId).toMatch(/^tdbc_/u);
      expect(client.clientSecret).toMatch(/^tdbs_/u);
      const listed = await admin.call().admin.oauthClients.list();
      expect(listed).toEqual([
        {
          id: client.id,
          clientId: client.clientId,
          name: "Notebook bridge",
          redirectUris: ["https://app.example.org/callback", CALLBACK],
          createdAt: expect.any(String),
          revokedAt: null,
          host: null,
        },
      ]);
      expect(JSON.stringify(listed)).not.toContain(client.clientSecret);
      expect(await auditor.call().admin.oauthClients.list()).toEqual(listed);
      // The consent page finds it by its public id.
      expect(await previewOauthClient(db, ids.owner, client.clientId)).toEqual({
        name: "Notebook bridge",
        redirectUris: ["https://app.example.org/callback", CALLBACK],
        host: null,
      });
      expect(
        await db
          .selectFrom("authEvents")
          .select(["userId", "detail"])
          .where("action", "=", "settings_changed")
          .where("detail", "like", "oauth_client%")
          .execute(),
      ).toEqual([{ userId: ids.admin, detail: "oauth_client" }]);
    });

    it("refuses an address that is not HTTPS or the machine itself, or that carries a fragment, an account or a backslash", async () => {
      const make = (uri: string) =>
        errorCode(
          admin
            .call()
            .admin.oauthClients.create({ name: "Bad", redirectUris: [uri] }),
        );
      for (const uri of [
        "http://app.example.org/callback",
        "https://app.example.org/callback#done",
        "https://someone:secret@app.example.org/cb",
        "https://other.example\\@app.example.test/cb",
      ]) {
        expect(await make(uri), uri).toBe("BAD_REQUEST");
      }
      expect(await admin.call().admin.oauthClients.list()).toHaveLength(1);
    });

    it("is refused to whoever may not manage the instance's settings", async () => {
      const { change, read } = refused();
      for (const page of change) {
        expect(
          await errorCode(
            page.call().admin.oauthClients.create({
              name: "Sneaky",
              redirectUris: [CALLBACK],
            }),
          ),
        ).toBe("access_denied");
        expect(
          await errorCode(
            page.call().admin.oauthClients.revoke({ clientId: client.id }),
          ),
        ).toBe("access_denied");
        expect(
          await errorCode(
            page.call().admin.oauthClients.restore({ clientId: client.id }),
          ),
        ).toBe("access_denied");
      }
      for (const page of read) {
        expect(await errorCode(page.call().admin.oauthClients.list())).toBe(
          "access_denied",
        );
      }
      expect(
        (await admin.call().admin.oauthClients.list()).map(
          (item) => item.revokedAt,
        ),
      ).toEqual([null]);
    });

    it("revokes a client: its grants stop, and it gives no code again", async () => {
      const consent = {
        clientId: client.clientId,
        redirectUri: CALLBACK,
        codeChallenge: codeChallengeS256(VERIFIER),
        baseIds: [ids.base],
        readOnly: true,
      };
      const { code } = await issueAuthorizationCode(db, ids.owner, consent);
      const granted = await exchangeAuthorizationCode(db, {
        clientId: client.clientId,
        clientSecret: client.clientSecret,
        code,
        redirectUri: CALLBACK,
        codeVerifier: VERIFIER,
      });
      const bearer = `Bearer ${granted.access_token}`;
      expect((await findApiToken(db, bearer))?.user.id).toBe(ids.owner);

      await admin.call().admin.oauthClients.revoke({ clientId: client.id });
      expect(await findApiToken(db, bearer)).toBeNull();
      expect(
        (await admin.call().admin.oauthClients.list())[0]?.revokedAt,
      ).toEqual(expect.any(String));
      expect(
        await previewOauthClient(db, ids.owner, client.clientId),
      ).toBeNull();
      expect(
        await errorCode(issueAuthorizationCode(db, ids.owner, consent)),
      ).toBe("invalid_input");
      // Revoked already, it stays so; one that is not there is said so.
      expect(
        await errorCode(
          admin.call().admin.oauthClients.revoke({ clientId: client.id }),
        ),
      ).toBe("ok");
      expect(
        await errorCode(
          admin.call().admin.oauthClients.revoke({ clientId: NOWHERE }),
        ),
      ).toBe("no_row");
      // Its secret may be the reason: it is registered again, not let back.
      expect(
        await errorCode(
          admin.call().admin.oauthClients.restore({ clientId: client.id }),
        ),
      ).toBe("no_row");
    });
  });

  describe("provisioning tokens", () => {
    let made = { id: "", token: "" };

    it("lists where to provision, the tokens and the groups the identity provider keeps, never a local group", async () => {
      await admin
        .call()
        .admin.groups.create({ displayName: `Local ${suffix}` });
      await withAudit(db, { userId: ids.admin, source: "scim" }, (tx) =>
        tx
          .insertInto("groups")
          .values({
            displayName: `Directory ${suffix}`,
            provider: "scim",
            externalId: `ext-${suffix}`,
          })
          .execute(),
      );
      const settings = await admin.call().admin.scim.settings();
      expect(settings.url).toBe("https://grid.example.org/scim/v2");
      expect(settings.tokens).toEqual([]);
      expect(settings.groups.map((group) => group.displayName)).toEqual([
        `Directory ${suffix}`,
      ]);
      expect(await auditor.call().admin.scim.settings()).toEqual(settings);
    });

    it("makes a token shown once, which provisions as the administrator who made it", async () => {
      made = await admin.call().admin.scim.createToken({ name: "Directory" });
      expect(made.token).toMatch(/^tdbscim_/u);
      const { tokens } = await admin.call().admin.scim.settings();
      expect(tokens).toEqual([
        {
          id: made.id,
          name: "Directory",
          createdBy: "admin",
          active: true,
          createdAt: expect.any(String),
          expiresAt: expect.any(String),
          lastUsedAt: null,
        },
      ]);
      expect(JSON.stringify(tokens)).not.toContain(made.token);
      expect(await scimActor(db, `Bearer ${made.token}`)).toBe(ids.admin);
    });

    it("is refused to whoever may not manage the instance's settings", async () => {
      const { change, read } = refused();
      for (const page of change) {
        expect(
          await errorCode(
            page.call().admin.scim.createToken({ name: "Sneaky" }),
          ),
        ).toBe("access_denied");
        expect(
          await errorCode(
            page.call().admin.scim.revokeToken({ tokenId: made.id }),
          ),
        ).toBe("access_denied");
      }
      for (const page of read) {
        expect(await errorCode(page.call().admin.scim.settings())).toBe(
          "access_denied",
        );
      }
      expect(
        await errorCode(admin.call().admin.scim.createToken({ name: " " })),
      ).toBe("BAD_REQUEST");
      expect(
        (await admin.call().admin.scim.settings()).tokens.map(
          (token) => token.id,
        ),
      ).toEqual([made.id]);
    });

    it("revokes a token, which provisions nothing after", async () => {
      await admin.call().admin.scim.revokeToken({ tokenId: made.id });
      expect((await admin.call().admin.scim.settings()).tokens).toEqual([]);
      expect(await scimActor(db, `Bearer ${made.token}`)).toBeNull();
      expect(
        await errorCode(
          admin.call().admin.scim.revokeToken({ tokenId: made.id }),
        ),
      ).toBe("ok");
      // One that never was is refused.
      expect(
        await errorCode(
          admin.call().admin.scim.revokeToken({ tokenId: NOWHERE }),
        ),
      ).toBe("not_found");
    });
  });
});
