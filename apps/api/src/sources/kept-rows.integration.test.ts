/**
 * A row added to a client's table under the key of one that is gone: nothing
 * that TableurDB kept for that one is the new one's.
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { CellValue } from "@tableurdb/core";
import { sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sqlArray } from "../auth/delegated.js";
import { withAudit } from "../data/audit-context.js";
import { addComment, countComments, listComments } from "../data/comments.js";
import { attachSignatures, readPage } from "../data/rows.js";
import { addRowProposal, listRowProposals } from "../data/row-proposals.js";
import { addColumn, insertBase } from "../data/schema-ops.js";
import { followRow, rowFollowers } from "../data/row-followers.js";
import {
  changeStatus,
  createRows,
  deleteRows,
  loadRowScope,
  restoreRows,
  updateRows,
} from "../services/rows.js";
import {
  type ClientSource,
  clientSource,
} from "./client-source.test-helpers.js";
import { saveTableCircuit } from "../data/status-circuits.js";
import { exposeTables, setTableWrites } from "./expose.js";
import { ROW_COLUMNS } from "./kept-rows.js";
import { readClientHistory } from "./row-history.js";
import { updateSource } from "./sources.js";
import { attachExternalStatuses, transitionExternalRow } from "./statuses.js";
import { settleExternalWrites } from "./writes.js";

describe("a row added under the key of one that is gone", () => {
  let source: ClientSource;
  let note = "";
  let label = "";

  beforeAll(async () => {
    source = await clientSource({
      name: "kept_rows",
      table: "orders",
      tables: (role) => [
        "create table orders (code text primary key, label text)",
        `grant select, insert, update, delete on orders to ${role}`,
        `create schema side authorization ${role}`,
      ],
      writes: { update: true, insert: true, delete: true },
      kept: ["Note"],
    });
    note = source.kept[0] ?? "";
    label = source.field("label");
  });

  afterAll(async () => {
    await source.close();
  });

  beforeEach(async () => {
    await source.client.query("truncate orders");
  });

  const meta = { source: "web" };
  const add = (code: string, values: Record<string, CellValue> = {}) =>
    createRows(
      source.services(),
      source.scope,
      [{ values: { [source.field("code")]: code, ...values } }],
      meta,
    );
  const row = async (rowId: string) => {
    const { rows } = await readPage(
      source.db,
      source.scope.engine,
      { rowIds: [rowId], limit: 1, timeZone: "UTC" },
      { total: false },
    );
    await attachExternalStatuses(source.db, source.scope.engine, rows);
    const [signed] = await attachSignatures(
      source.db,
      { id: source.tableId, external: true },
      rows,
    );
    return {
      note: signed?.[note] ?? null,
      status: signed?.tableurdb_status,
      signature: signed?.tableurdb_signature?.meaning ?? null,
    };
  };
  const owner = () => ({ ...source.scope, role: "owner" as const });
  const step = (rowId: string, next: "submitted" | "locked") =>
    changeStatus(source.services(), owner(), rowId, next, meta);
  const sign = (rowId: string) =>
    transitionExternalRow(source.db, {
      userId: source.actor,
      role: "owner",
      table: source.scope.table,
      rowId,
      transitionKey: "sign",
      proved: "password",
      meaning: "Approved",
      source: "web",
      depth: 0,
    });
  const comments = (rowId: string) =>
    listComments(source.db, source.tableId, rowId, [note, label]);
  const place = (rowId: string) => ({ tableId: source.tableId, rowId });
  const blank = { note: null, status: "draft", signature: null };
  /** Another program takes the row away. */
  const gone = (code: string) =>
    source.client.query("delete from orders where code = $1", [code]);

  it("knows every column that names a row", async () => {
    const { rows } = await sql<{ name: string }>`
      select c.table_name || '.' || c.column_name as name
        from information_schema.columns c
        join information_schema.tables t using (table_schema, table_name)
       where c.table_schema = 'public' and t.table_type = 'BASE TABLE'
         and c.column_name ~ '(^|_)(row|record)_ids?$'
       order by 1
    `.execute(source.db);
    expect(Object.keys(ROW_COLUMNS).sort()).toEqual(
      rows.map(({ name }) => name).sort(),
    );
  });

  it("has neither its status, its signature, nor its values", async () => {
    await add("A", { [note]: "Call back" });
    await step("A", "submitted");
    await add("B");
    await step("B", "submitted");
    await step("B", "locked");
    await sign("B");
    expect(await row("B")).toEqual({
      note: null,
      status: "signed",
      signature: "Approved",
    });
    await gone("A");
    await gone("B");
    await add("A");
    await add("B");
    expect(await row("A")).toEqual(blank);
    expect(await row("B")).toEqual(blank);
    // It goes its own way from there.
    await updateRows(
      source.services(),
      source.scope,
      [{ rowId: "B", values: { [label]: "New" } }],
      meta,
    );
    await step("B", "submitted");
    expect(await row("B")).toEqual({ ...blank, status: "submitted" });
  });

  it("has no value of the fields kept beside the client's rows", async () => {
    await updateSource(source.deps, source.actor, {
      id: source.sourceId,
      sideSchema: "side",
    });
    const mark = await addColumn(source.db, source.actor, source.tableId, {
      label: "Mark",
      fieldType: "text",
    });
    const scope = await loadRowScope(
      source.db,
      { userId: source.actor, bindings: source.scope.bindings },
      await source.db
        .selectFrom("dataTables")
        .selectAll()
        .where("id", "=", source.tableId)
        .executeTakeFirstOrThrow(),
    );
    const marked = async () =>
      (
        await readPage(
          source.db,
          scope.engine,
          { rowIds: ["S"], limit: 1, timeZone: "UTC" },
          { total: false },
        )
      ).rows.map((found) => found[mark.name]);
    const write = (values: Record<string, CellValue>) =>
      createRows(
        source.services(),
        scope,
        [{ values: { [source.field("code")]: "S", ...values } }],
        meta,
      );
    await write({ [mark.name]: "Seen" });
    expect(await marked()).toEqual(["Seen"]);
    await gone("S");
    await write({ [label]: "New" });
    expect(await marked()).toEqual([null]);
  });

  it("has nothing said of it, which its history still tells", async () => {
    await add("C");
    const said = (body: string, parentId?: string) =>
      addComment(source.db, {
        ...place("C"),
        authorId: source.actor,
        body,
        ...(parentId ? { parentId } : {}),
      });
    const { id } = await said("Who ordered this?");
    await said("The North office", id);
    await addRowProposal(source.db, {
      ...place("C"),
      proposedBy: source.actor,
      values: { [label]: "Paid" },
      note: undefined,
    });
    await followRow(source.db, {
      ...place("C"),
      userId: source.actor,
      follow: true,
    });
    await gone("C");
    // Read once nobody has taken its key, all of it is still there.
    expect(await comments("C")).toHaveLength(2);
    await add("C");
    expect(await comments("C")).toEqual([]);
    expect(
      await countComments(source.db, source.tableId, ["C"], [note, label]),
    ).toEqual([]);
    expect(
      await listRowProposals(
        source.db,
        place("C"),
        source.scope.engine.table.columns,
      ),
    ).toEqual([]);
    expect(await rowFollowers(source.db, place("C"))).toEqual([]);
    const { events } = await readClientHistory(source.db, source.tableId, "C");
    const ended = events.find(({ action }) => action === "replaced");
    expect(ended?.comments.map(({ body }) => body)).toEqual([
      "Who ordered this?",
      "The North office",
    ]);
  });

  it("ends what was let out or waited for that one alone", async () => {
    await add("D");
    await add("E");
    const { db, tableId, actor } = source;
    const audited = <T>(made: (tx: typeof db) => Promise<T>) =>
      withAudit(db, { userId: actor, tableId, source: "web" }, made);
    const view = await audited((tx) =>
      tx
        .insertInto("views")
        .values({ tableId, name: "Form", viewType: "form", config: {} })
        .returning("id")
        .executeTakeFirstOrThrow(),
    );
    const automation = await audited((tx) =>
      tx
        .insertInto("automations")
        .values({
          tableId,
          createdBy: actor,
          name: "Chase",
          enabled: true,
          trigger: { type: "row_created" },
          actions: JSON.stringify([]),
        })
        .returning("id")
        .executeTakeFirstOrThrow(),
    );
    const kept = async (rowId: string) => {
      const link = await audited((tx) =>
        tx
          .insertInto("delegatedAccesses")
          .values({
            kind: "link",
            authorId: actor,
            name: "Complete",
            secretHash: randomUUID(),
            viewId: view.id,
            allowCopy: false,
            passwordFailures: 0,
            recordId: rowId,
            knownFields: sqlArray([], "uuid"),
          })
          .returning("id")
          .executeTakeFirstOrThrow(),
      );
      await db
        .insertInto("automationMatches")
        .values({ automationId: automation.id, rowId })
        .execute();
      const run = await db
        .insertInto("automationRuns")
        .values({
          automationId: automation.id,
          rowId,
          trigger: "row_created",
          status: "waiting",
          steps: [],
          depth: 0,
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await db
        .insertInto("automationWaits")
        .values({
          runId: run.id,
          automationId: automation.id,
          rowId,
          stepId: randomUUID(),
          resumeAt: new Date(Date.now() + 86_400_000),
          contextCiphertext: randomBytes(8),
          contextNonce: randomBytes(8),
        })
        .execute();
      return { link: link.id, run: run.id };
    };
    const [d, e] = [await kept("D"), await kept("E")];
    await gone("D");
    await add("D");
    const links = await db
      .selectFrom("delegatedAccesses")
      .select(["id", "revokedAt"])
      .where("viewId", "=", view.id)
      .execute();
    expect(links.find(({ id }) => id === d.link)?.revokedAt).not.toBeNull();
    expect(links.find(({ id }) => id === e.link)?.revokedAt).toBeNull();
    const matches = await db
      .selectFrom("automationMatches")
      .select("rowId")
      .where("automationId", "=", automation.id)
      .execute();
    expect(matches).toEqual([{ rowId: "E" }]);
    const runs = await db
      .selectFrom("automationRuns")
      .select(["id", "status", "error"])
      .where("automationId", "=", automation.id)
      .execute();
    expect(runs).toContainEqual({
      id: d.run,
      status: "skipped",
      error: "No row",
    });
    expect(runs).toContainEqual({ id: e.run, status: "waiting", error: null });
  });

  it("says nothing of a key that nothing was kept under", async () => {
    await add("F");
    const { events } = await readClientHistory(source.db, source.tableId, "F");
    expect(events.map(({ action }) => action)).not.toContain("replaced");
  });

  it("finds again what was said of it when it is put back from the trash", async () => {
    await add("G", { [note]: "Call back" });
    await addComment(source.db, {
      ...place("G"),
      authorId: source.actor,
      body: "Kept",
    });
    await deleteRows(source.services(), source.scope, ["G"], meta);
    await restoreRows(source.services(), source.scope, ["G"], {
      source: "restore",
    });
    expect((await comments("G")).map(({ body }) => body)).toEqual(["Kept"]);
    expect(await row("G")).toEqual({ ...blank, note: "Call back" });
  });

  it("finds nothing of another that had its key until it is put back", async () => {
    await add("J", { [note]: "Call back" });
    const say = (body: string) =>
      addComment(source.db, {
        ...place("J"),
        authorId: source.actor,
        body,
      });
    await say("Of the first");
    await deleteRows(source.services(), source.scope, ["J"], meta);
    await source.client.query("insert into orders values ('J', 'Another')");
    await say("Of the other");
    await updateRows(
      source.services(),
      source.scope,
      [{ rowId: "J", values: { [note]: "Of the other" } }],
      meta,
    );
    await step("J", "submitted");
    await step("J", "locked");
    await sign("J");
    await gone("J");
    await restoreRows(source.services(), source.scope, ["J"], {
      source: "restore",
    });
    expect(await row("J")).toEqual({ ...blank, note: "Call back" });
    expect((await comments("J")).map(({ body }) => body)).toEqual([
      "Of the first",
    ]);
    const { events } = await readClientHistory(source.db, source.tableId, "J");
    const ended = events.find(({ action }) => action === "replaced");
    expect(ended?.comments.map(({ body }) => body)).toEqual(["Of the other"]);
  });

  /** One more table of the client's, or the same one, in a base. */
  const shown = async (name: string, baseId = source.baseId) => {
    const {
      tableIds: [tableId = ""],
    } = await exposeTables(source.deps, source.actor, {
      sourceId: source.sourceId,
      baseId,
      tables: [{ schema: "public", name }],
    });
    await setTableWrites(source.deps, source.actor, {
      tableId,
      update: true,
      insert: true,
      delete: true,
    });
    const scope = await loadRowScope(
      source.db,
      {
        userId: source.actor,
        bindings: [{ role: "owner", scope: "base", scopeId: baseId }],
      },
      await source.db
        .selectFrom("dataTables")
        .selectAll()
        .where("id", "=", tableId)
        .executeTakeFirstOrThrow(),
    );
    return { tableId, scope };
  };

  it("has nothing of it in another base that shows the table", async () => {
    const other = await insertBase(source.db, source.actor, { name: "Other" });
    const { tableId, scope } = await shown("orders", other.id);
    const there = async () => {
      const { rows } = await readPage(
        source.db,
        scope.engine,
        { rowIds: ["K"], limit: 1, timeZone: "UTC" },
        { total: false },
      );
      await attachExternalStatuses(source.db, scope.engine, rows);
      const [signed] = await attachSignatures(
        source.db,
        { id: tableId, external: true },
        rows,
      );
      return {
        status: signed?.tableurdb_status,
        signature: signed?.tableurdb_signature?.meaning ?? null,
      };
    };
    await add("K");
    for (const next of ["submitted", "locked"] as const) {
      const may = { ...scope, role: "owner" as const };
      await changeStatus(source.services(), may, "K", next, meta);
    }
    await transitionExternalRow(source.db, {
      userId: source.actor,
      role: "owner",
      table: scope.table,
      rowId: "K",
      transitionKey: "sign",
      proved: "password",
      meaning: "Approved",
      source: "web",
      depth: 0,
    });
    expect(await there()).toEqual({ status: "signed", signature: "Approved" });
    await gone("K");
    await add("K");
    expect(await there()).toEqual({ status: "draft", signature: null });
  });

  it("has nothing of one whose key its client gives it, put back", async () => {
    await source.client.query(
      `create table notes (id int generated always as identity primary key, label text);
       grant select, insert, update, delete on notes to public`,
    );
    const { tableId, scope } = await shown("notes");
    const label = scope.engine.table.columns.find(
      (column) => column.physical?.name === "label",
    )?.name;
    await createRows(
      source.services(),
      scope,
      [{ values: { [label ?? ""]: "First" } }],
      meta,
    );
    await source.client.query("insert into notes (label) values ('Another')");
    await addComment(source.db, {
      tableId,
      rowId: "2",
      authorId: source.actor,
      body: "Of the other",
    });
    await deleteRows(source.services(), scope, ["1"], meta);
    await source.client.query(
      "delete from notes; alter table notes alter id restart with 2",
    );
    const put = await restoreRows(source.services(), scope, ["1"], {
      source: "restore",
    });
    expect(put.ids).toEqual(["2"]);
    expect(await listComments(source.db, tableId, "2", [])).toEqual([]);
  });

  it("is read again to confirm it, under an empty text too", async () => {
    await source.client.query("alter table orders alter code set default ''");
    await createRows(
      source.services(),
      source.scope,
      [{ values: { [label]: "Nameless" } }],
      meta,
    );
    await settleExternalWrites(source.db, () => undefined);
    const { rows } = await sql<{ step: string }>`
      select s.step from external_writes w
        join external_write_steps s on s.write_id = w.id
       where w.new_value->>${label} = 'Nameless' order by s.at
    `.execute(source.db);
    expect(rows.map(({ step: taken }) => taken)).toEqual([
      "applied",
      "confirmed",
    ]);
  });

  it("is held by no step taken on the other", async () => {
    const { db, actor: userId, tableId, scope } = source;
    const state = (key: string, initial = false) => ({
      key,
      label: key,
      initial,
      writable: true,
      writableFields: null,
      delete: true,
      seal: false,
    });
    await saveTableCircuit(db, {
      userId,
      tableId,
      physicalName: scope.table.physicalName,
      storage: "external",
      keyed: true,
      circuit: {
        name: "By two people",
        // A sealed state stays one, and no row is moved out of it.
        states: [
          state("draft", true),
          state("sent"),
          ...["locked", "signed"].map((key) => ({
            ...state(key),
            writable: false,
            delete: false,
            seal: true,
          })),
        ],
        steps: [
          {
            key: "send",
            label: "Send",
            from: "draft",
            to: "sent",
            reason: false,
            fields: [],
            signature: "none",
            fourEyes: true,
            roles: ["owner"],
            madeRoles: [],
          },
        ],
      },
      remap: { submitted: "sent" },
    });
    const send = (rowId: string) =>
      transitionExternalRow(db, {
        userId,
        role: "owner",
        table: scope.table,
        rowId,
        transitionKey: "send",
        source: "web",
        depth: 0,
      });
    await add("H");
    await send("H");
    await gone("H");
    await add("H");
    await send("H");
    expect(await row("H")).toMatchObject({ status: "sent" });
  });
});
