/**
 * A field deleted for good leaves its name to no other field of its table
 * (ADR 0281): what the history, the trash of rows and the database still hold
 * under it is never read, told or written as another field's.
 */
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withAudit } from "../data/audit-context.js";
import { isUniqueViolation, purgeColumn } from "../data/schema-ops.js";
import { addLocalGroupMember, createLocalGroup } from "../scim/groups.js";
import { adminBench } from "./admin-bench.test-helpers.js";
import {
  enrollTotp,
  errorCode,
  signUpProved,
  type TestBrowser,
} from "./caller.test-helpers.js";

const TEXT = { fieldType: "text" as const };

describe("the name of a field deleted for good", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let owner: TestBrowser;
  let ownerId = "";
  let baseId = "";
  const { browser, account, start } = adminBench(
    "former_names",
    "correct horse battery staple",
  );

  beforeAll(async () => {
    ({ db, close } = await start());
    owner = browser();
    ownerId = await signUpProved(owner, db, account("owner"));
    await enrollTotp(owner);
    baseId = (await owner.call().catalog.createBase({ name: "Names" })).id;
  }, 180_000);
  afterAll(async () => {
    await close?.();
  });

  const table = async (name: string, columns: readonly string[]) =>
    (
      await owner.call().catalog.createTable({
        baseId,
        name,
        columns: columns.map((label) => ({
          name: label.toLowerCase(),
          label,
          ...TEXT,
        })),
      })
    ).id;

  /** Deletes a field, then empties the trash of it. */
  const deleteForGood = async (tableId: string, name: string) => {
    await owner.call().catalog.deleteColumn({ tableId, name });
    const field = await db
      .selectFrom("dataColumns")
      .select("id")
      .where("tableId", "=", tableId)
      .where("name", "=", name)
      .executeTakeFirstOrThrow();
    await purgeColumn(db, ownerId, field.id);
  };

  it("is taken by no field made since, however it is made", async () => {
    const as = owner.call();
    const offices = await table("Offices", ["City", "Back"]);
    const tableId = await table("People", [
      "Title",
      "Plain",
      "Office",
      "Place",
    ]);
    await as.catalog.duplicateColumn({ tableId, name: "title" });
    const copied = (
      await db
        .selectFrom("dataColumns")
        .select("name")
        .where("tableId", "=", tableId)
        .where("name", "like", "title_%")
        .executeTakeFirstOrThrow()
    ).name;
    for (const name of ["plain", "office", "place", copied]) {
      await deleteForGood(tableId, name);
    }
    await deleteForGood(offices, "back");

    const plain = await as.catalog.addColumn({
      tableId,
      label: "Plain",
      ...TEXT,
    });
    const link = await as.catalog.addRelation({
      tableId,
      label: "Office",
      kind: "one_to_many",
      targetTableId: offices,
      twoWay: true,
      inverseLabel: "Back",
    });
    const place = await as.catalog.addLookup({
      tableId,
      label: "Place",
      relation: link.name,
      target: "city",
    });
    await as.catalog.duplicateColumn({ tableId, name: "title" });
    const names = async (id: string) =>
      (
        await db
          .selectFrom("dataColumns")
          .select("name")
          .where("tableId", "=", id)
          .orderBy("name")
          .execute()
      ).map((field) => field.name);
    expect([plain.name, link.name, place.name]).toEqual([
      "plain_2",
      "office_2",
      "place_2",
    ]);
    expect(await names(tableId)).not.toContain(copied);
    expect(await names(tableId)).toHaveLength(5);
    expect(await names(offices)).toContain("back_2");

    // One asked for by its name is refused, as while it is in the trash.
    expect(
      await errorCode(
        as.catalog.addColumn({
          tableId,
          name: "plain",
          label: "Plain once more",
          ...TEXT,
        }),
      ),
    ).toBe("column_already_exists");
    // Nor does the database take it from who did not look.
    await expect(
      withAudit(db, { userId: ownerId, tableId }, (tx) =>
        tx
          .insertInto("dataColumns")
          .values({
            tableId,
            name: "plain",
            physicalName: "anything",
            label: "Plain once more",
            fieldType: "text",
          })
          .execute(),
      ),
    ).rejects.toSatisfy(isUniqueViolation);
    // It is that table's alone.
    const free = await as.catalog.addColumn({
      tableId: offices,
      label: "Plain",
      ...TEXT,
    });
    expect(free.name).toBe("plain");
  });

  it("tells and gives back the values it had as no other field's", async () => {
    const as = owner.call();
    const reader = browser();
    const readerId = await signUpProved(reader, db, account("reader"));
    await enrollTotp(reader);
    const { id: groupId } = await createLocalGroup(db, ownerId, {
      displayName: "Readers",
      description: null,
    });
    await addLocalGroupMember(db, ownerId, { groupId, userId: readerId });
    const tableId = await table("Staff", ["Title", "Salary"]);
    const add = (title: string, salary: string) =>
      as.rows.insert({ tableId, values: { title, salary } });
    const ana = await add("Ana", "100000");
    const ben = await add("Ben", "200000");
    await as.rows.updateMany({
      tableId,
      updates: [{ rowId: ana.id, values: { title: "Anna", salary: "110000" } }],
    });
    await as.rows.deleteMany({ tableId, rowIds: [ben.id] });
    await as.catalog.setTableRole({ tableId, groupId, role: "viewer" });
    const allow = (column: string, access: "hide" | "read") =>
      as.catalog.setTableAcl({
        tableId,
        groupId,
        rowFilter: null,
        columns: [
          { column: "title", access: "read" },
          { column, access },
        ],
      });
    await allow("salary", "hide");
    await deleteForGood(tableId, "salary");
    const made = await as.catalog.addColumn({
      tableId,
      label: "Salary",
      ...TEXT,
    });
    await allow(made.name, "read");

    // The history of the first is not the second's to tell.
    const told = await reader.call().rows.audit({ tableId, recordId: ana.id });
    expect(JSON.stringify(told)).toContain("Anna");
    expect(JSON.stringify(told)).not.toMatch(/1[01]0000/);

    // A row put back, a change taken back: the second is left as it is.
    await as.rows.restore({ tableId, rowIds: [ben.id] });
    const change = (
      await as.rows.audit({ tableId, recordId: ana.id })
    ).events.find((event) => event.action === "update");
    if (!change?.id) throw new Error("no change");
    const takeBack = (field: string, seen: Record<string, string>) =>
      errorCode(
        as.rows.revert({
          tableId,
          recordId: ana.id,
          eventId: change.id ?? "",
          field,
          seen,
        }),
      );
    expect(await takeBack("title", { title: "Anna" })).toBe("ok");
    expect(await takeBack("salary", {})).not.toBe("ok");
    const { rows } = await as.rows.read({ tableId, limit: 10 });
    expect(
      rows.map((row) => [row.title, row[made.name] ?? null]).sort(),
    ).toEqual([
      ["Ana", null],
      ["Ben", null],
    ]);
  });
});
