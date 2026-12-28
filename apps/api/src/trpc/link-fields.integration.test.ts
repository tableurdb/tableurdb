/**
 * What a view's public link shows of the fields its table gains after it
 * was made (ADR 0245): nothing, until someone who could have made the link
 * says so.
 */
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { keyRing } from "../auth/key-ring.js";
import type { Env } from "../env.js";
import { createTestDatabase } from "../test-database.js";
import {
  browserFactory,
  enrollTotp,
  errorCode,
} from "./caller.test-helpers.js";

const suffix = randomBytes(6).toString("hex");
const PASSWORD = "correct horse battery staple";

describe("the fields added after a link was made", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  /** Runs statements as the owner of the schema, as a migration does. */
  let migrating: (text: string) => Promise<void>;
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
  const owner = browser();
  const visitor = browser();
  let baseId = "";
  let made = 0;

  /** A table of its own, with a view of this type and a link to it. */
  async function linked(viewType: "grid" | "form") {
    made += 1;
    const { id: tableId } = await owner.call().catalog.createTable({
      baseId,
      name: `People ${String(made)}`,
      columns: [
        { name: "title", label: "Title", fieldType: "text" },
        { name: "town", label: "Town", fieldType: "text" },
      ],
    });
    const { id: viewId } = await owner
      .call()
      .catalog.createView({ tableId, name: "Public", viewType });
    const { id: shareId, token } = await owner
      .call()
      .catalog.createShare({ viewId });
    return { tableId, viewId, shareId, token };
  }

  const add = (tableId: string, name: string, more = {}) =>
    owner.call().catalog.addColumn({
      tableId,
      column: { name, label: name.toUpperCase(), fieldType: "text", ...more },
    });

  const shown = async (token: string) =>
    (await visitor.call().share.open({ token })).columns.map(
      (column) => column.name,
    );

  const listed = async (viewId: string, shareId: string) => {
    const { shares, mayShowFields } = await owner
      .call()
      .catalog.shares({ viewId });
    const share = shares.find((item) => item.id === shareId);
    return { waiting: share?.waiting ?? [], mayShowFields };
  };

  beforeAll(async () => {
    const created = await createTestDatabase("link_fields");
    db = created.db;
    close = created.close;
    migrating = async (text) => {
      const client = await created.owner.pool.connect();
      try {
        await client.query(`begin; ${text}; commit`);
      } finally {
        client.release();
      }
    };
    await owner.signUpFirst({
      email: `owner-${suffix}@example.org`,
      displayName: "Olive Owner",
      password: PASSWORD,
    });
    await enrollTotp(owner);
    baseId = (await owner.call().catalog.createBase({ name: "Links" })).id;
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("are neither named nor read by who opens it, and are once they are shown", async () => {
    const { tableId, viewId, shareId, token } = await linked("grid");
    await add(tableId, "salary");
    await owner.call().rows.insert({
      tableId,
      values: { title: "Ada", town: "London", salary: "a secret" },
    });
    expect(await shown(token)).toEqual(["title", "town"]);
    const before = await visitor.call().share.rows({ token });
    expect(JSON.stringify(before)).not.toMatch(/salary|a secret/i);
    // Nor by an order set on it, in the call or in the view.
    await owner.call().catalog.updateView({
      viewId,
      patch: { sort: [{ column: "salary", direction: "asc" }] },
    });
    expect(
      JSON.stringify(await visitor.call().share.open({ token })),
    ).not.toMatch(/salary/i);

    const { waiting, mayShowFields } = await listed(viewId, shareId);
    expect(waiting.map((field) => field.label)).toEqual(["SALARY"]);
    expect(mayShowFields).toBe(true);
    // One added while the dialog is open is not shown with those it names.
    await add(tableId, "notes");
    await owner.call().catalog.showFieldsOnShare({
      shareId,
      fields: waiting.map((field) => field.id),
    });
    expect(await shown(token)).toEqual(["title", "town", "salary"]);
    expect((await visitor.call().share.rows({ token })).rows[0]?.salary).toBe(
      "a secret",
    );
    expect(
      (await listed(viewId, shareId)).waiting.map((field) => field.label),
    ).toEqual(["NOTES"]);
    // A link made now shows them all.
    const later = await owner.call().catalog.createShare({ viewId });
    expect(await shown(later.token)).toEqual([
      "title",
      "town",
      "salary",
      "notes",
    ]);
  });

  it("wait too when they come back from the trash, older than the link", async () => {
    made += 1;
    const { id: tableId } = await owner.call().catalog.createTable({
      baseId,
      name: `Trash ${String(made)}`,
      columns: [
        { name: "title", label: "Title", fieldType: "text" },
        { name: "salary", label: "Salary", fieldType: "text" },
      ],
    });
    const { id: viewId } = await owner
      .call()
      .catalog.createView({ tableId, name: "Public", viewType: "grid" });
    const early = await owner.call().catalog.createShare({ viewId });
    const { id: columnId } = await db
      .selectFrom("dataColumns")
      .select("id")
      .where("tableId", "=", tableId)
      .where("name", "=", "salary")
      .executeTakeFirstOrThrow();
    await owner.call().catalog.deleteColumn({ tableId, name: "salary" });
    const late = await owner.call().catalog.createShare({ viewId });
    await owner.call().catalog.restore({ kind: "column", id: columnId });
    expect(await shown(late.token)).toEqual(["title"]);
    // The link that showed it before shows it again.
    expect(await shown(early.token)).toEqual(["title", "salary"]);
  });

  it("follow the view for the fields the link knows", async () => {
    const { viewId, shareId, token } = await linked("grid");
    await owner
      .call()
      .catalog.updateView({ viewId, patch: { hiddenFields: ["town"] } });
    expect(await shown(token)).toEqual(["title"]);
    expect((await listed(viewId, shareId)).waiting).toEqual([]);
    await owner
      .call()
      .catalog.updateView({ viewId, patch: { hiddenFields: [] } });
    expect(await shown(token)).toEqual(["title", "town"]);
  });

  it("are asked by a form only once it names them, or the table requires them", async () => {
    const { tableId, viewId, shareId, token } = await linked("form");
    await add(tableId, "rating");
    await add(tableId, "phone", { required: true });
    expect(await shown(token)).toEqual(["title", "town", "phone"]);
    expect(
      (await listed(viewId, shareId)).waiting.map((field) => field.label),
    ).toEqual(["RATING"]);
    await owner.call().catalog.updateView({
      viewId,
      patch: { form: { fields: [{ column: "rating" }, { column: "phone" }] } },
    });
    expect(await shown(token)).toEqual(["rating", "phone"]);
    expect((await listed(viewId, shareId)).waiting).toEqual([]);
  });

  it("are shown by nobody who could not have made the link, nor on a link that is gone", async () => {
    const { tableId, viewId, shareId } = await linked("grid");
    const { shareId: other } = await linked("grid");
    await add(tableId, "salary");
    const fields = (await listed(viewId, shareId)).waiting.map(({ id }) => id);
    expect(fields).toHaveLength(1);
    expect(
      await errorCode(
        visitor.call().catalog.showFieldsOnShare({ shareId, fields }),
      ),
    ).toBe("UNAUTHORIZED");
    // Another table's field, on this link or on that one.
    expect(
      await errorCode(
        owner.call().catalog.showFieldsOnShare({ shareId: other, fields }),
      ),
    ).toBe("unknown_column");
    const base = await owner.call().catalog.createBaseShare({ baseId });
    expect(
      await errorCode(
        owner.call().catalog.showFieldsOnShare({ shareId: base.id, fields }),
      ),
    ).toBe("no_row");
    await owner.call().catalog.revokeShare({ shareId });
    expect(
      await errorCode(
        owner.call().catalog.showFieldsOnShare({ shareId, fields }),
      ),
    ).toBe("no_row");
    expect((await listed(viewId, shareId)).waiting).toEqual([]);
  });

  it("keep their password, on the links there before it had a date, given when they were made", async () => {
    const { viewId, token } = await linked("grid");
    const locked = await owner
      .call()
      .catalog.createShare({ viewId, password: "a long passphrase" });
    // As 0.39 left the table.
    await migrating(`
      drop trigger audit_catalog_link on delegated_accesses;
      alter table delegated_accesses drop column password_changed_at`);
    await migrating(
      await readFile(
        new URL(
          "../../../../packages/db/migrations/0023_when_a_links_password_changed.sql",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    const links = await db
      .selectFrom("delegatedAccesses")
      .select(["id", "createdAt", "passwordChangedAt"])
      .where("viewId", "=", viewId)
      .orderBy("createdAt")
      .execute();
    expect(links.map((link) => link.passwordChangedAt)).toEqual([
      null,
      links[1]?.createdAt,
    ]);
    expect((await visitor.call().share.open({ token })).locked).toBe(false);
    expect(
      (
        await visitor.call().share.unlock({
          token: locked.token,
          password: "a long passphrase",
        })
      ).locked,
    ).toBe(false);
  });

  it("are, on the links there before the rule, those they showed", async () => {
    const { tableId, viewId, shareId, token } = await linked("grid");
    await add(tableId, "salary");
    await add(tableId, "gone");
    await owner.call().catalog.deleteColumn({ tableId, name: "gone" });
    const base = await owner.call().catalog.createBaseShare({ baseId });
    // As 0.37 left the table: no such column, nor the trail of it.
    await migrating(`
      drop trigger audit_catalog_settings on delegated_accesses;
      drop trigger audit_catalog_link on delegated_accesses;
      alter table delegated_accesses drop column known_fields;
      create trigger audit_catalog_settings after update of name
        on delegated_accesses for each row execute function audit_catalog()`);
    await migrating(
      await readFile(
        new URL(
          "../../../../packages/db/migrations/0015_fields_a_link_knows.sql",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    expect(await shown(token)).toEqual(["title", "town", "salary"]);
    expect((await listed(viewId, shareId)).waiting).toEqual([]);
    expect(
      (await visitor.call().share.openBase({ token: base.token })).locked,
    ).toBe(false);
    await add(tableId, "notes");
    expect(await shown(token)).toEqual(["title", "town", "salary"]);
  });
});
