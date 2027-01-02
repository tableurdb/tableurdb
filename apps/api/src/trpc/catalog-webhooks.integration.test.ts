/**
 * A table's webhooks through the real router on a migrated database, sent
 * by mail to a server on the loopback: a test sent and kept among its
 * deliveries, a failed delivery tried again, and a webhook deleted, each
 * by who manages the table's webhooks only.
 */
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { keyRing } from "../auth/key-ring.js";
import type { Env } from "../env.js";
import { fakeSmtp } from "../mail.test-helpers.js";
import { runDelivery } from "../outbound/deliveries.js";
import { webhookDestination } from "../webhooks.js";
import { type BaseWorld, baseWorld } from "./base-world.test-helpers.js";
import {
  browserFactory,
  errorCode,
  signedInBrowser,
  signUpProved,
  type TestBrowser,
} from "./caller.test-helpers.js";

const NOWHERE = "00000000-0000-4000-8000-000000000001";

describe("a table's webhooks", () => {
  let world: BaseWorld;
  let smtp: Awaited<ReturnType<typeof fakeSmtp>>;
  let owner: TestBrowser;
  let stranger: TestBrowser;
  let tableId = "";
  const suffix = randomBytes(6).toString("hex");
  const env = {
    AUTH_ENCRYPTION_KEY: keyRing(randomBytes(32)),
    PUBLIC_URL: "https://grid.example.org",
    SMTP_FROM: "grid@example.org",
  } as unknown as Env & { SMTP_HOST?: string; SMTP_PORT?: number };
  const mailOn = () => {
    env.SMTP_HOST = "127.0.0.1";
    env.SMTP_PORT = smtp.port;
  };
  const mailOff = () => {
    delete env.SMTP_HOST;
    delete env.SMTP_PORT;
  };

  /** A webhook that mails each event to its own address. */
  let made = 0;
  async function hook() {
    made += 1;
    const target = `hook-${String(made)}-${suffix}@example.org`;
    const { id } = await owner.call().catalog.createWebhook({
      tableId,
      kind: "smtp",
      target,
      events: ["insert"],
      name: `Hook ${String(made)}`,
    });
    return { id, target };
  }

  const deliveriesOf = async (webhookId: string) =>
    (await owner.call().catalog.webhookDeliveries({ webhookId })).deliveries;

  beforeAll(async () => {
    world = await baseWorld("catalog_webhooks", "Orders");
    smtp = await fakeSmtp();
    const browsers = browserFactory({
      db: () => world.db,
      env,
      hub: { closeUser: () => 0, closeAllBut: () => 0, closeSession: () => 0 },
    });
    owner = await signedInBrowser(browsers, world.db, world.ownerId);
    stranger = browsers();
    await signUpProved(stranger, world.db, {
      email: `stranger-${suffix}@example.org`,
      displayName: "Sam Stranger",
      password: "correct horse battery staple",
    });
    tableId = (
      await owner.call().catalog.createTable({
        baseId: world.baseId,
        name: "Orders",
        columns: [{ name: "ref", label: "Ref", fieldType: "text" }],
      })
    ).id;
  }, 120_000);

  afterAll(async () => {
    await smtp.close();
    await world.close();
  });

  describe("a test sent", () => {
    it("reaches the hook's address and is kept among its deliveries", async () => {
      const { id, target } = await hook();
      mailOn();
      expect(await owner.call().catalog.testWebhook({ webhookId: id })).toEqual(
        { ok: true, status: 250, error: null, withRow: false },
      );
      const mail = await smtp.next(target);
      expect(mail.data).toContain('"event": "test"');
      // For a program to read: some leave aside a mail said automatic.
      expect(mail.data).not.toMatch(/^Auto-Submitted:/im);
      expect(await deliveriesOf(id)).toEqual([
        expect.objectContaining({
          event: "test",
          status: "success",
          responseStatus: 250,
          attempts: 1,
          retryable: false,
          error: null,
        }),
      ]);
    });

    it("says why it failed, and keeps what it sent to be tried again", async () => {
      const { id } = await hook();
      mailOff();
      expect(await owner.call().catalog.testWebhook({ webhookId: id })).toEqual(
        {
          ok: false,
          status: null,
          error: "Mail is not configured",
          withRow: false,
        },
      );
      expect(await deliveriesOf(id)).toEqual([
        expect.objectContaining({
          event: "test",
          status: "failed",
          error: "Mail is not configured",
          retryable: true,
        }),
      ]);
    });

    it("is sent by nobody who may not manage the table's webhooks, and a stranger is told no such webhook exists", async () => {
      const { id, target } = await hook();
      mailOn();
      expect(
        await errorCode(
          world.viewer.call().catalog.testWebhook({ webhookId: id }),
        ),
      ).toBe("access_denied");
      for (const webhookId of [id, NOWHERE]) {
        expect(
          await errorCode(stranger.call().catalog.testWebhook({ webhookId })),
        ).toBe("unknown_webhook");
      }
      expect(await deliveriesOf(id)).toEqual([]);
      expect(smtp.received.filter((mail) => mail.to.includes(target))).toEqual(
        [],
      );
    });
  });

  it("gives another secret to nobody who may not manage the table's webhooks, nor stops one, and a stranger is told no such webhook exists", async () => {
    const { id: webhookId } = await owner.call().catalog.createWebhook({
      tableId,
      kind: "http",
      target: "https://1.1.1.1/hook",
      events: ["insert"],
    });
    const renew = (who: TestBrowser, id: string) =>
      who.call().catalog.renewWebhookSecret({ webhookId: id });
    const stop = (who: TestBrowser, id: string) =>
      who.call().catalog.stopFormerSecrets({ webhookId: id });
    for (const ask of [renew, stop]) {
      expect(await errorCode(ask(world.viewer, webhookId))).toBe(
        "access_denied",
      );
      for (const id of [webhookId, NOWHERE]) {
        expect(await errorCode(ask(stranger, id))).toBe("unknown_webhook");
      }
    }
    expect((await renew(owner, webhookId)).secret).toMatch(/^whsec_/);
    const until = async () => {
      const { webhooks } = await owner.call().catalog.webhooks({ tableId });
      return webhooks.find(({ id }) => id === webhookId)?.formerSignsUntil;
    };
    // Unless it is asked for, the one before signs nothing more.
    expect(await until()).toBeNull();
    await owner
      .call()
      .catalog.renewWebhookSecret({ webhookId, keptHours: 168 });
    expect(await until()).toBeInstanceOf(Date);
    expect(await errorCode(stop(owner, webhookId))).toBe("ok");
    expect(await until()).toBeNull();
  });

  describe("its deliveries", () => {
    it("are listed newest first, as many as asked", async () => {
      const { id } = await hook();
      mailOff();
      await owner.call().catalog.testWebhook({ webhookId: id });
      mailOn();
      await owner.call().catalog.testWebhook({ webhookId: id });
      expect((await deliveriesOf(id)).map((item) => item.status)).toEqual([
        "success",
        "failed",
      ]);
      const { deliveries } = await owner
        .call()
        .catalog.webhookDeliveries({ webhookId: id, limit: 1 });
      expect(deliveries.map((item) => item.status)).toEqual(["success"]);
    });

    it("are listed to nobody who may not manage the table's webhooks, and a stranger is told no such webhook exists", async () => {
      const { id } = await hook();
      expect(
        await errorCode(
          world.viewer.call().catalog.webhookDeliveries({ webhookId: id }),
        ),
      ).toBe("access_denied");
      for (const webhookId of [id, NOWHERE]) {
        expect(
          await errorCode(
            stranger.call().catalog.webhookDeliveries({ webhookId }),
          ),
        ).toBe("unknown_webhook");
      }
    });
  });

  describe("a failed delivery tried again", () => {
    it("waits to be sent again, and is sent once the mail server answers", async () => {
      const { id, target } = await hook();
      mailOff();
      await owner.call().catalog.testWebhook({ webhookId: id });
      const [failed] = await deliveriesOf(id);
      if (!failed) throw new Error("no delivery");
      expect(
        await owner.call().catalog.retryDelivery({ deliveryId: failed.id }),
      ).toEqual({ ok: true });
      expect(await deliveriesOf(id)).toEqual([
        expect.objectContaining({
          id: failed.id,
          status: "pending",
          attempts: 0,
          finishedAt: null,
        }),
      ]);
      mailOn();
      await runDelivery(
        world.db,
        {
          webhook: webhookDestination({
            db: world.db,
            key: env.AUTH_ENCRYPTION_KEY,
            smtp: {
              SMTP_HOST: "127.0.0.1",
              SMTP_PORT: smtp.port,
              SMTP_FROM: "grid@example.org",
            },
            log: () => undefined,
          }),
        },
        failed.id,
      );
      expect((await smtp.next(target)).data).toContain('"event": "test"');
      expect(await deliveriesOf(id)).toEqual([
        expect.objectContaining({ id: failed.id, status: "success" }),
      ]);
    });

    it("is refused for a delivery that did not fail", async () => {
      const { id } = await hook();
      mailOn();
      await owner.call().catalog.testWebhook({ webhookId: id });
      const [sent] = await deliveriesOf(id);
      if (!sent) throw new Error("no delivery");
      expect(
        await errorCode(
          owner.call().catalog.retryDelivery({ deliveryId: sent.id }),
        ),
      ).toBe("invalid_delivery");
    });

    it("is refused to who may not manage the table's webhooks, and a stranger is told no such delivery exists", async () => {
      const { id } = await hook();
      mailOff();
      await owner.call().catalog.testWebhook({ webhookId: id });
      const [failed] = await deliveriesOf(id);
      if (!failed) throw new Error("no delivery");
      expect(
        await errorCode(
          world.viewer.call().catalog.retryDelivery({ deliveryId: failed.id }),
        ),
      ).toBe("access_denied");
      for (const deliveryId of [failed.id, NOWHERE]) {
        expect(
          await errorCode(
            stranger.call().catalog.retryDelivery({ deliveryId }),
          ),
        ).toBe("unknown_webhook");
      }
      expect((await deliveriesOf(id))[0]?.status).toBe("failed");
    });
  });

  describe("all that failed sent again together", () => {
    const failures = async (webhookId: string, count: number) => {
      const added = await world.db
        .insertInto("deliveries")
        .values(
          Array.from({ length: count }, () => ({
            webhookId,
            event: "insert",
            status: "failed" as const,
            attempts: 8,
            error: "HTTP 503",
            payload: { id: "event", event: "insert" },
          })),
        )
        .returning("id")
        .execute();
      return added.map(({ id }) => id);
    };
    const listed = async (webhookId: string) =>
      (await owner.call().catalog.webhooks({ tableId })).webhooks.find(
        ({ id }) => id === webhookId,
      );
    const failedOf = async (webhookId: string) =>
      (await listed(webhookId))?.failed;

    it("is counted on the webhook and in its log, then waits to be sent", async () => {
      const { id } = await hook();
      expect(await failedOf(id)).toBe(0);
      await failures(id, 3);
      expect(await failedOf(id)).toBe(3);
      mailOff();
      // A test that failed is not one of them, in the list as in the count.
      await owner.call().catalog.testWebhook({ webhookId: id });
      mailOn();
      const log = await owner
        .call()
        .catalog.webhookDeliveries({ webhookId: id, failed: true });
      expect(log.deliveries.map(({ status }) => status)).toEqual([
        "failed",
        "failed",
        "failed",
      ]);
      expect(log.givenUp).toEqual([
        { days: 2, count: 3 },
        { days: 7, count: 3 },
        { days: 30, count: 3 },
      ]);
      expect(
        await owner.call().catalog.retryDeliveries({ webhookId: id, days: 2 }),
      ).toEqual({ queued: 3 });
      expect(await listed(id)).toMatchObject({ failed: 0, waiting: 3 });
      const { deliveries } = await owner
        .call()
        .catalog.webhookDeliveries({ webhookId: id });
      expect(deliveries.map(({ inLine }) => inLine)).toEqual([
        false,
        true,
        true,
        true,
      ]);
    });

    it("is refused while the webhook is off, one or all, and nothing is given up again", async () => {
      const { id } = await hook();
      const [first = ""] = await failures(id, 2);
      await owner
        .call()
        .catalog.updateWebhook({ webhookId: id, active: false });
      const { catalog } = owner.call();
      expect([
        await errorCode(catalog.retryDeliveries({ webhookId: id, days: 30 })),
        await errorCode(catalog.retryDelivery({ deliveryId: first })),
      ]).toEqual(["webhook_switched_off", "webhook_switched_off"]);
      expect(await failedOf(id)).toBe(2);
    });

    it("is refused to who may not manage the table's webhooks, and a stranger is told no such webhook exists", async () => {
      const { id } = await hook();
      await failures(id, 1);
      expect(
        await errorCode(
          world.viewer
            .call()
            .catalog.retryDeliveries({ webhookId: id, days: 30 }),
        ),
      ).toBe("access_denied");
      for (const webhookId of [id, NOWHERE]) {
        expect(
          await errorCode(
            stranger.call().catalog.retryDeliveries({ webhookId, days: 30 }),
          ),
        ).toBe("unknown_webhook");
      }
      expect(await failedOf(id)).toBe(1);
    });
  });

  describe("a webhook deleted", () => {
    it("leaves the table's list, with its deliveries", async () => {
      const { id } = await hook();
      mailOn();
      await owner.call().catalog.testWebhook({ webhookId: id });
      expect(
        await owner.call().catalog.deleteWebhook({ webhookId: id }),
      ).toEqual({ ok: true });
      const { webhooks } = await owner.call().catalog.webhooks({ tableId });
      expect(webhooks.map((item) => item.id)).not.toContain(id);
      expect(
        await errorCode(
          owner.call().catalog.webhookDeliveries({ webhookId: id }),
        ),
      ).toBe("unknown_webhook");
      expect(
        await world.db
          .selectFrom("deliveries")
          .select("id")
          .where("webhookId", "=", id)
          .execute(),
      ).toEqual([]);
      expect(
        await errorCode(owner.call().catalog.deleteWebhook({ webhookId: id })),
      ).toBe("unknown_webhook");
    });

    it("is kept when who asks may not manage the table's webhooks, and a stranger is told no such webhook exists", async () => {
      const { id } = await hook();
      expect(
        await errorCode(
          world.viewer.call().catalog.deleteWebhook({ webhookId: id }),
        ),
      ).toBe("access_denied");
      for (const webhookId of [id, NOWHERE]) {
        expect(
          await errorCode(stranger.call().catalog.deleteWebhook({ webhookId })),
        ).toBe("unknown_webhook");
      }
      const { webhooks } = await owner.call().catalog.webhooks({ tableId });
      expect(webhooks.map((item) => item.id)).toContain(id);
    });
  });
});
