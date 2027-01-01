/**
 * A client's row goes by its key: one whose key a write changes is the same
 * row under another identifier, and all that the write does next, and leaves
 * on the trail, is about that one.
 */
import { AppError } from "@tableurdb/core";
import { runStatement } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadBindings } from "../auth/access.js";
import { setMemberRole } from "../data/members.js";
import { readPage } from "../data/rows.js";
import { narrowOn } from "../data/rules.test-helpers.js";
import { addColumn } from "../data/schema-ops.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import {
  findLiveTable,
  loadRowScope,
  type RowScope,
  updateRows,
} from "../services/rows.js";
import {
  type ClientSource,
  clientSource,
} from "./client-source.test-helpers.js";
import { updateSource } from "./sources.js";
import { readExternalAudit, settleExternalWrites } from "./writes.js";

describe("a client's row whose key is written", () => {
  let source: ClientSource;
  let id = "";
  let label = "";
  let note = "";
  let place = "";
  let scope: RowScope;
  const web = { source: "web" } as const;

  beforeAll(async () => {
    source = await clientSource({
      name: "written_key",
      table: "orders",
      tables: (role) => [
        "create table orders (id int primary key, label text)",
        "insert into orders values (1, 'Open'), (2, 'Open'), (3, 'Open')",
        `grant select, update on orders to ${role}`,
        `create schema side authorization ${role}`,
      ],
      writes: { update: true, insert: false, delete: false },
      kept: ["Note"],
    });
    id = source.field("id");
    label = source.field("label");
    note = source.kept[0] ?? "";
    // One field more, which the client's server keeps beside its table.
    await updateSource(source.deps, source.actor, {
      id: source.sourceId,
      sideSchema: "side",
    });
    ({ name: place } = await addColumn(
      source.db,
      source.actor,
      source.tableId,
      { label: "Place", fieldType: "text" },
    ));
    scope = await scopeOf(source.actor);
  });

  afterAll(async () => {
    await source.close();
  });

  const scopeOf = async (userId: string) => {
    const { db, tableId } = source;
    const table = await findLiveTable(db, tableId);
    if (!table) throw new Error("no table");
    const bindings = await loadBindings(db, userId);
    return loadRowScope(db, { userId, bindings }, table);
  };
  const read = async (rowId: string) =>
    (
      await readPage(
        source.db,
        scope.engine,
        { rowIds: [rowId], limit: 1, timeZone: "UTC" },
        { total: false },
      )
    ).rows[0];

  it("is given back by its new one, with what is kept beside it, and confirmed", async () => {
    const moved: string[][] = [];
    const { bus, published } = recordingBus();
    const values = {
      [id]: 11,
      [label]: "Paid",
      [note]: "Call back",
      [place]: "North",
    };
    expect(
      await updateRows(
        { ...source.services(), bus },
        scope,
        [
          { rowId: "1", values },
          { rowId: "2", values: { [label]: "Paid" } },
        ],
        { ...web, moved: (...row) => moved.push(row) },
      ),
    ).toEqual(["11", "2"]);
    expect(moved).toEqual([[source.tableId, "1", "11"]]);
    // Whoever shows it by its former key reads that it is there no more.
    expect(published.map(({ message }) => message)).toContainEqual(
      expect.objectContaining({ op: "update", rowIds: ["1", "2", "11"] }),
    );
    expect(await read("1")).toBeUndefined();
    expect(await read("11")).toMatchObject({
      [label]: "Paid",
      [note]: "Call back",
      [place]: "North",
    });
    await settleExternalWrites(source.db, () => undefined);
    expect(await source.steps("1")).toEqual(["applied", "confirmed"]);
    // Where the row is now, its history says the change that took it there.
    expect(await readExternalAudit(source.db, source.tableId, "11")).toEqual([
      expect.objectContaining({
        oldValue: expect.objectContaining({ [id]: "1" }) as unknown,
        newValue: expect.objectContaining({ [id]: 11 }) as unknown,
        state: "confirmed",
      }),
    ]);
  });

  it("is told of by its new one to what follows a write", async () => {
    await updateRows(
      source.services(),
      scope,
      [{ rowId: "11", values: { [id]: 12 } }],
      web,
    );
    const { detail } = await source.db
      .selectFrom("externalWriteSteps as s")
      .innerJoin("externalWrites as w", "w.id", "s.writeId")
      .select("s.detail")
      .where("w.rowId", "=", "11")
      .where("s.step", "=", "applied")
      .executeTakeFirstOrThrow();
    expect(detail).toMatchObject({ rowId: "12", row: { [id]: "12" } });
    const queued = await runStatement<{ event: object }>(source.db, {
      text: "select e as event from graphile_worker._private_jobs j, json_array_elements(j.payload -> 'events') e",
      values: [],
    });
    expect(queued.at(-1)?.event).toMatchObject({
      event: "update",
      rowId: "12",
      columns: [id],
    });
  });

  it("stays in the rule of its writer, or is not written", async () => {
    const { id: userId } = await source.db
      .insertInto("users")
      .values({ email: "editor@example.com", displayName: "Editor" })
      .returning("id")
      .executeTakeFirstOrThrow();
    const { db, actor, baseId, tableId } = source;
    await setMemberRole(db, actor, { baseId, userId, role: "editor" });
    await narrowOn(db, actor, {
      tableId,
      userId,
      rowFilter: {
        conjunction: "and",
        conditions: [{ column: label, op: "is", value: "Open" }],
      },
      columns: [],
    });
    const theirs = await scopeOf(userId);
    const write = (values: Record<string, string | number>) =>
      updateRows(
        source.services(),
        theirs,
        [{ rowId: "3", values }],
        web,
      ).catch((error: unknown) =>
        error instanceof AppError ? error.code : String(error),
      );
    expect(await write({ [id]: 30, [label]: "Paid" })).toBe("row_outside_rule");
    expect(await read("3")).toMatchObject({ [label]: "Open" });
    expect(await write({ [id]: 31 })).toEqual(["31"]);
  });
});
