/**
 * A field of a client's table deleted for good (ADR 0281): the side table keeps
 * its column and the values in it, and no field made later reads them.
 */
import { tmpdir } from "node:os";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withAudit } from "../data/audit-context.js";
import { loadEngine } from "../data/engine.js";
import { freeFormerNames } from "../data/former-fields.test-helpers.js";
import { readPage } from "../data/rows.js";
import { addColumn, purgeColumn } from "../data/schema-ops.js";
import { removeTable } from "../data/tables.js";
import { DiskStore } from "../files/index.js";
import { loadRowScope, updateRows } from "../services/rows.js";
import {
  clientSource,
  type ClientSource,
} from "./client-source.test-helpers.js";
import { exposeTables, refreshExposedTable } from "./expose.js";
import { updateSource } from "./sources.js";

describe("a field deleted for good from a client's table", () => {
  let bench: ClientSource;

  beforeAll(async () => {
    bench = await clientSource({
      name: "former_side",
      table: "people",
      tables: (role) => [
        "create table teams (id int primary key, title text)",
        "create table people (id int primary key, name text, grade text, team int references teams)",
        "insert into teams values (7, 'North')",
        "insert into people values (1, 'Ana', 'A', 7), (2, 'Ben', 'B', null)",
        "create table tasks (id int primary key, person int references people)",
        `grant select on people, tasks, teams to ${role}`,
        `create schema side authorization ${role}`,
      ],
    });
    await updateSource(bench.deps, bench.actor, {
      id: bench.sourceId,
      sideSchema: "side",
    });
  }, 180_000);
  afterAll(async () => {
    await bench.close();
  });

  const add = (label: string, fieldType: "text" | "number" = "text") =>
    addColumn(bench.db, bench.actor, bench.tableId, { label, fieldType });
  const field = (name: string) =>
    bench.db
      .selectFrom("dataColumns")
      .select(["id", "physicalName", "fieldType"])
      .where("tableId", "=", bench.tableId)
      .where("name", "=", name)
      .executeTakeFirstOrThrow();
  const deleteForGood = async (name: string) => {
    const { id } = await field(name);
    await withAudit(bench.db, { userId: bench.actor }, (tx) =>
      tx
        .updateTable("dataColumns")
        .set({ deletedAt: new Date() })
        .where("id", "=", id)
        .execute(),
    );
    await purgeColumn(bench.db, bench.actor, id);
  };
  const sideTable = () => `tableurdb_t_${bench.tableId.replaceAll("-", "")}`;
  const expose = async (name: string) => {
    const { tableIds } = await exposeTables(bench.deps, bench.actor, {
      sourceId: bench.sourceId,
      baseId: bench.baseId,
      tables: [{ schema: "public", name }],
    });
    return tableIds[0] ?? "";
  };
  const remove = (tableId: string) =>
    removeTable(
      bench.db,
      new DiskStore(tmpdir()),
      bench.actor,
      tableId,
      () => undefined,
    );
  const values = async (name: string) => {
    const { engine } = await loadEngine(bench.db, bench.tableId, () => true);
    const { rows } = await readPage(
      bench.db,
      engine,
      { limit: 10, timeZone: "UTC" },
      { total: false },
    );
    return rows.map((row) => row[name] ?? null);
  };

  it.each([
    ["Memo", "memo"],
    // As long as names get: the number that tells two apart is cut from the
    // column's name.
    ["9".repeat(48), `f_${"9".repeat(48)}`],
  ])("gives none of its values to one made later: %s", async (label, name) => {
    const first = await add(label);
    expect(first.name).toBe(name);
    const table = await bench.db
      .selectFrom("dataTables")
      .selectAll()
      .where("id", "=", bench.tableId)
      .executeTakeFirstOrThrow();
    const { actorId: userId, bindings } = bench.scope;
    await updateRows(
      bench.services(),
      await loadRowScope(bench.db, { userId, bindings }, table),
      [{ rowId: "1", values: { [name]: "do not renew" } }],
      { source: "web" },
    );
    expect(await values(name)).toContain("do not renew");
    await deleteForGood(name);

    // A number would not even read what the first one held.
    const second = await add(label, "number");
    expect(second.name).toBe(`${name}_2`);
    expect(await values(second.name)).toEqual([null, null]);
  });

  it("leaves alone a side column its catalog does not know, and what it holds", async () => {
    // As after a backup of TableurDB is restored beside a later client's.
    await bench.client.query(
      `update side.${sideTable()} set tableurdb_memo_2 = 41`,
    );
    await deleteForGood("memo_2");
    await freeFormerNames(bench.db);
    await withAudit(bench.db, { userId: bench.actor }, (tx) =>
      tx
        .updateTable("dataTables")
        .set({ externalSide: null })
        .where("id", "=", bench.tableId)
        .execute(),
    );
    const { name } = await add("Memo", "number");
    expect(name).toBe("memo");
    expect((await field(name)).physicalName).toBe("tableurdb_memo_3");
    expect(await values(name)).toEqual([null, null]);
  });

  it("is not taken by the list of the rows that link to it", async () => {
    const tasks = await expose("tasks");
    expect(await field("tasks")).toBeDefined();
    await remove(tasks);
    await expose("tasks");
    expect(await field("tasks_2")).toBeDefined();
  });

  it("is a client's column's again once its table is read again", async () => {
    await deleteForGood("grade");
    await refreshExposedTable(bench.deps, bench.actor, bench.tableId);
    expect((await field("grade")).physicalName).toBe("grade");
    expect((await values("grade")).sort()).toEqual(["A", "B"]);
    // One a field of TableurDB's cannot take meanwhile.
    await deleteForGood("grade");
    expect((await add("Grade")).name).toBe("grade_2");
    await refreshExposedTable(bench.deps, bench.actor, bench.tableId);
    expect((await field("grade")).physicalName).toBe("grade");
  });

  it("is a client's key's again, whose linked table was deleted for good", async () => {
    const teams = await expose("teams");
    await refreshExposedTable(bench.deps, bench.actor, bench.tableId);
    expect((await field("team")).fieldType).toBe("relation_one_to_many");
    await remove(teams);
    await refreshExposedTable(bench.deps, bench.actor, bench.tableId);
    expect((await field("team")).fieldType).toBe("number");
    expect((await values("team")).sort()).toEqual(["7", null]);
  });

  it("is no column's again when it was deleted by an earlier version", async () => {
    await deleteForGood("grade");
    // What the upgrade reads in the trail: not all that named it was marked.
    await bench.db
      .updateTable("formerFields")
      .set({ comesBack: false })
      .execute();
    await refreshExposedTable(bench.deps, bench.actor, bench.tableId);
    expect((await field("grade_3")).physicalName).toBe("grade");
  });
});
