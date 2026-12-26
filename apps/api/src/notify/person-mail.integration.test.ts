/**
 * A mail nobody waits for at a screen leaves through the queue (ADR 0220):
 * whatever told the person answers without the relay, a relay that does
 * not take a mail is tried again, one that refuses it for good is not, and
 * every try that failed is counted.
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { Database } from "@tableurdb/db";
import type { TaskList } from "graphile-worker";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { updateAccount } from "../admin.js";
import { keyRing } from "../auth/key-ring.js";
import { sendSecurityNotice } from "../auth/security-mail.js";
import { ERASED_USER_ID } from "../data/erasure.js";
import type { Env } from "../env.js";
import type { SmtpConfig } from "../mail.js";
import { fakeSmtp, mailText } from "../mail.test-helpers.js";
import { registry } from "../observability.js";
import { addJob, TASKS } from "../queue/jobs.js";
import { runJobs } from "../queue/run-once.test-helpers.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { applicationPool, createTestDatabase } from "../test-database.js";
import { browserFactory, signUpProved } from "../trpc/caller.test-helpers.js";
import { deliverPersonNotices, type DeliverDeps } from "./deliver-person.js";
import { personMailTask, queuePersonMail } from "./person-mail.js";
import { queuedMail } from "./person-mail.test-helpers.js";

const suffix = randomBytes(6).toString("hex");
const PASSWORD = "correct horse battery staple";

/** How many tries of a queued mail ended this way since the process began. */
async function failed(outcome: string): Promise<number> {
  const metric = await registry
    .getSingleMetric("tableurdb_mail_failed_total")
    ?.get();
  return (
    metric?.values.find((value) => value.labels.outcome === outcome)?.value ??
    Number.NaN
  );
}

describe("a queued mail", () => {
  let db: Database;
  let pool: pg.Pool;
  let close: (() => Promise<void>) | undefined;
  let smtp: Awaited<ReturnType<typeof fakeSmtp>>;
  let mails: ReturnType<typeof queuedMail>;
  let relay: SmtpConfig;
  let deps: DeliverDeps;
  let readerId = "";
  let otherId = "";
  const address = `reader-${suffix}@example.org`;
  const other = `other-${suffix}@example.org`;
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

  /** A mention, mailed at once by default (ADR 0123). */
  const mention = (row: string) => ({
    userId: readerId,
    event: "mention" as const,
    bellKind: "mention" as const,
    data: { table: "Orders" },
    link: `https://grid.example.org/b/1/t/2/r/${row}`,
  });

  beforeAll(async () => {
    const created = await createTestDatabase("person_mail");
    db = created.db;
    close = created.close;
    pool = applicationPool(created.url, 2);
    smtp = await fakeSmtp();
    relay = {
      SMTP_HOST: "127.0.0.1",
      SMTP_PORT: smtp.port,
      SMTP_FROM: "TableurDB <grid@mail.example.org>",
    };
    mails = queuedMail(created, () => relay);
    readerId = await signUpProved(browser(), db, {
      email: address,
      displayName: "Rita Reader",
      password: PASSWORD,
    });
    otherId = await signUpProved(browser(), db, {
      email: other,
      displayName: "Omar Other",
      password: PASSWORD,
    });
    deps = {
      db,
      bus: recordingBus().bus,
      smtp: relay,
      webOrigin: env.PUBLIC_URL,
      log: () => undefined,
      keys: env.AUTH_ENCRYPTION_KEY,
    };
  }, 120_000);

  afterAll(async () => {
    await smtp.close();
    await mails.close();
    await pool.end();
    await close?.();
  });

  beforeEach(async () => {
    smtp.received.length = 0;
    mails.failures.length = 0;
    smtp.refuse(address, "", 0);
    await pool.query("delete from graphile_worker._private_jobs");
  });

  it("is written while the relay greets nobody, and leaves once it does", async () => {
    const greet = smtp.hold();
    try {
      // Whatever tells the person has answered: the relay was not asked.
      expect(await deliverPersonNotices(deps, [mention("1")])).toBe(1);
      expect(await mails.waiting()).toMatchObject([{ attempts: 0, of: 10 }]);
      expect(smtp.received).toHaveLength(0);
    } finally {
      greet();
    }
    await mails.run();
    const mail = await smtp.next(address);
    expect(mailText(mail)).toContain("You were mentioned");
    expect(mailText(mail)).toContain("/b/1/t/2/r/1");
    // An out-of-office rule answers a person, not this.
    expect(mail.data).toMatch(/^Auto-Submitted: auto-generated\r?$/m);
    expect(await mails.waiting()).toEqual([]);
  });

  it("is tried again when the relay says not now, under one name", async () => {
    const before = await failed("retried");
    smtp.refuse(address, "451 4.7.1 Try again later", 1);
    await deliverPersonNotices(deps, [mention("2")]);
    await mails.run();
    expect(smtp.received).toHaveLength(0);
    const [waiting] = await mails.waiting();
    expect(waiting).toMatchObject({ attempts: 1, of: 10 });
    expect(await failed("retried")).toBe(before + 1);

    // When it is tried again is the queue's: here, now.
    await mails.due();
    await mails.run();
    const mail = await smtp.next(address);
    expect(mailText(mail)).toContain("/b/1/t/2/r/2");
    // Its Message-ID is the one it was queued under, at the sender's host.
    expect(mail.data).toMatch(
      new RegExp(
        `^Message-ID: <${waiting?.id ?? "?"}@mail\\.example\\.org>`,
        "mi",
      ),
    );
    expect(await mails.waiting()).toEqual([]);
    expect(mails.failures).toEqual([]);
  });

  it("is not tried again when the relay refuses its recipient for good", async () => {
    const before = await failed("refused");
    smtp.refuse(address, "550 5.1.1 No such mailbox");
    await deliverPersonNotices(deps, [mention("3")]);
    await mails.run();
    expect(await mails.waiting()).toEqual([]);
    expect(await failed("refused")).toBe(before + 1);
    expect(mails.failures).toHaveLength(1);
    expect(smtp.received).toHaveLength(0);
  });

  it("is given up at its last try, and nothing of it is kept", async () => {
    const before = await failed("gave_up");
    smtp.refuse(address, "451 4.7.1 Try again later");
    await deliverPersonNotices(deps, [mention("4")]);
    // Nine tries behind it: this one is the last.
    await pool.query(
      "update graphile_worker._private_jobs set attempts = max_attempts - 1",
    );
    await mails.run();
    expect(await mails.waiting()).toEqual([]);
    expect(await failed("gave_up")).toBe(before + 1);
    expect(mails.failures).toHaveLength(1);
    // One try before the last still waits.
    await deliverPersonNotices(deps, [mention("5")]);
    await pool.query(
      "update graphile_worker._private_jobs set attempts = max_attempts - 2",
    );
    await mails.run();
    expect(await mails.waiting()).toMatchObject([{ attempts: 9, of: 10 }]);
  });

  it("goes to the address an account leaves, and to no other", async () => {
    const correct = (email: string, displayName = "Omar Other") =>
      updateAccount(
        db,
        readerId,
        { userId: otherId, displayName, email },
        { adminEmails: undefined, givesAdmin: false },
      );
    const next = `moved-${suffix}@example.org`;
    await correct(next);
    try {
      await mails.run();
      expect(smtp.received.map((mail) => mail.to)).toEqual([[other]]);
      const [mail] = smtp.received;
      if (!mail) throw new Error("no mail");
      expect(mailText(mail)).toContain("was just changed to another");
      // Who reads the mailbox left behind is not told where the account went.
      expect(mailText(mail)).not.toContain(next);
      // A name corrected changes no address; one taken changes nothing.
      await correct(next, "Omar O.");
      await expect(correct(address)).rejects.toMatchObject({
        code: "account_already_exists",
      });
      expect(await mails.waiting()).toEqual([]);
    } finally {
      await correct(other);
      await pool.query("delete from graphile_worker._private_jobs");
    }
  });

  it("goes to nobody disabled or deleted since, unless it is about the account", async () => {
    await queuePersonMail(db, [
      { userId: otherId, subject: "A mention", text: "Someone named you." },
      {
        userId: otherId,
        subject: "Your account",
        text: "It was disabled.",
        toDisabled: true,
      },
      { userId: randomUUID(), subject: "Nobody", text: "Nobody reads this." },
      // What erased people become is an account nobody reads.
      {
        userId: ERASED_USER_ID,
        subject: "Erased",
        text: "Nobody reads this either.",
        toDisabled: true,
      },
      { userId: readerId, subject: "Still here", text: "And still told." },
    ]);
    await db
      .updateTable("users")
      .set({ disabledAt: new Date() })
      .where("id", "=", otherId)
      .execute();
    try {
      await mails.run();
    } finally {
      await db
        .updateTable("users")
        .set({ disabledAt: null })
        .where("id", "=", otherId)
        .execute();
    }
    expect(await mails.waiting()).toEqual([]);
    expect(mails.failures).toEqual([]);
    expect(
      smtp.received
        .map(
          (mail) =>
            `${/^Subject: (.*)$/m.exec(mail.data)?.[1]} to ${mail.to[0]}`,
        )
        .sort(),
    ).toEqual([`Still here to ${address}`, `Your account to ${other}`]);
  });

  it("is not written while mail is not set up, and dropped once it no longer is", async () => {
    expect(
      await deliverPersonNotices({ ...deps, smtp: {} }, [mention("6")]),
    ).toBe(1);
    expect(await mails.waiting()).toEqual([]);
    await queuePersonMail(db, [
      { userId: readerId, subject: "Too late", text: "Mail was turned off." },
    ]);
    await runJobs(pool, {
      [TASKS.personMail]: personMailTask(() =>
        Promise.resolve({ db, smtp: {}, log: () => undefined }),
      ),
    });
    expect(await mails.waiting()).toEqual([]);
    expect(smtp.received).toHaveLength(0);
  });

  it("is not written for an account's safety either while mail is not set up", async () => {
    const errors: unknown[] = [];
    const told = (smtp: SmtpConfig) =>
      sendSecurityNotice(
        {
          db,
          env: { ...env, ...smtp },
          log: { error: (logged) => errors.push(logged) },
        },
        readerId,
        { kind: "password_changed" },
      );
    expect(await told({})).toBe(false);
    expect(await mails.waiting()).toEqual([]);
    expect(await told(relay)).toBe(true);
    expect(await mails.waiting()).toHaveLength(1);
    expect(errors).toEqual([]);
    await mails.run();
    expect(mailText(await smtp.next(address))).toContain(
      "password of your TableurDB account was just changed",
    );
  });

  it("takes a worker only when nothing else of its lane waits", async () => {
    await queuePersonMail(db, [
      { userId: readerId, subject: "First queued", text: "Sent last." },
    ]);
    await addJob(db, TASKS.backupEnded, { runId: randomUUID() });
    const ran: string[] = [];
    const tasks: TaskList = {
      [TASKS.personMail]: () => {
        ran.push("mail");
      },
      [TASKS.backupEnded]: () => {
        ran.push("the instance's own");
      },
    };
    await runJobs(pool, tasks);
    expect(ran).toEqual(["the instance's own", "mail"]);
  });
});
