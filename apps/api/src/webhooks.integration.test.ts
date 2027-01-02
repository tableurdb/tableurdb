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
import { loadBindings } from "./auth/access.js";
import { encryptSecret } from "./auth/crypto.js";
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
import { newSigningSecret } from "./outbound/signed.js";
import { expectSigned } from "./outbound/signed.test-helpers.js";
import { withAudit } from "./data/audit-context.js";
import { insertBase, insertTable } from "./data/schema-ops.js";
import type { Bus } from "./realtime/bus.js";
import { narrowOn } from "./data/rules.test-helpers.js";
import { createRows, findLiveTable, loadRowScope } from "./services/rows.js";
import { createTestDatabase } from "./test-database.js";
import {
  purgeFormerSecrets,
  renewWebhookSecret,
  stopFormerSecrets,
} from "./webhook-secrets.js";
import {
  createWebhook,
  listWebhooks,
  testWebhook,
  updateWebhook,
  webhookDestination,
  type WebhookPayload,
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
      withRow: false,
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

  describe("tried", () => {
    let orders = "";
    const rowIds: string[] = [];
    /** A webhook of the orders, tried once: what it says, and what was received. */
    const tried = async (
      asked: Partial<Parameters<typeof createWebhook>[2]>,
      before: (webhookId: string) => Promise<unknown> = () => Promise.resolve(),
    ) => {
      const { id } = await createWebhook(db, key, {
        tableId: orders,
        createdBy: ownerId,
        kind: "http",
        target: `https://${HOST}/tried`,
        events: ["insert", "update"],
        includeValues: true,
        ...asked,
      });
      await before(id);
      const { withRow } = await testWebhook(deps(), id);
      const [call] = received.splice(0);
      if (!call) throw new Error("nothing was received");
      const { rowId, changed, row, event } = JSON.parse(
        call.body,
      ) as WebhookPayload;
      expect(event).toBe("test");
      expect(
        await db
          .selectFrom("deliveries")
          .select(["event", "rowId", "payload"])
          .where("webhookId", "=", id)
          .executeTakeFirstOrThrow(),
      ).toEqual({ event: "test", rowId, payload: null });
      return { withRow, rowId, changed, row };
    };
    const paid = {
      conjunction: "and" as const,
      conditions: [{ column: "state", op: "is" as const, value: "paid" }],
    };

    beforeAll(async () => {
      const { baseId } = await db
        .selectFrom("dataTables")
        .select("baseId")
        .where("id", "=", tableId)
        .executeTakeFirstOrThrow();
      ({ id: orders } = await insertTable(db, ownerId, {
        baseId,
        name: "Tried orders",
        columns: [
          { name: "ref", label: "Ref", fieldType: "text" },
          { name: "state", label: "State", fieldType: "text" },
        ],
      }));
      const table = await findLiveTable(db, orders);
      if (!table) throw new Error("no table");
      const scope = await loadRowScope(
        db,
        { userId: ownerId, bindings: await loadBindings(db, ownerId) },
        table,
      );
      const bus = { publish: () => Promise.resolve() } as unknown as Bus;
      rowIds.push(
        ...(await createRows(
          { db, bus, log: () => undefined },
          scope,
          [
            { values: { ref: "ORD-1", state: "new" } },
            { values: { ref: "ORD-2", state: "paid" } },
          ],
          { source: "web" },
        )),
      );
    });

    it("tells of the first row as a change of it would be", async () => {
      expect(await tried({})).toEqual({
        withRow: true,
        rowId: rowIds[0],
        changed: ["ref"],
        row: {
          id: rowIds[0],
          status: "draft",
          fields: expect.objectContaining({
            ref: "ORD-1",
            state: "new",
          }) as unknown,
        },
      });
    });

    it("tells of the first its conditions keep, and names the fields it watches", async () => {
      expect(
        await tried({ filter: paid, watchColumns: ["state"] }),
      ).toMatchObject({
        rowId: rowIds[1],
        changed: ["state"],
        row: { fields: { ref: "ORD-2" } },
      });
    });

    it("names no field where it is told of no change, and no value where it sends none", async () => {
      expect(await tried({ events: ["insert"], includeValues: false })).toEqual(
        { withRow: true, rowId: rowIds[0], changed: null, row: null },
      );
    });

    it("names a row deleted, and none of its values", async () => {
      const deleted = { events: ["delete" as const], watchColumns: ["ref"] };
      expect(await tried(deleted)).toEqual({
        withRow: true,
        rowId: rowIds[0],
        changed: null,
        row: null,
      });
      // One that is told of more than deletions carries what those do.
      expect(await tried({ events: ["delete", "insert"] })).toMatchObject({
        row: { fields: { ref: "ORD-1" } },
      });
    });

    it("names no row deleted to a maker whom a rule keeps some from", async () => {
      const { id: kept } = await db
        .insertInto("users")
        .values({ email: "kept@example.org", displayName: "Kept From" })
        .returning("id")
        .executeTakeFirstOrThrow();
      const { baseId } = await db
        .selectFrom("dataTables")
        .select("baseId")
        .where("id", "=", orders)
        .executeTakeFirstOrThrow();
      await withAudit(db, { userId: ownerId, source: "test" }, (tx) =>
        tx
          .insertInto("attributions")
          .values({
            userId: kept,
            role: "editor",
            scope: "base",
            scopeId: baseId,
          })
          .execute(),
      );
      await narrowOn(db, ownerId, {
        tableId: orders,
        userId: kept,
        rowFilter: paid,
        columns: [],
      });
      const by = (events: Array<"delete" | "insert">) =>
        tried({ createdBy: kept, events });
      expect(await by(["insert"])).toMatchObject({ rowId: rowIds[1] });
      expect(await by(["delete"])).toMatchObject({
        withRow: false,
        rowId: null,
      });
    });

    it.each<[string, Parameters<typeof tried>]>([
      ["it is told of imports alone", [{ events: ["import"] }]],
      [
        "its conditions keep none",
        [
          {
            filter: {
              conjunction: "and",
              conditions: [{ column: "state", op: "is", value: "lost" }],
            },
          },
        ],
      ],
      [
        "its conditions no longer read as written",
        [
          {},
          (id) =>
            withAudit(db, { userId: ownerId, source: "web" }, (tx) =>
              tx
                .updateTable("webhooks")
                .set({ filter: JSON.stringify({ conjunction: "nor" }) })
                .where("id", "=", id)
                .execute(),
            ),
        ],
      ],
      [
        "nobody reads the table for it any more",
        [
          {},
          (id) =>
            withAudit(db, { userId: ownerId, source: "web" }, (tx) =>
              tx
                .updateTable("webhooks")
                .set({ createdBy: null })
                .where("id", "=", id)
                .execute(),
            ),
        ],
      ],
    ])(
      "still reaches its address when %s, with no row",
      async (_what, asked) => {
        expect(await tried(...asked)).toEqual({
          withRow: false,
          rowId: null,
          changed: null,
          row: null,
        });
      },
    );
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

  describe("given a new secret, the one before kept a while", () => {
    let own: { id: string; secret: string };

    /** What its receiver is sent now. */
    async function call() {
      received.length = 0;
      await testWebhook(deps(), own.id);
      const [sent] = received.splice(0);
      if (!sent) throw new Error("nothing was received");
      return sent;
    }
    const renew = (hours: 0 | 24 | 168 = 24) =>
      renewWebhookSecret(db, key, ownerId, own.id, hours);
    const kept = () =>
      db
        .selectFrom("webhookFormerSecrets")
        .selectAll()
        .where("webhookId", "=", own.id)
        .orderBy("id")
        .execute();
    const until = async () => {
      const found = await listWebhooks(db, tableId);
      return found.find(({ id }) => id === own.id)?.formerSignsUntil ?? null;
    };
    const elapse = (id: string) =>
      db
        .updateTable("webhookFormerSecrets")
        .set({ signsUntil: new Date(Date.now() - 1_000) })
        .where("id", "=", id)
        .execute();

    beforeEach(async () => {
      answer = 204;
      own = await createWebhook(db, key, {
        tableId,
        createdBy: ownerId,
        kind: "http",
        target: `https://${HOST}/kept`,
        events: ["insert"],
      });
    });

    it("is signed with both until its time is up, and either checks it", async () => {
      expect(await until()).toBeNull();
      const second = await renew();
      const sent = await call();
      expectSigned(sent, second, own.secret);
      // Whoever knows one of them alone finds its own among them.
      const signatures = String(sent.headers["webhook-signature"]).split(" ");
      for (const [place, secret] of [second, own.secret].entries()) {
        expectSigned(
          {
            ...sent,
            headers: {
              ...sent.headers,
              "webhook-signature": signatures[place],
            },
          },
          secret,
        );
      }
      const day = Date.now() + 24 * 3_600_000;
      expect(
        Math.abs(Number(new Date((await until()) ?? 0)) - day),
      ).toBeLessThan(60_000);
      const [first] = await kept();
      // Sealed, as the one it has.
      expect(first?.secretCiphertext.toString("latin1")).not.toContain("whsec");
      await elapse(first?.id ?? "");
      expectSigned(await call(), second);
      expect(await until()).toBeNull();
      await purgeFormerSecrets(db);
      expect(await kept()).toEqual([]);
    });

    it("keeps each for its own time, the last five at most", async () => {
      await renew(168);
      await renew(24);
      const [week, day] = await kept();
      expect(Number(week?.signsUntil)).toBeGreaterThan(
        Number(day?.signsUntil) + 5 * 24 * 3_600_000,
      );
      // The last to stop is the one told of.
      expect(Number(new Date((await until()) ?? 0))).toBe(
        Number(week?.signsUntil),
      );
      await elapse(day?.id ?? "");
      await purgeFormerSecrets(db);
      expect((await kept()).map(({ id }) => id)).toEqual([week?.id]);
      const made: string[] = [];
      for (let more = 0; more < 6; more += 1) made.unshift(await renew());
      const [now = "", ...before] = made;
      expect(await kept()).toHaveLength(5);
      expectSigned(await call(), now, ...before.slice(0, 5));
    });

    it("signs with the new one alone when it is told to, then or later", async () => {
      await renew();
      const third = await renew(0);
      expect(await kept()).toEqual([]);
      expectSigned(await call(), third);
      const fourth = await renew(168);
      expectSigned(await call(), fourth, third);
      await stopFormerSecrets(db, ownerId, own.id);
      expectSigned(await call(), fourth);
      expect(await until()).toBeNull();
      const told = await db
        .selectFrom("auditEvents")
        .select("reason")
        .where("catalogTable", "=", "webhooks")
        .where("reason", "is not", null)
        .orderBy("id")
        .execute();
      expect(told.slice(-4).map(({ reason }) => reason)).toEqual([
        "New signing secret, the one before kept a while",
        "New signing secret",
        "New signing secret, the one before kept a while",
        "Former signing secrets stopped",
      ]);
    });

    it("leaves another webhook its own", async () => {
      const other = await createWebhook(db, key, {
        tableId,
        createdBy: ownerId,
        kind: "http",
        target: `https://${HOST}/other`,
        events: ["insert"],
      });
      const second = await renewWebhookSecret(db, key, ownerId, other.id, 24);
      const asIts = async () => {
        received.length = 0;
        await testWebhook(deps(), other.id);
        const [sent] = received.splice(0);
        if (!sent) throw new Error("nothing was received");
        expectSigned(sent, second, other.secret);
      };
      // As many as may sign, and one more, then none.
      for (let more = 0; more < 6; more += 1) await renew();
      await asIts();
      await renew(0);
      await asIts();
      await renew();
      await stopFormerSecrets(db, ownerId, own.id);
      await asIts();
    });

    it("signs with those it has as the call leaves, renewed since it was prepared or not", async () => {
      const [id] = await addDeliveries(db, [
        {
          webhookId: own.id,
          event: "insert",
          payload: { id: "event", event: "insert" },
        },
      ]);
      // Its address was away: whoever asks first whether it is back holds it.
      await db
        .updateTable("webhooks")
        .set({ quietUntil: new Date(Date.now() - 1_000) })
        .where("id", "=", own.id)
        .execute();
      const second = newSigningSecret();
      const sealed = encryptSecret(second, key, "webhook");
      received.length = 0;
      const renewing = await db.startTransaction().execute();
      let sending: Promise<void>;
      try {
        await sql`insert into webhook_former_secrets
                    (webhook_id, secret_ciphertext, secret_nonce, signs_until)
                  select id, secret_ciphertext, secret_nonce, now() + interval '1 day'
                    from webhooks where id = ${own.id}`.execute(renewing);
        await renewing
          .updateTable("webhooks")
          .set({
            secretCiphertext: sealed.ciphertext,
            secretNonce: sealed.nonce,
          })
          .where("id", "=", own.id)
          .execute();
        sending = runDelivery(
          db,
          { webhook: webhookDestination(deps()) },
          id ?? "",
        );
        await vi.waitFor(async () => {
          const { rows } = await sql`
            select 1 from pg_stat_activity
             where datname = current_database() and wait_event_type = 'Lock'
          `.execute(db);
          expect(rows).toHaveLength(1);
        });
      } finally {
        await renewing.commit().execute();
      }
      await sending;
      const [sent] = received.splice(0);
      if (!sent) throw new Error("nothing was received");
      expectSigned(sent, second, own.secret);
    });

    it("tells two who ask at once of two secrets that both sign", async () => {
      const [one, other] = await Promise.all([renew(), renew()]);
      const sent = await call();
      const signatures = String(sent.headers["webhook-signature"]).split(" ");
      expect(signatures).toHaveLength(3);
      // The last to be made signs first: which of the two it is, nobody chose.
      const last = [
        [one, other],
        [other, one],
      ].filter(([now = "", before = ""]) => {
        try {
          expectSigned(sent, now, before, own.secret);
          return true;
        } catch {
          return false;
        }
      });
      expect(last).toHaveLength(1);
    });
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
    await expect(stopFormerSecrets(db, ownerId, mail.id)).rejects.toMatchObject(
      { code: "invalid_webhook" },
    );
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
    const names: Array<string | undefined> = [];
    const destination = () => ({
      webhook: webhookDestination({
        ...deps(),
        notify: (notices) => {
          names.push(...notices.map((notice) => notice.data?.name));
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
      names.length = 0;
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

    it("is told by its name, or by its host alone: a path may carry a secret", async () => {
      const { name, target } = await db
        .selectFrom("webhooks")
        .select(["name", "target"])
        .where("id", "=", hook.id)
        .executeTakeFirstOrThrow();
      answer = 410;
      for (const given of [
        { name: "Shipping" },
        { name: "", target: `https://${HOST}/orders/s3cret` },
        { name: "", target: `https://${HOST}/in/g1@g2/s3cret` },
        { name: "", target: `https://${HOST}/in?to=a@example.org&key=s3cret` },
      ]) {
        await updateWebhook(db, key, ownerId, hook.id, {
          active: true,
          ...given,
        });
        await run(await added());
      }
      await updateWebhook(db, key, ownerId, hook.id, { name, target });
      expect(names).toEqual(["Shipping", HOST, HOST, HOST]);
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
