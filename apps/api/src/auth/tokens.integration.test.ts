/**
 * An API token that writes without deleting (ADR 0079): it creates and
 * updates rows and is refused a delete by every door a token has, the
 * app's own API included; a token made without a word keeps deleting.
 * A read-only token writes nothing through the REST API, where the
 * permissions it was entrusted are all that refuses it.
 */
import { randomBytes } from "node:crypto";
import cookie from "@fastify/cookie";
import type { Database } from "@tableurdb/db";
import Fastify, { type FastifyInstance } from "fastify";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Env } from "../env.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { registerRestApi } from "../rest-api.js";
import { createTestDatabase } from "../test-database.js";
import {
  browserFactory,
  enrollTotp,
  errorCode,
} from "../trpc/caller.test-helpers.js";
import { keyRing } from "./key-ring.js";

const suffix = randomBytes(6).toString("hex");

describe("an API token that writes without deleting", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let app: FastifyInstance;
  const env = {
    AUTH_ENCRYPTION_KEY: keyRing(randomBytes(32)),
    PUBLIC_URL: "https://grid.example.org",
  } as unknown as Env;
  const hub = {
    closeUser: () => 0,
    closeAllBut: () => 0,
    closeSession: () => 0,
  };
  const owner = browserFactory({ db: () => db, env, hub })();
  let baseId = "";
  let tableId = "";
  let kept = "";
  let full = "";
  let reader = "";

  const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

  async function addRow(title: string): Promise<string> {
    const { id } = await owner
      .call()
      .rows.insert({ tableId, values: { title } });
    return id;
  }

  async function titles(): Promise<unknown[]> {
    const page = await owner.call().rows.read({ tableId });
    return page.rows.map((row) => row.title).sort();
  }

  beforeAll(async () => {
    const created = await createTestDatabase("tokens");
    db = created.db;
    close = created.close;
    await owner.signUpFirst({
      email: `owner-${suffix}@example.org`,
      displayName: "Olive Owner",
      password: "correct horse battery staple",
    });
    await enrollTotp(owner);
    baseId = (await owner.call().catalog.createBase({ name: "Lab" })).id;
    tableId = (
      await owner.call().catalog.createTable({
        baseId,
        name: "Samples",
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      })
    ).id;
    kept = (
      await owner.call().auth.createToken({ name: "agent", allowDelete: false })
    ).token;
    full = (await owner.call().auth.createToken({ name: "script" })).token;
    reader = (
      await owner.call().auth.createToken({ name: "report", readOnly: true })
    ).token;

    app = Fastify();
    await app.register(cookie);
    registerRestApi(app, {
      db,
      bus: recordingBus().bus,
      publicUrl: "http://localhost",
      keys: keyRing(randomBytes(32)),
      notify: () => Promise.resolve(),
    });
    await app.ready();
  }, 120_000);

  afterAll(async () => {
    await app.close();
    await close?.();
  });

  it("creates and updates rows", async () => {
    const made = await app.inject({
      method: "POST",
      url: `/api/v1/tables/${tableId}/records`,
      headers: bearer(kept),
      payload: { records: [{ fields: { title: "Made" } }] },
    });
    expect(made.statusCode).toBe(200);
    const id = made.json<{ records: Array<{ id: string }> }>().records[0]?.id;
    expect(
      await errorCode(
        owner.call(bearer(kept)).rows.updateMany({
          tableId,
          updates: [{ rowId: id ?? "", values: { title: "Changed" } }],
        }),
      ),
    ).toBe("ok");
    expect(await titles()).toContain("Changed");
  });

  it("is refused a delete on the REST API and on the app's own", async () => {
    const id = await addRow("Stays");
    const refused = await app.inject({
      method: "DELETE",
      url: `/api/v1/tables/${tableId}/records?records=${id}`,
      headers: bearer(kept),
    });
    expect(refused.statusCode).toBe(403);
    expect(refused.json<{ code: string }>().code).toBe("token_cannot_delete");
    expect(
      await errorCode(
        owner.call(bearer(kept)).rows.deleteMany({ tableId, rowIds: [id] }),
      ),
    ).toBe("token_cannot_delete");
    // Nor what would take the row with it.
    const call = owner.call(bearer(kept)).catalog;
    expect(await errorCode(call.deleteTable({ tableId }))).toBe(
      "token_cannot_delete",
    );
    expect(await errorCode(call.deleteBase({ baseId }))).toBe(
      "token_cannot_delete",
    );
    expect(await titles()).toContain("Stays");
  });

  it("is, read-only, refused every write on the REST API, and reads", async () => {
    const id = await addRow("Read");
    const records = `/api/v1/tables/${tableId}/records`;
    const read = await app.inject({
      method: "GET",
      url: records,
      headers: bearer(reader),
    });
    expect(read.statusCode).toBe(200);
    for (const write of [
      {
        method: "POST" as const,
        payload: { records: [{ fields: { title: "Slipped in" } }] },
      },
      {
        method: "PATCH" as const,
        payload: { records: [{ id, fields: { title: "Slipped" } }] },
      },
    ]) {
      const refused = await app.inject({
        method: write.method,
        url: records,
        headers: bearer(reader),
        payload: write.payload,
      });
      expect(refused.statusCode).toBe(403);
      expect(refused.json<{ code: string }>().code).toBe("access_denied");
    }
    const deleted = await app.inject({
      method: "DELETE",
      url: `${records}?records=${id}`,
      headers: bearer(reader),
    });
    expect(deleted.statusCode).toBe(403);
    expect(await titles()).toContain("Read");
    expect(await titles()).not.toContain("Slipped");
    expect(await titles()).not.toContain("Slipped in");
  });

  it("says so in the list of tokens, and leaves the other deleting", async () => {
    const { tokens } = await owner.call().auth.tokens();
    expect(
      tokens.map((token) => [token.name, token.allowDelete]).sort(),
    ).toEqual([
      ["agent", false],
      ["report", false],
      ["script", true],
    ]);
    const id = await addRow("Goes");
    const deleted = await app.inject({
      method: "DELETE",
      url: `/api/v1/tables/${tableId}/records?records=${id}`,
      headers: bearer(full),
    });
    expect(deleted.statusCode).toBe(200);
    expect(await titles()).not.toContain("Goes");
  });

  it("is on the change trail when made and revoked, never its secret, and stays revoked", async () => {
    const made = await owner.call().auth.createToken({ name: "short" });
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/v1/tables/${tableId}/records`,
          headers: bearer(made.token),
        })
      ).statusCode,
    ).toBe(200);
    await owner.call().auth.revokeToken({ tokenId: made.id });
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/v1/tables/${tableId}/records`,
          headers: bearer(made.token),
        })
      ).statusCode,
    ).toBe(401);
    // In the app too: the session beside it does not stand in for it.
    expect(
      await errorCode(owner.call(bearer(made.token)).rows.read({ tableId })),
    ).toBe("UNAUTHORIZED");
    const events = await db
      .selectFrom("auditEvents")
      .select(["newValue", "oldValue"])
      .where("catalogTable", "=", "delegated_accesses")
      .where(sql<boolean>`coalesce(new_value, old_value) ->> 'id' = ${made.id}`)
      .orderBy("occurredAt")
      .execute();
    type Kept = { name?: string; revoked_at?: string | null } | null;
    expect(
      events.map((event) => [
        (event.oldValue as Kept)?.name ?? null,
        Boolean((event.newValue as Kept)?.revoked_at),
      ]),
    ).toEqual([
      [null, false],
      ["short", true],
    ]);
    expect(JSON.stringify(events)).not.toMatch(/[0-9a-f]{64}/);
    // It stays, revoked, out of the list of tokens.
    expect(
      (await owner.call().auth.tokens()).tokens.map((token) => token.id),
    ).not.toContain(made.id);
    const kept = await db
      .selectFrom("delegatedAccesses")
      .select("revokedAt")
      .where("id", "=", made.id)
      .executeTakeFirst();
    expect(kept?.revokedAt).not.toBeNull();
  });
});
