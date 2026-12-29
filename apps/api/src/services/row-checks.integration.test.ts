/**
 * A formula that is a rule of its rows (ADR 0233), against a real
 * database: what each way of writing a row is refused, what is left as it
 * was, and which formulas may be a rule.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AppError, type FormulaExpr } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadBindings } from "../auth/access.js";
import { withAudit } from "../data/audit-context.js";
import { importBaseSnapshot } from "../data/base-snapshot.js";
import { duplicateTable } from "../data/data-ops.js";
import { addRelation } from "../data/relations.js";
import { narrowOn } from "../data/rules.test-helpers.js";
import {
  addColumn,
  insertBase,
  insertTable,
  updateColumn,
} from "../data/schema-ops.js";
import { snapshotOf } from "../data/snapshot.test-helpers.js";
import { DiskStore } from "../files/index.js";
import {
  createRecords,
  listRecords,
  saveRecords,
  updateRecords,
} from "../public-api/operations.js";
import { accountActor, quietDeps } from "../public-api/callers.test-helpers.js";
import type { Actor, PublicApiDeps } from "../public-api/types.js";
import { writeSettings } from "../settings.js";
import { createTestDatabase } from "../test-database.js";
import { emptyStore } from "../files/store.test-helpers.js";
import { findLiveTable } from "./rows.js";

const suffix = randomBytes(6).toString("hex");
const col = (name: string): FormulaExpr => ({ op: "col", name });
const num = (value: number): FormulaExpr => ({ op: "num", value });
const IN_ORDER: FormulaExpr = {
  op: "gte",
  left: col("ends"),
  right: col("starts"),
};

/** The code and the detail a write was refused with, or "ok". */
async function refusal(write: Promise<unknown>): Promise<string> {
  try {
    await write;
    return "ok";
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    return error.detail === undefined
      ? error.code
      : `${error.code}: ${error.detail}`;
  }
}

describe("a formula that is a rule of its rows", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let deps: PublicApiDeps;
  let files: DiskStore;
  let owner: Actor;
  let baseId = "";

  const person = (name: string) => accountActor(db, name, suffix);

  /** A table of stays, each from a day to a day, for a number of guests. */
  async function stays(name: string, inBase = baseId) {
    return (
      await insertTable(db, owner.user.id, {
        baseId: inBase,
        name,
        columns: [
          { name: "title", label: "Title", fieldType: "text", unique: true },
          { name: "starts", label: "Starts", fieldType: "date" },
          { name: "ends", label: "Ends", fieldType: "date" },
          { name: "guests", label: "Guests", fieldType: "number" },
        ],
      })
    ).id;
  }

  const table = async (tableId: string) => {
    const found = await findLiveTable(db, tableId);
    if (!found) throw new Error("no table");
    return found;
  };

  /** A formula of the table, a rule of its rows unless said otherwise. */
  const formula = (
    tableId: string,
    name: string,
    label: string,
    expr: FormulaExpr,
    check = true,
  ) =>
    addColumn(db, owner.user.id, tableId, {
      name,
      label,
      fieldType: "formula",
      formula: expr,
      config: check ? { check: true } : {},
    });

  const add = (
    tableId: string,
    records: Record<string, unknown>[],
    actor: Actor = owner,
  ) =>
    createRecords(deps, actor, tableId, {
      records: records.map((fields) => ({ fields })),
    });
  const change = (
    tableId: string,
    id: string,
    fields: Record<string, unknown>,
    actor: Actor = owner,
  ) => updateRecords(deps, actor, tableId, { records: [{ id, fields }] });
  const titles = async (tableId: string) =>
    (await listRecords(deps, owner, tableId, { limit: "1000" })).records
      .map((record) => record.fields.title)
      .sort();

  beforeAll(async () => {
    const created = await createTestDatabase("row_checks");
    db = created.db;
    close = created.close;
    files = new DiskStore(await mkdtemp(join(tmpdir(), "tableurdb-checks-")));
    deps = quietDeps(db);
    owner = await person("Olive");
    baseId = (await insertBase(db, owner.user.id, { name: "Inn" })).id;
    owner = { ...owner, bindings: await loadBindings(db, owner.user.id) };
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("reads the hour where the instance is", async () => {
    const tableId = await stays("Deliveries");
    await addColumn(db, owner.user.id, tableId, {
      name: "comes",
      label: "Comes",
      fieldType: "datetime",
    });
    await formula(tableId, "by_noon", "Comes by noon", {
      op: "lt",
      left: { op: "call", fn: "hour", args: [col("comes")] },
      right: num(12),
    });
    const at = (comes: string) => refusal(add(tableId, [{ comes }]));
    // Eleven in the morning in Tokyo, then eight at night.
    expect(await at("2026-03-02T02:00:00Z")).toBe("ok");
    expect(await at("2026-03-02T11:00:00Z")).toBe("ok");
    await writeSettings(db, owner.user.id, { defaultTimeZone: "Asia/Tokyo" });
    try {
      expect(await at("2026-03-02T02:00:00Z")).toBe("ok");
      expect(await at("2026-03-02T11:00:00Z")).toBe(
        "row_check_failed: Comes by noon",
      );
    } finally {
      await writeSettings(db, owner.user.id, { defaultTimeZone: "UTC" });
    }
  });

  it("refuses a new row and a change it reads false of, and names itself", async () => {
    const tableId = await stays("Stays");
    await formula(tableId, "in_order", "Ends after it starts", IN_ORDER);
    const made = await add(tableId, [
      { title: "fair", starts: "2026-03-01", ends: "2026-03-04" },
      // Nothing to compare: the rule reads nothing, and refuses nothing.
      { title: "open", starts: "2026-03-01" },
      { title: "blank" },
    ]);
    const [fair = "", open = ""] = made.records.map((record) => record.id);
    expect(
      await refusal(
        add(tableId, [
          { title: "kept out", starts: "2026-03-01", ends: "2026-03-04" },
          { title: "back", starts: "2026-03-09", ends: "2026-03-04" },
        ]),
      ),
    ).toBe("row_check_failed: Ends after it starts");
    // None of a refused write stays.
    expect(await titles(tableId)).toEqual(["blank", "fair", "open"]);

    expect(await refusal(change(tableId, fair, { ends: "2026-02-27" }))).toBe(
      "row_check_failed: Ends after it starts",
    );
    expect(await refusal(change(tableId, open, { ends: "2026-02-27" }))).toBe(
      "row_check_failed: Ends after it starts",
    );
    expect(
      await refusal(
        change(tableId, fair, { starts: "2026-02-20", ends: "2026-02-27" }),
      ),
    ).toBe("ok");
  });

  it("holds a text to a regular expression, which a field's mask cannot say", async () => {
    const tableId = await stays("Coded");
    const coded = (source: string) =>
      addColumn(db, owner.user.id, tableId, {
        label: "Two letters, a dash, four digits",
        fieldType: "formula",
        formulaSource: source,
        config: { check: true },
      });
    await coded(
      'OR(IS_BLANK({Title}), REGEX_MATCH({Title}, "^[A-Z]{2}-[0-9]{4}$"))',
    );
    expect(await refusal(add(tableId, [{ title: "AB-1234" }]))).toBe("ok");
    expect(await refusal(add(tableId, [{ title: "ab-12" }]))).toBe(
      "row_check_failed: Two letters, a dash, four digits",
    );
    // A text that matches nothing is false, not nothing: the rule says
    // itself that an empty one passes.
    expect(await refusal(add(tableId, [{ guests: 2 }]))).toBe("ok");
  });

  it("leaves a row it would refuse until a field it reads is written", async () => {
    const tableId = await stays("Older");
    const made = await add(tableId, [
      { title: "old", starts: "2026-03-09", ends: "2026-03-04", guests: 2 },
    ]);
    const [old = ""] = made.records.map((record) => record.id);
    await formula(tableId, "in_order", "Ends after it starts", IN_ORDER);

    // Another field: the row is as wrong as it was, and no more.
    expect(await refusal(change(tableId, old, { guests: 3 }))).toBe("ok");
    expect(await refusal(change(tableId, old, { title: "older" }))).toBe("ok");
    // One the rule reads, left wrong, then put right.
    expect(await refusal(change(tableId, old, { starts: "2026-03-08" }))).toBe(
      "row_check_failed: Ends after it starts",
    );
    expect(await refusal(change(tableId, old, { starts: "2026-03-02" }))).toBe(
      "ok",
    );
  });

  it("reads through the formulas it names, and holds a row written by its key", async () => {
    const tableId = await stays("Rooms");
    await formula(
      tableId,
      "nights",
      "Nights",
      {
        op: "call",
        fn: "datetime_diff",
        args: [col("ends"), col("starts"), { op: "str", value: "days" }],
      },
      false,
    );
    await formula(tableId, "short", "A week at most", {
      op: "lte",
      left: col("nights"),
      right: num(7),
    });
    await formula(tableId, "some", "Someone comes", {
      op: "gt",
      left: col("guests"),
      right: num(0),
    });
    const save = (records: Record<string, unknown>[]) =>
      saveRecords(deps, owner, tableId, {
        key: "title",
        records: records.map((fields) => ({ fields })),
      });
    expect(
      await refusal(
        save([{ title: "a", starts: "2026-03-01", ends: "2026-03-05" }]),
      ),
    ).toBe("ok");
    // Found by its key and changed: the rule reads the dates through `nights`.
    expect(await refusal(save([{ title: "a", ends: "2026-03-20" }]))).toBe(
      "row_check_failed: A week at most",
    );
    // Not found, and added: every rule is asked of a new row.
    expect(await refusal(save([{ title: "b", guests: 0 }]))).toBe(
      "row_check_failed: Someone comes",
    );
    expect(await refusal(save([{ title: "a", guests: 2 }]))).toBe("ok");
    expect(await titles(tableId)).toEqual(["a"]);
  });

  it("refuses a field's change that would undo it, and names itself", async () => {
    const tableId = await stays("Changed");
    const nights: FormulaExpr = {
      op: "call",
      fn: "datetime_diff",
      args: [col("ends"), col("starts"), { op: "str", value: "days" }],
    };
    await formula(tableId, "nights", "Nights", nights, false);
    await formula(tableId, "short", "A week at most", {
      op: "lte",
      left: col("nights"),
      right: num(7),
    });
    const changed = async (name: string, change: Record<string, unknown>) =>
      refusal(
        updateColumn(db, owner.user.id, await table(tableId), {
          name,
          ...change,
        }),
      );
    // The formula it reads through, made to read the day's date.
    expect(
      await changed("nights", {
        config: {
          expr: {
            op: "call",
            fn: "datetime_diff",
            args: [
              { op: "call", fn: "today", args: [] },
              col("starts"),
              { op: "str", value: "days" },
            ],
          },
        },
      }),
    ).toBe("row_check_in_use: A week at most");
    // A yes or a no the rule gives as it is, made a number.
    await formula(
      tableId,
      "some",
      "Someone comes",
      { op: "gt", left: col("guests"), right: num(0) },
      false,
    );
    await formula(tableId, "held", "Held", col("some"));
    expect(
      await changed("some", {
        config: { expr: { op: "mul", left: col("guests"), right: num(2) } },
      }),
    ).toBe("row_check_in_use: Held");
    // Another way to count the same nights is taken, and so is a change
    // of a field no rule reads.
    expect(
      await changed("nights", {
        config: {
          expr: {
            op: "call",
            fn: "datetime_diff",
            args: [col("ends"), col("starts"), { op: "str", value: "hours" }],
          },
        },
      }),
    ).toBe("ok");
    expect(await changed("guests", { fieldType: "text" })).toBe("ok");
    expect(await changed("title", { label: "Name" })).toBe("ok");
  });

  it("holds a writer who sees none of it, and does not tell them its name", async () => {
    const tableId = await stays("Desk");
    await formula(tableId, "in_order", "Ends after it starts", IN_ORDER);
    const made = await add(tableId, [
      { title: "fair", starts: "2026-03-01", ends: "2026-03-04" },
    ]);
    const [fair = ""] = made.records.map((record) => record.id);
    const writer = async (name: string, hidden: readonly string[]) => {
      const actor = await person(name);
      await withAudit(db, { userId: owner.user.id }, (tx) =>
        tx
          .insertInto("attributions")
          .values({
            userId: actor.user.id,
            role: "editor",
            scope: "base",
            scopeId: baseId,
          })
          .execute(),
      );
      await narrowOn(db, owner.user.id, {
        tableId,
        userId: actor.user.id,
        rowFilter: null,
        viewIds: null,
        columns: ["title", "starts", "ends", "guests", "in_order"].map(
          (column) => ({
            column,
            access: hidden.includes(column)
              ? ("hide" as const)
              : ("write" as const),
          }),
        ),
      });
      return { ...actor, bindings: await loadBindings(db, actor.user.id) };
    };
    // The end and the rule hidden: the start alone is theirs to move.
    const blind = await writer("Bea", ["ends", "in_order"]);
    expect(
      await refusal(change(tableId, fair, { starts: "2026-03-09" }, blind)),
    ).toBe("row_check_failed");
    expect(
      await refusal(
        add(tableId, [{ title: "new", starts: "2026-03-09" }], blind),
      ),
    ).toBe("ok");
    const seeing = await writer("Cy", []);
    expect(
      await refusal(change(tableId, fair, { starts: "2026-03-09" }, seeing)),
    ).toBe("row_check_failed: Ends after it starts");
  });

  it("is refused of a formula that reads no true or false, or reads past its row", async () => {
    const tableId = await stays("Tried");
    const other = await stays("Others");
    await addRelation(db, owner.user.id, {
      tableId,
      name: "other",
      label: "Other",
      kind: "one_to_many",
      targetTableId: other,
    });
    const tried = (expr: FormulaExpr) =>
      refusal(
        formula(tableId, `f_${randomBytes(3).toString("hex")}`, "F", expr),
      );
    // A number, not a yes or a no.
    expect(await tried({ op: "mul", left: col("guests"), right: num(2) })).toBe(
      "row_check_invalid",
    );
    // A link, which the rows it names can change from their side.
    expect(
      await tried({ op: "call", fn: "is_blank", args: [col("other")] }),
    ).toBe("row_check_invalid");
    // Today: a row accepted yesterday would be refused unchanged.
    expect(
      await tried({
        op: "gte",
        left: col("starts"),
        right: { op: "call", fn: "today", args: [] },
      }),
    ).toBe("row_check_invalid");
    // The same formula is taken when it is not a rule, and refused when it
    // is made one.
    await formula(
      tableId,
      "upcoming",
      "Upcoming",
      {
        op: "gte",
        left: col("starts"),
        right: { op: "call", fn: "today", args: [] },
      },
      false,
    );
    const { config } = await db
      .selectFrom("dataColumns")
      .select("config")
      .where("tableId", "=", tableId)
      .where("name", "=", "upcoming")
      .executeTakeFirstOrThrow();
    expect(
      await refusal(
        updateColumn(db, owner.user.id, await table(tableId), {
          name: "upcoming",
          config: { ...config, check: true },
        }),
      ),
    ).toBe("row_check_invalid");
    // And a rule can be made of a formula, then let go.
    await formula(tableId, "in_order", "In order", IN_ORDER, false);
    const set = async (check: boolean) =>
      updateColumn(db, owner.user.id, await table(tableId), {
        name: "in_order",
        config: { expr: IN_ORDER, ...(check ? { check } : {}) },
      });
    const back = [{ title: "back", starts: "2026-03-09", ends: "2026-03-04" }];
    await set(true);
    expect(await refusal(add(tableId, back))).toBe(
      "row_check_failed: In order",
    );
    await set(false);
    expect(await refusal(add(tableId, back))).toBe("ok");
  });

  it("comes with a copy of its table, and with the rows it would refuse today", async () => {
    const { id: inn } = await insertBase(db, owner.user.id, { name: "Annex" });
    owner = { ...owner, bindings: await loadBindings(db, owner.user.id) };
    const tableId = await stays("Kept", inn);
    await add(tableId, [
      { title: "old", starts: "2026-03-09", ends: "2026-03-04" },
    ]);
    await formula(tableId, "in_order", "Ends after it starts", IN_ORDER);
    const back = [{ title: "back", starts: "2026-03-09", ends: "2026-03-04" }];

    const copy = await duplicateTable(db, owner.user.id, await table(tableId), {
      files: emptyStore,
      name: "Kept copy",
      withData: true,
    });
    expect(await titles(copy.id)).toEqual(["old"]);
    expect(await refusal(add(copy.id, back))).toBe(
      "row_check_failed: Ends after it starts",
    );

    const written = await snapshotOf(db, files, inn, { withData: true });
    try {
      const imported = await importBaseSnapshot(
        db,
        files,
        owner.user.id,
        written.snapshot,
        { readLines: written.readLines, maxRows: 1_000 },
      );
      owner = { ...owner, bindings: await loadBindings(db, owner.user.id) };
      const again = await db
        .selectFrom("dataTables")
        .select("id")
        .where("baseId", "=", imported.baseId)
        .where("name", "=", "Kept")
        .executeTakeFirstOrThrow();
      expect(await titles(again.id)).toEqual(["old"]);
      expect(await refusal(add(again.id, back))).toBe(
        "row_check_failed: Ends after it starts",
      );
    } finally {
      await written.close();
    }
  });
});
