/**
 * The encryption key changed (ADR 0066), against the real tables: what
 * an earlier key sealed, and what was sealed before keys had identifiers,
 * is sealed again under the current key, and the earlier key can go.
 */
import { createCipheriv, randomBytes } from "node:crypto";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withAudit } from "../data/audit-context.js";
import { insertBase, insertTable } from "../data/schema-ops.js";
import { createTestDatabase } from "../test-database.js";
import { resealTlsKey } from "../tls/authority.js";
import { signingSecrets } from "../webhook-secrets.js";
import { consumeBackupCode, replaceBackupCodes } from "./backup-store.js";
import { generateBackupCode, hashBackupCode } from "./backup-code.js";
import { decryptSecret, encryptSecret } from "./crypto.js";
import { keyRing, parseKeyRing } from "./key-ring.js";
import {
  BEFORE_KEY_IDS,
  ROTATION_PAGE,
  SEALED_COLUMNS,
  rotateKeys,
} from "./key-rotation.js";
import { readTotpSecret, saveTotpSecret } from "./totp.js";

const suffix = randomBytes(6).toString("hex");

/** A value as every release before key identifiers sealed it. */
function sealedBeforeIds(plaintext: string, master: Buffer) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", master, nonce);
  const body = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  return { ciphertext: Buffer.concat([body, cipher.getAuthTag()]), nonce };
}

describe("the encryption key changed", () => {
  let db: Database;
  let ownerDb: Database;
  let close: (() => Promise<void>) | undefined;
  let tlsDir = "";
  let ada = "";
  let bob = "";
  let hookId = "";
  let adaCode = "";
  const oldMaster = randomBytes(32);
  const newMaster = randomBytes(32);
  const before = keyRing(oldMaster);
  const during = parseKeyRing(
    `next:${newMaster.toString("base64")}`,
    `0:${oldMaster.toString("base64")}`,
  );
  const after = keyRing(newMaster, "next");

  beforeAll(async () => {
    const created = await createTestDatabase("key_rotation");
    db = created.db;
    ownerDb = created.owner.db;
    close = created.close;
    tlsDir = await mkdtemp(join(tmpdir(), "tableurdb-keys-"));
    const people = await db
      .insertInto("users")
      .values([
        { email: `ada-${suffix}@example.org`, displayName: "Ada" },
        { email: `bob-${suffix}@example.org`, displayName: "Bob" },
      ])
      .returning("id")
      .execute();
    ada = people[0]?.id ?? "";
    bob = people[1]?.id ?? "";

    // Ada's second factor, sealed by the release before this one; Bob's,
    // by this one under the first key.
    const old = sealedBeforeIds("JBSWY3DPEHPK3PXP", oldMaster);
    await db
      .insertInto("totpSecrets")
      .values({ userId: ada, ...old, confirmedAt: new Date(), lastStep: 1 })
      .execute();
    await saveTotpSecret(db, bob, "GEZDGNBVGY3TQOJQ", before, 1);

    // Mail without a password: there is nothing sealed to rewrite.
    await db
      .insertInto("instanceSmtp")
      .values({ host: "mail.example.org", fromAddress: "grid@example.org" })
      .execute();
    const siem = sealedBeforeIds("siem-secret", oldMaster);
    await db
      .insertInto("instanceSiem")
      .values({
        url: "https://siem.example.org/in",
        secretCiphertext: siem.ciphertext,
        secretNonce: siem.nonce,
      })
      .execute();

    const baseId = (await insertBase(db, ada, { name: "Keys" })).id;
    const tableId = (
      await insertTable(db, ada, {
        baseId,
        name: "Tasks",
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      })
    ).id;
    const secret = encryptSecret("hook-secret", before, "webhook");
    const headers = sealedBeforeIds('{"x-token":"abc"}', oldMaster);
    hookId = (
      await withAudit(db, { userId: ada, tableId, source: "web" }, (tx) =>
        tx
          .insertInto("webhooks")
          .values({
            tableId,
            kind: "http",
            target: "https://hooks.example.org/in",
            secretCiphertext: secret.ciphertext,
            secretNonce: secret.nonce,
            headersCiphertext: headers.ciphertext,
            headersNonce: headers.nonce,
            events: ["insert"],
            createdBy: ada,
          })
          .returning("id")
          .executeTakeFirstOrThrow(),
      )
    ).id;
    const former = encryptSecret("former-secret", before, "webhook");
    await db
      .insertInto("webhookFormerSecrets")
      .values({
        webhookId: hookId,
        secretCiphertext: former.ciphertext,
        secretNonce: former.nonce,
        signsUntil: new Date(Date.now() + 3_600_000),
      })
      .execute();

    const tls = sealedBeforeIds("-----BEGIN PRIVATE KEY-----", oldMaster);
    await writeFile(
      join(tlsDir, "internal.key.enc"),
      JSON.stringify({
        nonce: tls.nonce.toString("base64"),
        ciphertext: tls.ciphertext.toString("base64"),
      }),
    );
    // Beside the key, its certificate, which nothing seals.
    await writeFile(
      join(tlsDir, "internal.crt"),
      "-----BEGIN CERTIFICATE-----\n",
    );

    adaCode = generateBackupCode();
    await replaceBackupCodes(db, ada, [hashBackupCode(adaCode, before)]);
  }, 120_000);

  afterAll(async () => {
    await rm(tlsDir, { recursive: true, force: true });
    await close?.();
  });

  it("counts what each key holds, and changes nothing when only asked", async () => {
    const report = await rotateKeys(db, during, { write: false, tlsDir });
    expect(report).toEqual({
      // Ada's factor, the collector's secret, the hook's headers, the
      // private key; then Bob's factor and the hook's secret, with the one
      // it had before.
      byKey: { [BEFORE_KEY_IDS]: 4, "0": 3 },
      rewritten: 0,
      unreadable: [],
      forbidden: [],
      trailBatches: 0,
    });
    expect(await readTotpSecret(db, ada, before)).toBe("JBSWY3DPEHPK3PXP");
  });

  it("names a key file of another account, and goes on with the rest", async () => {
    // As the internal authority's key is root's in the compose stack: a
    // file this account may not read. Root reads everything: nothing to
    // see when the tests run as root.
    if (process.getuid?.() === 0) return;
    const path = join(tlsDir, "internal.key.enc");
    await chmod(path, 0o000);
    try {
      const report = await rotateKeys(db, during, { write: false, tlsDir });
      expect(report.forbidden).toEqual(["internal.key.enc"]);
      expect(report.unreadable).toEqual([]);
      // What is in the database is still counted.
      expect(report.byKey).toEqual({ [BEFORE_KEY_IDS]: 3, "0": 3 });
    } finally {
      await chmod(path, 0o600);
    }
  });

  it("names what no key opens, without the earlier key, and leaves it", async () => {
    const report = await rotateKeys(db, after, { write: true, tlsDir });
    expect(report.rewritten).toBe(0);
    expect(report.byKey).toEqual({});
    expect(report.unreadable).toHaveLength(7);
    expect(report.unreadable).toContain(`totp_secrets.ciphertext ${ada}`);
    expect(report.unreadable).toContain(
      `webhooks.headers_ciphertext ${hookId}`,
    );
    expect(report.unreadable).toContain(
      "internal.key.enc in the certificates folder",
    );
    expect(await readTotpSecret(db, ada, before)).toBe("JBSWY3DPEHPK3PXP");
  });

  it("seals everything again under the current key, once", async () => {
    const report = await rotateKeys(db, during, { write: true, tlsDir });
    expect(report).toEqual({
      byKey: { next: 7 },
      rewritten: 7,
      unreadable: [],
      forbidden: [],
      trailBatches: 0,
    });
    // The earlier key can go: the new one alone opens everything.
    expect(await readTotpSecret(db, ada, after)).toBe("JBSWY3DPEHPK3PXP");
    expect(await readTotpSecret(db, bob, after)).toBe("GEZDGNBVGY3TQOJQ");
    const hook = await db
      .selectFrom("webhooks")
      .selectAll()
      .where("id", "=", hookId)
      .executeTakeFirstOrThrow();
    expect(
      decryptSecret(hook.secretCiphertext, hook.secretNonce, after, "webhook"),
    ).toBe("hook-secret");
    expect(
      decryptSecret(
        hook.headersCiphertext ?? Buffer.alloc(0),
        hook.headersNonce ?? Buffer.alloc(0),
        after,
        "webhook",
      ),
    ).toBe('{"x-token":"abc"}');
    expect(await signingSecrets(db, after, hookId)).toEqual({
      secret: "hook-secret",
      former: ["former-secret"],
    });
    const siem = await db
      .selectFrom("instanceSiem")
      .selectAll()
      .executeTakeFirstOrThrow();
    expect(
      decryptSecret(siem.secretCiphertext, siem.secretNonce, after, "siem"),
    ).toBe("siem-secret");
    expect(
      await resealTlsKey(tlsDir, "internal.key.enc", after, false),
    ).toEqual({ keyId: "next", rewritten: false });
    expect(
      JSON.parse(await readFile(join(tlsDir, "internal.key.enc"), "utf8")),
    ).toHaveProperty("ciphertext");

    // A second run finds nothing left to do.
    expect(await rotateKeys(db, during, { write: true, tlsDir })).toEqual({
      byKey: { next: 7 },
      rewritten: 0,
      unreadable: [],
      forbidden: [],
      trailBatches: 0,
    });
  });

  // The administrator of a machine reads a file whatever its mode: run
  // as root, nothing here is refused, and the run says it skipped this.
  it.skipIf(process.getuid?.() === 0)(
    "counts a key it may not read by the note beside it, and never takes a closed folder for an empty one",
    async () => {
      const locked = await mkdtemp(join(tmpdir(), "tableurdb-locked-"));
      const file = join(locked, "internal-authority.key.enc");
      await writeFile(file, await readFile(join(tlsDir, "internal.key.enc")));
      await chmod(file, 0o000);
      try {
        const refused = await rotateKeys(db, after, {
          write: false,
          tlsDir: locked,
        });
        expect(refused.forbidden).toEqual(["internal-authority.key.enc"]);

        await writeFile(join(locked, "internal-authority.key.id"), "next\n");
        const counted = await rotateKeys(db, after, {
          write: false,
          tlsDir: locked,
        });
        expect(counted.forbidden).toEqual([]);
        expect(counted.byKey.next).toBe((refused.byKey.next ?? 0) + 1);

        await chmod(locked, 0o000);
        const closed = await rotateKeys(db, after, {
          write: false,
          tlsDir: locked,
        });
        expect(closed.forbidden).toEqual(["the certificates folder"]);
      } finally {
        await chmod(locked, 0o700);
        await rm(locked, { recursive: true, force: true });
      }
      // A folder that is not there holds nothing: the operator's certificates.
      expect(
        (
          await rotateKeys(db, after, {
            write: false,
            tlsDir: join(tlsDir, "nothing-here"),
          })
        ).forbidden,
      ).toEqual([]);
    },
  );

  it("counts the change trail's batches already sent, which keep their key", async () => {
    const batches = async () =>
      (await rotateKeys(db, during, { write: false })).trailBatches;
    expect(await batches()).toBe(0);
    await sql`insert into trail_shipping (shipped_order, batch) values (0, 3)
      on conflict (id) do update set batch = 3`.execute(ownerDb);
    try {
      expect(await batches()).toBe(3);
      // A catalog from before the trail's copy has sent none.
      await sql`alter table trail_shipping rename to trail_shipping_later`.execute(
        ownerDb,
      );
      try {
        expect(await batches()).toBe(0);
      } finally {
        await sql`alter table trail_shipping_later rename to trail_shipping`.execute(
          ownerDb,
        );
      }
    } finally {
      await sql`delete from trail_shipping`.execute(ownerDb);
    }
  });

  it("reads a database whose earlier version lacks a sealed column", async () => {
    const whole = await rotateKeys(db, during, { write: false });
    await sql`alter table instance_siem rename to instance_siem_later`.execute(
      ownerDb,
    );
    await sql`alter table sources rename column replica_password_ciphertext to replica_later`.execute(
      ownerDb,
    );
    try {
      const older = await rotateKeys(db, during, { write: false });
      expect(older.unreadable).toEqual([]);
      const count = (report: typeof whole) =>
        Object.values(report.byKey).reduce((sum, held) => sum + held, 0);
      expect(count(older)).toBe(count(whole) - 1);
    } finally {
      await sql`alter table sources rename column replica_later to replica_password_ciphertext`.execute(
        ownerDb,
      );
      await sql`alter table instance_siem_later rename to instance_siem`.execute(
        ownerDb,
      );
    }
  });

  // A sealed column the rotation does not know stays under the key that
  // sealed it, and one it names wrongly is taken for a column of a later
  // version: either way nothing is said, and the value is lost the day
  // the earlier key goes.
  it("knows every sealed column of the schema, and leaves out only what lives a day at most", async () => {
    const { rows } = await sql<{ name: string }>`
      select table_name || '.' || column_name as "name"
        from information_schema.columns
       where table_schema = current_schema()
         and data_type = 'bytea'
         and column_name like '%ciphertext'
    `.execute(ownerDb);
    // Both sorted here: the database's order of names is its locale's.
    expect(rows.map((column) => column.name).sort()).toEqual(
      [
        ...SEALED_COLUMNS.map(
          (column) => `${column.table}.${column.ciphertext}`,
        ),
        // A sign-in in flight, and the marks of what was spent already.
        "oauth_states.verifier_ciphertext",
      ].sort(),
    );
  });

  it("keeps a backup code made before the change, while its key is kept", async () => {
    // Without the earlier key the code is unknown, and is not spent.
    expect(await consumeBackupCode(db, ada, adaCode, after)).toBe(false);
    expect(await consumeBackupCode(db, ada, adaCode, during)).toBe(true);
    expect(await consumeBackupCode(db, ada, adaCode, during)).toBe(false);
  });
});

describe("more sealed values than the rotation reads at a time", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  /** One past a page: the last is read on a page of its own. */
  const COUNT = ROTATION_PAGE + 1;
  const oldMaster = randomBytes(32);
  const newMaster = randomBytes(32);
  const before = keyRing(oldMaster);
  const during = parseKeyRing(
    `next:${newMaster.toString("base64")}`,
    `0:${oldMaster.toString("base64")}`,
  );
  const after = keyRing(newMaster, "next");
  let people: string[] = [];

  beforeAll(async () => {
    const created = await createTestDatabase("key_rotation_pages");
    db = created.db;
    close = created.close;
    people = (
      await db
        .insertInto("users")
        .values(
          Array.from({ length: COUNT }, (_, index) => ({
            email: `person-${index}-${suffix}@example.org`,
            displayName: `Person ${index}`,
          })),
        )
        .returning("id")
        .execute()
    ).map((row) => row.id);
    await db
      .insertInto("totpSecrets")
      .values(
        people.map((userId) => ({
          userId,
          ...encryptSecret(`SECRET${userId}`, before, "totp"),
          confirmedAt: new Date(),
          lastStep: 1,
        })),
      )
      .execute();
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("seals every one again, past the first page, and counts each once", async () => {
    // Without a certificates folder, nothing of one is said.
    expect(await rotateKeys(db, during, { write: true })).toEqual({
      byKey: { next: COUNT },
      rewritten: COUNT,
      unreadable: [],
      forbidden: [],
      trailBatches: 0,
    });
    expect(await rotateKeys(db, during, { write: false })).toEqual({
      byKey: { next: COUNT },
      rewritten: 0,
      unreadable: [],
      forbidden: [],
      trailBatches: 0,
    });
    // The earlier key can go: the current one alone opens each.
    for (const userId of people) {
      expect(await readTotpSecret(db, userId, after)).toBe(`SECRET${userId}`);
    }
  });
});
