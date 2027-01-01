/**
 * Two people who set the same thing at once (ADR 0311), through the real
 * router on a migrated database: neither undoes what the other did without
 * knowing it.
 */
import { REMOVED_FIELD } from "@tableurdb/core";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type AuditTx, withAudit } from "../data/audit-context.js";
import { purgeColumn } from "../data/schema-ops.js";
import { type BaseWorld, baseWorld } from "./base-world.test-helpers.js";
import { errorCode } from "./caller.test-helpers.js";

let world: BaseWorld;
let tableId = "";
const call = () => world.owner.call();

beforeAll(async () => {
  world = await baseWorld("two_at_once", "Shop");
  tableId = (
    await call().catalog.createTable({
      baseId: world.baseId,
      name: "Orders",
      columns: [
        { name: "name", label: "Name", fieldType: "text" },
        { name: "amount", label: "Amount", fieldType: "number" },
        { name: "note", label: "Note", fieldType: "text" },
      ],
    })
  ).id;
}, 120_000);

afterAll(async () => {
  await world.close();
});

/** Waits until `n` writes of this database wait for a lock. */
async function waiting(n = 1): Promise<void> {
  await vi.waitFor(
    async () => {
      const { rows } = await sql`
        select 1 from pg_stat_activity
         where datname = current_database() and wait_event_type = 'Lock'
      `.execute(world.db);
      expect(rows).toHaveLength(n);
    },
    { timeout: 10_000, interval: 25 },
  );
}

/**
 * Someone else's write, kept only once `mine`, begun after it, waits for it:
 * what `mine` read is then what was there before.
 */
async function meanwhile<T>(
  theirs: (tx: AuditTx) => Promise<unknown>,
  mine: () => Promise<T>,
): Promise<T> {
  let begun: Promise<T> | undefined;
  await withAudit(
    world.db,
    { userId: world.ownerId, source: "web" },
    async (tx) => {
      await theirs(tx);
      begun = mine();
      // Its refusal is the caller's to read, once this is kept.
      begun.catch(() => undefined);
      await waiting();
    },
  );
  return begun as Promise<T>;
}

describe("a view two people set at once", () => {
  const made = async () =>
    (
      await call().catalog.createView({
        tableId,
        name: "Review",
        viewType: "grid",
      })
    ).id;
  const stored = (id: string) =>
    world.db
      .selectFrom("views")
      .select(["name", "config", "locked"])
      .where("id", "=", id)
      .executeTakeFirstOrThrow();

  it("keeps what each of them set", async () => {
    const viewId = await made();
    await meanwhile(
      (tx) =>
        tx
          .updateTable("views")
          .set({ config: { hiddenFields: ["note"] }, name: "Theirs" })
          .where("id", "=", viewId)
          .execute(),
      () => call().catalog.updateView({ viewId, patch: { rowHeight: "tall" } }),
    );
    expect(await stored(viewId)).toMatchObject({
      name: "Theirs",
      config: { hiddenFields: ["note"], rowHeight: "tall" },
    });
  });

  it("asks again who may change it", async () => {
    const mine = world.viewer.call().catalog;
    const { id } = await mine.createView({
      tableId,
      name: "Mine",
      viewType: "grid",
      personal: true,
    });
    // Made someone else's while they set it.
    const refused = await errorCode(
      meanwhile(
        (tx) =>
          tx
            .updateTable("views")
            .set({ ownerId: world.ownerId })
            .where("id", "=", id)
            .execute(),
        () => mine.updateView({ viewId: id, patch: { rowHeight: "tall" } }),
      ),
    );
    expect(refused).not.toBe("ok");
    expect((await stored(id)).config).toEqual({});
  });

  it("holds under many changes of one view sent together", async () => {
    const viewId = await made();
    await Promise.all([
      call().catalog.updateView({ viewId, patch: { rowHeight: "tall" } }),
      call().catalog.updateView({ viewId, patch: { hiddenFields: ["note"] } }),
      call().catalog.updateView({ viewId, patch: { frozenColumns: 2 } }),
      call().catalog.updateView({ viewId, name: "Renamed" }),
    ]);
    expect(await stored(viewId)).toMatchObject({
      name: "Renamed",
      config: { rowHeight: "tall", hiddenFields: ["note"], frozenColumns: 2 },
    });
  });

  it("keeps what is saved while a field it names is deleted for good", async () => {
    const column = await call().catalog.addColumn({
      tableId,
      label: "Gone",
      fieldType: "text",
    });
    const viewId = await made();
    await call().catalog.updateView({
      viewId,
      patch: { sort: [{ column: column.name, direction: "asc" }] },
    });
    await call().catalog.deleteColumn({ tableId, name: column.name });
    const { id } = await world.db
      .selectFrom("dataColumns")
      .select("id")
      .where("tableId", "=", tableId)
      .where("name", "=", column.name)
      .executeTakeFirstOrThrow();
    await meanwhile(
      (tx) =>
        tx
          .updateTable("views")
          .set({
            config: sql`config || '{"rowHeight":"tall"}'::jsonb`,
          })
          .where("id", "=", viewId)
          .execute(),
      () => purgeColumn(world.db, world.ownerId, id),
    );
    const { config } = await stored(viewId);
    expect(config).toMatchObject({ rowHeight: "tall" });
    expect(JSON.stringify(config)).not.toContain(column.name);
    expect(JSON.stringify(config)).not.toContain(REMOVED_FIELD);
  });
});
