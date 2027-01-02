/**
 * Administration's pages on the instance itself, against a real database:
 * its health and usage, the load on each source, the jobs and the
 * deliveries that gave up, the alerts and who is told of them, the release
 * notice, what the operator fixed, the certificate served, and what is
 * sent to whoever helps. Each is refused to an account that does not
 * operate the instance.
 */
import { randomUUID } from "node:crypto";
import type { Database } from "@tableurdb/db";
import type { FastifyReply, FastifyRequest } from "fastify";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { alertRecipients, checkAlerts, recordBackup } from "../alerts.js";
import { giveInstanceRole } from "../auth/instance-roles.test-helpers.js";
import { BUILD } from "../build-info.js";
import { withAudit } from "../data/audit-context.js";
import type { Env } from "../env.js";
import type { FileStore } from "../files/index.js";
import { HostList } from "../host-list.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { RELEASE_FEED_URL } from "../release-check.js";
import type { TlsInfo } from "../server.js";
import { adminBench } from "./admin-bench.test-helpers.js";
import {
  enrollTotp,
  errorCode,
  signUpProved,
  TEST_IP,
  type TestBrowser,
} from "./caller.test-helpers.js";
import type { Context } from "./context.js";
import { appRouter } from "./router.js";

/** The project's release feed, as the outbound service would read it. */
const feed = vi.hoisted(() => ({
  asked: [] as string[],
  status: 200,
  body: {},
}));

vi.mock("../outbound/index.js", async (original) => ({
  ...(await original<typeof import("../outbound/index.js")>()),
  outboundFetch: () =>
    (async (input: string | URL | Request) => {
      feed.asked.push(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
      );
      return Response.json(feed.body, { status: feed.status });
    }) as typeof fetch,
}));

const PASSWORD = "correct horse battery staple";
const DAY_MS = 86_400_000;

/** A release the feed names as its latest. */
function publish(version: string): void {
  feed.status = 200;
  feed.body = {
    tag_name: `v${version}`,
    html_url: `https://releases.example.org/v${version}`,
    prerelease: false,
    draft: false,
  };
}

const [major = 0] = BUILD.version.split(".").map(Number);
const NEXT = `${String(major + 1)}.0.0`;
const AFTER = `${String(major + 1)}.1.0`;

/** Values the operator's environment holds that nothing may show. */
const SECRETS = {
  database: "db-password-4f1c",
  smtp: "smtp-password-9a2e",
  s3: "s3-secret-key-77d0",
  s3Endpoint: "endpoint-secret-31b8",
  kms: "kms-key-id-5e6a",
  metrics: "metrics-token-c4d2",
  otel: "otel-bearer-0b9f",
  proxy: "proxy-password-8d3a",
};

const SERVED: TlsInfo = {
  mode: "local",
  server: {
    fingerprint: "AA:BB:CC:DD",
    expires: "2027-03-01T00:00:00.000Z",
    names: ["grid.example.org"],
  },
  authority: {
    fingerprint: "11:22:33:44",
    expires: "2036-03-01T00:00:00.000Z",
    names: ["TableurDB local authority"],
  },
  passkeysEligible: true,
};

/** A file store that answers its check as told. */
function store(driver: "disk" | "s3", failing = false): FileStore {
  return {
    driver,
    check: () =>
      failing
        ? Promise.reject(new Error("EROFS: read-only file system, /srv/files"))
        : Promise.resolve(),
  } as unknown as FileStore;
}

let db: Database;
let close: (() => Promise<void>) | undefined;
let admin: TestBrowser;
let adminId = "";
/** An administrator who has not given the proof in this session. */
let unproved: TestBrowser;
let manager: TestBrowser;
let auditor: TestBrowser;
let person: TestBrowser;
let personId = "";
const bench = adminBench("admin_instance", PASSWORD);
const hub = {
  closeUser: () => 0,
  closeAllBut: () => 0,
  closeSession: () => 0,
};

/** The environment of an instance on an object store, behind proxies. */
const operated = () =>
  ({
    ...bench.env,
    DATABASE_URL: `postgres://grid:${SECRETS.database}@db.example.org:5432/grid`,
    STORAGE_DRIVER: "s3",
    STORAGE_PATH: "/var/lib/tableurdb/files",
    S3_ENDPOINT: `https://reader:${SECRETS.s3Endpoint}@objects.example.org:9000/files`,
    S3_REGION: "region-1",
    S3_ACCESS_KEY: "access-key-example",
    S3_SECRET_KEY: SECRETS.s3,
    S3_BUCKET: "grid-files",
    S3_SERVER_SIDE_ENCRYPTION: "aws:kms",
    S3_KMS_KEY_ID: SECRETS.kms,
    TRUSTED_PROXIES: ["192.0.2.10", "198.51.100.0/24"],
    PROXY_ALLOW_PLAINTEXT: true,
    OUTBOUND_PROXY: {
      url: new URL(`http://grid:${SECRETS.proxy}@proxy.example.org:3128`),
      except: new HostList("TABLEURDB_OUTBOUND_PROXY_EXCEPT", "*.corp.example"),
    },
    ATTACHMENT_MAX_BYTES: 10_485_760,
    SMTP_HOST: "mail.example.org",
    SMTP_PORT: 587,
    SMTP_USER: "grid",
    SMTP_PASSWORD: SECRETS.smtp,
    SMTP_FROM: "grid@example.org",
    METRICS_TOKEN: SECRETS.metrics,
    OTEL_EXPORTER_OTLP_HEADERS: `Authorization=Bearer ${SECRETS.otel}`,
  }) as unknown as Env;

/** The environment of an instance that keeps its files on disk. */
const onDisk = () =>
  ({
    ...bench.env,
    STORAGE_DRIVER: "disk",
    STORAGE_PATH: "/var/lib/tableurdb/files",
    TRUSTED_PROXIES: [],
    PROXY_ALLOW_PLAINTEXT: false,
    OUTBOUND_PROXY: null,
  }) as unknown as Env;

type Place = Partial<
  Pick<Context, "env" | "files" | "bus" | "sources" | "tls">
>;

/** Calls as `page` would, on an instance installed as `place` says. */
function callIn(page: TestBrowser, place: Place) {
  const req = {
    cookies: page.jar,
    headers: {},
    ip: TEST_IP,
    log: page.log,
  } as unknown as FastifyRequest;
  const res = {
    setCookie: (name: string, value: string) => {
      page.jar[name] = value;
    },
  } as unknown as FastifyReply;
  return appRouter.createCaller({
    db,
    bus: place.bus ?? recordingBus().bus,
    req,
    res,
    env: place.env ?? onDisk(),
    files: place.files ?? store("disk"),
    hub,
    sources: place.sources ?? {
      allows: () => false,
      allowedHosts: [],
      allowPlaintext: false,
    },
    tls: place.tls ?? (() => null),
  });
}

const prove = () => admin.call().admin.stepUp({ password: PASSWORD });

beforeAll(async () => {
  const started = await bench.start();
  ({ db, close, admin, adminId } = started);
  unproved = bench.browser();
  const unprovedId = await signUpProved(unproved, db, bench.account("second"));
  await giveInstanceRole(db, unprovedId, "administrator");
  await enrollTotp(unproved);
  manager = bench.browser();
  const managerId = await signUpProved(manager, db, bench.account("manager"));
  await giveInstanceRole(db, managerId, "source_manager");
  await enrollTotp(manager);
  auditor = bench.browser();
  const auditorId = await signUpProved(auditor, db, bench.account("auditor"));
  await enrollTotp(auditor);
  await admin.call().admin.setAuditor({ userId: auditorId, auditor: true });
  person = bench.browser();
  personId = await signUpProved(person, db, bench.account("person"));
}, 120_000);

afterAll(async () => {
  await close?.();
});

describe("health", () => {
  it("says which parts of the instance answer, and what it holds", async () => {
    const base = await admin.call().catalog.createBase({ name: "Ledger" });
    await admin.call().catalog.createTable({
      baseId: base.id,
      name: "Entries",
      columns: [{ name: "title", label: "Title", fieldType: "text" }],
    });
    const health = await callIn(admin, {
      files: store("s3"),
    }).admin.health();
    expect(health.build).toEqual(BUILD);
    expect(health.checks.database.ok).toBe(true);
    expect(health.checks.realtime).toEqual({
      ok: true,
      ms: 0,
      detail: "listening",
    });
    expect(health.checks.storage).toMatchObject({ ok: true, detail: "s3" });
    // The erased account is a row of its own, and no one's.
    expect(health.counts).toMatchObject({ users: 5, bases: 1, tables: 1 });
  });

  it("tells a store that cannot be written and a bus that reconnects, without their words", async () => {
    const health = await callIn(admin, {
      files: store("disk", true),
      bus: { ...recordingBus().bus, listening: () => false },
    }).admin.health();
    expect(health.checks.storage).toMatchObject({
      ok: false,
      detail: "disk: Error",
    });
    expect(health.checks.realtime).toEqual({
      ok: false,
      ms: 0,
      detail: "reconnecting",
    });
    expect(JSON.stringify(health)).not.toContain("/srv/files");
  });

  it("says when another database uses the files' store", async () => {
    const shared = async () =>
      (await callIn(admin, {}).admin.health()).storageShared;
    expect(await shared()).toBe(false);
    const signed = (value: boolean) =>
      JSON.stringify({
        mark: "marks/00000000-0000-4000-8000-000000000001",
        aloneSince: new Date().toISOString(),
        shared: value,
      });
    await db
      .insertInto("instanceSettings")
      .values({ key: "fileStoreMark", value: signed(true) })
      .execute();
    expect(await shared()).toBe(true);
    await db
      .updateTable("instanceSettings")
      .set({ value: signed(false) })
      .where("key", "=", "fileStoreMark")
      .execute();
    expect(await shared()).toBe(false);
  });

  it("is read by an auditor, and refused to whoever does not operate the instance", async () => {
    expect((await callIn(auditor, {}).admin.health()).checks.database.ok).toBe(
      true,
    );
    expect(await errorCode(callIn(manager, {}).admin.health())).toBe(
      "access_denied",
    );
    expect(await errorCode(callIn(person, {}).admin.health())).toBe(
      "access_denied",
    );
  });
});

describe("usage", () => {
  it("counts the accounts and bases, with today's point kept once", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const first = await admin.call().admin.usage();
    expect(first.current).toMatchObject({ accountsTotal: 5, basesTotal: 1 });
    expect(first.trend).toEqual([
      expect.objectContaining({
        day: today,
        accountsTotal: 5,
        basesTotal: 1,
      }),
    ]);
    await signUpProved(bench.browser(), db, bench.account("newcomer"));
    const again = await admin.call().admin.usage();
    expect(again.current.accountsTotal).toBe(6);
    expect(again.trend).toEqual([
      expect.objectContaining({ day: today, accountsTotal: 6 }),
    ]);
  });

  it("is refused to whoever does not operate the instance", async () => {
    expect(await errorCode(manager.call().admin.usage())).toBe("access_denied");
    expect(await errorCode(person.call().admin.usage())).toBe("access_denied");
  });
});

describe("the load on each source", () => {
  let busy = "";

  /** A source as a declared one is kept, its password sealed elsewhere. */
  const declare = (name: string) =>
    withAudit(db, { userId: adminId, source: "test" }, (tx) =>
      tx
        .insertInto("sources")
        .values({
          name,
          engine: "postgres",
          host: "db.example.org",
          port: 5432,
          database: "erp",
          username: "reader",
          passwordCiphertext: Buffer.alloc(16),
          passwordNonce: Buffer.alloc(12),
          createdBy: adminId,
        })
        .returning("id")
        .executeTakeFirstOrThrow(),
    );

  beforeAll(async () => {
    busy = (await declare("Busy")).id;
    await declare("Quiet");
    const minute = (ago: number) => {
      const at = new Date(Date.now() - ago);
      at.setUTCSeconds(0, 0);
      return at;
    };
    await db
      .insertInto("sourceLoadMinute")
      .values([
        {
          sourceId: busy,
          minute: minute(0),
          kind: "read",
          ops: 4,
          errors: 1,
          timeouts: 0,
          slow: 1,
          totalMs: "1500",
        },
        {
          sourceId: busy,
          minute: minute(3 * DAY_MS),
          kind: "read",
          ops: 6,
          errors: 0,
          timeouts: 2,
          slow: 0,
          totalMs: "900",
        },
      ])
      .execute();
  });

  it("sums each source's operations over the days asked, a source without any left out", async () => {
    const day = await admin.call().admin.sourceLoad({ sinceDays: 1 });
    expect(day.sinceDays).toBe(1);
    expect(day.sources).toEqual([
      {
        sourceId: busy,
        name: "Busy",
        engine: "postgres",
        ops: 4,
        errors: 1,
        timeouts: 0,
        slow: 1,
        totalMs: 1500,
      },
    ]);
    // A week unless asked otherwise.
    const week = await admin.call().admin.sourceLoad();
    expect(week.sinceDays).toBe(7);
    expect(week.sources).toEqual([
      expect.objectContaining({
        sourceId: busy,
        ops: 10,
        errors: 1,
        timeouts: 2,
        totalMs: 2400,
      }),
    ]);
  });

  it("refuses a window it does not keep, and whoever does not operate the instance", async () => {
    expect(
      await errorCode(
        admin.call().admin.sourceLoad({ sinceDays: 2 as unknown as 1 }),
      ),
    ).toBe("BAD_REQUEST");
    // Managing sources is not reading the instance's load.
    expect(await errorCode(manager.call().admin.sourceLoad())).toBe(
      "access_denied",
    );
  });
});

describe("jobs", () => {
  const job = (status: "queued" | "running" | "failed", input: object = {}) =>
    db
      .insertInto("jobs")
      .values({ kind: "export", userId: personId, status, input })
      .returning("id")
      .executeTakeFirstOrThrow()
      .then((row) => row.id);
  const stateOf = (id: string) =>
    db
      .selectFrom("jobs")
      .select(["status", "cancelRequested", "finishedAt", "input"])
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
  let queued = "";
  let running = "";
  let failed = "";

  beforeAll(async () => {
    queued = await job("queued", { tableId: randomUUID(), token: "sealed" });
    running = await job("running");
    failed = await job("failed");
  });

  it("lists every person's jobs, by status, with whose they are", async () => {
    const all = await admin.call().admin.jobs({});
    expect(all.total).toBe(3);
    expect(all.jobs.map((item) => item.id).sort()).toEqual(
      [queued, running, failed].sort(),
    );
    const waiting = await admin.call().admin.jobs({ status: "queued" });
    expect(waiting).toEqual({
      total: 1,
      jobs: [
        expect.objectContaining({
          id: queued,
          status: "queued",
          userName: "person",
        }),
      ],
    });
    const page = await admin.call().admin.jobs({ limit: 1, offset: 1 });
    expect(page.total).toBe(3);
    expect(page.jobs).toHaveLength(1);
  });

  it("says of a job what its page shows, and nothing of what it read, wrote or refused", async () => {
    const secret = "someone@example.org";
    const { id } = await db
      .insertInto("jobs")
      .values({
        kind: "import",
        userId: personId,
        status: "failed",
        progressDone: 1,
        progressTotal: 2,
        errorCode: "import_row",
        errorDetail: "2",
        error: "A row was refused",
        input: { filter: secret, fileName: `${secret}.csv` },
        result: {
          inserted: 1,
          failures: [{ key: secret, column: "Email", value: secret }],
        },
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    try {
      const { jobs } = await admin.call().admin.jobs({});
      expect(jobs.find((item) => item.id === id)).toEqual({
        id,
        kind: "import",
        status: "failed",
        done: 1,
        total: 2,
        error: "A row was refused",
        reason: { code: "import_row", detail: "2" },
        tableName: null,
        userName: "person",
        createdAt: expect.any(String) as string,
      });
      expect(JSON.stringify(jobs)).not.toContain(secret);
    } finally {
      await db.deleteFrom("jobs").where("id", "=", id).execute();
    }
  });

  it("is refused to whoever does not operate the instance, the job left as it was", async () => {
    expect(await errorCode(manager.call().admin.jobs({}))).toBe(
      "access_denied",
    );
    expect(
      await errorCode(manager.call().admin.cancelJob({ jobId: queued })),
    ).toBe("access_denied");
    // A person stops their own jobs from their own page.
    expect(
      await errorCode(person.call().admin.cancelJob({ jobId: queued })),
    ).toBe("access_denied");
    expect((await stateOf(queued)).status).toBe("queued");
  });

  it("stops a queued job at once, and what it carried to sign in goes with it", async () => {
    expect(await admin.call().admin.cancelJob({ jobId: queued })).toEqual({
      ok: true,
    });
    const stopped = await stateOf(queued);
    expect(stopped.status).toBe("cancelled");
    expect(stopped.finishedAt).not.toBeNull();
    expect(stopped.input).not.toHaveProperty("token");
    expect(
      (await admin.call().admin.jobs({ status: "cancelled" })).jobs.map(
        (item) => item.id,
      ),
    ).toEqual([queued]);
  });

  it("asks a running job to stop, and leaves it to end its step", async () => {
    await admin.call().admin.cancelJob({ jobId: running });
    expect(await stateOf(running)).toMatchObject({
      status: "running",
      cancelRequested: true,
    });
  });

  it("has nothing to stop in a job that ended, or one that is not there", async () => {
    expect(
      await errorCode(admin.call().admin.cancelJob({ jobId: failed })),
    ).toBe("unknown_job");
    expect(
      await errorCode(admin.call().admin.cancelJob({ jobId: queued })),
    ).toBe("unknown_job");
    expect(
      await errorCode(admin.call().admin.cancelJob({ jobId: randomUUID() })),
    ).toBe("unknown_job");
    expect(
      await errorCode(admin.call().admin.cancelJob({ jobId: "export-1" })),
    ).toBe("BAD_REQUEST");
  });
});

describe("deliveries that gave up", () => {
  let retryable = "";
  let spent = "";
  const stateOf = (id: string) =>
    db
      .selectFrom("deliveries")
      .select(["status", "attempts", "finishedAt"])
      .where("id", "=", id)
      .executeTakeFirstOrThrow();

  beforeAll(async () => {
    const base = await admin.call().catalog.createBase({ name: "Orders" });
    const table = await admin.call().catalog.createTable({
      baseId: base.id,
      name: "Invoices",
      columns: [{ name: "ref", label: "Ref", fieldType: "text" }],
    });
    // Made beside the API: saving one resolves its address, and this
    // bench has no network.
    const webhookId = await withAudit(
      db,
      { userId: adminId, tableId: table.id, source: "web" },
      async (tx) =>
        (
          await tx
            .insertInto("webhooks")
            .values({
              tableId: table.id,
              createdBy: adminId,
              kind: "http",
              name: "Ledger feed",
              target: "https://hooks.example.org/in/k-81f3?token=t-2c7e",
              events: ["insert"],
              secretCiphertext: Buffer.alloc(16),
              secretNonce: Buffer.alloc(12),
            })
            .returning("id")
            .executeTakeFirstOrThrow()
        ).id,
    );
    const delivery = (values: {
      status: "failed" | "success";
      payload: object | null;
      hoursAgo: number;
    }) =>
      db
        .insertInto("deliveries")
        .values({
          webhookId,
          event: "insert",
          status: values.status,
          payload: values.payload,
          attempts: 5,
          error: values.status === "failed" ? "HTTP 503" : null,
          createdAt: new Date(Date.now() - values.hoursAgo * 3_600_000),
          finishedAt: new Date(),
        })
        .returning("id")
        .executeTakeFirstOrThrow()
        .then((row) => row.id);
    retryable = await delivery({
      status: "failed",
      payload: { ref: "A-1" },
      hoursAgo: 1,
    });
    // What it sent is no longer kept.
    spent = await delivery({ status: "failed", payload: null, hoursAgo: 2 });
    await delivery({ status: "success", payload: null, hoursAgo: 3 });
  });

  it("lists them newest first, with the host they call and never the rest of the address", async () => {
    const failed = await admin.call().admin.failedDeliveries({});
    expect(failed).toEqual({
      total: 2,
      deliveries: [
        expect.objectContaining({
          id: retryable,
          origin: "webhook",
          error: "HTTP 503",
          retryable: true,
          name: "Ledger feed",
          context: "Invoices",
          host: "hooks.example.org",
        }),
        expect.objectContaining({ id: spent, retryable: false }),
      ],
    });
    expect(JSON.stringify(failed)).not.toMatch(/k-81f3|t-2c7e/);
    expect(
      await admin.call().admin.failedDeliveries({ origin: "integration" }),
    ).toEqual({ total: 0, deliveries: [] });
    const second = await admin
      .call()
      .admin.failedDeliveries({ limit: 1, offset: 1 });
    expect(second.deliveries.map((item) => item.id)).toEqual([spent]);
  });

  it("asks an administrator for the proof before sending one again", async () => {
    expect(
      await errorCode(
        unproved.call().admin.retryDelivery({ deliveryId: retryable }),
      ),
    ).toBe("step_up_required");
    expect(
      await errorCode(
        manager.call().admin.retryDelivery({ deliveryId: retryable }),
      ),
    ).toBe("access_denied");
    expect(await errorCode(manager.call().admin.failedDeliveries({}))).toBe(
      "access_denied",
    );
    expect((await stateOf(retryable)).status).toBe("failed");
  });

  it("sends one again from its first attempt", async () => {
    await prove();
    expect(
      await admin.call().admin.retryDelivery({ deliveryId: retryable }),
    ).toEqual({ ok: true });
    expect(await stateOf(retryable)).toEqual({
      status: "pending",
      attempts: 0,
      finishedAt: null,
    });
    const { rows } = await sql<{ key: string }>`
      select key from graphile_worker._private_jobs
       where key = ${`delivery:${retryable}:0`}
    `.execute(db);
    expect(rows).toHaveLength(1);
    expect(
      (await admin.call().admin.failedDeliveries({})).deliveries.map(
        (item) => item.id,
      ),
    ).toEqual([spent]);
  });

  it("has nothing to send again once what it sent is gone, or while it is pending", async () => {
    for (const deliveryId of [spent, retryable, randomUUID()]) {
      expect(
        await errorCode(admin.call().admin.retryDelivery({ deliveryId })),
      ).toBe("invalid_delivery");
    }
  });
});

describe("alerts", () => {
  const deps = () => ({
    db,
    files: store("s3"),
    certificateExpires: () => null,
    indexesWaiting: () => Promise.resolve(0),
    env: bench.env,
    log: () => undefined,
  });

  it("shows the backups reported and the alerts the scheduled check opened", async () => {
    expect(await admin.call().admin.alerts()).toEqual({ alerts: [] });
    expect((await admin.call().admin.backups()).runs).toEqual([]);
    await recordBackup(db, {
      startedAt: new Date(Date.now() - 600_000),
      succeeded: false,
      bytes: null,
      encrypted: true,
      name: "nightly",
    });
    await checkAlerts(deps());
    const shown = await admin.call().admin.alerts();
    expect((await auditor.call().admin.backups()).runs).toEqual([
      expect.objectContaining({
        name: "nightly",
        succeeded: false,
        encrypted: true,
        origin: "script",
        failure: null,
      }),
    ]);
    expect(await errorCode(manager.call().admin.backups())).toBe(
      "access_denied",
    );
    expect(shown.alerts.map((alert) => alert.kind).sort()).toEqual([
      "backup_failed",
      "backup_late",
    ]);
    // An auditor reads them; whoever does not operate the instance does not.
    expect((await auditor.call().admin.alerts()).alerts).toHaveLength(2);
    expect(await errorCode(manager.call().admin.alerts())).toBe(
      "access_denied",
    );
    expect(await errorCode(person.call().admin.alerts())).toBe("access_denied");
  });

  it("asks the backup service for one, from whoever operates the instance", async () => {
    expect(await errorCode(admin.call().admin.backUpNow())).toBe(
      "backup_service_away",
    );
    await db.updateTable("backupService").set({ seenAt: new Date() }).execute();
    for (const other of [auditor, manager, person]) {
      expect(await errorCode(other.call().admin.backUpNow())).toBe(
        "access_denied",
      );
    }
    expect((await admin.call().admin.backups()).service.asked).toBe(false);
    await admin.call().admin.backUpNow();
    expect((await admin.call().admin.backups()).service).toMatchObject({
      up: true,
      asked: true,
    });
  });

  it("spares an administrator the kinds they turn off, and no one else", async () => {
    const told = async (kind: "backup_late" | "backup_failed") =>
      (await alertRecipients(db, kind)).map((row) => row.email);
    const own = bench.account("admin").email;
    const other = bench.account("second").email;
    expect(await admin.call().admin.alertChoices.get()).toEqual({
      spared: [],
    });
    expect(
      await admin
        .call()
        .admin.alertChoices.set({ kind: "backup_late", receive: false }),
    ).toEqual({ ok: true });
    expect(await admin.call().admin.alertChoices.get()).toEqual({
      spared: ["backup_late"],
    });
    expect(await told("backup_late")).toEqual([other]);
    expect((await told("backup_failed")).sort()).toEqual([own, other].sort());
    expect(await unproved.call().admin.alertChoices.get()).toEqual({
      spared: [],
    });
    // Spared the mail, the alert stays shown.
    expect(
      (await admin.call().admin.alerts()).alerts.map((alert) => alert.kind),
    ).toContain("backup_late");
    await admin
      .call()
      .admin.alertChoices.set({ kind: "backup_late", receive: true });
    expect(await admin.call().admin.alertChoices.get()).toEqual({
      spared: [],
    });
    expect((await told("backup_late")).sort()).toEqual([own, other].sort());
  });

  it("is each administrator's own choice, asked without the proof", async () => {
    await unproved
      .call()
      .admin.alertChoices.set({ kind: "failures", receive: false });
    expect(await unproved.call().admin.alertChoices.get()).toEqual({
      spared: ["failures"],
    });
    expect(await admin.call().admin.alertChoices.get()).toEqual({
      spared: [],
    });
  });

  it("refuses a kind it does not know, and whoever does not operate the instance", async () => {
    expect(
      await errorCode(
        admin.call().admin.alertChoices.set({
          kind: "disk_full" as unknown as "failures",
          receive: false,
        }),
      ),
    ).toBe("BAD_REQUEST");
    expect(await errorCode(manager.call().admin.alertChoices.get())).toBe(
      "access_denied",
    );
    expect(
      await errorCode(
        manager
          .call()
          .admin.alertChoices.set({ kind: "failures", receive: false }),
      ),
    ).toBe("access_denied");
    expect(
      await errorCode(
        auditor
          .call()
          .admin.alertChoices.set({ kind: "failures", receive: false }),
      ),
    ).toBe("access_denied");
  });
});

describe("the release notice", () => {
  it("asks nothing while the administrators have not turned the check on", async () => {
    publish(NEXT);
    expect(await errorCode(admin.call().admin.checkRelease())).toBe(
      "release_check_disabled",
    );
    expect(feed.asked).toEqual([]);
    expect(await admin.call().admin.releaseStatus()).toEqual({
      status: null,
      notify: false,
    });
    expect(await errorCode(admin.call().admin.dismissRelease())).toBe(
      "not_found",
    );
  });

  it("tells of a newer release from the project's own feed, until it is put away", async () => {
    await prove();
    await admin.call().admin.updateSettings({ releaseCheck: true });
    publish(NEXT);
    expect(await admin.call().admin.checkRelease()).toMatchObject({
      current: BUILD.version,
      latest: NEXT,
      newer: true,
      url: `https://releases.example.org/v${NEXT}`,
      dismissedVersion: null,
      notify: true,
    });
    expect(feed.asked).toEqual([RELEASE_FEED_URL]);
    expect(await admin.call().admin.releaseStatus()).toMatchObject({
      status: { latest: NEXT, newer: true },
      notify: true,
    });
    expect(await admin.call().admin.dismissRelease()).toMatchObject({
      latest: NEXT,
      dismissedVersion: NEXT,
      notify: false,
    });
    expect((await admin.call().admin.releaseStatus()).notify).toBe(false);
    // The same release found again stays put away; a newer one does not.
    expect((await admin.call().admin.checkRelease()).notify).toBe(false);
    publish(AFTER);
    expect(await admin.call().admin.checkRelease()).toMatchObject({
      latest: AFTER,
      dismissedVersion: null,
      notify: true,
    });
  });

  it("keeps the last check when the feed cannot be read", async () => {
    feed.status = 503;
    feed.body = { message: "unavailable" };
    expect(await errorCode(admin.call().admin.checkRelease())).toBe(
      "release_check_failed",
    );
    expect(await admin.call().admin.releaseStatus()).toMatchObject({
      status: { latest: AFTER },
      notify: true,
    });
  });

  it("has nothing to put away when this version is the latest", async () => {
    publish(BUILD.version);
    expect(await admin.call().admin.checkRelease()).toMatchObject({
      latest: BUILD.version,
      newer: false,
      notify: false,
    });
    expect(await errorCode(admin.call().admin.dismissRelease())).toBe(
      "not_found",
    );
  });

  it("is read by an auditor, and asked or put away only by whoever operates the instance", async () => {
    const asked = feed.asked.length;
    expect((await auditor.call().admin.releaseStatus()).status).toMatchObject({
      latest: BUILD.version,
    });
    for (const page of [auditor, manager, person]) {
      expect(await errorCode(page.call().admin.checkRelease())).toBe(
        "access_denied",
      );
      expect(await errorCode(page.call().admin.dismissRelease())).toBe(
        "access_denied",
      );
    }
    expect(await errorCode(manager.call().admin.releaseStatus())).toBe(
      "access_denied",
    );
    expect(feed.asked).toHaveLength(asked);
  });
});

describe("what the operator fixed, and the certificate", () => {
  it("shows where files are kept and whose word is taken, never a key or a password", async () => {
    expect(
      await callIn(admin, { env: operated() }).admin.operatorSettings(),
    ).toEqual({
      publicUrl: "https://grid.example.org",
      storage: {
        driver: "s3",
        bucket: "grid-files",
        endpointHost: "objects.example.org:9000",
        region: "region-1",
        encryption: "aws:kms",
      },
      trustedProxies: ["192.0.2.10", "198.51.100.0/24"],
      proxyPlaintext: true,
      outboundProxy: {
        host: "proxy.example.org:3128",
        except: ["*.corp.example"],
      },
      attachmentMaxBytes: 10_485_760,
    });
    expect(
      await callIn(admin, { env: onDisk() }).admin.operatorSettings(),
    ).toEqual({
      publicUrl: "https://grid.example.org",
      storage: { driver: "disk", path: "/var/lib/tableurdb/files" },
      trustedProxies: [],
      proxyPlaintext: false,
      outboundProxy: null,
      attachmentMaxBytes: null,
    });
  });

  it("shows the certificate served and the authority to install, or nothing without one", async () => {
    expect(await callIn(admin, { tls: () => SERVED }).admin.tls()).toEqual(
      SERVED,
    );
    expect(await admin.call().admin.tls()).toBeNull();
  });

  it("is refused to whoever holds no part of it", async () => {
    for (const page of [manager, person]) {
      expect(await errorCode(callIn(page, {}).admin.operatorSettings())).toBe(
        "access_denied",
      );
      expect(
        await errorCode(callIn(page, { tls: () => SERVED }).admin.tls()),
      ).toBe("access_denied");
    }
  });
});

describe("the support bundle", () => {
  const place = (): Place => ({
    env: operated(),
    files: store("s3"),
    tls: () => SERVED,
    sources: {
      allows: (host) => host === "db.example.org",
      allowedHosts: ["db.example.org"],
      allowPlaintext: false,
    },
  });

  it("gathers health and how the instance is set up, without an address nor a secret the settings hold", async () => {
    const channel = await db
      .insertInto("instanceIntegrations")
      .values({
        provider: "ntfy",
        name: "ops.corp.example",
        lastError: "HTTP 500",
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const bundle = await callIn(admin, place()).admin.supportBundle();
    await db
      .deleteFrom("instanceIntegrations")
      .where("id", "=", channel.id)
      .execute();
    expect(bundle.health.integrationErrors).toEqual([
      {
        id: channel.id,
        provider: "ntfy",
        lastError: "HTTP 500",
        lastDeliveryAt: null,
      },
    ]);
    expect(bundle.runtime).toMatchObject({
      https: true,
      storage: "s3",
      trustedProxies: 2,
      proxyPlaintext: true,
      outboundProxy: true,
      smtp: true,
      oidc: false,
      saml: false,
      siem: false,
      syslog: false,
      sourceHosts: 1,
    });
    expect(bundle.health.counts.users).toBeGreaterThan(0);
    expect(bundle.tls).toEqual({
      mode: "local",
      expires: SERVED.server.expires,
    });
    const written = JSON.stringify(bundle);
    for (const secret of Object.values(SECRETS)) {
      expect(written).not.toContain(secret);
    }
    expect(written).not.toContain("access-key-example");
    for (const address of [
      "example.org",
      "corp.example",
      "192.0.2.10",
      "198.51.100.0",
    ]) {
      expect(written).not.toContain(address);
    }
  });

  it("is refused to whoever does not operate the instance", async () => {
    for (const page of [manager, person]) {
      expect(await errorCode(callIn(page, place()).admin.supportBundle())).toBe(
        "access_denied",
      );
    }
  });
});
