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
  purgeDeliveries,
  retryDelivery,
  runDelivery,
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

  async function jobsOf(deliveryId: string): Promise<string[]> {
    const { rows } = await sql<{ key: string }>`
      select key from graphile_worker.jobs
       where task_identifier = 'delivery_attempt'
         and key like ${`delivery:${deliveryId}:%`}
       order by key
    `.execute(db);
    return rows.map((row) => row.key);
  }

  /** When the jobs of a delivery's attempts are due, and how often written. */
  async function runsAt(deliveryId: string) {
    const { rows } = await sql<{ due: string; revision: number }>`
      select run_at::text as due, revision from graphile_worker.jobs
       where key like ${`delivery:${deliveryId}:%`}
    `.execute(db);
    return rows;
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
    const { id: baseId } = await insertBase(db, owner, { name: "Hooks" });
    const table = await insertTable(db, owner, {
      baseId,
      name: "Orders",
      columns: [{ name: "title", label: "Title", fieldType: "text" }],
    });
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

  it("puts off what its destination cannot take yet, its attempt kept", async () => {
    const id = await added();
    const heard: Heard = [];
    const later = new Date(Date.now() + 20 * 60_000);
    await runDelivery(db, destinations({ later }, heard), id);
    const put = await delivery(id);
    expect(put).toMatchObject({ status: "pending", attempts: 0, error: null });
    expect(Number(put.nextAttemptAt)).toBeGreaterThanOrEqual(Number(later));
    expect(Number(put.nextAttemptAt)).toBeLessThanOrEqual(
      Number(later) + 60_000,
    );
    // The one job of that attempt, at its new time.
    expect(await jobsOf(id)).toEqual([`delivery:${id}:0`]);
    expect(heard).toEqual([]);
  });

  it("brings forward what waits for a webhook that is back, and no other's", async () => {
    const wait = new Date(Date.now() + 9 * 60 * 60_000);
    const [mine, tried, others] = [
      await added(),
      await added(),
      ...(await addDeliveries(db, [
        { webhookId: otherWebhookId, event: "insert", payload: {} },
      ])),
    ];
    await db.updateTable("deliveries").set({ nextAttemptAt: wait }).execute();
    await db
      .updateTable("deliveries")
      .set({ attempts: 5 })
      .where("id", "=", tried)
      .execute();
    await wakeDeliveries(db, webhookId, { tried: false });
    const soon = async (id: string) =>
      Number((await delivery(id)).nextAttemptAt) < Date.now() + 1_000;
    expect(await soon(mine)).toBe(true);
    expect(await jobsOf(mine)).toEqual([`delivery:${mine}:0`]);
    // What failed keeps its own time, until it is asked for as well.
    expect((await delivery(tried)).nextAttemptAt).toEqual(wait);
    await wakeDeliveries(db, webhookId, { tried: true });
    expect(await soon(tried)).toBe(true);
    expect((await delivery(others ?? "")).nextAttemptAt).toEqual(wait);
  });

  it("does not queue a second time what is on its way as it is woken", async () => {
    const id = await added();
    const other = await added();
    const wait = new Date(Date.now() + 60 * 60_000);
    await db.updateTable("deliveries").set({ nextAttemptAt: wait }).execute();
    const before = await runsAt(id);
    // Its time comes between the reading of the list and its turn in it.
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
    expect(await runsAt(id)).toEqual(before);
    expect(Number((await delivery(other)).nextAttemptAt)).toBeLessThan(
      Number(wait),
    );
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

  it("queues again an attempt long overdue, and purges the old", async () => {
    const late = await added();
    const due = await added();
    await db
      .updateTable("deliveries")
      .set({ nextAttemptAt: new Date(Date.now() - 60 * 60_000) })
      .where("id", "=", late)
      .execute();
    expect(await sweepDeliveries(db)).toBe(1);
    expect(await jobsOf(late)).toEqual([`delivery:${late}:0`]);
    await db
      .updateTable("deliveries")
      .set({ createdAt: new Date(Date.now() - 31 * 24 * 60 * 60_000) })
      .where("id", "=", late)
      .execute();
    await purgeDeliveries(db);
    const left = await db.selectFrom("deliveries").select("id").execute();
    expect(left.map((row) => row.id)).toEqual([due]);
  });
});
