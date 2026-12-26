/**
 * A table's webhook as its receiver gets it (ADR 0207): the JSON, the three
 * headers that sign it, and the same call at each attempt.
 */
import { randomBytes } from "node:crypto";
import type { Agent } from "node:https";
import type { IncomingMessage } from "node:http";
import { WEBHOOK_FAILURE_LIMIT } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { keyRing } from "./auth/key-ring.js";
import {
  closeLocalHttps,
  HOST,
  localHttps,
  pinAgent,
} from "./outbound/local-https.test-helpers.js";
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
        response.writeHead(answer).end();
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
    answer = 503;
    expect(await attempt(delivery)).toMatchObject({ sent: false, status: 503 });
    answer = 204;
    expect(await attempt(delivery)).toMatchObject({ sent: true, status: 204 });
    const calls = received.splice(0);
    expect(calls.map((call) => call.headers["webhook-id"])).toEqual([
      "d1",
      "d1",
    ]);
    for (const call of calls) expectSigned(call, hook.secret);
  });

  it("tells its maker once that it was switched off, whatever gives up after", async () => {
    const told: string[] = [];
    const { gaveUp } = webhookDestination({
      ...deps(),
      notify: (notices) => {
        told.push(...notices.map((notice) => notice.kind));
        return Promise.resolve();
      },
    });
    const delivery = { webhookId: hook.id } as unknown as Parameters<
      NonNullable<typeof gaveUp>
    >[0];
    for (let i = 1; i < WEBHOOK_FAILURE_LIMIT; i += 1) {
      await gaveUp?.(delivery, "HTTP 503");
    }
    expect(told).toEqual([]);
    for (let i = 0; i < 3; i += 1) await gaveUp?.(delivery, "HTTP 503");
    expect(told).toEqual(["webhook_disabled"]);
  });
});
