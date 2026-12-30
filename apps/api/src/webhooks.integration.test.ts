/**
 * A table's webhook as its receiver gets it (ADR 0207): the JSON, the three
 * headers that sign it, and the same call at each attempt.
 */
import { randomBytes } from "node:crypto";
import type { Agent } from "node:https";
import type { IncomingMessage } from "node:http";
import type { Database } from "@tableurdb/db";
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
import { keyRing } from "./auth/key-ring.js";
import {
  closeLocalHttps,
  HOST,
  localHttps,
  pinAgent,
} from "./outbound/local-https.test-helpers.js";
import {
  addDeliveries,
  retryDelivery,
  runDelivery,
  runLine,
} from "./outbound/deliveries.js";
import { expectSigned } from "./outbound/signed.test-helpers.js";
import { insertBase, insertTable } from "./data/schema-ops.js";
import { createTestDatabase } from "./test-database.js";
import {
  createWebhook,
  renewWebhookSecret,
  testWebhook,
  updateWebhook,
  webhookDestination,
} from "./webhooks.js";

const dial = vi.hoisted((): { agent: Agent | undefined } => ({
  agent: undefined,
}));

/** The receiver's name is public, and its socket the test's own listener. */
vi.mock("./outbound/index.js", async (original) => {
  const actual = await original<typeof import("./outbound/index.js")>();
  const resolve = () =>
    Promise.resolve([{ address: "203.0.113.10", family: 4 }]);
  return {
    ...actual,
    assertOutboundTarget: (
      target: string,
      options: Parameters<typeof actual.assertOutboundTarget>[1],
    ) => actual.assertOutboundTarget(target, { ...options, resolve }),
    postOutbound: (
      url: string,
      body: string,
      headers: Record<string, string>,
    ) => {
      if (!dial.agent) throw new Error("the receiver is not up");
      return actual.postOutbound(url, body, headers, {
        resolve,
        agent: dial.agent,
      });
    },
  };
});

describe("a table's webhook, as its receiver gets it", () => {
  const key = keyRing(randomBytes(32));
  const received: Array<{ headers: IncomingMessage["headers"]; body: string }> =
    [];
  let db: Database;
  let close: () => Promise<void>;
  let hook: { id: string; secret: string };
  let tableId = "";
  let ownerId = "";
  let answer = 204;
  let asked: string | undefined;
  /** What happens here while a call is with its receiver. */
  let meanwhile: (() => Promise<unknown>) | undefined;
  const deps = () => ({ db, key, smtp: {}, log: () => undefined });

  beforeAll(async () => {
    const { port, ca } = await localHttps((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        received.push({
          headers: request.headers,
          body: Buffer.concat(chunks).toString("utf8"),
        });
        void (meanwhile?.() ?? Promise.resolve()).then(() =>
          response
            .writeHead(answer, asked ? { "retry-after": asked } : {})
            .end(),
        );
      });
    });
    dial.agent = pinAgent(port, ca);
    ({ db, close } = await createTestDatabase("webhook_calls"));
    const owner = await db
      .insertInto("users")
      .values({ email: "owner@example.org", displayName: "Owner" })
      .returning("id")
      .executeTakeFirstOrThrow();
    ownerId = owner.id;
    const base = await insertBase(db, owner.id, { name: "Shop" });
    ({ id: tableId } = await insertTable(db, owner.id, {
      baseId: base.id,
      name: "Orders",
      columns: [{ name: "ref", label: "Ref", fieldType: "text" }],
    }));
    hook = await createWebhook(db, key, {
      tableId,
      createdBy: owner.id,
      kind: "http",
      target: `https://${HOST}/orders`,
      events: ["insert"],
      headers: { "X-Team": "ops" },
    });
  }, 120_000);

  afterAll(async () => {
    closeLocalHttps();
    await close();
  });

  it("is signed with the secret shown when it was made", async () => {
    expect(hook.secret).toMatch(/^whsec_/);
    expect(await testWebhook(deps(), hook.id)).toEqual({
      ok: true,
      status: 204,
      error: null,
    });
    const [call] = received.splice(0);
    if (!call) throw new Error("nothing was received");
    expectSigned(call, hook.secret);
    const body = JSON.parse(call.body) as { id: string };
    expect(body).toEqual({
      id: call.headers["webhook-id"],
      event: "test",
      occurredAt: expect.any(String),
      table: { id: tableId, name: "Orders" },
      rowId: null,
      changed: null,
      source: "test",
      row: null,
    });
    expect(call.headers["content-type"]).toBe("application/json");
    expect(call.headers["x-team"]).toBe("ops");
  });

  it("moves to another address, and asks for its headers again on another host", async () => {
    const moved = await createWebhook(db, key, {
      tableId,
      createdBy: ownerId,
      kind: "http",
      target: `https://${HOST}/one`,
      events: ["insert"],
      headers: { authorization: "Bearer made-up" },
    });
    const move = (
      target: string,
      headers?: Record<string, string> | null,
      id = moved.id,
    ) =>
      updateWebhook(db, key, ownerId, id, {
        target,
        ...(headers === undefined ? {} : { headers }),
      });
    const stored = (id = moved.id) =>
      db
        .selectFrom("webhooks")
        .select(["target", "headersCiphertext"])
        .where("id", "=", id)
        .executeTakeFirstOrThrow();

    // The same host is sent what was entered for it.
    await move(`https://${HOST}/two`);
    expect(await stored()).toMatchObject({ target: `https://${HOST}/two` });
    await expect(move("https://other.example.org/in")).rejects.toMatchObject({
      code: "webhook_headers_again",
    });
    await expect(
      move("http://other.example.org/in", null),
    ).rejects.toMatchObject({ code: "invalid_webhook" });
    await expect(move("ops@example.org", null)).rejects.toMatchObject({
      code: "invalid_webhook",
    });
    expect((await stored()).target).toBe(`https://${HOST}/two`);
    await move("https://other.example.org/in", null);
    expect(await stored()).toEqual({
      target: "https://other.example.org/in",
      headersCiphertext: null,
    });

    // One that mails takes an address, and no header.
    const mail = await createWebhook(db, key, {
      tableId,
      createdBy: ownerId,
      kind: "smtp",
      target: "ops@example.org",
      events: ["insert"],
    });
    await move("desk@example.org", undefined, mail.id);
    expect((await stored(mail.id)).target).toBe("desk@example.org");
    await expect(
      move("https://other.example.org/in", undefined, mail.id),
    ).rejects.toMatchObject({ code: "invalid_webhook" });
    await expect(
      move("desk@example.org", { "X-Team": "ops" }, mail.id),
    ).rejects.toMatchObject({ code: "invalid_webhook" });
  });

  it("signs with a new secret alone once one is asked for, and the trail says who asked", async () => {
    const own = await createWebhook(db, key, {
      tableId,
      createdBy: ownerId,
      kind: "http",
      target: `https://${HOST}/renewed`,
      events: ["insert"],
      headers: { "X-Team": "ops" },
    });
    const other = await db
      .insertInto("users")
      .values({ email: "keeper@example.org", displayName: "Keeper" })
      .returning("id")
      .executeTakeFirstOrThrow();
    const secret = await renewWebhookSecret(db, key, other.id, own.id);
    expect(secret).toMatch(/^whsec_/);
    expect(secret).not.toBe(own.secret);
    await testWebhook(deps(), own.id);
    const [call] = received.splice(0);
    if (!call) throw new Error("nothing was received");
    expectSigned(call, secret);
    expect(() => expectSigned(call, own.secret)).toThrow();
    // Its headers, and whose rows it sends, stay.
    expect(call.headers["x-team"]).toBe("ops");
    expect(
      await db
        .selectFrom("webhooks")
        .select(["createdBy", "active"])
        .where("id", "=", own.id)
        .executeTakeFirstOrThrow(),
    ).toEqual({ createdBy: ownerId, active: true });
    const told = await db
      .selectFrom("auditEvents")
      .select(["userId", "tableId", "reason", "newValue"])
      .where("catalogTable", "=", "webhooks")
      .where("reason", "is not", null)
      .execute();
    expect(told).toEqual([
      expect.objectContaining({
        userId: other.id,
        tableId,
        reason: "New signing secret",
      }),
    ]);
    expect(JSON.stringify(told)).not.toMatch(/whsec_|secret_/);
  });

  it("has no secret to renew when it mails", async () => {
    const mail = await createWebhook(db, key, {
      tableId,
      createdBy: ownerId,
      kind: "smtp",
      target: "ops@example.org",
      events: ["insert"],
    });
    await expect(
      renewWebhookSecret(db, key, ownerId, mail.id),
    ).rejects.toMatchObject({ code: "invalid_webhook" });
  });

  it("keeps its id from one attempt to the next", async () => {
    const payload = { id: "d1", event: "insert", row: null };
    const { attempt } = webhookDestination(deps());
    const delivery = { webhookId: hook.id, payload } as unknown as Parameters<
      typeof attempt
    >[0];
    answer = 500;
    expect(await attempt(delivery)).toMatchObject({ sent: false, status: 500 });
    answer = 204;
    expect(await attempt(delivery)).toMatchObject({ sent: true, status: 204 });
    const calls = received.splice(0);
    expect(calls.map((call) => call.headers["webhook-id"])).toEqual([
      "d1",
      "d1",
    ]);
    for (const call of calls) expectSigned(call, hook.secret);
  });

  describe("while its address is out of order", () => {
    const MINUTE = 60_000;
    const HOUR = 60 * MINUTE;
    const DAY = 24 * HOUR;
    const ago = (ms: number) => new Date(Date.now() - ms);
    const told: Array<[string, string | undefined]> = [];
    const destination = () => ({
      webhook: webhookDestination({
        ...deps(),
        notify: (notices) => {
          told.push(
            ...notices.map((notice): [string, string | undefined] => [
              notice.kind,
              notice.data?.reason,
            ]),
          );
          return Promise.resolve();
        },
      }),
    });
    const run = (id: string) => runDelivery(db, destination(), id);
    const state = () =>
      db
        .selectFrom("webhooks")
        .select([
          "active",
          "disabledReason",
          "failingSince",
          "failingToldAt",
          "quietUntil",
        ])
        .where("id", "=", hook.id)
        .executeTakeFirstOrThrow();
    const failing = (patch: {
      failingSince?: Date | null;
      failingToldAt?: Date | null;
      quietUntil?: Date | null;
    }) =>
      db.updateTable("webhooks").set(patch).where("id", "=", hook.id).execute();
    const delivery = (id: string) =>
      db
        .selectFrom("deliveries")
        .selectAll()
        .where("id", "=", id)
        .executeTakeFirstOrThrow();
    async function added(createdAt = new Date()): Promise<string> {
      const [id] = await addDeliveries(db, [
        {
          webhookId: hook.id,
          event: "insert",
          payload: { id: "event", event: "insert" },
          createdAt,
        },
      ]);
      if (!id) throw new Error("not added");
      return id;
    }

    /** When the webhook's line moves on. */
    const lineDue = async (): Promise<number> => {
      const { rows } = await sql<{ due: Date }>`
        select run_at as due from graphile_worker.jobs
         where key = ${`webhook_line:${hook.id}`}
      `.execute(db);
      return Number(new Date(rows[0]?.due ?? Number.NaN));
    };

    beforeEach(async () => {
      answer = 503;
      asked = undefined;
      meanwhile = undefined;
      received.length = 0;
      told.length = 0;
      await db.deleteFrom("deliveries").execute();
      await updateWebhook(db, key, ownerId, hook.id, { active: true });
    });

    it("leaves it alone, and the deliveries that wait spend no attempt", async () => {
      const first = await added();
      const second = await added();
      await run(first);
      const { failingSince, quietUntil } = await state();
      expect(failingSince).toBeInstanceOf(Date);
      const quiet = Number(quietUntil) - Date.now();
      expect(quiet).toBeGreaterThan(MINUTE - 10_000);
      expect(quiet).toBeLessThanOrEqual(MINUTE);
      await run(second);
      expect(received).toHaveLength(1);
      expect(await delivery(second)).toMatchObject({
        status: "pending",
        attempts: 0,
        inLine: true,
      });
      expect(await lineDue()).toBeGreaterThan(Number(quietUntil));
    });

    it("has them stand in line to the end of the quiet, however long", async () => {
      const quietUntil = new Date(Date.now() + HOUR);
      await failing({ failingSince: ago(HOUR), quietUntil });
      const id = await added();
      await run(id);
      expect(received).toEqual([]);
      expect((await delivery(id)).inLine).toBe(true);
      expect(await lineDue()).toBeGreaterThan(Number(quietUntil));
    });

    it("holds nothing against another address, nor after a call that went through meanwhile", async () => {
      const moves = (path: string) => () =>
        updateWebhook(db, key, ownerId, hook.id, {
          target: `https://${HOST}/${path}`,
        });
      meanwhile = moves("moved");
      await run(await added());
      expect((await state()).failingSince).toBeNull();
      await failing({ failingSince: ago(6 * DAY), quietUntil: null });
      meanwhile = () => failing({ failingSince: null });
      await run(await added(ago(2 * DAY)));
      expect((await state()).active).toBe(true);
      // The address it had says that it is gone: the new one is not.
      answer = 410;
      meanwhile = moves("orders");
      await run(await added());
      expect((await state()).active).toBe(true);
      expect(told).toEqual([]);
    });

    it("lets one call ask whether it is back, whoever else is due", async () => {
      const ids = await Promise.all([added(), added(), added(), added()]);
      await failing({ failingSince: ago(HOUR / 2), quietUntil: ago(1) });
      await Promise.all(ids.map(run));
      expect(received).toHaveLength(1);
      const tries = await Promise.all(ids.map(delivery));
      expect(tries.map((one) => one.attempts).sort()).toEqual([0, 0, 0, 1]);
      // Failing for half an hour: left alone as long again.
      const quiet = Number((await state()).quietUntil) - Date.now();
      expect(quiet).toBeGreaterThan(HOUR / 2 - MINUTE);
      expect(quiet).toBeLessThan(HOUR / 2 + MINUTE);
    });

    it("sends what waited once a call goes through", async () => {
      const spent = await added();
      const probe = await added();
      await db
        .updateTable("deliveries")
        .set({ attempts: 6, nextAttemptAt: new Date(Date.now() + 9 * HOUR) })
        .where("id", "=", spent)
        .execute();
      await failing({
        failingSince: ago(9 * HOUR),
        failingToldAt: ago(6 * HOUR),
        quietUntil: ago(1),
      });
      answer = 204;
      await run(probe);
      expect(await state()).toMatchObject({
        failingSince: null,
        failingToldAt: null,
        quietUntil: null,
      });
      expect(await delivery(spent)).toMatchObject({
        status: "pending",
        attempts: 6,
        inLine: true,
      });
      expect(await lineDue()).toBeLessThan(Date.now() + 1_000);
      // Its turn comes, with nobody else asking.
      received.length = 0;
      await runLine(db, destination().webhook, hook.id);
      expect(received).toHaveLength(1);
      expect(await delivery(spent)).toMatchObject({
        status: "success",
        attempts: 7,
      });
    });

    it("holds up no other in line when one cannot be prepared, nor its address for it", async () => {
      const [broken, next] = [await added(ago(2 * HOUR)), await added(ago(1))];
      await db
        .updateTable("deliveries")
        .set({ payload: sql`'null'::jsonb` })
        .where("id", "=", broken)
        .execute();
      await failing({ failingSince: null, quietUntil: null });
      await db
        .updateTable("deliveries")
        .set({ inLine: true, nextAttemptAt: null })
        .execute();
      answer = 204;
      const logged: string[] = [];
      const line = webhookDestination({
        ...deps(),
        log: (_, message) => logged.push(message),
      });
      await runLine(db, line, hook.id);
      expect(received).toHaveLength(1);
      expect((await delivery(next)).status).toBe("success");
      // It goes to its own tries, until it is given up like any other.
      expect(await delivery(broken)).toMatchObject({
        status: "pending",
        inLine: false,
        attempts: 1,
        error: "Could not be prepared",
        nextAttemptAt: expect.any(Date) as Date,
      });
      expect(logged).toHaveLength(1);
      expect((await state()).failingSince).toBeNull();
    });

    it("leaves its own time to one refused for what it says, whatever goes through beside it", async () => {
      const refused = await added();
      for (const [out, status] of [
        // Refused alone, however long ago.
        [{ failingSince: ago(9 * HOUR), quietUntil: null }, 500],
        // Or the address away, not for long.
        [{ failingSince: ago(HOUR / 2), quietUntil: ago(1) }, 503],
      ] as const) {
        const wait = new Date(Date.now() + 5 * HOUR);
        await db
          .updateTable("deliveries")
          .set({ nextAttemptAt: wait, responseStatus: status, attempts: 4 })
          .where("id", "=", refused)
          .execute();
        await failing(out);
        answer = 204;
        await run(await added());
        expect((await state()).failingSince).toBeNull();
        expect((await delivery(refused)).nextAttemptAt).toEqual(wait);
        // What stands in line has nothing to lose.
        expect(await lineDue()).toBeLessThan(Date.now() + 1_000);
      }
    });

    it("sends what waited, tried or not, once it is given another address, other headers, or switched on again", async () => {
      const id = await added();
      const wait = new Date(Date.now() + 5 * HOUR);
      const changed = async (
        input: Parameters<typeof updateWebhook>[4],
      ): Promise<boolean> => {
        await db
          .updateTable("deliveries")
          .set({ attempts: 4, nextAttemptAt: wait, inLine: false })
          .where("id", "=", id)
          .execute();
        await updateWebhook(db, key, ownerId, hook.id, input);
        return (await delivery(id)).inLine;
      };
      expect(await changed({ name: "Same" })).toBe(false);
      expect(await changed({ target: `https://${HOST}/orders` })).toBe(true);
      expect(await changed({ headers: { "X-Team": "ops" } })).toBe(true);
      // Off, it would be given up.
      expect(
        await changed({ active: false, headers: { "X-Team": "ops" } }),
      ).toBe(false);
      expect(await changed({ active: true })).toBe(true);
    });

    it("is not said to fail by a call that was under way when another went through", async () => {
      await failing({ failingSince: ago(3 * HOUR), quietUntil: null });
      meanwhile = () => failing({ failingSince: null });
      await run(await added());
      expect(await state()).toMatchObject({
        failingSince: null,
        quietUntil: null,
      });
      // Nor for hours, when it has only begun to fail again since.
      await failing({ failingSince: ago(3 * HOUR) });
      meanwhile = () => failing({ failingSince: new Date() });
      await run(await added());
      expect(told).toEqual([]);
      await failing({ failingSince: null });
      // Nor by one made with the headers it had.
      meanwhile = () =>
        updateWebhook(db, key, ownerId, hook.id, {
          headers: { "X-Team": "ops" },
        });
      await run(await added());
      expect((await state()).failingSince).toBeNull();
      expect(told).toEqual([]);
    });

    it("goes on with the others when it refuses one for what it says", async () => {
      answer = 500;
      const first = await added();
      const second = await added();
      await run(first);
      await run(second);
      expect(received).toHaveLength(2);
      expect(await state()).toMatchObject({
        failingSince: expect.any(Date),
        quietUntil: null,
      });
    });

    it("waits as long as it asks, a day at most", async () => {
      asked = "7200";
      const id = await added();
      await run(id);
      expect(Number((await state()).quietUntil) - Date.now()).toBeGreaterThan(
        2 * HOUR - MINUTE,
      );
      expect(
        Number((await delivery(id)).nextAttemptAt) - Date.now(),
      ).toBeGreaterThan(2 * HOUR - MINUTE);
      await failing({ quietUntil: null });
      asked = String((30 * DAY) / 1_000);
      await run(await added());
      expect(Number((await state()).quietUntil) - Date.now()).toBeLessThan(
        DAY + MINUTE,
      );
    });

    it("tells its maker after two hours, once until a call goes through", async () => {
      await failing({ failingSince: ago(HOUR) });
      await run(await added());
      expect(told).toEqual([]);
      for (let time = 0; time < 2; time += 1) {
        await failing({ failingSince: ago(3 * HOUR), quietUntil: null });
        await run(await added());
      }
      expect(told).toEqual([["webhook_failing", undefined]]);
    });

    it("is switched off after days without a call that goes through, and says so once", async () => {
      await failing({
        failingSince: ago(6 * DAY),
        failingToldAt: ago(5 * DAY),
      });
      // A first failure after a quiet week has its own day of tries.
      await run(await added());
      expect((await state()).active).toBe(true);
      const old = await added(ago(2 * DAY));
      const next = await added(ago(2 * DAY));
      await failing({ quietUntil: null });
      await run(old);
      await run(next);
      expect(await state()).toMatchObject({
        active: false,
        disabledReason: "failing",
      });
      expect(told).toEqual([["webhook_disabled", "failing"]]);
      expect(await delivery(next)).toMatchObject({
        status: "failed",
        error: "Webhook disabled",
        // Kept, to be sent again.
        payload: expect.any(Object),
      });
    });

    it("is switched off at once when its address says it is gone", async () => {
      answer = 410;
      const id = await added();
      await run(id);
      expect(await delivery(id)).toMatchObject({
        status: "failed",
        attempts: 1,
        responseStatus: 410,
      });
      expect(await state()).toMatchObject({
        active: false,
        disabledReason: "gone",
      });
      expect(told).toEqual([["webhook_disabled", "gone"]]);
    });

    it("forgets what failed once it is sent elsewhere, tested, or asked to send again", async () => {
      const out = {
        failingSince: ago(DAY),
        quietUntil: new Date(Date.now() + HOUR),
      };
      await failing(out);
      await updateWebhook(db, key, ownerId, hook.id, { name: "Same" });
      expect((await state()).failingSince).not.toBeNull();
      await updateWebhook(db, key, ownerId, hook.id, {
        target: `https://${HOST}/orders`,
      });
      expect(await state()).toMatchObject({
        failingSince: null,
        quietUntil: null,
      });
      await failing(out);
      await testWebhook(deps(), hook.id);
      expect((await state()).failingSince).not.toBeNull();
      answer = 204;
      await testWebhook(deps(), hook.id);
      expect((await state()).failingSince).toBeNull();
      const id = await added();
      await db
        .updateTable("deliveries")
        .set({ status: "failed" })
        .where("id", "=", id)
        .execute();
      await failing(out);
      await retryDelivery(db, id, { webhookId: hook.id });
      expect(await state()).toMatchObject({
        failingSince: null,
        quietUntil: null,
      });
      expect(await lineDue()).toBeLessThan(Date.now() + 1_000);
    });
  });
});
