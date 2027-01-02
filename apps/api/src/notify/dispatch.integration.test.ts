/**
 * A notification channel (ADR 0092): saved from Administration, secret
 * sealed and never returned, a failed job delivered through the queue's
 * task, a private address refused until an administrator allows it.
 */
import { randomBytes } from "node:crypto";
import { MigrationFailed, type Database } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { decryptSecret } from "../auth/crypto.js";
import { keyRing } from "../auth/key-ring.js";
import { countFailure } from "../auth/lockout.js";
import type { Env } from "../env.js";
import { fakeSmtp, mailText } from "../mail.test-helpers.js";
import { createTestDatabase } from "../test-database.js";
import {
  browserFactory,
  enrollTotp,
  errorCode,
  signUpProved,
} from "../trpc/caller.test-helpers.js";
import { runDelivery } from "../outbound/deliveries.js";
import {
  channelDestination,
  emitInstanceEvent,
  notifyJobOutcome,
  testIntegration,
  type NotifyRuntime,
} from "./dispatch.js";
import { notifyMigrationFailure } from "./migrate.js";
import { savedTracing } from "./tracing.js";

const suffix = randomBytes(6).toString("hex");
const PASSWORD = "correct horse battery staple";
const SECRET = "a-long-enough-secret";

/** One attempt of a channel's delivery, as the queue's task makes it. */
function runIntegrationDelivery(runtime: NotifyRuntime, deliveryId: string) {
  return runDelivery(
    runtime.db,
    {
      integration: channelDestination(runtime),
      webhook: {
        attempt: () => Promise.reject(new Error("no webhook in this test")),
      },
    },
    deliveryId,
  );
}

describe("notification channels", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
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
  const admin = browser();
  const member = browser();

  beforeAll(async () => {
    const created = await createTestDatabase("notify");
    db = created.db;
    close = created.close;
    await admin.signUpFirst({
      email: `admin-${suffix}@example.org`,
      displayName: "Ada Admin",
      password: PASSWORD,
    });
    await enrollTotp(admin);
    await admin.call().admin.stepUp({ password: PASSWORD });
    await signUpProved(member, db, {
      email: `member-${suffix}@example.org`,
      displayName: "Bea Member",
      password: PASSWORD,
    });
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("refuses someone who is not an administrator", async () => {
    expect(await errorCode(member.call().admin.notify.list())).toBe(
      "access_denied",
    );
  });

  it("refuses loopback and a private address, then allows the private one", async () => {
    expect(
      await errorCode(
        admin.call().admin.notify.create({
          provider: "webhook",
          name: "Loop",
          events: ["job.failed"],
          config: { url: "https://127.0.0.1/hook" },
          secrets: { secret: SECRET },
        }),
      ),
    ).toBe("invalid_notify_target");
    expect(
      await errorCode(
        admin.call().admin.notify.create({
          provider: "webhook",
          name: "Lan",
          events: ["job.failed"],
          config: { url: "https://10.1.2.3/hook" },
          secrets: { secret: SECRET },
        }),
      ),
    ).toBe("invalid_notify_target");
    await admin
      .call()
      .admin.relaxations.relax({ key: "notify.private_networks" });
    const saved = await admin.call().admin.notify.create({
      provider: "webhook",
      name: "Lan",
      events: ["job.failed"],
      config: { url: "https://10.1.2.3/hook" },
      secrets: { secret: SECRET },
    });
    expect(saved.config).toEqual({ url: "https://10.1.2.3/hook" });
    expect(saved.secretsSet).toEqual(["secret"]);
    expect(JSON.stringify(saved)).not.toContain(SECRET);
    await admin.call().admin.notify.delete({ id: saved.id });
    await admin
      .call()
      .admin.relaxations.end({ key: "notify.private_networks" });
  });

  it("asks for a saved secret again when a channel moves to another host", async () => {
    await admin
      .call()
      .admin.relaxations.relax({ key: "notify.private_networks" });
    const notify = () => admin.call().admin.notify;
    const saved = await notify().create({
      provider: "webhook",
      name: "Moved",
      events: ["job.failed"],
      config: { url: "https://10.1.2.3/hook" },
      secrets: { secret: SECRET },
    });
    await notify().update({
      id: saved.id,
      config: { url: "https://10.1.2.3/another-path" },
    });
    expect(
      await errorCode(
        notify().update({
          id: saved.id,
          config: { url: "https://10.1.2.4/hook" },
        }),
      ),
    ).toBe("notify_secret_again");
    const moved = await notify().update({
      id: saved.id,
      config: { url: "https://10.1.2.4/hook" },
      secrets: { secret: "another-long-enough-secret" },
    });
    expect(moved.config).toEqual({ url: "https://10.1.2.4/hook" });
    // A form opened before it moved does not bring it back, its secret with
    // it; what it is now, sent again, is taken.
    const { name, events, schedules, config } = saved;
    const opened = { name, events, schedules, config };
    const again = { id: saved.id, opened, events: ["disk.low" as const] };
    expect(
      await errorCode(
        notify().update({ ...again, config, secrets: { secret: SECRET } }),
      ),
    ).toBe("saved_meanwhile");
    // Another secret alone is not what it is now, and nothing shows it.
    expect(
      await errorCode(
        notify().update({
          id: saved.id,
          config: moved.config,
          opened,
          secrets: { secret: SECRET },
        }),
      ),
    ).toBe("saved_meanwhile");
    // Nor one opened before there was any.
    const none = { name: "", events: [], schedules: [], config: {} };
    expect(
      await errorCode(
        notify().update({ ...again, config: moved.config, opened: none }),
      ),
    ).toBe("saved_meanwhile");
    await notify().update({ id: saved.id, config: moved.config, opened });
    await notify().update({
      ...again,
      opened: { ...opened, config: moved.config },
    });
    expect(
      (await notify().list()).find((row) => row.id === saved.id),
    ).toMatchObject({ config: moved.config, events: ["disk.low"] });
    await notify().delete({ id: saved.id });
    await admin
      .call()
      .admin.relaxations.end({ key: "notify.private_networks" });
  });

  it("starts no saved collector on an address no longer allowed", async () => {
    await admin
      .call()
      .admin.relaxations.relax({ key: "notify.private_networks" });
    const endpoint = "https://10.1.2.9:4318";
    const saved = await admin.call().admin.notify.create({
      provider: "otlp",
      name: "Traces",
      events: [],
      config: { endpoint },
      secrets: {},
    });
    // Traces send no event to test with: refused as such, no failure noted.
    expect(
      await errorCode(admin.call().admin.notify.test({ id: saved.id })),
    ).toBe("integration_untestable");
    const kept = await db
      .selectFrom("instanceIntegrations")
      .select(["consecutiveFailures", "lastError"])
      .where("id", "=", saved.id)
      .executeTakeFirstOrThrow();
    expect(kept).toEqual({ consecutiveFailures: 0, lastError: null });
    const started = await savedTracing(db, env.AUTH_ENCRYPTION_KEY);
    expect(started.endpoint).toBe(endpoint);
    expect(started.lookup).toEqual(expect.any(Function));
    await admin
      .call()
      .admin.relaxations.end({ key: "notify.private_networks" });
    expect(await savedTracing(db, env.AUTH_ENCRYPTION_KEY)).toEqual({});
    await admin.call().admin.notify.delete({ id: saved.id });
  });

  it("tells the channels that listen when failed sign-ins lock an account", async () => {
    const saved = await admin.call().admin.notify.create({
      provider: "webhook",
      name: "Locks",
      events: ["auth.login_failed_burst"],
      config: { url: "https://203.0.113.10/locks" },
      secrets: { secret: SECRET },
    });
    const [person] = await db
      .insertInto("users")
      .values({ email: `locked-${suffix}@example.org`, displayName: "Locked" })
      .returning("id")
      .execute();
    const userId = person?.id ?? "";
    const once = { lockoutThreshold: 1 };
    expect(await countFailure(db, userId, once)).toBe(true);
    // A failure on a lock already there tells no one again.
    expect(await countFailure(db, userId, once)).toBe(false);
    expect(
      await db
        .selectFrom("deliveries")
        .select(["event", "subject"])
        .where("integrationId", "=", saved.id)
        .execute(),
    ).toEqual([{ event: "auth.login_failed_burst", subject: userId }]);
    await admin.call().admin.notify.delete({ id: saved.id });
  });

  it("queues the events of an account made and erased by an administrator", async () => {
    const saved = await admin.call().admin.notify.create({
      provider: "webhook",
      name: "Accounts",
      events: ["user.created", "user.deleted"],
      config: { url: "https://203.0.113.10/accounts" },
      secrets: { secret: SECRET },
    });
    const sent = () =>
      db
        .selectFrom("deliveries")
        .select("event")
        .where("integrationId", "=", saved.id)
        .orderBy("createdAt")
        .execute();
    // Both are written in the transaction that makes or erases the account.
    const email = `made-${suffix}@example.org`;
    const { userId } = await admin
      .call()
      .admin.createAccount({ email, displayName: "Made Person" });
    expect(await sent()).toEqual([{ event: "user.created" }]);
    await admin.call().admin.erase({ userId, email });
    expect(await sent()).toEqual([
      { event: "user.created" },
      { event: "user.deleted" },
    ]);
    await admin.call().admin.notify.delete({ id: saved.id });
  });

  it("tells Alertmanager the end of a failure it was told of, and a room only what was checked", async () => {
    const source = "33333333-3333-4333-8333-333333333333";
    const events = ["datasource.unreachable" as const];
    const alerts = await admin.call().admin.notify.create({
      provider: "alertmanager",
      name: "Alerts",
      events,
      config: { url: "https://203.0.113.12" },
      secrets: {},
    });
    const room = await admin.call().admin.notify.create({
      provider: "mattermost",
      name: "Room",
      events,
      config: {},
      secrets: { webhookUrl: "https://203.0.113.13/hooks/abcdef" },
    });
    for (const type of [
      "datasource.unreachable",
      "datasource.recovered",
      "backup.succeeded",
    ] as const) {
      await emitInstanceEvent(db, () => undefined, {
        type,
        subject: source,
        fields: {},
      });
    }
    const sent: string[] = [];
    const told = async (id: string) => {
      const rows = await db
        .selectFrom("deliveries")
        .select(["id", "event"])
        .where("integrationId", "=", id)
        .orderBy("createdAt")
        .execute();
      for (const row of rows) {
        await runIntegrationDelivery(
          {
            db,
            env,
            key: env.AUTH_ENCRYPTION_KEY,
            log: () => undefined,
            send: (request) => {
              sent.push(request.body ?? "");
              return Promise.resolve({ status: 200, body: "" });
            },
          },
          row.id,
        );
      }
      return rows.map((row) => row.event);
    };
    expect(await told(alerts.id)).toEqual([
      "datasource.unreachable",
      "datasource.recovered",
    ]);
    expect(await told(room.id)).toEqual(["datasource.unreachable"]);
    // The event names its subject by an id alone: the page says which it is.
    const page = `https://grid.example.org/admin/sources/${source}`;
    expect(sent.map((body) => body.includes(page))).toEqual([true, true, true]);
    for (const { id } of [alerts, room]) {
      await admin.call().admin.notify.delete({ id });
    }
  });

  it("follows a source that comes and goes, whatever the channel's pace", async () => {
    const source = "44444444-4444-4444-8444-444444444444";
    const alerts = await admin.call().admin.notify.create({
      provider: "alertmanager",
      name: "Alerts",
      events: ["datasource.unreachable", "job.failed"],
      config: { url: "https://203.0.113.14" },
      secrets: {},
    });
    const emit = (type: "datasource.unreachable" | "datasource.recovered") =>
      emitInstanceEvent(db, () => undefined, {
        type,
        subject: source,
        fields: {},
      });
    // Four changes inside five minutes: each is the state the tool keeps.
    await emit("datasource.unreachable");
    await emit("datasource.recovered");
    await emit("datasource.unreachable");
    await emit("datasource.recovered");
    const queued = await db
      .selectFrom("deliveries")
      .select(["id", "event", "createdAt"])
      .where("integrationId", "=", alerts.id)
      .orderBy("createdAt")
      .execute();
    expect(queued.map((row) => row.event)).toEqual([
      "datasource.unreachable",
      "datasource.recovered",
      "datasource.unreachable",
      "datasource.recovered",
    ]);
    // The last failure arrives after its end did, as one tried again does:
    // it says when it was over, or it would stay up.
    const bodies: { startsAt: string; endsAt: string }[][] = [];
    const [, , failed, over] = queued;
    for (const row of [over, failed]) {
      await runIntegrationDelivery(
        {
          db,
          env,
          key: env.AUTH_ENCRYPTION_KEY,
          log: () => undefined,
          send: (request) => {
            bodies.push(JSON.parse(request.body ?? "") as (typeof bodies)[0]);
            return Promise.resolve({ status: 200, body: "" });
          },
        },
        row?.id ?? "",
      );
    }
    const end = over?.createdAt.toISOString();
    expect(bodies.map(([alert]) => alert?.endsAt)).toEqual([end, end]);
    expect(bodies[1]?.[0]?.startsAt).toBe(failed?.createdAt.toISOString());
    // What lasts no longer than its message keeps the channel's pace.
    for (let i = 0; i < 2; i += 1) {
      await emitInstanceEvent(db, () => undefined, {
        type: "job.failed",
        subject: source,
        fields: {},
      });
    }
    const jobs = await db
      .selectFrom("deliveries")
      .select("id")
      .where("integrationId", "=", alerts.id)
      .where("event", "=", "job.failed")
      .execute();
    expect(jobs).toHaveLength(1);
    await admin.call().admin.notify.delete({ id: alerts.id });
  });

  it("seals the secret, delivers a failed job, and pauses after repeated failures", async () => {
    const saved = await admin.call().admin.notify.create({
      provider: "webhook",
      name: "Ops",
      events: ["job.failed", "integration.failing"],
      config: { url: "https://203.0.113.10/hook" },
      secrets: { secret: SECRET, headers: { "X-Token": "abcdefghij" } },
    });
    expect(JSON.stringify(saved)).not.toContain(SECRET);
    expect(JSON.stringify(saved)).not.toContain("abcdefghij");
    const stored = await db
      .selectFrom("instanceIntegrations")
      .selectAll()
      .where("id", "=", saved.id)
      .executeTakeFirstOrThrow();
    expect(
      decryptSecret(
        stored.secretsCiphertext ?? Buffer.alloc(0),
        stored.secretsNonce ?? Buffer.alloc(0),
        env.AUTH_ENCRYPTION_KEY,
        "notify",
      ),
    ).toContain(SECRET);
    const trail = await db
      .selectFrom("authEvents")
      .select("detail")
      .where("detail", "=", "notify")
      .execute();
    expect(trail.length).toBeGreaterThan(0);

    const failed = {
      id: "11111111-1111-4111-8111-111111111111",
      kind: "export",
      status: "failed" as const,
      errorCode: "internal_error",
    };
    await notifyJobOutcome(db, () => undefined, failed);
    await notifyJobOutcome(db, () => undefined, failed);
    const queued = await db
      .selectFrom("deliveries")
      .selectAll()
      .where("integrationId", "=", saved.id)
      .execute();
    expect(queued).toHaveLength(1);
    const queuedDelivery = queued[0];
    if (!queuedDelivery) throw new Error("missing delivery");
    const seen: { id?: string; signature?: string; body?: string } = {};
    await runIntegrationDelivery(
      {
        db,
        key: env.AUTH_ENCRYPTION_KEY,
        log: () => undefined,
        send: (request) => {
          seen.id = request.headers?.["webhook-id"];
          seen.signature = request.headers?.["webhook-signature"];
          seen.body = request.body;
          expect(request.headers?.["X-Token"]).toBe("abcdefghij");
          return Promise.resolve({ status: 204, body: "" });
        },
      },
      queuedDelivery.id,
    );
    expect(seen.body).toContain("job.failed");
    expect(seen.signature).toMatch(/^v1,[A-Za-z0-9+/]{43}=$/);
    expect(JSON.parse(seen.body ?? "{}")).toMatchObject({ id: seen.id });
    const done = await db
      .selectFrom("deliveries")
      .select("status")
      .where("id", "=", queuedDelivery.id)
      .executeTakeFirstOrThrow();
    expect(done.status).toBe("success");

    await db
      .updateTable("instanceIntegrations")
      .set({ consecutiveFailures: 4 })
      .where("id", "=", saved.id)
      .execute();
    await db
      .insertInto("deliveries")
      .values({
        integrationId: saved.id,
        eventId: "22222222-2222-4222-8222-222222222222",
        event: "job.failed",
        subject: "22222222-2222-4222-8222-222222222222",
        payload: { kind: "export", code: "internal_error" },
        attempts: 3,
      })
      .execute();
    const failing = await db
      .selectFrom("deliveries")
      .select("id")
      .where("eventId", "=", "22222222-2222-4222-8222-222222222222")
      .executeTakeFirstOrThrow();
    await runIntegrationDelivery(
      {
        db,
        key: env.AUTH_ENCRYPTION_KEY,
        log: () => undefined,
        send: () => Promise.resolve({ status: 500, body: SECRET }),
      },
      failing.id,
    );
    const paused = await db
      .selectFrom("instanceIntegrations")
      .select(["status", "consecutiveFailures", "lastError"])
      .where("id", "=", saved.id)
      .executeTakeFirstOrThrow();
    expect(paused.status).toBe("error");
    expect(paused.consecutiveFailures).toBe(5);
    expect(paused.lastError).not.toContain(SECRET);
    const listed = await admin.call().admin.notify.list();
    expect(JSON.stringify(listed)).not.toContain(SECRET);
  });

  it("calls a channel switched off no more, the tries that waited included", async () => {
    const saved = await admin.call().admin.notify.create({
      provider: "webhook",
      name: "Wrong address",
      events: ["job.failed"],
      config: { url: "https://203.0.113.11/hook" },
      secrets: { secret: SECRET },
    });
    await notifyJobOutcome(db, () => undefined, {
      id: "33333333-3333-4333-8333-333333333333",
      kind: "export",
      status: "failed",
      errorCode: "internal_error",
    });
    const { id } = await db
      .selectFrom("deliveries")
      .select("id")
      .where("integrationId", "=", saved.id)
      .executeTakeFirstOrThrow();
    let calls = 0;
    const attempt = async (status: number) => {
      const runtime: NotifyRuntime = {
        db,
        key: env.AUTH_ENCRYPTION_KEY,
        log: () => undefined,
        send: () => {
          calls += 1;
          return Promise.resolve({ status, body: "" });
        },
      };
      await runIntegrationDelivery(runtime, id);
      return db
        .selectFrom("deliveries")
        .select(["status", "attempts", "error"])
        .where("id", "=", id)
        .executeTakeFirstOrThrow();
    };
    expect(await attempt(500)).toEqual({
      status: "pending",
      attempts: 1,
      error: "HTTP 500",
    });
    await admin.call().admin.notify.setEnabled({
      id: saved.id,
      enabled: false,
    });
    expect(await attempt(204)).toEqual({
      status: "failed",
      attempts: 1,
      error: "Channel disabled",
    });
    expect(calls).toBe(1);
    // Nor by hand: it would be given up again.
    const again = () => admin.call().admin.retryDelivery({ deliveryId: id });
    expect(await errorCode(again())).toBe("channel_switched_off");
    await admin.call().admin.notify.setEnabled({ id: saved.id, enabled: true });
    await again();
    expect(await attempt(204)).toMatchObject({ status: "success" });
    expect(calls).toBe(2);
    await admin.call().admin.notify.delete({ id: saved.id });
  });

  it("tells a failed migration at once from a process that can, and queues it from one that cannot", async () => {
    const saved = await admin.call().admin.notify.create({
      provider: "webhook",
      name: "Upgrades",
      events: ["migration.failed"],
      config: { url: "https://203.0.113.11/hook" },
      secrets: { secret: SECRET },
    });
    const failed = new MigrationFailed(
      "0178_feeds",
      ["0177_trail"],
      new Error("relation already exists (ada@example.org)"),
    );
    const printed = vi.spyOn(console, "error").mockImplementation(() => {});
    const statuses = () =>
      db
        .selectFrom("deliveries")
        .select("status")
        .where("integrationId", "=", saved.id)
        .execute();
    try {
      // `prepare`: no key to the channels' secrets, no way out to them.
      await notifyMigrationFailure(db, failed);
      expect(await statuses()).toEqual([{ status: "pending" }]);

      // The channel hears an event once in a while: start that afresh.
      await db
        .deleteFrom("deliveries")
        .where("integrationId", "=", saved.id)
        .execute();
      const bodies: string[] = [];
      await notifyMigrationFailure(db, failed, {
        key: env.AUTH_ENCRYPTION_KEY,
        log: () => undefined,
        send: (request) => {
          bodies.push(request.body ?? "");
          return Promise.resolve({ status: 204, body: "" });
        },
      });
      expect(bodies).toHaveLength(1);
      expect(JSON.parse(bodies[0] ?? "")).toMatchObject({
        type: "migration.failed",
        fields: { code: "migration_failed", migration: "0178_feeds" },
      });
      expect(bodies[0]).not.toContain("example.org");
      expect(await statuses()).toEqual([{ status: "success" }]);
    } finally {
      printed.mockRestore();
      await admin.call().admin.notify.delete({ id: saved.id });
    }
  });

  it("pings a Healthchecks address when an administrator sends a test", async () => {
    // example.org resolves; the test never calls the network (outbound mocked).
    const ping =
      "https://example.org/ping/11111111-1111-4111-8111-111111111111";
    const saved = await admin.call().admin.notify.create({
      provider: "healthchecks",
      name: "Nightly",
      events: [],
      schedules: ["purge"],
      config: {},
      secrets: { pingUrl: ping },
    });
    expect(saved.secretsSet).toEqual(["pingUrl"]);
    expect(JSON.stringify(saved)).not.toContain(ping);
    const seen: { url?: string; method?: string } = {};
    const result = await testIntegration(
      {
        db,
        key: env.AUTH_ENCRYPTION_KEY,
        log: () => undefined,
        send: (request) => {
          seen.url = request.url;
          seen.method = request.method;
          return Promise.resolve({ status: 200, body: "OK" });
        },
      },
      saved.id,
    );
    expect(result.ok).toBe(true);
    expect(result.status).toBe(200);
    expect(seen.method).toBe("GET");
    expect(seen.url).toBe(ping);
    await admin.call().admin.notify.delete({ id: saved.id });
  });

  it("rejects a Healthchecks test when the body says the check was not found", async () => {
    const ping =
      "https://example.org/ping/22222222-2222-4222-8222-222222222222";
    const saved = await admin.call().admin.notify.create({
      provider: "healthchecks",
      name: "Missing",
      events: [],
      schedules: ["purge"],
      config: {},
      secrets: { pingUrl: ping },
    });
    const result = await testIntegration(
      {
        db,
        key: env.AUTH_ENCRYPTION_KEY,
        log: () => undefined,
        send: () => Promise.resolve({ status: 200, body: "OK (not found)" }),
      },
      saved.id,
    );
    expect(result.ok).toBe(false);
    expect(result.status).toBe(200);
    expect(result.error).toBe("HTTP 200");
    expect(JSON.stringify(result)).not.toContain(ping);
    await admin.call().admin.notify.delete({ id: saved.id });
  });

  it("needs the mail relay when an administrator tests an email channel", async () => {
    const saved = await admin.call().admin.notify.create({
      provider: "smtp",
      name: "Mail",
      events: ["job.failed"],
      schedules: [],
      config: { recipients: [`ops-${suffix}@example.org`] },
      secrets: {},
    });
    // Through the router (env is passed): no sealed SMTP on this database.
    const viaRouter = await admin.call().admin.notify.test({ id: saved.id });
    expect(viaRouter.ok).toBe(false);
    expect(viaRouter.error).toBe("Mail is not configured");
    // Without env, mailFor bails before resolveSmtp — same public answer.
    const withoutEnv = await testIntegration(
      {
        db,
        key: env.AUTH_ENCRYPTION_KEY,
        log: () => undefined,
      },
      saved.id,
    );
    expect(withoutEnv.ok).toBe(false);
    expect(withoutEnv.error).toBe("Mail is not configured");
    await admin.call().admin.notify.delete({ id: saved.id });
  });

  it("mails an email channel's addresses, without saying the mail is automatic", async () => {
    const to = `on-call-${suffix}@example.org`;
    const saved = await admin.call().admin.notify.create({
      provider: "smtp",
      name: "On call",
      events: ["job.failed"],
      schedules: [],
      config: { recipients: [to] },
      secrets: {},
    });
    const smtp = await fakeSmtp();
    try {
      const sent = await testIntegration(
        {
          db,
          env: {
            ...env,
            SMTP_HOST: "127.0.0.1",
            SMTP_PORT: smtp.port,
            SMTP_FROM: "grid@example.org",
          },
          key: env.AUTH_ENCRYPTION_KEY,
          log: () => undefined,
        },
        saved.id,
      );
      expect(sent).toMatchObject({ ok: true, error: null });
      const mail = await smtp.next(to);
      expect(mailText(mail)).toMatch(/^Subject: .*test/im);
      // The address may be an on-call tool's, which may leave such a
      // mail aside: this one goes as a person's would.
      expect(mail.data).not.toMatch(/^Auto-Submitted:/im);
    } finally {
      await smtp.close();
      await admin.call().admin.notify.delete({ id: saved.id });
    }
  });
});
