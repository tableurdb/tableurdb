/**
 * A notice before a role ends (ADR 0148), on a migrated database: told
 * within a week of the end, once for each end, to the person and to whoever
 * may change it (a base's member managers, or the administrators), in the
 * app and by mail; a role whose end is far, or nobody's account that is
 * disabled, is not told.
 */
import { randomBytes } from "node:crypto";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setInstanceAttribution } from "../auth/instance-roles.js";
import { keyRing } from "../auth/key-ring.js";
import { fakeSmtp, mailText } from "../mail.test-helpers.js";
import { queuedMail } from "../notify/person-mail.test-helpers.js";
import { createLocalGroup, setGroupRole } from "../scim/groups.js";
import { createTestDatabase } from "../test-database.js";
import { withAudit } from "./audit-context.js";
import { setMemberRole } from "./members.js";
import { tellRoleEnds } from "./role-end-notices.js";
import { setInstanceRoleEnd, setRoleEnd } from "./role-ends.js";
import { insertBase, insertTable } from "./schema-ops.js";
import { giveOnTableOnly } from "./sharing.test-helpers.js";

const suffix = randomBytes(6).toString("hex");
const DAY = 86_400_000;
const inDays = (days: number) => new Date(Date.now() + days * DAY);

describe("a notice before a role ends", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let smtp: Awaited<ReturnType<typeof fakeSmtp>>;
  let mails: ReturnType<typeof queuedMail>;
  const ids = { owner: "", nina: "", gil: "", far: "", ada: "", audrey: "" };
  let baseId = "";
  let tableId = "";
  let groupId = "";
  const at = (name: string) => `${name}-${suffix}@example.org`;
  const deps = () => ({
    db,
    bus: { publish: async () => undefined },
    smtp: {
      SMTP_HOST: "127.0.0.1",
      SMTP_PORT: smtp.port,
      SMTP_FROM: "grid@example.org",
    },
    webOrigin: "https://grid.example.org/",
    log: () => undefined,
    keys: keyRing(randomBytes(32)),
  });
  const told = (who: keyof typeof ids) =>
    db
      .selectFrom("notifications")
      .select(["data"])
      .where("userId", "=", ids[who])
      .where("kind", "=", "role_ending")
      .orderBy("createdAt", "asc")
      .orderBy("id", "asc")
      .execute()
      .then((rows) => rows.map((row) => row.data));
  const endOf = (who: "nina", days: number) =>
    setRoleEnd(db, ids.owner, {
      scope: "base",
      scopeId: baseId,
      subject: { userId: ids[who] },
      endsAt: inDays(days),
    });

  beforeAll(async () => {
    const created = await createTestDatabase("role_end_notices");
    db = created.db;
    close = created.close;
    smtp = await fakeSmtp();
    mails = queuedMail(created, () => deps().smtp);
    smtp.sentBy(mails.run);
    for (const name of Object.keys(ids) as Array<keyof typeof ids>) {
      ids[name] = (
        await db
          .insertInto("users")
          .values({ email: at(name), displayName: name })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;
    }
    baseId = (await insertBase(db, ids.owner, { name: "Ward" })).id;
    tableId = (
      await insertTable(db, ids.owner, {
        baseId,
        name: "Patients",
        columns: [{ name: "name", label: "Name", fieldType: "text" }],
      })
    ).id;
    for (const who of ["nina", "far"] as const) {
      await setMemberRole(db, ids.owner, {
        baseId,
        userId: ids[who],
        role: "viewer",
      });
    }
    await giveOnTableOnly(db, ids.owner, tableId, ids.gil, "editor");
    groupId = (
      await createLocalGroup(db, ids.owner, {
        displayName: "Night",
        description: null,
      })
    ).id;
    await setGroupRole(db, ids.owner, { baseId, groupId, role: "viewer" });
    await withAudit(db, { userId: ids.ada, source: "test" }, async (tx) => {
      await setInstanceAttribution(tx, {
        userId: ids.ada,
        role: "administrator",
        held: true,
      });
      await setInstanceAttribution(tx, {
        userId: ids.audrey,
        role: "auditor",
        held: true,
        givenBy: ids.ada,
      });
    });
    await endOf("nina", 3);
    await setRoleEnd(db, ids.owner, {
      scope: "base",
      scopeId: baseId,
      subject: { userId: ids.far },
      endsAt: inDays(30),
    });
    await setRoleEnd(db, ids.owner, {
      scope: "table",
      scopeId: tableId,
      subject: { userId: ids.gil },
      endsAt: inDays(2),
    });
    await setRoleEnd(db, ids.owner, {
      scope: "base",
      scopeId: baseId,
      subject: { groupId },
      endsAt: inDays(5),
    });
    await setInstanceRoleEnd(db, ids.ada, {
      userId: ids.audrey,
      role: "auditor",
      endsAt: inDays(1),
    });
  }, 120_000);

  afterAll(async () => {
    await smtp.close();
    await mails.close();
    await close?.();
  });

  it("tells the person and whoever may change it, within the week", async () => {
    expect(await tellRoleEnds(deps())).toBe(4);
    expect(await told("nina")).toEqual([
      expect.objectContaining({
        scope: "base",
        role: "viewer",
        baseId,
        base: "Ward",
        mine: "true",
      }),
    ]);
    expect(await told("gil")).toEqual([
      expect.objectContaining({
        scope: "table",
        role: "editor",
        base: "Ward",
        table: "Patients",
        mine: "true",
      }),
    ]);
    // The owner manages the base's members: told of each, never as theirs.
    const owner = await told("owner");
    expect(owner).toHaveLength(3);
    expect(owner).toContainEqual(
      expect.objectContaining({
        name: "nina",
        // Erased, their name leaves it, whatever they were called by then.
        userId: ids.nina,
        role: "viewer",
      }),
    );
    expect(owner).toContainEqual(
      expect.objectContaining({ group: "Night", role: "viewer" }),
    );
    expect(owner.some((data) => data?.mine)).toBe(false);
    // A role of Administration: the person, and the administrators.
    expect(await told("audrey")).toEqual([
      expect.objectContaining({
        scope: "instance",
        role: "auditor",
        mine: "true",
      }),
    ]);
    expect(await told("ada")).toEqual([
      expect.objectContaining({
        scope: "instance",
        role: "auditor",
        name: "audrey",
        userId: ids.audrey,
      }),
    ]);
    // An end a month away is not told yet.
    expect(await told("far")).toEqual([]);
    const mail = mailText(await smtp.next(at("nina")));
    expect(mail).toContain('your role on "Ward" ends soon');
    expect(mail).toContain(`https://grid.example.org/b/${baseId}`);
    expect(mailText(await smtp.next(at("ada")))).toContain(
      "the auditor role of audrey ends soon",
    );
  });

  it("tells each end once, and an end changed again", async () => {
    expect(await tellRoleEnds(deps())).toBe(0);
    expect(await told("nina")).toHaveLength(1);
    await endOf("nina", 4);
    expect(await tellRoleEnds(deps())).toBe(1);
    expect(await told("nina")).toHaveLength(2);
  });

  it("tells whoever may change it, not a disabled person", async () => {
    await db
      .updateTable("users")
      .set({ disabledAt: new Date() })
      .where("id", "=", ids.nina)
      .execute();
    await endOf("nina", 6);
    expect(await tellRoleEnds(deps())).toBe(1);
    expect(await told("nina")).toHaveLength(2);
    expect(await told("owner")).toHaveLength(5);
  });
});
