/**
 * The SIEM webhook's address (ADR 0056, 0140): public HTTPS, or on a
 * private network once an administrator has allowed those, as for the
 * other collectors; the machine itself stays refused.
 */
import { randomBytes } from "node:crypto";
import type { Database } from "@tableurdb/db";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { giveInstanceRole } from "../auth/instance-roles.test-helpers.js";
import { keyRing } from "../auth/key-ring.js";
import { withAudit } from "../data/audit-context.js";
import {
  closeLocalHttps,
  HOST,
  localHttps,
  pinAgent,
  publicLookup,
} from "../outbound/local-https.test-helpers.js";
import { setRelaxation } from "../relaxations.js";
import { createTestDatabase } from "../test-database.js";
import {
  clearSiem,
  loadSiemRow,
  postToSiem,
  saveSiem,
  type SiemReach,
} from "./siem.js";

const key = keyRing(randomBytes(32), "test");

describe("the SIEM webhook's address", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let admin = "";

  beforeAll(async () => {
    const created = await createTestDatabase("siem");
    db = created.db;
    close = created.close;
    const person = await db
      .insertInto("users")
      .values({ email: "siem-admin@example.com", displayName: "Admin" })
      .returning("id")
      .executeTakeFirstOrThrow();
    admin = person.id;
    await giveInstanceRole(db, admin);
  }, 120_000);

  afterEach(async () => {
    closeLocalHttps();
    await allowPrivate(false);
    await clearSiem(db, admin);
  });

  afterAll(async () => {
    await close?.();
  });

  /** Private networks, relaxed or not, as Administration does it. */
  function allowPrivate(on: boolean) {
    return withAudit(db, { userId: admin, source: "test" }, (tx) =>
      setRelaxation(tx, { id: admin }, { key: "notify.private_networks" }, on),
    );
  }

  /** The collector's name resolves to `address`; the socket dials `port`. */
  function reach(address: string, port: number, ca: string): SiemReach {
    return {
      resolve: () => Promise.resolve([{ address, family: 4 }]),
      lookup: publicLookup,
      agent: pinAgent(port, ca),
      ca,
    };
  }

  /** A collector on the loopback that keeps what it is sent. */
  async function collector() {
    const received: { body: string; signed: boolean }[] = [];
    const { port, ca } = await localHttps((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        received.push({
          body: Buffer.concat(chunks).toString("utf8"),
          signed: typeof request.headers["webhook-signature"] === "string",
        });
        response.writeHead(204);
        response.end();
      });
    });
    return { received, port, ca, url: `https://${HOST}:${String(port)}/in` };
  }

  const input = (url: string) => ({ url, secret: "s".repeat(16) });
  const EVENT = { id: "e1", body: '{"action":"login_failure"}' };

  it("is refused on a private network until an administrator allows those, then gets its events there", async () => {
    const siem = await collector();
    const onPrivate = reach("10.1.2.3", siem.port, siem.ca);
    await expect(
      saveSiem(db, key, admin, input(siem.url), { reach: onPrivate }),
    ).rejects.toMatchObject({ code: "invalid_webhook" });
    expect(await loadSiemRow(db)).toBeNull();

    await allowPrivate(true);
    await saveSiem(db, key, admin, input(siem.url), { reach: onPrivate });
    expect(await postToSiem(db, key, EVENT, onPrivate)).toBe(true);
    expect(siem.received).toEqual([{ body: EVENT.body, signed: true }]);

    // Taken back: what was saved is no longer sent to.
    await allowPrivate(false);
    await expect(postToSiem(db, key, EVENT, onPrivate)).rejects.toMatchObject({
      code: "invalid_outbound_target",
    });
    expect(siem.received).toHaveLength(1);
  });

  it("takes a public address without the relaxation", async () => {
    const siem = await collector();
    const onPublic = reach("203.0.113.10", siem.port, siem.ca);
    await saveSiem(db, key, admin, input(siem.url), { reach: onPublic });
    expect(await postToSiem(db, key, EVENT, onPublic)).toBe(true);
    expect(siem.received).toHaveLength(1);
  });

  it("takes a secret typed anew where a lost key no longer opens the one held", async () => {
    const siem = await collector();
    const onPublic = reach("203.0.113.10", siem.port, siem.ca);
    await saveSiem(db, key, admin, input(siem.url), { reach: onPublic });
    const before = (await loadSiemRow(db))?.updatedAt.toISOString();
    const other = keyRing(randomBytes(32), "test");
    const anew = { ...input(siem.url), opened: before };
    await saveSiem(db, other, admin, anew, { reach: onPublic });
    expect(await postToSiem(db, other, EVENT, onPublic)).toBe(true);
    // Saved since by another, its secret unreadable here: not one's own.
    await expect(
      saveSiem(db, key, admin, anew, { reach: onPublic }),
    ).rejects.toMatchObject({ code: "saved_meanwhile" });
  });

  it("refuses the machine itself and plain HTTP, private networks allowed or not", async () => {
    const siem = await collector();
    await allowPrivate(true);
    await expect(
      saveSiem(db, key, admin, input(siem.url), {
        reach: reach("127.0.0.1", siem.port, siem.ca),
      }),
    ).rejects.toMatchObject({ code: "invalid_webhook" });
    await expect(
      saveSiem(db, key, admin, input(`http://${HOST}/in`), {
        reach: reach("10.1.2.3", siem.port, siem.ca),
      }),
    ).rejects.toMatchObject({ code: "invalid_webhook" });
    expect(await loadSiemRow(db)).toBeNull();
  });
});
