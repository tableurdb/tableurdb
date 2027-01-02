/**
 * Who reaches the instance without a session, and what a person held at
 * a date, as Administration reads them through the real router on a
 * migrated database: the delegated accesses listed and revoked, the
 * webhooks and automations listed and switched off, a person's roles at a
 * date and their export. An administrator does it without being in the
 * base; an auditor reads and changes nothing; support and a person
 * outside Administration are refused.
 */
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findApiToken } from "../auth/tokens.js";
import { withAudit } from "../data/audit-context.js";
import { adminBench } from "./admin-bench.test-helpers.js";
import {
  enrollTotp,
  errorCode,
  signUpProved,
  type TestBrowser,
} from "./caller.test-helpers.js";

const PASSWORD = "correct horse battery staple";
const NOWHERE = "00000000-0000-4000-8000-00000000abcd";
const BEFORE_ANYTHING = "2000-01-01T00:00:00.000Z";

describe("Administration's oversight of accesses", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let admin: TestBrowser;
  let owner: TestBrowser;
  let support: TestBrowser;
  let auditor: TestBrowser;
  const ids = { admin: "", owner: "", person: "", base: "", table: "" };
  const { browser, account, start } = adminBench("admin_access", PASSWORD);

  /** The database's own clock, between two writes. */
  const clock = async () =>
    (
      await sql<{ now: Date }>`select clock_timestamp() as now`.execute(db)
    ).rows[0]?.now.toISOString() ?? "";

  beforeAll(async () => {
    const bench = await start();
    ({ db, close, admin } = bench);
    ids.admin = bench.adminId;
    owner = browser();
    ids.owner = await signUpProved(owner, db, {
      ...account("owner"),
      displayName: "Olive Owner",
    });
    await enrollTotp(owner);
    ids.base = (await owner.call().catalog.createBase({ name: "Clinic" })).id;
    ids.table = (
      await owner.call().catalog.createTable({
        baseId: ids.base,
        name: "Visits",
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      })
    ).id;
    ids.person = await signUpProved(browser(), db, {
      ...account("rita"),
      displayName: "Rita",
    });
    support = browser();
    const supportId = await signUpProved(support, db, account("support"));
    await enrollTotp(support);
    await admin.call().admin.setSupport({ userId: supportId, support: true });
    await support.call().admin.stepUp({ password: PASSWORD });
    auditor = browser();
    const auditorId = await signUpProved(auditor, db, account("auditor"));
    await enrollTotp(auditor);
    await admin.call().admin.setAuditor({ userId: auditorId, auditor: true });
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  describe("delegated accesses", () => {
    it("lists a person's token by its author and reach, never its secret", async () => {
      const made = await owner.call().auth.createToken({
        name: "Reporting",
        baseIds: [ids.base],
        readOnly: true,
      });
      const listed = await admin.call().admin.access.list({});
      expect(listed.accesses.find((item) => item.id === made.id)).toMatchObject(
        {
          kind: "api_token",
          name: "Reporting",
          author: "Olive Owner",
          authorId: ids.owner,
          bases: 1,
          readOnly: true,
          state: "live",
        },
      );
      expect(listed.total).toBe(listed.accesses.length);
      expect(JSON.stringify(listed)).not.toContain(made.token);
      // The auditor reads the same page.
      expect(await auditor.call().admin.access.list({})).toEqual(listed);
    });

    it("revokes a token without its administrator being in its base, and keeps it listed as revoked", async () => {
      const made = await owner.call().auth.createToken({ name: "Script" });
      expect(await findApiToken(db, `Bearer ${made.token}`)).not.toBeNull();
      await admin.call().admin.access.revoke({ id: made.id });
      expect(await findApiToken(db, `Bearer ${made.token}`)).toBeNull();
      expect(
        (await owner.call().auth.tokens()).tokens.map((token) => token.id),
      ).not.toContain(made.id);
      expect(
        (await admin.call().admin.access.list({})).accesses.map(
          (item) => item.id,
        ),
      ).not.toContain(made.id);
      const all = await admin.call().admin.access.list({ revoked: true });
      expect(all.accesses.find((item) => item.id === made.id)?.state).toBe(
        "revoked",
      );
      // The sign-in trail says the administrator revoked it.
      expect(
        await db
          .selectFrom("authEvents")
          .select(["actorId", "detail"])
          .where("action", "=", "tokens_revoked")
          .where("userId", "=", ids.owner)
          .execute(),
      ).toEqual([{ actorId: ids.admin, detail: "admin_revoke_user" }]);
      // Revoked again from a page that still lists it: as it was asked to be.
      await admin.call().admin.access.revoke({ id: made.id });
      expect(
        await errorCode(admin.call().admin.access.revoke({ id: NOWHERE })),
      ).toBe("no_row");
    });

    it("is refused to support and to a person outside Administration, and its revoking to an auditor", async () => {
      const made = await owner.call().auth.createToken({ name: "Kept" });
      for (const page of [support, owner]) {
        expect(await errorCode(page.call().admin.access.list({}))).toBe(
          "access_denied",
        );
      }
      for (const page of [support, owner, auditor]) {
        expect(
          await errorCode(page.call().admin.access.revoke({ id: made.id })),
        ).toBe("access_denied");
      }
      expect(await findApiToken(db, `Bearer ${made.token}`)).not.toBeNull();
    });

    it("is refused to an administrator's own token", async () => {
      const { token } = await admin.call().auth.createToken({ name: "Mine" });
      const bearer = browser().call({ authorization: `Bearer ${token}` });
      expect(await errorCode(bearer.admin.access.list({}))).toBe(
        "access_denied",
      );
    });
  });

  describe("webhooks and automations", () => {
    const hook = { webhook: "", automation: "" };

    beforeAll(async () => {
      hook.webhook = (
        await withAudit(
          db,
          { userId: ids.owner, tableId: ids.table, source: "web" },
          (tx) =>
            tx
              .insertInto("webhooks")
              .values({
                tableId: ids.table,
                createdBy: ids.owner,
                kind: "http",
                name: "Billing",
                target: "https://hooks.example.com/in/secret-path?key=hidden",
                events: ["insert"],
                secretCiphertext: Buffer.alloc(16),
                secretNonce: Buffer.alloc(12),
              })
              .returning("id")
              .executeTakeFirstOrThrow(),
        )
      ).id;
      hook.automation = (
        await owner.call().automations.create({
          tableId: ids.table,
          name: "Reminder",
          trigger: { type: "row_created" },
          actions: [{ type: "update_record", values: { title: "seen" } }],
        })
      ).id;
    });

    it("lists each one with its base and author, a webhook by its host only", async () => {
      const hooks = await admin.call().admin.access.hooks({});
      expect(hooks).toMatchObject({ webhooksTotal: 1, automationsTotal: 1 });
      expect(hooks.webhooks).toMatchObject([
        {
          id: hook.webhook,
          name: "Billing",
          base: "Clinic",
          table: "Visits",
          owner: "Olive Owner",
          on: true,
          host: "hooks.example.com",
        },
      ]);
      expect(hooks.automations).toMatchObject([
        {
          id: hook.automation,
          name: "Reminder",
          base: "Clinic",
          owner: "Olive Owner",
          on: true,
          host: null,
        },
      ]);
      expect(JSON.stringify(hooks)).not.toMatch(/secret-path|hidden/);
      expect(await auditor.call().admin.access.hooks({})).toEqual(hooks);
      // Each kind is paged on its own.
      expect(
        await admin.call().admin.access.hooks({ webhooksOffset: 1 }),
      ).toMatchObject({ webhooks: [], automations: [{ id: hook.automation }] });
    });

    it("switches a webhook and an automation off, as their table's pages then show", async () => {
      await admin
        .call()
        .admin.access.switchOff({ kind: "webhook", id: hook.webhook });
      await admin
        .call()
        .admin.access.switchOff({ kind: "automation", id: hook.automation });
      const webhooks = await owner
        .call()
        .catalog.webhooks({ tableId: ids.table });
      expect(webhooks.webhooks.map((item) => [item.id, item.active])).toEqual([
        [hook.webhook, false],
      ]);
      const automations = await owner
        .call()
        .automations.list({ tableId: ids.table });
      expect(
        automations.automations.map((item) => [item.id, item.enabled]),
      ).toEqual([[hook.automation, false]]);
      const hooks = await admin.call().admin.access.hooks({});
      expect(
        [...hooks.webhooks, ...hooks.automations].map((item) => item.on),
      ).toEqual([false, false]);
    });

    it("refuses to switch off what is not there, or what is not of the kind named", async () => {
      expect(
        await errorCode(
          admin
            .call()
            .admin.access.switchOff({ kind: "automation", id: hook.webhook }),
        ),
      ).toBe("no_row");
      expect(
        await errorCode(
          admin.call().admin.access.switchOff({ kind: "webhook", id: NOWHERE }),
        ),
      ).toBe("unknown_webhook");
    });

    it("is refused to support and to a person outside Administration, and its switching off to an auditor", async () => {
      await withAudit(
        db,
        { userId: ids.owner, tableId: ids.table, source: "web" },
        (tx) =>
          tx
            .updateTable("webhooks")
            .set({ active: true })
            .where("id", "=", hook.webhook)
            .execute(),
      );
      for (const page of [support, owner]) {
        expect(await errorCode(page.call().admin.access.hooks({}))).toBe(
          "access_denied",
        );
      }
      for (const page of [support, owner, auditor]) {
        expect(
          await errorCode(
            page
              .call()
              .admin.access.switchOff({ kind: "webhook", id: hook.webhook }),
          ),
        ).toBe("access_denied");
      }
      const still = await owner.call().catalog.webhooks({ tableId: ids.table });
      expect(still.webhooks[0]?.active).toBe(true);
    });
  });

  describe("a person's roles at a date", () => {
    const at = { editor: "", viewer: "" };

    beforeAll(async () => {
      await admin.call().admin.setBaseRole({
        userId: ids.person,
        baseId: ids.base,
        role: "editor",
      });
      at.editor = await clock();
      await admin.call().admin.setBaseRole({
        userId: ids.person,
        baseId: ids.base,
        role: "viewer",
      });
      at.viewer = await clock();
    });

    it("gives the role held then, by its base's name, and the one held now", async () => {
      const then = await admin
        .call()
        .admin.access.rightsAt({ userId: ids.person, at: at.editor });
      expect(then).toMatchObject({
        incomplete: false,
        at: at.editor,
        lines: [
          {
            scope: "base",
            scopeId: ids.base,
            role: "editor",
            groupId: null,
            baseName: "Clinic",
            tableName: null,
          },
        ],
      });
      const now = await admin
        .call()
        .admin.access.rightsAt({ userId: ids.person, at: at.viewer });
      expect(now).toMatchObject({
        incomplete: false,
        lines: [{ scopeId: ids.base, role: "viewer" }],
      });
      expect(
        await auditor
          .call()
          .admin.access.rightsAt({ userId: ids.person, at: at.editor }),
      ).toEqual(then);
    });

    it("says a date before the oldest role on the trail cannot be answered", async () => {
      expect(
        await admin
          .call()
          .admin.access.rightsAt({ userId: ids.person, at: BEFORE_ANYTHING }),
      ).toMatchObject({ incomplete: true, reason: "purged" });
    });

    it("takes the roles held then out as CSV, with what each gave", async () => {
      const file = await admin
        .call()
        .admin.access.exportRightsAt({ userId: ids.person, at: at.editor });
      if (file.incomplete) throw new Error("the report is incomplete");
      const [header, ...lines] = file.csv.split("\n");
      expect(header).toBe(
        "scope,scope_id,base,table,role,group_id,group_name,event_id,occurred_at,permissions",
      );
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(
        new RegExp(`^"base","${ids.base}","Clinic","","editor",`, "u"),
      );
      expect(lines[0]).toContain("rows.write");
      const viewer = await admin
        .call()
        .admin.access.exportRightsAt({ userId: ids.person, at: at.viewer });
      if (viewer.incomplete) throw new Error("the report is incomplete");
      expect(viewer.csv).toContain('"viewer"');
      expect(viewer.csv).not.toContain("rows.write");
      expect(
        await admin.call().admin.access.exportRightsAt({
          userId: ids.person,
          at: BEFORE_ANYTHING,
        }),
      ).toMatchObject({ incomplete: true, report: { reason: "purged" } });
    });

    it("is refused to support and to a person outside Administration, and asks a date", async () => {
      const input = { userId: ids.person, at: at.editor };
      for (const page of [support, owner]) {
        expect(await errorCode(page.call().admin.access.rightsAt(input))).toBe(
          "access_denied",
        );
        expect(
          await errorCode(page.call().admin.access.exportRightsAt(input)),
        ).toBe("access_denied");
      }
      expect(
        await errorCode(
          admin
            .call()
            .admin.access.rightsAt({ userId: ids.person, at: "yesterday" }),
        ),
      ).toBe("BAD_REQUEST");
    });
  });
});
