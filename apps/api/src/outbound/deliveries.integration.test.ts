/**
 * The one journal of deliveries (ADR 0125): what an emitter adds is sent
 * by its origin, retried on one schedule, given up and said so, tried
 * again when a person asks, swept when its attempt was lost, and purged.
 */
import { randomBytes } from "node:crypto";
import type { Database, DeliveryRow } from "@tableurdb/db";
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
import { withAudit } from "../data/audit-context.js";
import { insertBase, insertTable } from "../data/schema-ops.js";
import { createTestDatabase } from "../test-database.js";
import {
  addDeliveries,
  countGivenUp,
  deliveriesLeft,
  purgeDeliveries,
  retryDelivery,
  retryGivenUp,
  runDelivery,
  runLine,
  sweepDeliveries,
  wakeDeliveries,
  type AttemptOutcome,
  type Destinations,
} from "./deliveries.js";

const suffix = randomBytes(6).toString("hex");

type Heard = Array<[string, string, string?]>;

/** Destinations that answer as told, and note what they were told after. */
function destinations(outcome: AttemptOutcome, heard: Heard): Destinations {
  const destination = {
    attempt: () => Promise.resolve(outcome),
    delivered: (delivery: DeliveryRow) => {
      heard.push(["delivered", delivery.id]);
      return Promise.resolve();
    },
    retrying: (delivery: DeliveryRow, error: string) => {
      heard.push(["retrying", delivery.id, error]);
      return Promise.resolve();
    },
    gaveUp: (delivery: DeliveryRow, error: string) => {
      heard.push(["gaveUp", delivery.id, error]);
      return Promise.resolve();
    },
  };
  return { webhook: destination, integration: destination };
}

describe("the journal of deliveries", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let webhookId = "";
  let otherWebhookId = "";
  let channelId = "";
  let ownerId = "";
  let tableId = "";

  async function jobsOf(deliveryId: string): Promise<string[]> {
    const { rows } = await sql<{ key: string }>`
      select key from graphile_worker.jobs
       where task_identifier = 'delivery_attempt'
         and key like ${`delivery:${deliveryId}:%`}
       order by key
    `.execute(db);
    return rows.map((row) => row.key);
  }

  /** The jobs that move a webhook's line: when each is due, and its queue. */
  async function linesOf(id: string) {
    const { rows } = await sql<{ due: Date; queue: string | null }>`
      select run_at as due, queue_name as queue from graphile_worker.jobs
       where key = ${`webhook_line:${id}`}
    `.execute(db);
    return rows.map(({ due, queue }) => ({ due: new Date(due), queue }));
  }

  const inLine = async (id: string) => (await delivery(id)).inLine;

  /** A webhook left alone until then, or not at all. */
  const quiet = (id: string, quietUntil: Date | null) =>
    db
      .updateTable("webhooks")
      .set({ quietUntil })
      .where("id", "=", id)
      .execute();

  /** A delivery made so many days ago, given up. */
  async function gaveUp(days: number, kind: object = {}): Promise<string> {
    const [id] = await addDeliveries(db, [
      { webhookId, event: "insert", payload: { id: "event" }, ...kind },
    ]);
    if (!id) throw new Error("not added");
    await runDelivery(db, destinations({ refused: "off" }, []), id);
    await db
      .updateTable("deliveries")
      .set({
        attempts: 8,
        createdAt: new Date(Date.now() - days * 24 * 60 * 60_000),
      })
      .where("id", "=", id)
      .execute();
    return id;
  }

  async function delivery(id: string) {
    return db
      .selectFrom("deliveries")
      .selectAll()
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
  }

  async function added(payload: unknown = { id: "event" }): Promise<string> {
    const [id] = await addDeliveries(db, [
      { webhookId, event: "insert", payload },
    ]);
    if (!id) throw new Error("not added");
    return id;
  }

  beforeAll(async () => {
    const created = await createTestDatabase("deliveries");
    db = created.db;
    close = created.close;
    const { id: owner } = await db
      .insertInto("users")
      .values({ email: `owner-${suffix}@example.org`, displayName: "Owner" })
      .returning("id")
      .executeTakeFirstOrThrow();
    ownerId = owner;
    const { id: baseId } = await insertBase(db, owner, { name: "Hooks" });
    const table = await insertTable(db, owner, {
      baseId,
      name: "Orders",
      columns: [{ name: "title", label: "Title", fieldType: "text" }],
    });
    tableId = table.id;
    const hooks = await withAudit(
      db,
      { userId: owner, tableId: table.id, source: "web" },
      (tx) =>
        tx
          .insertInto("webhooks")
          .values(
            ["one", "other"].map((name) => ({
              tableId: table.id,
              name,
              kind: "http" as const,
              target: "https://hooks.example.org/in",
              events: ["insert"],
              secretCiphertext: Buffer.from("sealed"),
              secretNonce: Buffer.from("nonce"),
            })),
          )
          .returning("id")
          .execute(),
    );
    webhookId = hooks[0]?.id ?? "";
    otherWebhookId = hooks[1]?.id ?? "";
    const channel = await db
      .insertInto("instanceIntegrations")
      .values({ name: "Ops", provider: "ntfy" })
      .returning("id")
      .executeTakeFirstOrThrow();
    channelId = channel.id;
  });

  beforeEach(async () => {
    await db.deleteFrom("deliveries").execute();
  });

  afterAll(async () => {
    await close?.();
  });

  it("adds a delivery with its first attempt, and a channel's event once", async () => {
    const id = await added();
    expect(await jobsOf(id)).toEqual([`delivery:${id}:0`]);
    const event = {
      integrationId: channelId,
      eventId: "33333333-3333-4333-8333-333333333333",
      event: "job.failed",
      payload: { kind: "export" },
    };
    expect(await addDeliveries(db, [event])).toHaveLength(1);
    expect(await addDeliveries(db, [event])).toEqual([]);
    // A delivery goes to a webhook or to a channel, never to both or none.
    await expect(
      db.insertInto("deliveries").values({ event: "insert" }).execute(),
    ).rejects.toThrow(/deliveries_one_origin/);
  });

  it("keeps nothing of what it sent once delivered", async () => {
    const id = await added();
    const heard: Heard = [];
    await runDelivery(db, destinations({ sent: true, status: 204 }, heard), id);
    expect(await delivery(id)).toMatchObject({
      status: "success",
      attempts: 1,
      responseStatus: 204,
      payload: null,
      finishedAt: expect.any(Date),
    });
    expect(heard).toEqual([["delivered", id]]);
    // Sent once: a second attempt finds nothing pending.
    await runDelivery(db, destinations({ sent: true, status: 204 }, heard), id);
    expect(heard).toHaveLength(1);
  });

  it("tries again on its schedule, then gives up and says so", async () => {
    // A channel's: an alert a day late misleads. A webhook's go on longer.
    const [id = ""] = await addDeliveries(db, [
      {
        integrationId: channelId,
        event: "job.failed",
        payload: { id: "event" },
      },
    ]);
    const heard: Heard = [];
    const failing = destinations(
      { sent: false, status: 503, error: "HTTP 503" },
      heard,
    );
    await runDelivery(db, failing, id);
    expect(await delivery(id)).toMatchObject({
      status: "pending",
      attempts: 1,
      responseStatus: 503,
      error: "HTTP 503",
    });
    expect(await jobsOf(id)).toEqual([`delivery:${id}:0`, `delivery:${id}:1`]);
    for (let attempt = 2; attempt <= 4; attempt += 1) {
      await runDelivery(db, failing, id);
    }
    expect(await delivery(id)).toMatchObject({
      status: "failed",
      attempts: 4,
      nextAttemptAt: null,
      // Kept, so that a person can send it again.
      payload: { id: "event" },
    });
    expect(heard.map(([what]) => what)).toEqual([
      "retrying",
      "retrying",
      "retrying",
      "gaveUp",
    ]);
  });

  it("tries a webhook's eight times, or once when it is refused for good", async () => {
    const refused: AttemptOutcome = {
      sent: false,
      status: 500,
      error: "HTTP 500",
    };
    const id = await added();
    for (let attempt = 1; attempt < 8; attempt += 1) {
      await runDelivery(db, destinations(refused, []), id);
      expect((await delivery(id)).status).toBe("pending");
    }
    await runDelivery(db, destinations(refused, []), id);
    expect(await delivery(id)).toMatchObject({ status: "failed", attempts: 8 });
    const gone = await added();
    await runDelivery(db, destinations({ ...refused, final: true }, []), gone);
    expect(await delivery(gone)).toMatchObject({
      status: "failed",
      attempts: 1,
    });
  });

  it("has what its destination cannot take yet stand in line, its attempt kept", async () => {
    const id = await added();
    const heard: Heard = [];
    const later = new Date(Date.now() + 20 * 60_000);
    await quiet(webhookId, later);
    await runDelivery(db, destinations({ later }, heard), id);
    expect(await delivery(id)).toMatchObject({
      status: "pending",
      attempts: 0,
      error: null,
      inLine: true,
      nextAttemptAt: null,
    });
    // One job for all that wait, once the quiet is over, one at a time.
    await runDelivery(db, destinations({ later }, heard), await added());
    const lines = await linesOf(webhookId);
    expect(lines).toEqual([
      { due: expect.any(Date), queue: `webhook_line:${webhookId}` },
    ]);
    const past = Number(lines[0]?.due) - Number(later);
    expect(past).toBeGreaterThan(0);
    expect(past).toBeLessThan(5_000);
    expect(heard).toEqual([]);
    // The job of its attempt, played again, leaves it where it stands.
    await runDelivery(db, destinations({ sent: true, status: 200 }, []), id, 0);
    expect(await inLine(id)).toBe(true);
    await quiet(webhookId, null);
  });

  it("does not try before its time what was tried since by another way", async () => {
    const id = await added();
    const refused = { sent: false as const, status: 500, error: "HTTP 500" };
    await runDelivery(db, destinations(refused, []), id, 0);
    const sent = destinations({ sent: true, status: 200 }, []);
    await runDelivery(db, sent, id, 0);
    expect(await delivery(id)).toMatchObject({
      status: "pending",
      attempts: 1,
    });
    await runDelivery(db, sent, id, 1);
    expect((await delivery(id)).status).toBe("success");
  });

  it("has what failed join the line of a webhook that is back, and no other's", async () => {
    await db.deleteFrom("deliveries").execute();
    const wait = new Date(Date.now() + 9 * 60 * 60_000);
    const [tried, due, others] = [
      await added(),
      await added(),
      ...(await addDeliveries(db, [
        { webhookId: otherWebhookId, event: "insert", payload: {} },
      ])),
    ];
    await db
      .updateTable("deliveries")
      .set({ attempts: 5, nextAttemptAt: wait })
      .where("id", "in", [tried, others ?? ""])
      .execute();
    await wakeDeliveries(db, webhookId, { tried: false });
    // What failed keeps its own time, until it is asked for as well.
    expect((await delivery(tried)).nextAttemptAt).toEqual(wait);
    await wakeDeliveries(db, webhookId, { tried: true });
    expect(await delivery(tried)).toMatchObject({ inLine: true, attempts: 5 });
    // Its time had come: it is on its way.
    expect(await inLine(due)).toBe(false);
    expect((await delivery(others ?? "")).nextAttemptAt).toEqual(wait);
    expect(Number((await linesOf(webhookId))[0]?.due)).toBeLessThan(
      Date.now() + 1_000,
    );
    expect(await linesOf(otherWebhookId)).toEqual([]);
  });

  it("tells by the database's clock whose time has come", async () => {
    const id = await added();
    const wait = new Date(Date.now() + 60 * 60_000);
    await db.updateTable("deliveries").set({ nextAttemptAt: wait }).execute();
    // This process is two hours ahead: the queue's clock is the database's.
    vi.useFakeTimers({
      toFake: ["Date"],
      now: Date.now() + 2 * 60 * 60_000,
    });
    try {
      await wakeDeliveries(db, webhookId, { tried: true });
    } finally {
      vi.useRealTimers();
    }
    expect(await inLine(id)).toBe(true);
  });

  it("is tried again in its new time once sent again, whatever its former tries left", async () => {
    const id = await added();
    const refused = { sent: false, status: 500, error: "HTTP 500" } as const;
    await runDelivery(db, destinations(refused, []), id);
    // Its second try was to be tomorrow, when its address came back.
    await sql`update graphile_worker._private_jobs
                 set run_at = now() + interval '20 hours'
               where key = ${`delivery:${id}:1`}`.execute(db);
    await wakeDeliveries(db, webhookId, { tried: true });
    const line = (outcome: AttemptOutcome) =>
      runLine(db, destinations(outcome, []).webhook, webhookId);
    await line({ ...refused, final: true });
    expect(await retryGivenUp(db, webhookId, 1)).toBe(1);
    await line(refused);
    const { attempts, nextAttemptAt } = await delivery(id);
    expect(attempts).toBe(1);
    const { rows } = await sql<{ due: Date }>`
      select run_at as due from graphile_worker.jobs
       where key = ${`delivery:${id}:1`}
    `.execute(db);
    expect(rows.map(({ due }) => new Date(due))).toEqual([nextAttemptAt]);
    expect(Number(nextAttemptAt)).toBeLessThan(Date.now() + 60 * 60_000);
  });

  it("does not send a second time what is on its way as it is woken", async () => {
    const id = await added();
    const other = await added();
    const wait = new Date(Date.now() + 60 * 60_000);
    await db.updateTable("deliveries").set({ nextAttemptAt: wait }).execute();
    // Its time comes as the others are being put in line.
    let begun: () => void = () => undefined;
    let end: () => void = () => undefined;
    const started = new Promise<void>((resolve) => (begun = resolve));
    const held = new Promise<void>((resolve) => (end = resolve));
    const attempt = db.transaction().execute(async (tx) => {
      await tx
        .updateTable("deliveries")
        .set({ nextAttemptAt: new Date() })
        .where("id", "=", id)
        .execute();
      begun();
      await held;
    });
    await started;
    const waking = wakeDeliveries(db, webhookId, { tried: true });
    await vi.waitFor(async () => {
      const { rows } = await sql<{ n: number }>`
        select count(*)::int as n from pg_stat_activity
         where datname = current_database() and wait_event_type = 'Lock'
      `.execute(db);
      expect(rows[0]?.n).toBe(1);
    });
    end();
    await Promise.all([attempt, waking]);
    expect(await inLine(id)).toBe(false);
    expect(await inLine(other)).toBe(true);
  });

  describe("a webhook's line", () => {
    /** Answers each delivery as told, and says which came, and when. */
    function answering(outcomes: Record<string, AttemptOutcome> = {}) {
      const asked: Array<{ id: string; at: number }> = [];
      const heard: Heard = [];
      const { webhook } = destinations({ sent: true, status: 200 }, heard);
      return {
        asked,
        heard,
        ids: () => asked.map(({ id }) => id),
        destination: {
          ...webhook,
          attempt: (each: DeliveryRow) => {
            asked.push({ id: each.id, at: Date.now() });
            return Promise.resolve(
              outcomes[each.id] ?? { sent: true as const, status: 200 },
            );
          },
        },
      };
    }

    beforeEach(async () => {
      await db.deleteFrom("deliveries").execute();
      await sql`select graphile_worker.remove_job(key) from graphile_worker.jobs
                 where key like 'webhook_line:%'`.execute(db);
    });

    it("is sent in the order things happened, one after the other", async () => {
      const [late, early] = [await gaveUp(1), await gaveUp(3)];
      const others = await gaveUp(4, { webhookId: otherWebhookId });
      expect(await retryGivenUp(db, otherWebhookId, 30)).toBe(1);
      expect(await retryGivenUp(db, webhookId, 30)).toBe(2);
      // Asked again meanwhile, one of before still leaves before.
      const first = await gaveUp(5);
      expect(await retryGivenUp(db, webhookId, 30)).toBe(1);
      expect(await linesOf(webhookId)).toHaveLength(1);
      const { asked, ids, heard, destination } = answering();
      await runLine(db, destination, webhookId);
      expect(ids()).toEqual([first, early, late]);
      expect(heard.map(([what]) => what)).toEqual(Array(3).fill("delivered"));
      for (const [place, { at }] of asked.slice(1).entries()) {
        expect(at - (asked[place]?.at ?? 0)).toBeGreaterThanOrEqual(95);
      }
      expect(await delivery(early)).toMatchObject({
        status: "success",
        attempts: 1,
        inLine: false,
        payload: null,
      });
      // Another webhook's stands in its own.
      expect(await delivery(others)).toMatchObject({
        inLine: true,
        attempts: 0,
      });
    });

    it("leaves at once when one is sent again, however long its address was to be left alone", async () => {
      const waits = await gaveUp(2);
      await retryGivenUp(db, webhookId, 7);
      const later = new Date(Date.now() + 60 * 60_000);
      await quiet(webhookId, later);
      const { destination } = answering({ [waits]: { later } });
      await runLine(db, destination, webhookId);
      const due = async () => Number((await linesOf(webhookId))[0]?.due);
      expect(await due()).toBeGreaterThan(Number(later));
      await retryDelivery(db, await gaveUp(1));
      expect(await due()).toBeLessThan(Date.now() + 1_000);
    });

    it("lets one refused on its own account go to its own tries, and goes on", async () => {
      const [refused, off, last] = [
        await gaveUp(4),
        await gaveUp(3),
        await gaveUp(2),
      ];
      await retryGivenUp(db, webhookId, 7);
      const { ids, destination } = answering({
        [refused]: { sent: false, status: 400, error: "HTTP 400" },
        [off]: { refused: "Not told" },
      });
      await runLine(db, destination, webhookId);
      expect(ids()).toEqual([refused, off, last]);
      expect(await delivery(refused)).toMatchObject({
        status: "pending",
        inLine: false,
        attempts: 1,
        nextAttemptAt: expect.any(Date),
      });
      expect(await jobsOf(refused)).toContain(`delivery:${refused}:1`);
      expect(await delivery(off)).toMatchObject({
        status: "failed",
        inLine: false,
      });
    });

    it("stops where its address is to be left alone, and goes on from there after", async () => {
      const [first, second, third] = [
        await gaveUp(4),
        await gaveUp(3),
        await gaveUp(2),
      ];
      await retryGivenUp(db, webhookId, 7);
      const later = new Date(Date.now() + 30 * 60_000);
      await quiet(webhookId, later);
      const { ids, destination } = answering({ [second]: { later } });
      await runLine(db, destination, webhookId);
      expect(ids()).toEqual([first, second]);
      for (const id of [second, third]) {
        expect(await delivery(id)).toMatchObject({ inLine: true, attempts: 0 });
      }
      const [line, ...more] = await linesOf(webhookId);
      expect(more).toEqual([]);
      expect(Number(line?.due)).toBeGreaterThan(Number(later));
      await quiet(webhookId, null);
    });

    it("gives its worker back after a while, and asks for another turn", async () => {
      const [first, second] = [await gaveUp(4), await gaveUp(3)];
      await retryGivenUp(db, webhookId, 7);
      await sql`select graphile_worker.remove_job(${`webhook_line:${webhookId}`})`.execute(
        db,
      );
      const { ids, destination } = answering();
      await runLine(db, destination, webhookId, 0);
      expect(ids()).toEqual([first]);
      expect(await inLine(second)).toBe(true);
      expect(await linesOf(webhookId)).toHaveLength(1);
    });
  });

  it("counts no attempt when its destination is off", async () => {
    const id = await added();
    const heard: Heard = [];
    await runDelivery(
      db,
      destinations({ refused: "Webhook disabled" }, heard),
      id,
    );
    expect(await delivery(id)).toMatchObject({
      status: "failed",
      attempts: 0,
      error: "Webhook disabled",
    });
    expect(heard).toEqual([]);
  });

  it("sends again what gave up, from its first attempt, where it may", async () => {
    const id = await added();
    await runDelivery(db, destinations({ refused: "off" }, []), id);
    // Not from another webhook's page.
    await expect(
      retryDelivery(db, id, { webhookId: otherWebhookId }),
    ).rejects.toMatchObject({ code: "invalid_delivery" });
    await retryDelivery(db, id, { webhookId });
    expect(await delivery(id)).toMatchObject({
      status: "pending",
      attempts: 0,
      finishedAt: null,
    });
    // Once delivered, there is nothing left to send again.
    await runDelivery(db, destinations({ sent: true, status: 200 }, []), id);
    await expect(retryDelivery(db, id)).rejects.toMatchObject({
      code: "invalid_delivery",
    });
  });

  it("sends again together what gave up these last days, and says how many are left", async () => {
    await db.deleteFrom("deliveries").execute();
    const late = await gaveUp(1);
    const early = await gaveUp(3);
    const old = await gaveUp(20);
    // None of these is one to send again with the others.
    const test = await gaveUp(1, { event: "test" });
    const others = await gaveUp(1, { webhookId: otherWebhookId });
    const emptied = await gaveUp(1);
    await db
      .updateTable("deliveries")
      .set({ payload: null })
      .where("id", "=", emptied)
      .execute();
    const waiting = await added();
    const sent = await added();
    await runDelivery(db, destinations({ sent: true, status: 200 }, []), sent);
    expect(await countGivenUp(db, webhookId, [2, 7, 30])).toEqual([
      { days: 2, count: 1 },
      { days: 7, count: 2 },
      { days: 30, count: 3 },
    ]);
    const all = [webhookId, otherWebhookId];
    expect(await deliveriesLeft(db, all)).toEqual(
      new Map([
        [webhookId, { failed: 3, waiting: 0 }],
        [otherWebhookId, { failed: 1, waiting: 0 }],
      ]),
    );
    const failing = {
      failingSince: new Date(Date.now() - 6 * 24 * 60 * 60_000),
      failingToldAt: new Date(),
      quietUntil: new Date(Date.now() + 60 * 60_000),
    };
    await db.updateTable("webhooks").set(failing).execute();
    expect(await retryGivenUp(db, webhookId, 7)).toBe(2);
    for (const id of [early, late]) {
      expect(await delivery(id)).toMatchObject({
        status: "pending",
        attempts: 0,
        inLine: true,
        finishedAt: null,
      });
    }
    expect(await deliveriesLeft(db, all)).toEqual(
      new Map([
        [webhookId, { failed: 1, waiting: 2 }],
        [otherWebhookId, { failed: 1, waiting: 0 }],
      ]),
    );
    // Whoever asks says that its address is back, and no other's: the days it
    // had been failing for are forgotten with its quiet.
    const state = (id: string) =>
      db
        .selectFrom("webhooks")
        .select(["failingSince", "failingToldAt", "quietUntil"])
        .where("id", "=", id)
        .executeTakeFirstOrThrow();
    expect(await state(webhookId)).toEqual({
      failingSince: null,
      failingToldAt: null,
      quietUntil: null,
    });
    expect(await state(otherWebhookId)).toEqual(failing);
    expect(Number((await linesOf(webhookId))[0]?.due)).toBeLessThan(
      Date.now() + 1_000,
    );
    await db
      .updateTable("webhooks")
      .set({ failingSince: null, failingToldAt: null, quietUntil: null })
      .execute();
    for (const id of [old, test, others, emptied]) {
      expect((await delivery(id)).status).toBe("failed");
    }
    expect(await inLine(waiting)).toBe(false);
    expect((await delivery(sent)).status).toBe("success");
    // Asked twice, it is done once.
    expect(await retryGivenUp(db, webhookId, 7)).toBe(0);
  });

  it("sends nothing again while its webhook is off, alone or together", async () => {
    const id = await gaveUp(1);
    const turn = (active: boolean) =>
      withAudit(db, { userId: ownerId, tableId, source: "web" }, (tx) =>
        tx
          .updateTable("webhooks")
          .set({ active })
          .where("id", "=", webhookId)
          .execute(),
      );
    await turn(false);
    const off = { code: "webhook_switched_off" };
    await expect(retryDelivery(db, id)).rejects.toMatchObject(off);
    await expect(retryGivenUp(db, webhookId, 7)).rejects.toMatchObject(off);
    expect((await delivery(id)).status).toBe("failed");
    await turn(true);
    await retryDelivery(db, id);
    expect((await delivery(id)).status).toBe("pending");
  });

  it("queues again what lost its job, and purges the old", async () => {
    await db.deleteFrom("deliveries").execute();
    const [late, held, due] = [await added(), await added(), await added()];
    await db
      .updateTable("deliveries")
      .set({ nextAttemptAt: new Date(Date.now() - 60 * 60_000) })
      .where("id", "in", [late, held])
      .execute();
    // The one still waits for a worker; the other's went with its own.
    const lost = (key: string) =>
      sql`select graphile_worker.remove_job(${key})`.execute(db);
    await lost(`delivery:${late}:0`);
    const waiting = await gaveUp(2);
    await retryGivenUp(db, webhookId, 7);
    expect(await sweepDeliveries(db)).toBe(1);
    expect(await jobsOf(late)).toEqual([`delivery:${late}:0`]);
    await lost(`webhook_line:${webhookId}`);
    expect(await sweepDeliveries(db)).toBe(1);
    expect(await linesOf(webhookId)).toHaveLength(1);
    // Nor for a webhook whose deliveries have all left.
    const gone = await gaveUp(2, { webhookId: otherWebhookId });
    expect(await sweepDeliveries(db)).toBe(0);
    expect(await linesOf(otherWebhookId)).toEqual([]);
    await db
      .deleteFrom("deliveries")
      .where("id", "in", [waiting, held, gone])
      .execute();
    // One sent again on its last day has still to leave.
    const leaving = await gaveUp(31);
    await retryDelivery(db, leaving);
    await db
      .updateTable("deliveries")
      .set({ status: "failed", nextAttemptAt: null })
      .where("id", "=", late)
      .execute();
    await db
      .updateTable("deliveries")
      .set({ createdAt: new Date(Date.now() - 31 * 24 * 60 * 60_000) })
      .where("id", "=", late)
      .execute();
    await purgeDeliveries(db);
    const left = await db.selectFrom("deliveries").select("id").execute();
    expect(left.map((row) => row.id).sort()).toEqual([due, leaving].sort());
  });
});
