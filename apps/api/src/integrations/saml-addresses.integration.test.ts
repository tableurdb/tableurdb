/**
 * Whether a SAML sign-in reaches an account by its address: only when an
 * administrator said the provider verifies addresses (ADR 0111).
 */
import { randomBytes } from "node:crypto";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { userForIdentity } from "../auth/sso.js";
import { writeSettings } from "../settings.js";
import { createTestDatabase } from "../test-database.js";
import { issueAuthority } from "../tls/certificate.js";
import { clearSamlCache, resolveSaml, saveSaml } from "./saml.js";

const suffix = randomBytes(6).toString("hex");
const PUBLIC_URL = "https://grid.example.org";
const CERT = issueAuthority({
  commonName: "Test provider",
  names: ["idp.example.org"],
}).cert;

describe("a SAML provider's addresses", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let admin = "";
  const input = {
    entryPoint: "https://idp.example.org/sso",
    issuer: "https://grid.example.org/saml",
  };
  const trusted = async () =>
    (await resolveSaml(db, { PUBLIC_URL })).config?.SAML_TRUST_ADDRESSES;
  const account = async (label: string) => {
    const email = `${label}-${suffix}@example.org`;
    const row = await db
      .insertInto("users")
      .values({ email, displayName: label })
      .returning("id")
      .executeTakeFirstOrThrow();
    return { email, id: row.id };
  };
  const identity = (subject: string | null) => ({
    provider: "saml" as const,
    issuer: "https://idp.example.org",
    subject,
  });

  beforeAll(async () => {
    const created = await createTestDatabase("saml_addresses");
    db = created.db;
    close = created.close;
    admin = (await account("admin")).id;
    await writeSettings(db, admin, { signup: "open" });
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("is off for a new provider, and a save that omits it keeps it", async () => {
    await saveSaml(db, admin, { ...input, idpCert: CERT }, PUBLIC_URL);
    expect(await trusted()).toBe(false);
    await saveSaml(db, admin, { ...input, trustsAddresses: true }, PUBLIC_URL);
    clearSamlCache(db);
    expect(await trusted()).toBe(true);
    await saveSaml(db, admin, input, PUBLIC_URL);
    clearSamlCache(db);
    expect(await trusted()).toBe(true);
    await saveSaml(db, admin, { ...input, trustsAddresses: false }, PUBLIC_URL);
    clearSamlCache(db);
    expect(await trusted()).toBe(false);
  });

  it("does not let an untrusted address reach an account that exists", async () => {
    const victim = await account("victim");
    await expect(
      userForIdentity(
        db,
        identity(`s-${suffix}`),
        [victim.email],
        "Someone",
        undefined,
        {
          proved: false,
        },
      ),
    ).rejects.toMatchObject({ code: "sso_address_unproved" });
    const bound = await db
      .selectFrom("ssoIdentities")
      .select("userId")
      .where("userId", "=", victim.id)
      .execute();
    expect(bound).toEqual([]);
  });

  it("binds the account when the provider is trusted, and the binding lasts", async () => {
    const person = await account("person");
    const subject = `bound-${suffix}`;
    expect(
      (
        await userForIdentity(
          db,
          identity(subject),
          [person.email],
          "Person",
          undefined,
          {
            proved: true,
          },
        )
      ).userId,
    ).toBe(person.id);
    expect(
      (
        await userForIdentity(
          db,
          identity(subject),
          [person.email],
          "Person",
          undefined,
          {
            proved: false,
          },
        )
      ).userId,
    ).toBe(person.id);
  });

  const signOn = (...addresses: string[]) =>
    userForIdentity(db, identity(null), addresses, "Kim", undefined, {
      proved: true,
    });
  const refusal = { code: "sso_address_invalid" };

  it("opens both tabs of one first sign-in, on one account", async () => {
    const email = `tabs-${suffix}@example.org`;
    const who = identity(`tabs-${suffix}`);
    const settled: string[] = [];
    // The first tab has made the account, and not yet kept it.
    const { first, second } = await db.transaction().execute(async (tx) => {
      const { id } = await tx
        .insertInto("users")
        .values({ email, displayName: "Tabs" })
        .returning("id")
        .executeTakeFirstOrThrow();
      await tx
        .insertInto("ssoIdentities")
        .values({ ...who, subject: who.subject ?? "", userId: id })
        .execute();
      const second = userForIdentity(db, who, [email], "Tabs", undefined, {
        proved: true,
      }).finally(() => settled.push("second"));
      await vi.waitFor(async () => {
        const { rows } = await sql<{ n: number }>`
          select count(*)::int as n from pg_stat_activity
           where datname = current_database() and wait_event_type = 'Lock'
        `.execute(db);
        expect(rows[0]?.n).toBe(1);
      });
      expect(settled).toEqual([]);
      return { first: id, second };
    });
    expect((await second).userId).toBe(first);
  });

  it("finds an account by its address, and by no letter that becomes another", async () => {
    const person = await account("kim");
    expect((await signOn(` K${person.email.slice(1)} `)).userId).toBe(
      person.id,
    );
    // U+212A, whose lower case is a k.
    await expect(
      signOn(`\u212a${person.email.slice(1)}`),
    ).rejects.toMatchObject(refusal);
  });

  it.each(["Jdoe@corp", "r&d@corp.example", "ivan@example.xn--p1ai"])(
    "finds the account that has %s, and makes none with it",
    async (address) => {
      await expect(signOn(address)).rejects.toMatchObject(refusal);
      const { id } = await db
        .insertInto("users")
        .values({ email: address.toLowerCase(), displayName: "Of before" })
        .returning("id")
        .executeTakeFirstOrThrow();
      expect((await signOn(address)).userId).toBe(id);
      expect(
        (await signOn(address, `other-${suffix}@example.org`)).userId,
      ).toBe(id);
    },
  );

  it("reads past what is no address, and never past one", async () => {
    const person = await account("bea");
    expect((await signOn("bea@corp", person.email)).userId).toBe(person.id);
    const { userId } = await signOn(`lea-${suffix}@example.org`, person.email);
    expect(userId).not.toBe(person.id);
    const made = await signOn("zoe@corp", `zoe-${suffix}@example.org`);
    const { email } = await db
      .selectFrom("users")
      .select("email")
      .where("id", "=", made.userId)
      .executeTakeFirstOrThrow();
    expect(email).toBe(`zoe-${suffix}@example.org`);
  });

  it("makes no account for a new address it does not verify, and one once trusted", async () => {
    const email = `new-${suffix}@example.org`;
    const signOn = (proved: boolean) =>
      userForIdentity(
        db,
        identity(`n-${suffix}`),
        [email],
        "New",
        // Listed by the operator: administration would follow.
        email,
        { proved },
      );
    const made = () =>
      db
        .selectFrom("users")
        .select("id")
        .where("email", "=", email)
        .executeTakeFirst();
    await expect(signOn(false)).rejects.toMatchObject({
      code: "sso_address_unproved",
    });
    expect(await made()).toBeUndefined();
    const { userId } = await signOn(true);
    expect((await made())?.id).toBe(userId);
  });
});
