/**
 * Automations and webhooks whose author is gone (ADR 0290), against a real
 * database: said in the lists at once, told once to each person who may take
 * them over and of those alone, and over as soon as somebody has.
 */
import { randomBytes } from "node:crypto";
import type { Permission } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { keyRing } from "./auth/key-ring.js";
import { tellAuthorsGone } from "./authors-gone.js";
import { listAutomations, saveAutomation } from "./automations.js";
import { withAudit } from "./data/audit-context.js";
import { eraseAccount } from "./data/erasure.js";
import { insertBase, insertTable } from "./data/schema-ops.js";
import type { DeliverDeps } from "./notify/deliver-person.js";
import { recordingBus } from "./realtime/recording-bus.test-helpers.js";
import { createTestDatabase } from "./test-database.js";
import { createWebhook, listWebhooks, updateWebhook } from "./webhooks.js";

const key = keyRing(randomBytes(32));

describe("what somebody made, once they are gone", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let owner = "";
  let serial = 0;
  const { bus } = recordingBus();
  const sweep = () => {
    const deps: DeliverDeps = {
      db,
      bus,
      smtp: {},
      webOrigin: "https://grid.example.org/",
      log: (error) => {
        throw error;
      },
    };
    return tellAuthorsGone(deps);
  };

  async function person(displayName: string): Promise<string> {
    serial += 1;
    const { id } = await db
      .insertInto("users")
      .values({
        email: `person-${String(serial)}@example.org`,
        displayName,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    return id;
  }

  /** Gives a role on a base, or on one table: one of the four, or made of permissions. */
  const give = (
    userId: string,
    role: "editor" | "viewer" | "owner" | readonly Permission[],
    on: { baseId: string } | { tableId: string },
  ) =>
    withAudit(db, { userId: owner, source: "test" }, async (tx) => {
      const place =
        "baseId" in on
          ? { scope: "base" as const, scopeId: on.baseId }
          : { scope: "table" as const, scopeId: on.tableId };
      serial += 1;
      const held =
        typeof role === "string"
          ? { role }
          : {
              madeRoleId: (
                await tx
                  .insertInto("madeRoles")
                  .values({
                    name: `Made ${String(serial)}`,
                    permissions: [...role],
                  })
                  .returning("id")
                  .executeTakeFirstOrThrow()
              ).id,
            };
      await tx
        .insertInto("attributions")
        .values({ userId, ...held, ...place })
        .execute();
    });

  const roleEnds = (userId: string) =>
    withAudit(db, { userId: owner, source: "test" }, (tx) =>
      tx.deleteFrom("attributions").where("userId", "=", userId).execute(),
    );
  const account = (userId: string, disabledAt: Date | null) =>
    db
      .updateTable("users")
      .set({ disabledAt })
      .where("id", "=", userId)
      .execute();

  const tableOf = async (baseId: string, name: string) =>
    (
      await insertTable(db, owner, {
        baseId,
        name,
        columns: [{ name: "ref", label: "Ref", fieldType: "text" }],
      })
    ).id;
  const automation = async (tableId: string, by: string, id?: string) =>
    (
      await saveAutomation(db, {
        id,
        tableId,
        createdBy: by,
        name: "Fill in",
        enabled: true,
        trigger: { type: "row_created" },
        actions: [{ type: "update_record", values: { ref: "new" } }],
      })
    ).id;
  const webhook = async (tableId: string, by: string) =>
    (
      await createWebhook(db, key, {
        tableId,
        createdBy: by,
        kind: "smtp",
        target: "orders@example.org",
        events: ["insert"],
      })
    ).id;

  /** A base of the owner's, and an editor who made what is on its tables. */
  async function world() {
    serial += 1;
    const name = `Shop ${String(serial)}`;
    const { id: baseId } = await insertBase(db, owner, { name });
    const author = await person("Ada Author");
    await give(author, "editor", { baseId });
    return { baseId, name, author, tableId: await tableOf(baseId, "Orders") };
  }

  const gone = async (tableId: string) => ({
    automations: (await listAutomations(db, tableId)).map(
      (item) => item.authorGone,
    ),
    webhooks: (await listWebhooks(db, tableId)).map((item) => item.authorGone),
  });
  /** Who was told of a base, and of what. */
  const told = async (baseId: string) =>
    (
      await db
        .selectFrom("notifications")
        .select(["userId", "data"])
        .where("kind", "=", "author_gone")
        .orderBy("createdAt")
        .execute()
    )
      .map(({ userId, data }) => ({
        userId,
        data: data as Record<string, string>,
      }))
      .filter(({ data }) => data.baseId === baseId)
      .map(({ userId, data }) => ({ userId, ...data }));

  beforeAll(async () => {
    ({ db, close } = await createTestDatabase("authors_gone"));
    owner = await person("Olive Owner");
  }, 120_000);
  afterAll(async () => {
    await close?.();
  });

  it("says nothing of an author who may still act", async () => {
    const { baseId, author, tableId } = await world();
    await automation(tableId, author);
    await webhook(tableId, author);
    expect(await gone(tableId)).toEqual({
      automations: [false],
      webhooks: [false],
    });
    expect(await sweep()).toBe(0);
    expect(await told(baseId)).toEqual([]);
  });

  it("says it at once when their account is switched off, and tells the owner once", async () => {
    const { baseId, name, author, tableId } = await world();
    const other = await tableOf(baseId, "Clients");
    await automation(tableId, author);
    await automation(other, author);
    await webhook(tableId, author);
    // Another person's goes on, and is not counted.
    await automation(tableId, owner);
    await account(author, new Date());
    expect(await gone(tableId)).toEqual({
      automations: expect.arrayContaining([true, false]) as boolean[],
      webhooks: [true],
    });
    const trail = () =>
      db
        .selectFrom("auditEvents")
        .select(sql<string>`count(*)`.as("count"))
        .executeTakeFirstOrThrow();
    const before = await trail();
    expect(await sweep()).toBe(1);
    expect(await told(baseId)).toEqual([
      {
        userId: owner,
        baseId,
        base: name,
        at: other,
        of: "automations",
        automations: "2",
        webhooks: "1",
        tables: "Clients, Orders",
        more: "0",
        name: "Ada Author",
      },
    ]);
    // Nothing of what they are changed: the change trail holds no line of it.
    expect(await trail()).toEqual(before);
    expect(await sweep()).toBe(0);
    expect(await told(baseId)).toHaveLength(1);
  });

  it("tells it again of an author who came back and left again", async () => {
    const { baseId, author, tableId } = await world();
    await automation(tableId, author);
    await account(author, new Date());
    expect(await sweep()).toBe(1);
    await account(author, null);
    expect((await gone(tableId)).automations).toEqual([false]);
    expect(await sweep()).toBe(0);
    await account(author, new Date());
    expect(await sweep()).toBe(1);
    expect(await told(baseId)).toHaveLength(2);
  });

  it("holds each to what it needs: a reader's webhook goes on, their automation does not", async () => {
    const { baseId, author, tableId } = await world();
    await automation(tableId, author);
    await webhook(tableId, author);
    await roleEnds(author);
    await give(author, ["rows.read", "data.export"], { baseId });
    expect(await gone(tableId)).toEqual({
      automations: [true],
      webhooks: [false],
    });
    await roleEnds(author);
    await give(author, ["rows.read", "rows.write"], { baseId });
    expect(await gone(tableId)).toEqual({
      automations: [false],
      webhooks: [true],
    });
    expect(await sweep()).toBe(1);
    expect(await told(baseId)).toEqual([
      expect.objectContaining({ of: "webhooks", automations: "0" }),
    ]);
  });

  it("tells each person of those they may take over, and of no other table", async () => {
    const { baseId, author, tableId } = await world();
    const secret = await tableOf(baseId, "Salaries");
    await automation(tableId, author);
    await automation(secret, author);
    await webhook(tableId, author);
    const helper = await person("Hugo Helper");
    await give(
      helper,
      ["rows.read", "rows.write", "data.export", "automations.manage"],
      { tableId },
    );
    // Manages automations, and may write no row: one of theirs would not run.
    const reader = await person("Rita Reader");
    await give(reader, ["rows.read", "automations.manage"], { baseId });
    await account(author, new Date());
    expect(await sweep()).toBe(2);
    const people = await told(baseId);
    expect(people.map(({ userId }) => userId).sort()).toEqual(
      [owner, helper].sort(),
    );
    expect(people.find(({ userId }) => userId === helper)).toMatchObject({
      automations: "1",
      webhooks: "0",
      tables: "Orders",
      at: tableId,
    });
  });

  it("tells of each author apart, and of each base", async () => {
    const first = await world();
    const second = await world();
    const bob = await person("Bob Builder");
    await give(bob, "editor", { baseId: first.baseId });
    await give(first.author, "editor", { baseId: second.baseId });
    await automation(first.tableId, first.author);
    await automation(first.tableId, bob);
    await automation(second.tableId, first.author);
    await account(first.author, new Date());
    await account(bob, new Date());
    expect(await sweep()).toBe(3);
    const one = expect.objectContaining({ automations: "1", tables: "Orders" });
    const here = await told(first.baseId);
    expect(here).toEqual([one, one]);
    expect(here.flatMap((notice) => Object.entries(notice))).toEqual(
      expect.arrayContaining([
        ["name", "Ada Author"],
        ["name", "Bob Builder"],
      ]),
    );
    expect(await told(second.baseId)).toEqual([one]);
  });

  it("names three tables, and says how many others there are", async () => {
    const { baseId, author, tableId } = await world();
    await webhook(tableId, author);
    for (const name of ["Alpha", "Beta", "Delta", "Gamma"]) {
      await automation(await tableOf(baseId, name), author);
    }
    await account(author, new Date());
    expect(await sweep()).toBe(1);
    expect(await told(baseId)).toEqual([
      expect.objectContaining({
        tables: "Alpha, Beta, Delta",
        more: "2",
        automations: "4",
        webhooks: "1",
      }),
    ]);
  });

  it("leaves out what is switched off, and what is in the trash", async () => {
    const { baseId, author, tableId } = await world();
    const off = await automation(tableId, author);
    await withAudit(db, { userId: owner, source: "test" }, async (tx) => {
      await tx
        .updateTable("automations")
        .set({ enabled: false })
        .where("id", "=", off)
        .execute();
    });
    const thrown = await tableOf(baseId, "Thrown");
    await webhook(thrown, author);
    await withAudit(db, { userId: owner, source: "test" }, (tx) =>
      tx
        .updateTable("dataTables")
        .set({ deletedAt: new Date() })
        .where("id", "=", thrown)
        .execute(),
    );
    await account(author, new Date());
    expect(await sweep()).toBe(0);
    expect(await told(baseId)).toEqual([]);
  });

  it("asks again while nobody may take it over", async () => {
    const boss = await person("Bea Boss");
    const { id: baseId } = await insertBase(db, boss, { name: "Alone" });
    const tableId = await tableOf(baseId, "Orders");
    await automation(tableId, boss);
    await account(boss, new Date());
    expect(await sweep()).toBe(0);
    const heir = await person("Hal Heir");
    await give(heir, "owner", { baseId });
    expect(await sweep()).toBe(1);
    expect((await told(baseId)).map(({ userId }) => userId)).toEqual([heir]);
  });

  it("forgets the name of an account erased, and says no more of it", async () => {
    const { baseId, author, tableId } = await world();
    await automation(tableId, author);
    await account(author, new Date());
    expect(await sweep()).toBe(1);
    await eraseAccount(db, author);
    expect((await gone(tableId)).automations).toEqual([true]);
    expect(await sweep()).toBe(0);
    const [notice] = await told(baseId);
    expect(notice).toMatchObject({ automations: "1" });
    expect(notice).not.toHaveProperty("name");
  });

  it("tells without a name of one whose account was erased at once", async () => {
    const { baseId, author, tableId } = await world();
    await webhook(tableId, author);
    await eraseAccount(db, author);
    expect((await gone(tableId)).webhooks).toEqual([true]);
    expect(await sweep()).toBe(1);
    const [notice] = await told(baseId);
    expect(notice).toMatchObject({ webhooks: "1", of: "webhooks" });
    expect(notice).not.toHaveProperty("name");
  });

  it("is over once somebody saves it again, and told anew when they leave", async () => {
    const { baseId, author, tableId } = await world();
    const made = await automation(tableId, author);
    const hook = await webhook(tableId, author);
    await account(author, new Date());
    expect(await sweep()).toBe(1);
    const next = await person("Nora Next");
    await give(next, "owner", { baseId });
    await automation(tableId, next, made);
    // As the form sends it when nothing was changed.
    await updateWebhook(db, key, next, hook, { includeValues: false });
    expect(await gone(tableId)).toEqual({
      automations: [false],
      webhooks: [false],
    });
    expect(await sweep()).toBe(0);
    await account(next, new Date());
    expect(await sweep()).toBe(1);
    expect((await told(baseId)).at(-1)).toMatchObject({
      name: "Nora Next",
      automations: "1",
      webhooks: "1",
    });
  });
});
