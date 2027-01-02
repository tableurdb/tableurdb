/**
 * A person's notices go where their preferences say (ADR 0123): the bell,
 * a mail at once, or a digest; a digest's link stops it whole; a notice
 * the person cannot turn off offers no way out.
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { PersonChannel, PersonChannelsChange } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { keyRing } from "../auth/key-ring.js";
import type { Env } from "../env.js";
import type { FileStore } from "../files/index.js";
import { resolveSmtp } from "../integrations/smtp.js";
import type { MailVoice } from "../mail-i18n.js";
import { fakeSmtp, mailText } from "../mail.test-helpers.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { createTestDatabase } from "../test-database.js";
import { browserFactory, signUpProved } from "../trpc/caller.test-helpers.js";
import { deliverPersonNotices, type DeliverDeps } from "./deliver-person.js";
import { queuedMail } from "./person-mail.test-helpers.js";
import { setTableAcl } from "../data/acl.js";
import { grantMember, revokeMember, splitBaseRole } from "../data/members.js";
import { insertBase, insertTable } from "../data/schema-ops.js";
import { removeTable } from "../data/tables.js";
import { notify } from "../notifications.js";
import { writeSettings } from "../settings.js";
import { sendDigests } from "./digest.js";
import { channelsFor, savePreference } from "./person-preferences.js";
import { unsubscribeToken } from "./unsubscribe.js";

const suffix = randomBytes(6).toString("hex");
const PASSWORD = "correct horse battery staple";

describe("a person's notices", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let smtp: Awaited<ReturnType<typeof fakeSmtp>>;
  let deps: DeliverDeps;
  let mails: ReturnType<typeof queuedMail>;
  let userId = "";
  const address = `reader-${suffix}@example.org`;
  const env = {
    AUTH_ENCRYPTION_KEY: keyRing(randomBytes(32)),
    PUBLIC_URL: "https://grid.example.org",
    SMTP_FROM: "grid@example.org",
  } as unknown as Env & { SMTP_HOST?: string; SMTP_PORT?: number };
  const hub = {
    closeUser: () => 0,
    closeAllBut: () => 0,
    closeSession: () => 0,
  };
  const browser = browserFactory({ db: () => db, env, hub });
  const reader = browser();
  const stranger = browser();

  beforeAll(async () => {
    const created = await createTestDatabase("person_delivery");
    db = created.db;
    close = created.close;
    smtp = await fakeSmtp();
    env.SMTP_HOST = "127.0.0.1";
    env.SMTP_PORT = smtp.port;
    userId = await signUpProved(reader, db, {
      email: address,
      displayName: "Rita Reader",
      password: PASSWORD,
    });
    deps = {
      db,
      bus: recordingBus().bus,
      smtp: (await resolveSmtp(db, env)).config,
      webOrigin: env.PUBLIC_URL,
      log: () => undefined,
      keys: env.AUTH_ENCRYPTION_KEY,
    };
    // A mail at once is a task of the queue: sent while a test waits for it.
    mails = queuedMail(created, () => deps.smtp);
    smtp.sentBy(mails.run);
  }, 120_000);

  afterAll(async () => {
    await smtp.close();
    await mails.close();
    await close?.();
  });

  it("waits for the digest when the person chose it, then sends it once", async () => {
    await savePreference(db, userId, "mention", ["in_app", "email_daily"]);
    await deliverPersonNotices(deps, [
      {
        userId,
        event: "mention",
        bellKind: "mention",
        data: { table: "Factures" },
        link: `${env.PUBLIC_URL}/t/x`,
      },
    ]);
    await mails.run();
    expect(smtp.received).toHaveLength(0);

    expect(await sendDigests({ db, env, log: () => undefined }, "daily")).toBe(
      1,
    );
    const text = mailText(await smtp.next(address));
    expect(text).toContain("Factures");
    expect(text).toContain("Stop this daily digest");
    // Sent once: what it listed is gone.
    expect(await sendDigests({ db, env, log: () => undefined }, "daily")).toBe(
      0,
    );
  });

  it("tells a proposer how theirs was answered, at once and in the digest", async () => {
    await savePreference(db, userId, "proposal", [
      "email_immediate",
      "email_daily",
    ]);
    const link = `${env.PUBLIC_URL}/b/b/t/x?row=42&on=proposals`;
    await deliverPersonNotices(deps, [
      {
        userId,
        event: "proposal",
        bellKind: "proposal",
        rowId: "42",
        data: { table: "Orders", state: "declined" },
        link,
      },
    ]);
    const now = mailText(await smtp.next(address));
    expect(now).toContain('The change you proposed in "Orders" was declined');
    expect(now).not.toContain("A change is proposed");
    expect(now).toContain(link);
    expect(await sendDigests({ db, env, log: () => undefined }, "daily")).toBe(
      1,
    );
    expect(mailText(await smtp.next(address))).toContain(
      'The change you proposed in "Orders" was declined',
    );
  });

  it("keeps for the digest a notice of a client's row, named by its key", async () => {
    await savePreference(db, userId, "reply", ["in_app", "email_daily"]);
    await deliverPersonNotices(deps, [
      {
        userId,
        event: "reply",
        bellKind: "reply",
        rowId: "42",
        data: { table: "Orders" },
        link: `${env.PUBLIC_URL}/t/x?row=42`,
      },
    ]);
    const kept = await db
      .selectFrom("notificationDigestItems")
      .select("rowId")
      .where("userId", "=", userId)
      .where("event", "=", "reply")
      .execute();
    expect(kept).toEqual([{ rowId: "42" }]);
    expect(await sendDigests({ db, env, log: () => undefined }, "daily")).toBe(
      1,
    );
    expect(mailText(await smtp.next(address))).toContain("Orders");
  });

  it("leaves out of a digest a notice of a table the person no longer reads", async () => {
    const ownerId = await signUpProved(browser(), db, {
      email: `owner-${suffix}@example.org`,
      displayName: "Otto Owner",
      password: PASSWORD,
    });
    const baseId = (await insertBase(db, ownerId, { name: "Ledger" })).id;
    const tableId = (
      await insertTable(db, ownerId, {
        baseId,
        name: "Salaires",
        columns: [{ name: "name", label: "Name", fieldType: "text" }],
      })
    ).id;
    await grantMember(db, ownerId, { baseId, email: address, role: "viewer" });
    await savePreference(db, userId, "row_changed", ["in_app", "email_daily"]);
    const notice = {
      userId,
      event: "row_changed" as const,
      bellKind: "row_changed" as const,
      data: { table: "Salaires" },
      tableId,
      baseId,
      link: `${env.PUBLIC_URL}/t/${tableId}`,
    };
    await deliverPersonNotices(deps, [notice]);
    // Taken out of the base before the digest goes: it says nothing of it.
    await revokeMember(db, ownerId, { baseId, userId });
    expect(await sendDigests({ db, env, log: () => undefined }, "daily")).toBe(
      0,
    );
    const left = await db
      .selectFrom("notificationDigestItems")
      .select("id")
      .where("userId", "=", userId)
      .execute();
    expect(left).toEqual([]);
    // Back in the base, the next notice is sent.
    await grantMember(db, ownerId, { baseId, email: address, role: "viewer" });
    await deliverPersonNotices(deps, [notice]);
    expect(await sendDigests({ db, env, log: () => undefined }, "daily")).toBe(
      1,
    );
    expect(mailText(await smtp.next(address))).toContain("Salaires");
  });

  it("leaves out of a digest a row a rule keeps from its reader by then, and says who did the rest", async () => {
    const wanda = browser();
    const ownerId = await signUpProved(wanda, db, {
      email: `wards-${suffix}@example.org`,
      displayName: "Wanda Wards",
      password: PASSWORD,
    });
    const baseId = (await insertBase(db, ownerId, { name: "Wards" })).id;
    const tableId = (
      await insertTable(db, ownerId, {
        baseId,
        name: "Patients",
        columns: [{ name: "ward", label: "Ward", fieldType: "text" }],
      })
    ).id;
    await grantMember(db, ownerId, { baseId, email: address, role: "viewer" });
    await writeSettings(db, ownerId, { mfaScope: "admins" });
    await wanda.call().rows.insertMany({
      tableId,
      rows: [{ ward: "north" }, { ward: "south" }],
    });
    const { rows } = await wanda.call().rows.read({ tableId, limit: 10 });
    const inWard = (ward: string) =>
      rows.find((row) => row.ward === ward)?.id ?? "";
    const [north, south] = [inWard("north"), inWard("south")];
    await savePreference(db, userId, "mention", ["in_app", "email_daily"]);
    await notify(
      deps,
      [north, south].map((rowId) => ({
        userId,
        kind: "mention" as const,
        actorId: ownerId,
        tableId,
        rowId,
      })),
    );
    await splitBaseRole(db, ownerId, { baseId, userId });
    await setTableAcl(db, ownerId, {
      tableId,
      userId,
      rowFilter: {
        conjunction: "and",
        conditions: [{ column: "ward", op: "is", value: "north" }],
      },
      columns: [{ column: "ward", access: "read" }],
    });
    expect(await sendDigests({ db, env, log: () => undefined }, "daily")).toBe(
      1,
    );
    const text = mailText(await smtp.next(address));
    expect(text).toContain("What waited for you (1):");
    expect(text).toContain('Wanda Wards mentioned you in "Patients"');
    expect(text).toContain(north);
    expect(text).not.toContain(south);
  });

  it("carries an automation's message by mail and in the digest, to whoever still reads the table", async () => {
    const ownerId = await signUpProved(browser(), db, {
      email: `author-${suffix}@example.org`,
      displayName: "Ada Author",
      password: PASSWORD,
    });
    const baseId = (await insertBase(db, ownerId, { name: "Desk" })).id;
    const table = await insertTable(db, ownerId, {
      baseId,
      name: "Requests",
      columns: [{ name: "name", label: "Name", fieldType: "text" }],
    });
    const joins = () =>
      grantMember(db, ownerId, { baseId, email: address, role: "viewer" });
    const leaves = () => revokeMember(db, ownerId, { baseId, userId });
    const tell = (rowId: string) =>
      notify(deps, [
        {
          userId,
          kind: "automation",
          tableId: table.id,
          rowId,
          data: { name: "Tell the desk", message: `Laptop ${rowId}` },
        },
      ]);
    const digests = () =>
      sendDigests({ db, env, log: () => undefined }, "daily");
    await savePreference(db, userId, "automation", [
      "email_immediate",
      "email_daily",
    ]);
    await joins();

    const link = `${env.PUBLIC_URL}/b/${baseId}/t/${table.id}?row=7`;
    expect(await tell("7")).toBe(1);
    const now = mailText(await smtp.next(address));
    expect(now).toContain(
      'Subject: TableurDB: Automation "Tell the desk" in "Requests"',
    );
    expect(now).toContain(`\r\n\r\nTell the desk: Laptop 7\r\n\r\n${link}`);
    expect(await digests()).toBe(1);
    expect(mailText(await smtp.next(address))).toContain(
      ` — Tell the desk: Laptop 7\r\n  ${link}\r\n`,
    );

    // Told, then out of the base before the digest goes.
    await tell("8");
    expect(mailText(await smtp.next(address))).toContain("Laptop 8");
    await leaves();
    expect(await digests()).toBe(0);
    // Out of it when the automation tells: nothing is written for them.
    expect(await tell("9")).toBe(0);
    await joins();
    // The table is deleted for good before the digest goes.
    await tell("10");
    expect(mailText(await smtp.next(address))).toContain("Laptop 10");
    await removeTable(db, {} as FileStore, ownerId, table.id, () => undefined);
    expect(await digests()).toBe(0);
    await mails.run();
    expect(smtp.received).toEqual([]);
  });

  it("stops the whole digest from its link, without a session, what waited for it included", async () => {
    await savePreference(db, userId, "reply", ["in_app", "email_daily"]);
    await deliverPersonNotices(deps, [
      {
        userId,
        event: "reply",
        bellKind: "reply",
        data: { table: "Factures" },
        link: `${env.PUBLIC_URL}/t/x`,
      },
    ]);
    const token = unsubscribeToken(env.AUTH_ENCRYPTION_KEY, {
      userId,
      event: null,
      channel: "email_daily",
    });
    const answer = await stranger.call().notifications.unsubscribe({ token });
    expect(answer.ok).toBe(true);
    expect(await channelsFor(db, userId, "mention")).toEqual(["in_app"]);
    expect(await channelsFor(db, userId, "reply")).toEqual(["in_app"]);
    // The answer says none comes any more: what waited does not leave.
    smtp.received.length = 0;
    expect(await sendDigests({ db, env, log: () => undefined }, "daily")).toBe(
      0,
    );
    expect(smtp.received).toEqual([]);
    expect(
      await db
        .selectFrom("notificationDigestItems")
        .select("id")
        .where("userId", "=", userId)
        .execute(),
    ).toEqual([]);
  });

  it("leaves out of a digest a kind of notice no longer chosen for it, and sends the others", async () => {
    await savePreference(db, userId, "reply", ["in_app", "email_daily"]);
    await savePreference(db, userId, "mention", ["in_app", "email_daily"]);
    await deliverPersonNotices(
      deps,
      (["reply", "mention"] as const).map((event) => ({
        userId,
        event,
        bellKind: event,
        data: { table: `Waits for a ${event}` },
        link: `${env.PUBLIC_URL}/t/x`,
      })),
    );
    await savePreference(db, userId, "reply", { email_daily: null });
    expect(await sendDigests({ db, env, log: () => undefined }, "daily")).toBe(
      1,
    );
    const text = mailText(await smtp.next(address));
    expect(text).toContain("Waits for a mention");
    expect(text).not.toContain("Waits for a reply");
    await savePreference(db, userId, "mention", ["in_app"]);
  });

  describe("what waits for a digest, its reader told another way since", () => {
    const digest = (period: "daily" | "weekly") =>
      sendDigests({ db, env, log: () => undefined }, period);
    /** Told by these channels, which are then changed: what waits is named. */
    const told = async (
      name: string,
      channels: PersonChannel[],
      change: PersonChannelsChange,
    ) => {
      await savePreference(db, userId, "reply", channels);
      await deliverPersonNotices(deps, [
        {
          userId,
          event: "reply",
          bellKind: "reply",
          data: { table: name },
          link: `${env.PUBLIC_URL}/t/x`,
        },
      ]);
      await mails.run();
      smtp.received.length = 0;
      await savePreference(db, userId, "reply", change);
    };
    const waits = () =>
      db
        .selectFrom("notificationDigestItems")
        .select("period")
        .where("userId", "=", userId)
        .execute();

    it("leaves in the other digest, once", async () => {
      await told("Moved on", ["email_daily"], {
        email_daily: null,
        email_weekly: true,
      });
      expect(await digest("daily")).toBe(0);
      expect(await digest("weekly")).toBe(1);
      const weekly = mailText(await smtp.next(address));
      expect(weekly).toContain("Moved on");
      expect(weekly).toContain("Stop this weekly digest");
      // Sooner, for one who chose the sooner.
      await told("Moved back", ["email_weekly"], {
        email_weekly: null,
        email_daily: true,
      });
      expect(await digest("daily")).toBe(1);
      expect(mailText(await smtp.next(address))).toContain("Moved back");
      expect(await digest("weekly")).toBe(0);
      expect(await waits()).toEqual([]);
    });

    it("leaves in the last of its digest, for one told at once from now on", async () => {
      await told("Last one", ["email_daily"], {
        email_daily: null,
        email_immediate: true,
      });
      // The other digest looks at both, for another kind of notice.
      await savePreference(db, userId, "mention", ["email_weekly"]);
      expect(await digest("weekly")).toBe(0);
      await savePreference(db, userId, "mention", ["in_app"]);
      expect(await digest("daily")).toBe(1);
      expect(mailText(await smtp.next(address))).toContain("Last one");
      expect(await waits()).toEqual([]);
    });

    it("does not leave twice by what told it already", async () => {
      await told("Told at once", ["email_immediate", "email_daily"], {
        email_daily: null,
      });
      expect(await digest("daily")).toBe(0);
      expect(await waits()).toEqual([]);
      await told("In both", ["email_daily", "email_weekly"], {
        email_daily: null,
      });
      expect(await digest("weekly")).toBe(1);
      expect(mailText(await smtp.next(address))).toContain(
        "What waited for you (1):",
      );
      expect(await waits()).toEqual([{ period: "daily" }]);
      expect(await digest("daily")).toBe(0);
      expect(await waits()).toEqual([]);
      await savePreference(db, userId, "reply", ["in_app"]);
    });
  });

  it("offers no way out of a notice the person cannot turn off", async () => {
    await deliverPersonNotices(deps, [
      {
        userId,
        event: "password_changed",
        mail: () => ({ subject: "Your password was changed", text: "It was." }),
      },
    ]);
    const text = mailText(await smtp.next(address));
    expect(text).toContain("Your password was changed");
    expect(text).not.toContain("/notify/unsubscribe/");

    const forged = unsubscribeToken(env.AUTH_ENCRYPTION_KEY, {
      userId,
      event: "password_changed",
      channel: "email_immediate",
    });
    const answer = await stranger
      .call()
      .notifications.unsubscribe({ token: forged });
    expect(answer).toMatchObject({ ok: false, reason: "required" });
    expect(await channelsFor(db, userId, "password_changed")).toContain(
      "email_immediate",
    );
  });

  it("writes a mail in the language its reader reads the app in", async () => {
    const written = {
      userId,
      event: "password_changed" as const,
      mail: (voice: MailVoice) => ({
        subject: "Changed",
        text: `written in ${voice.locale}`,
      }),
    };
    await reader.call().auth.setLanguage({ locale: "fr" });
    await deliverPersonNotices(deps, [written]);
    expect(mailText(await smtp.next(address))).toContain("written in fr");
    // One whose app has not said: the instance's default.
    await db
      .updateTable("users")
      .set({ locale: null })
      .where("id", "=", userId)
      .execute();
    await deliverPersonNotices(deps, [written]);
    expect(mailText(await smtp.next(address))).toContain("written in en");
  });

  it("tells a disabled account nothing, by any channel", async () => {
    const away = `away-${suffix}@example.org`;
    const awayId = await signUpProved(browser(), db, {
      email: away,
      displayName: "Ada Away",
      password: PASSWORD,
    });
    await savePreference(db, awayId, "mention", ["in_app", "email_immediate"]);
    const told = async () => {
      await deliverPersonNotices(deps, [
        {
          userId: awayId,
          event: "mention",
          bellKind: "mention",
          data: { table: "Dossiers" },
          link: `${env.PUBLIC_URL}/t/x`,
        },
      ]);
      await mails.run();
      const bell = await db
        .selectFrom("notifications")
        .select((eb) => eb.fn.countAll<string>().as("n"))
        .where("userId", "=", awayId)
        .executeTakeFirstOrThrow();
      return {
        bell: Number(bell.n),
        mail: smtp.received.filter((mail) => mail.to.includes(away)).length,
      };
    };
    await db
      .updateTable("users")
      .set({ disabledAt: new Date(), disabledReason: "admin" })
      .where("id", "=", awayId)
      .execute();
    expect(await told()).toEqual({ bell: 0, mail: 0 });
    // Enabled again, the same notice reaches them.
    await db
      .updateTable("users")
      .set({ disabledAt: null, disabledReason: null })
      .where("id", "=", awayId)
      .execute();
    expect(await told()).toEqual({ bell: 1, mail: 1 });
    expect(mailText(await smtp.next(away))).toContain("Dossiers");
  });

  it("refuses a link it did not sign", async () => {
    const answer = await stranger.call().notifications.unsubscribe({
      token: `${"a".repeat(30)}~${"b".repeat(43)}`,
    });
    expect(answer).toMatchObject({ ok: false, reason: "invalid" });
  });

  it("keeps a mute only on a base or a table its person reaches, and answers alike", async () => {
    const other = (
      await db
        .insertInto("users")
        .values({ email: `other-${suffix}@example.org`, displayName: "Other" })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    const theirs = (await insertBase(db, other, { name: "Theirs" })).id;
    const kept = () =>
      db
        .selectFrom("notificationMutes")
        .select(["baseId", "tableId"])
        .where("userId", "=", userId)
        .execute();
    const before = await kept();
    for (const baseId of [theirs, randomUUID()]) {
      expect(await reader.call().notifications.addMute({ baseId })).toEqual({
        ok: true,
      });
    }
    expect(await kept()).toEqual(before);
    await grantMember(db, other, {
      baseId: theirs,
      email: address,
      role: "viewer",
    });
    await reader.call().notifications.addMute({ baseId: theirs });
    expect(await kept()).toContainEqual({ baseId: theirs, tableId: null });
    // Muted, the base is quiet whole, its roles as its rows; what its
    // people are always told of it still reaches them, by mail alone.
    const bell = async () =>
      (
        await db
          .selectFrom("notifications")
          .select("kind")
          .where("userId", "=", userId)
          .where("kind", "in", ["role_given", "admin_access"])
          .execute()
      ).map((notice) => notice.kind);
    const tell = (event: "role_given" | "admin_access", baseId: string) =>
      deliverPersonNotices(deps, [
        {
          userId,
          event,
          bellKind: event,
          baseId,
          data: { base: "Theirs", baseId },
          mail: () => ({ subject: `Told of ${event}`, text: "…" }),
        },
      ]);
    expect(await tell("role_given", theirs)).toBe(0);
    expect(await tell("admin_access", theirs)).toBe(1);
    expect(mailText(await smtp.next(address))).toContain(
      "Told of admin_access",
    );
    expect(await bell()).toEqual([]);
    expect(await tell("role_given", randomUUID())).toBe(1);
    expect(await bell()).toEqual(["role_given"]);
  });
});
