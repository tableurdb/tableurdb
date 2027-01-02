/**
 * A value already there when its field was given a limit comes back as it
 * was, whatever gives it back: a restore point, a copy of its table or of its
 * field, the trash, an undo by the API, an earlier version of its row. What
 * someone writes anew is held to every limit.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AppError, type CellValue, madeNames } from "@tableurdb/core";
import type { Database, TableRow } from "@tableurdb/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadBindings } from "../auth/access.js";
import { keyRing } from "../auth/key-ring.js";
import { duplicateColumn, duplicateTable } from "../data/data-ops.js";
import { loadEngine } from "../data/engine.js";
import { makeRestorePoint, restoreFromPoint } from "../data/restore-points.js";
import { readPage, storedRow } from "../data/rows.js";
import {
  type ColumnUpdate,
  insertBase,
  insertTable,
  updateColumn,
} from "../data/schema-ops.js";
import { DiskStore } from "../files/disk.js";
import { emptyStore } from "../files/store.test-helpers.js";
import { undoChange, updateRecords } from "../public-api/operations.js";
import type { Actor, PublicApiDeps } from "../public-api/types.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { createTestDatabase } from "../test-database.js";
import { revertRow } from "./revert-row.js";
import {
  createRows,
  deleteRows,
  findLiveTable,
  loadRowScope,
  restoreRows,
  updateRows,
} from "./rows.js";

const suffix = randomBytes(6).toString("hex");
const WEB = { source: "web" } as const;
const options = (...names: string[]) => ({
  options: names.map((name) => ({ name, color: "gray" })),
});

/**
 * One field of each kind a limit may be set on: what a row holds, the limit
 * it is past once `limited` is saved, what the field takes still, and how
 * what it no longer takes is refused.
 */
const LIMITS = [
  {
    name: "qty",
    fieldType: "number",
    held: "500",
    limited: { max: "100" },
    takes: "7",
    refusal: "value_out_of_range",
  },
  {
    name: "code",
    fieldType: "text",
    held: "eleven char",
    limited: { maxLength: 4 },
    takes: "four",
    refusal: "value_too_long",
  },
  {
    name: "plate",
    fieldType: "text",
    held: "free",
    limited: { mask: "##" },
    takes: "12",
    refusal: "value_mismatch",
  },
  {
    name: "day",
    fieldType: "date",
    held: "1999-01-01",
    limited: { min: "2020-01-01" },
    takes: "2024-05-06",
    refusal: "value_out_of_range",
  },
  {
    name: "moment",
    fieldType: "datetime",
    held: "1999-01-01T10:00:00+00:00",
    limited: { min: "2020-01-01T00:00:00Z" },
    takes: "2024-05-06T10:00:00+00:00",
    refusal: "value_out_of_range",
  },
  {
    name: "stars",
    fieldType: "rating",
    held: 5,
    limited: { ratingMax: 3 },
    takes: 2,
    refusal: "invalid_cell",
  },
  {
    name: "state",
    fieldType: "single_select",
    config: options("Open", "Waiting"),
    held: "Waiting",
    limited: options("Open"),
    takes: "Open",
    refusal: "invalid_cell",
  },
  {
    name: "tags",
    fieldType: "multi_select",
    config: options("Open", "Waiting"),
    held: ["Open", "Waiting"],
    limited: options("Open"),
    takes: ["Open"],
    refusal: "invalid_cell",
  },
] as const;

const HELD: Record<string, CellValue> = Object.fromEntries(
  LIMITS.map(({ name, held }) => [name, held as CellValue]),
);
const TAKEN: Record<string, CellValue> = Object.fromEntries(
  LIMITS.map(({ name, takes }) => [name, takes as CellValue]),
);

async function code(call: Promise<unknown>): Promise<string> {
  try {
    await call;
  } catch (error) {
    if (error instanceof AppError) return error.code;
    throw error;
  }
  return "ok";
}

describe("a value already there when its field was limited", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let files: DiskStore;
  let deps: PublicApiDeps;
  let owner = "";
  let baseId = "";
  let table: TableRow;
  /** The row past every limit, and the change that wrote over its values. */
  let rowId = "";
  let tables = 0;

  const scope = async (of: TableRow = table) =>
    loadRowScope(
      db,
      { userId: owner, bindings: await loadBindings(db, owner) },
      of,
    );
  const services = () => ({
    db,
    bus: recordingBus().bus,
    log: () => undefined,
  });
  const api = async (): Promise<Actor> => ({
    user: {
      id: owner,
      email: `owner-${suffix}@example.org`,
      displayName: "Owner",
      isAdmin: false,
      isSupport: false,
      isAuditor: false,
      instanceRoles: [],
    },
    bindings: await loadBindings(db, owner),
  });
  /** The fields of the rows of a table, as a page reads them. */
  const read = async (tableId: string, names: readonly string[]) => {
    const { engine } = await loadEngine(db, tableId, () => true);
    const { rows } = await readPage(
      db,
      engine,
      { limit: 10, timeZone: "UTC" },
      { total: false },
    );
    return rows.map((row) =>
      Object.fromEntries(
        names.map((name) => {
          const value = row[name];
          return [name, value instanceof Date ? value.toISOString() : value];
        }),
      ),
    );
  };
  const NAMES = Object.keys(HELD);
  let heldRead: Record<string, unknown> = {};

  /** A table whose one row holds a value of each kind, then limited. */
  beforeEach(async () => {
    tables += 1;
    const made = await insertTable(db, owner, {
      baseId,
      name: `Kept ${String(tables)}`,
      columns: [
        { name: "name", label: "Name", fieldType: "text" },
        ...LIMITS.map((limit) => ({
          name: limit.name,
          label: limit.name,
          fieldType: limit.fieldType,
          config: "config" in limit ? limit.config : undefined,
        })),
      ] as Parameters<typeof insertTable>[2]["columns"],
    });
    const found = await findLiveTable(db, made.id);
    if (!found) throw new Error("no table");
    table = found;
    const [id] = await createRows(
      services(),
      await scope(),
      [{ values: { name: "First", ...HELD } }],
      WEB,
    );
    rowId = id ?? "";
    [heldRead = {}] = await read(table.id, NAMES);
    for (const { name, limited } of LIMITS) {
      await limit({ name, config: limited });
    }
  });
  const limit = (change: Omit<ColumnUpdate, "config"> & { config: object }) =>
    updateColumn(db, owner, table, change as ColumnUpdate);

  beforeAll(async () => {
    const created = await createTestDatabase("given_back");
    db = created.db;
    close = created.close;
    files = new DiskStore(await mkdtemp(join(tmpdir(), "tableurdb-files-")));
    deps = {
      db,
      bus: recordingBus().bus,
      publicUrl: "https://grid.example.org",
      keys: keyRing(randomBytes(32)),
      log: () => undefined,
    };
    owner = (
      await db
        .insertInto("users")
        .values({
          email: `owner-${suffix}@example.org`,
          displayName: "Owner",
        })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    baseId = (await insertBase(db, owner, { name: "Given back" })).id;
  });

  afterAll(async () => {
    await close?.();
  });

  it.each(LIMITS)("is refused when typed anew: $name", async (limited) => {
    const typed = { [limited.name]: limited.held as CellValue };
    expect(
      await code(
        createRows(services(), await scope(), [{ values: typed }], WEB),
      ),
    ).toBe(limited.refusal);
    expect(
      await code(
        updateRows(
          services(),
          await scope(),
          [{ rowId, values: { [limited.name]: HELD[limited.name] ?? null } }],
          WEB,
        ),
      ),
    ).toBe(limited.refusal);
  });

  it("comes back from a restore point", async () => {
    const point = await makeRestorePoint(
      { db, files, maxRows: 1_000 },
      { userId: owner, baseId },
    );
    const restored = await restoreFromPoint(
      { db, files, maxRows: 1_000, maxFileBytes: 1_000, names: madeNames() },
      { userId: owner, restorePointId: point.id },
    );
    const copy = await db
      .selectFrom("dataTables")
      .select("id")
      .where("baseId", "=", restored.baseId)
      .where("name", "=", table.name)
      .executeTakeFirstOrThrow();
    expect(await read(copy.id, NAMES)).toEqual([heldRead]);
  });

  it("is in the copy of its table", async () => {
    const copy = await duplicateTable(db, owner, table, {
      files: emptyStore,
      name: `${table.name} (copy)`,
      withData: true,
    });
    expect(await read(copy.id, NAMES)).toEqual([heldRead]);
  });

  it.each(LIMITS)("is in the copy of its field: $name", async ({ name }) => {
    const copy = await duplicateColumn(db, owner, table, name);
    expect(copy.skipped).toBe(0);
    const [row] = await read(table.id, [name, copy.name]);
    expect(row).toEqual({
      [name]: heldRead[name],
      [copy.name]: heldRead[name],
    });
  });

  it("comes back from the trash with its row", async () => {
    await deleteRows(services(), await scope(), [rowId], WEB);
    const back = await restoreRows(services(), await scope(), [rowId], WEB);
    expect(back).toMatchObject({ ids: [rowId], valuesCleared: 0 });
    expect(await read(table.id, NAMES)).toEqual([heldRead]);
  });

  it("comes back when a program undoes what it wrote over it", async () => {
    const { change } = await updateRecords(deps, await api(), table.id, {
      records: [{ id: rowId, fields: TAKEN }],
    });
    expect(await read(table.id, ["qty", "state"])).toEqual([
      { qty: "7", state: "Open" },
    ]);
    await undoChange(deps, await api(), table.id, change ?? "");
    expect(await read(table.id, NAMES)).toEqual([heldRead]);
  });

  it("comes back from its row's history, a cell emptied before its field was required too", async () => {
    await updateRows(
      services(),
      await scope(),
      [{ rowId, values: { name: null } }],
      WEB,
    );
    const emptied = await lastWrite();
    await updateRows(
      services(),
      await scope(),
      [{ rowId, values: { name: "Second", ...TAKEN } }],
      WEB,
    );
    const filled = await lastWrite();
    expect(filled).not.toBe(emptied);
    await updateColumn(db, owner, table, { name: "name", required: true });
    const seen = async () => ({
      tableurdb_updated_at: (await storedRow(db, table.physicalName, rowId))
        .tableurdb_updated_at,
    });
    await revertRow(services(), await scope(), {
      recordId: rowId,
      eventId: filled,
      seen: await seen(),
    });
    expect(await read(table.id, ["name", ...NAMES])).toEqual([
      { name: null, ...heldRead },
    ]);
  });

  const lastWrite = async () =>
    (
      await db
        .selectFrom("auditEvents")
        .select("id")
        .where("tableId", "=", table.id)
        .where("recordId", "=", rowId)
        .where("action", "=", "update")
        .orderBy("id", "desc")
        .executeTakeFirstOrThrow()
    ).id;

  it("leaves no field behind when a copy cannot be filled", async () => {
    // None of its rows can be written.
    const failing = { ...table, physicalName: "no_such_table" };
    const before = await fieldsOf();
    await expect(duplicateColumn(db, owner, failing, "qty")).rejects.toThrow();
    expect(await fieldsOf()).toEqual(before);
  });

  const fieldsOf = async () =>
    (
      await db
        .selectFrom("dataColumns")
        .select("name")
        .where("tableId", "=", table.id)
        .orderBy("name")
        .execute()
    ).map(({ name }) => name);
});
