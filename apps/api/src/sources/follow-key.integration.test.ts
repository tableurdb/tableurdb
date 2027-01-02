/**
 * A client's table whose DBA changes its primary key: what TableurDB keeps
 * for a row goes to the key the row has now, a link that ends at the table
 * and holds another key is a plain field again, and where the rows cannot be
 * told the table is read and not written until they can.
 */
import { type CellValue } from "@tableurdb/core";
import { sql } from "kysely";
import pg from "pg";
import { afterEach, describe, expect, inject, it } from "vitest";
import { sqlArray } from "../auth/delegated.js";
import { setTableAcl } from "../data/acl.js";
import { withAudit } from "../data/audit-context.js";
import { addComment, listComments } from "../data/comments.js";
import { loadEngine } from "../data/engine.js";
import { followRow } from "../data/row-followers.js";
import { readPage } from "../data/rows.js";
import { addColumn, insertBase } from "../data/schema-ops.js";
import { createShare } from "../data/sharing.js";
import { commentOnRow } from "../services/row-comments.js";
import { proposeRowChange } from "../services/row-proposals.js";
import {
  changeStatus,
  createRows,
  deleteRows,
  loadRowScope,
  restoreRows,
  updateRows,
} from "../services/rows.js";
import { publicColumns } from "../trpc/catalog-shared.js";
import {
  clientSource,
  type ClientSource,
} from "./client-source.test-helpers.js";
import { exposeTables, refreshExposedTable } from "./expose.js";
import { readClientHistory } from "./row-history.js";
import { updateSource } from "./sources.js";
import { attachExternalStatuses, checkSeals } from "./statuses.js";
import { listExternalTrash } from "./writes.js";

const meta = { source: "web" };

describe("a client's table that takes another primary key", () => {
  let source: ClientSource;
  let note = "";

  afterEach(async () => {
    await source.close();
  });

  /** Ana is 1 by `id` and 2 by `num`, Bob the other way, and Cleo 3 and 9. */
  const people = async (name: string, more: readonly string[] = []) => {
    source = await clientSource({
      name,
      table: "people",
      tables: (role) => [
        `create table people (id int, num int not null unique, name text,
           constraint people_key primary key (id))`,
        "insert into people values (1, 2, 'Ana'), (2, 1, 'Bob'), (3, 9, 'Cleo')",
        ...more,
        `grant select, insert, update, delete on all tables in schema public to ${role}`,
        `create schema side authorization ${role}`,
      ],
      writes: { update: true, insert: true, delete: true },
      kept: ["Note"],
    });
    note = source.kept[0] ?? "";
  };
  const client = (statement: string) => source.client.query(statement);
  const newKey = (columns: string) =>
    client(`alter table people drop constraint people_key,
              add constraint people_key primary key (${columns})`);
  const refresh = (tableId = source.tableId) =>
    refreshExposedTable(source.deps, source.actor, tableId);
  const scopeOf = async (tableId = source.tableId) =>
    loadRowScope(
      source.db,
      { userId: source.actor, bindings: source.scope.bindings },
      await source.db
        .selectFrom("dataTables")
        .selectAll()
        .where("id", "=", tableId)
        .executeTakeFirstOrThrow(),
    );
  const field = (physical: string) => source.field(physical);
  /** Each row by its name: what TableurDB keeps for it, and its key. */
  const kept = async () => {
    const { engine } = await scopeOf();
    const { rows } = await readPage(
      source.db,
      engine,
      { limit: 10, timeZone: "UTC" },
      { total: false },
    );
    await attachExternalStatuses(source.db, engine, rows);
    return Object.fromEntries(
      rows.map((row) => [
        row[field("name")],
        [row.id, row[note], row.tableurdb_status],
      ]),
    );
  };
  const write = async (rowId: string, values: Record<string, CellValue>) =>
    updateRows(source.services(), await scopeOf(), [{ rowId, values }], meta);
  const step = async (rowId: string, next: "submitted" | "locked") =>
    changeStatus(
      source.services(),
      { ...(await scopeOf()), role: "owner" },
      rowId,
      next,
      meta,
    );
  const say = (rowId: string, body: string) =>
    addComment(source.db, {
      tableId: source.tableId,
      rowId,
      authorId: source.actor,
      body,
    });
  const said = async (rowId: string) =>
    (await listComments(source.db, source.tableId, rowId, [note])).map(
      ({ body }) => body,
    );
  /** The table as its page lists it, and the rows it reads. */
  const listed = async () => {
    const { engine, rows: catalog } = await loadEngine(
      source.db,
      source.tableId,
      () => true,
    );
    const { rows } = await readPage(
      source.db,
      engine,
      { limit: 10, timeZone: "UTC" },
      { total: false },
    );
    return { rows, columns: publicColumns(engine, catalog) };
  };
  /** Ana's row is noted, spoken of and locked; Cleo's is noted. */
  const keep = async () => {
    await write("1", { [note]: "Call Ana" });
    await say("1", "Ana is away");
    await step("1", "submitted");
    await step("1", "locked");
    await write("3", { [note]: "Call Cleo" });
  };
  const held = async () =>
    source.db
      .selectFrom("dataTables")
      .select(["externalKey", "externalFormerKey", "externalKeyHeld"])
      .where("id", "=", source.tableId)
      .executeTakeFirstOrThrow();

  it("keeps each row what was kept for it", async () => {
    await people("follow_key");
    await keep();
    await newKey("num");
    const result = await refresh();
    expect(result.key).toEqual({
      former: ["id"],
      now: ["num"],
      held: null,
      shown: [],
    });
    expect(await held()).toEqual({
      externalKey: ["num"],
      externalFormerKey: null,
      externalKeyHeld: null,
    });
    expect(await kept()).toEqual({
      Ana: ["2", "Call Ana", "locked"],
      Bob: ["1", null, "draft"],
      Cleo: ["9", "Call Cleo", "draft"],
    });
    expect(await said("2")).toEqual(["Ana is away"]);
    expect(await said("1")).toEqual([]);
    await expect(write("2", { [field("name")]: "Anna" })).rejects.toThrow(
      "Row locked",
    );
    await write("1", { [field("name")]: "Rob" });
    // The lock holds the same values: no change is found on the row.
    await checkSeals({ db: source.db, log: () => undefined });
    const { engine } = await scopeOf();
    const history = await readClientHistory(source.db, engine.table.id, "2");
    expect(history.events.map(({ action }) => action)).toEqual([
      "rekeyed",
      "lock",
      "submit",
      "update",
    ]);
  });

  const swapped = {
    Ana: ["2", "Call Ana", "locked"],
    Bob: ["1", null, "draft"],
    Cleo: ["9", "Call Cleo", "draft"],
  };

  it.each([0, 20])(
    "carries its rows once for two refreshes %s ms apart",
    async (apart) => {
      await people("follow_key_twice");
      await keep();
      await newKey("num");
      const results = await Promise.all([
        refresh(),
        new Promise((resolve) => setTimeout(resolve, apart)).then(() =>
          refresh(),
        ),
      ]);
      expect(results.map(({ key }) => key?.held ?? null)).toEqual([null, null]);
      expect(await kept()).toEqual(swapped);
      expect(await said("2")).toEqual(["Ana is away"]);
    },
  );

  it("carries them once where a second refresh starts as the first one reads", async () => {
    await people("follow_key_second");
    // The same ids name other rows after: nothing else tells it was done.
    await client("update people set num = 3 where id = 3");
    await keep();
    await say("2", "Bob is late");
    await newKey("num");
    // Nobody reads the rows for now.
    await client("begin; lock table people in access exclusive mode");
    const first = refresh();
    await expect
      .poll(async () => (await held()).externalKeyHeld)
      .toBe("waiting");
    const second = refresh();
    await new Promise((resolve) => setTimeout(resolve, 300));
    // TableurDB waits with no lock of its own: the table is renamed meanwhile.
    await withAudit(
      source.db,
      { userId: source.actor, tableId: source.tableId },
      (tx) =>
        tx
          .updateTable("dataTables")
          .set({ description: "Everyone" })
          .where("id", "=", source.tableId)
          .execute(),
    );
    await client("commit");
    expect((await first).key?.held).toBeNull();
    expect((await second).key?.held).toBeNull();
    expect(await kept()).toEqual({
      ...swapped,
      Cleo: ["3", "Call Cleo", "draft"],
    });
    expect(await said("2")).toEqual(["Ana is away"]);
    expect(await said("1")).toEqual(["Bob is late"]);
  });

  it.each([
    ["", ["zzz", "99999999999", "1"]],
    [", of another type since", ["zzz", "1"]],
  ])(
    "lets an id that no row ever had hold nothing back%s",
    async (since, ids) => {
      await people("follow_key_unread_id");
      await keep();
      const { db, actor: userId, tableId } = source;
      await withAudit(db, { userId, tableId }, async (tx) => {
        const { id: automationId } = await tx
          .insertInto("automations")
          .values({
            tableId,
            name: "Tell",
            trigger: JSON.stringify({ type: "button" }),
            actions: JSON.stringify([]),
            createdBy: userId,
          })
          .returning("id")
          .executeTakeFirstOrThrow();
        for (const rowId of ids) {
          await tx
            .insertInto("automationRuns")
            .values({
              automationId,
              rowId,
              trigger: "manual",
              status: "failed",
            })
            .execute();
        }
      });
      if (since) await client("alter table people alter id type bigint");
      await newKey("num");
      expect((await refresh()).key?.held).toBeNull();
      expect(await kept()).toEqual(swapped);
      const runs = await db
        .selectFrom("automationRuns")
        .select("rowId")
        .execute();
      expect(runs.filter(({ rowId }) => (rowId ?? "").length < 3)).toEqual([
        { rowId: "2" },
      ]);
    },
  );

  describe("that an earlier version left behind", () => {
    /** The key as a version that carried nothing wrote it. */
    const stored = (externalKey: string[]) =>
      withAudit(
        source.db,
        { userId: source.actor, tableId: source.tableId },
        (tx) =>
          tx
            .updateTable("dataTables")
            .set({ externalKey })
            .where("id", "=", source.tableId)
            .execute(),
      );

    it("finds the key it lost on the change trail", async () => {
      await people("follow_key_lost");
      await keep();
      await client("alter table people drop constraint people_key");
      await stored([]);
      expect((await refresh()).key).toMatchObject({
        former: ["id"],
        held: "none",
      });
      await client(
        "alter table people add constraint people_key primary key (num)",
      );
      expect((await refresh()).key?.held).toBeNull();
      expect(await kept()).toEqual(swapped);
    });

    it("holds it where the trail says it no more", async () => {
      await people("follow_key_purged");
      await keep();
      await stored([]);
      const { rows } = await sql<{ name: string }>`
        select current_database() as name`.execute(source.db);
      const url = new URL(inject("adminUrl"));
      url.pathname = `/${rows[0]?.name ?? ""}`;
      const owner = new pg.Client({ connectionString: url.href });
      await owner.connect();
      await owner.query(`begin; set local tableurdb.purge_audit = 'on';
        delete from audit_events where catalog_table = 'data_tables'; commit`);
      await owner.end();
      expect((await refresh()).key).toEqual({
        former: [],
        now: ["id"],
        held: "unknown",
        shown: [],
      });
      expect(await held()).toEqual({
        externalKey: [],
        externalFormerKey: [],
        externalKeyHeld: "unknown",
      });
    });

    it.each([
      ["stays another", "num", ["2", "Seen"]],
      ["is given back", undefined, ["1", "Seen"]],
    ])(
      "reads the key of its side table, where the client's %s",
      async (_, next, ana) => {
        await people("follow_key_side_left");
        await updateSource(source.deps, source.actor, {
          id: source.sourceId,
          sideSchema: "side",
        });
        const mark = await addColumn(source.db, source.actor, source.tableId, {
          label: "Mark",
          fieldType: "text",
        });
        await write("1", { [mark.name]: "Seen", [note]: "Call Ana" });
        if (next) await newKey(next);
        await stored(["num"]);
        expect((await refresh()).key?.held).toBeNull();
        const { engine } = await scopeOf();
        const { rows } = await readPage(
          source.db,
          engine,
          { limit: 10, timeZone: "UTC" },
          { total: false },
        );
        expect(
          rows
            .filter((row) => row[field("name")] === "Ana")
            .map((row) => [row.id, row[mark.name]]),
        ).toEqual([ana]);
        expect((await kept()).Ana?.[1]).toBe("Call Ana");
        await write(ana[0] ?? "", { [mark.name]: "New" });
      },
    );

    it.each([
      [["num"], "num"],
      [["num", "id"], "num, id"],
      [[], ""],
    ])(
      "makes plain the links to it, its rows going by %j",
      async (key, columns) => {
        await people("follow_key_links_left", [
          `create table orders (id int primary key,
             person_id int references people (id))`,
          "insert into orders values (1, 1), (2, 2)",
        ]);
        const { db, deps, actor, sourceId, baseId } = source;
        const {
          tableIds: [orders = ""],
        } = await exposeTables(deps, actor, {
          sourceId,
          baseId,
          tables: [{ schema: "public", name: "orders" }],
        });
        await client("alter table people add unique (id)");
        await client(
          "alter table orders drop constraint orders_person_id_fkey",
        );
        await client("alter table people drop constraint people_key");
        if (columns) {
          await client(
            `alter table people add constraint people_key primary key (${columns})`,
          );
        }
        await client(
          "alter table orders add foreign key (person_id) references people (id)",
        );
        await stored(key);
        // From the table that leads to it as from the one the link ends at.
        const from = key.length === 1 ? orders : source.tableId;
        expect((await refresh(from)).unlinked).toEqual([
          { table: "orders", field: "person_id" },
        ]);
        const { rows } = await readPage(
          db,
          (await scopeOf(orders)).engine,
          { limit: 10, timeZone: "UTC" },
          { total: false },
        );
        expect(rows.map((row) => row.person_id)).toEqual(["1", "2"]);
        expect((await refresh(from)).unlinked).toEqual([]);
      },
    );
  });

  it("keeps nothing for a row read by the key before", async () => {
    await people("follow_key_stale");
    await keep();
    const before = await scopeOf();
    const key = before.engine.table.external?.key;
    const [view] = await source.db
      .selectFrom("views")
      .select("id")
      .where("tableId", "=", source.tableId)
      .execute();
    await newKey("num");
    await refresh();
    const { db, actor, tableId } = source;
    const services = { ...source.services(), notify: () => Promise.resolve() };
    const owner = { ...before, role: "owner" as const };
    const acts: Record<string, () => Promise<unknown>> = {
      "a change": () =>
        updateRows(
          services,
          before,
          [{ rowId: "1", values: { [field("name")]: "Anna" } }],
          meta,
        ),
      "a value kept beside it": () =>
        updateRows(
          services,
          before,
          [{ rowId: "1", values: { [note]: "Call Anna" } }],
          meta,
        ),
      "a row added": () =>
        createRows(
          services,
          before,
          [{ values: { [field("id")]: 4, [field("num")]: 4 } }],
          meta,
        ),
      "a row deleted": () => deleteRows(services, before, ["1"], meta),
      "a step": () => changeStatus(services, owner, "1", "submitted", meta),
      "a lock": async () => {
        await step("1", "submitted");
        await changeStatus(services, owner, "1", "locked", meta);
      },
      "a comment": () =>
        commentOnRow(services, before.engine, {
          rowId: "1",
          authorId: actor,
          body: "Here",
          source: "web",
        }),
      "a follower": () =>
        followRow(db, {
          tableId,
          rowId: "1",
          userId: actor,
          follow: true,
          key,
        }),
      "a proposal": () =>
        proposeRowChange(db, before.engine, {
          rowId: "1",
          proposedBy: actor,
          values: { [field("name")]: "Anna" },
          note: undefined,
          updatable: true,
        }),
      "a link": () =>
        createShare(db, {
          viewId: view?.id ?? "",
          recordId: "1",
          key,
          createdBy: actor,
          allowCopy: false,
        }),
    };
    for (const [name, act] of Object.entries(acts)) {
      await expect(act(), name).rejects.toThrow(
        "Source table took another primary key since the row was read",
      );
    }
    expect(await kept()).toEqual({
      ...swapped,
      Bob: ["1", null, "submitted"],
    });
    expect(await said("1")).toEqual([]);
    expect(
      await Promise.all(
        (["rowFollowers", "rowProposals"] as const).map((name) =>
          db.selectFrom(name).selectAll().execute(),
        ),
      ),
    ).toEqual([[], []]);
  });

  it("waits for the write and the lock begun before it", async () => {
    await people("follow_key_under_way", [
      `create function slowly() returns trigger language plpgsql as
         $$ begin perform pg_sleep(1); return new; end $$`,
      `create trigger slowly before update on people
         for each row execute function slowly()`,
    ]);
    await write("3", { [note]: "Call Cleo" });
    await step("3", "submitted");
    await newKey("num");
    const writing = write("1", {
      [field("name")]: "Anna",
      [note]: "Call Anna",
    });
    await expect
      .poll(async () => source.steps("1").then((steps) => steps.length))
      .toBe(0);
    await expect
      .poll(async () =>
        source.db
          .selectFrom("externalWrites")
          .select("id")
          .where("rowId", "=", "1")
          .execute()
          .then((writes) => writes.length),
      )
      .toBe(1);
    const followed = refresh();
    await writing;
    expect((await followed).key?.held).toBeNull();
    expect(await kept()).toEqual({
      Anna: ["2", "Call Anna", "draft"],
      Bob: ["1", null, "draft"],
      Cleo: ["9", "Call Cleo", "submitted"],
    });
    // A lock that has yet to read the row it seals.
    await newKey("id");
    await client("begin; lock table people in access exclusive mode");
    const locking = step("9", "locked");
    await expect
      .poll(async () =>
        source.db.selectFrom("externalStatuses").select("fencedFrom").execute(),
      )
      .toEqual([{ fencedFrom: "submitted" }]);
    const back = refresh();
    await new Promise((resolve) => setTimeout(resolve, 300));
    await client("commit");
    await locking;
    expect((await back).key?.held).toBeNull();
    expect((await kept()).Cleo).toEqual(["3", "Call Cleo", "locked"]);
  });

  it("names the fields a rule hides that its key shows", async () => {
    await people("follow_key_hidden");
    const { db, actor, tableId } = source;
    const { id: userId } = await db
      .insertInto("users")
      .values({ email: "reader@example.com", displayName: "Reader" })
      .returning("id")
      .executeTakeFirstOrThrow();
    await withAudit(db, { userId: actor, tableId }, (tx) =>
      tx
        .insertInto("attributions")
        .values({ userId, role: "viewer", scope: "table", scopeId: tableId })
        .execute(),
    );
    const rule = (...hidden: string[]) =>
      setTableAcl(db, actor, {
        tableId,
        userId,
        rowFilter: null,
        columns: ["id", "num", "name", "badge"].map((name) => ({
          column: field(name),
          access: hidden.includes(name) ? ("hide" as const) : ("read" as const),
        })),
      });
    await client("alter table people add column badge int unique");
    await client("update people set badge = id * 10");
    await refresh();
    await rule("name");
    await newKey("num");
    expect((await refresh()).key?.shown).toEqual([]);
    const { externalKey } = await held();
    expect(externalKey).toEqual(["num"]);
    await rule("badge", "name");
    await newKey("badge, num");
    expect((await refresh()).key?.shown).toEqual(["badge"]);
  });

  it("leaves nothing of a row that is gone in a base that goes by its key yet", async () => {
    await people("follow_key_two_bases");
    const other = await insertBase(source.db, source.actor, { name: "Other" });
    const {
      tableIds: [there = ""],
    } = await exposeTables(source.deps, source.actor, {
      sourceId: source.sourceId,
      baseId: other.id,
      tables: [{ schema: "public", name: "people" }],
    });
    const status = async (rowId: string) => {
      const { engine } = await scopeOf(there);
      const { rows } = await readPage(
        source.db,
        engine,
        { rowIds: [rowId], limit: 1, timeZone: "UTC" },
        { total: false },
      );
      await attachExternalStatuses(source.db, engine, rows);
      return rows.map((row) => row.tableurdb_status);
    };
    for (const rowId of ["1", "2"]) {
      const scope = { ...(await scopeOf(there)), role: "owner" as const };
      await changeStatus(source.services(), scope, rowId, "submitted", meta);
    }
    await newKey("num");
    await refresh();
    await client("delete from people where id = 1");
    await createRows(
      source.services(),
      await scopeOf(),
      [
        {
          values: {
            [field("id")]: 1,
            [field("num")]: 50,
            [field("name")]: "Zoe",
          },
        },
      ],
      meta,
    );
    expect(await status("1")).toEqual(["draft"]);
    expect(await status("2")).toEqual(["submitted"]);
  });

  it("sets aside what names a row that is gone", async () => {
    await people("follow_key_gone");
    await keep();
    // Bob goes from elsewhere, and Cleo through TableurDB, by the trash.
    await step("2", "submitted");
    await say("2", "Bob is late");
    await client("delete from people where id = 2");
    await deleteRows(source.services(), await scopeOf(), ["3"], meta);
    await newKey("num");
    await refresh();
    expect(await kept()).toEqual({ Ana: ["2", "Call Ana", "locked"] });
    const [trashed] = await listExternalTrash(
      source.db,
      (await scopeOf()).engine,
      5,
    );
    expect(trashed?.label).toBe("Cleo");
    await restoreRows(
      source.services(),
      await scopeOf(),
      [trashed?.rowId ?? ""],
      meta,
    );
    // The row that takes a key of theirs starts with nothing of them.
    await createRows(
      source.services(),
      await scopeOf(),
      [
        {
          values: {
            [field("id")]: 4,
            [field("num")]: 1,
            [field("name")]: "Dan",
          },
        },
      ],
      meta,
    );
    expect(await kept()).toEqual({
      Ana: ["2", "Call Ana", "locked"],
      Cleo: ["9", "Call Cleo", "draft"],
      Dan: ["1", null, "draft"],
    });
    const { events } = await readClientHistory(source.db, source.tableId, "1");
    expect(events.map(({ action }) => action)).toEqual(["insert"]);
  });

  it("has all that names a row follow it", async () => {
    await people("follow_key_all");
    await keep();
    const { db, actor: userId, tableId, baseId } = source;
    const [view] = await db
      .selectFrom("views")
      .select("id")
      .where("tableId", "=", tableId)
      .execute();
    const automation = await withAudit(db, { userId, tableId }, (tx) =>
      tx
        .insertInto("automations")
        .values({
          tableId,
          name: "Tell",
          trigger: JSON.stringify({ type: "row_created" }),
          actions: JSON.stringify([]),
          createdBy: userId,
        })
        .returning("id")
        .executeTakeFirstOrThrow(),
    );
    const { id: automationId } = automation;
    for (const rowId of ["1", "2"]) {
      await db
        .insertInto("automationMatches")
        .values({ automationId, rowId })
        .execute();
      await db
        .insertInto("automationRunsBegun")
        .values({ automationId, rowId })
        .execute();
      await db
        .insertInto("rowFollowers")
        .values({ tableId, rowId, userId })
        .execute();
      await db
        .insertInto("notifications")
        .values({ tableId, rowId, userId, kind: "assigned" })
        .execute();
      await db
        .insertInto("formAnswers")
        .values({ viewId: view?.id ?? "", rowId })
        .execute();
    }
    const [first] = await createRows(
      source.services(),
      await scopeOf(),
      [
        {
          values: {
            [field("id")]: 5,
            [field("num")]: 7,
            [field("name")]: "Eve",
          },
        },
      ],
      meta,
    );
    const write = await db
      .selectFrom("externalWrites")
      .select("id")
      .where("tableId", "=", tableId)
      .where("action", "=", "insert")
      .executeTakeFirstOrThrow();
    await db
      .insertInto("apiCreations")
      .values({
        userId,
        keyHash: "k",
        requestHash: "r",
        rowIds: sqlArray([first ?? "", "1"], "text"),
        writeIds: sqlArray([write.id], "uuid"),
      })
      .execute();
    await newKey("num");
    await refresh();
    const lists = await Promise.all(
      (
        [
          "automationMatches",
          "automationRunsBegun",
          "rowFollowers",
          "notifications",
          "formAnswers",
        ] as const
      ).map((name) =>
        db.selectFrom(name).select("rowId").orderBy("rowId").execute(),
      ),
    );
    for (const list of lists) {
      expect(list).toEqual([{ rowId: "1" }, { rowId: "2" }]);
    }
    expect(
      await db.selectFrom("apiCreations").select("rowIds").execute(),
    ).toEqual([{ rowIds: ["7", "2"] }]);
    const { events } = await readClientHistory(db, tableId, "7");
    expect(events.map(({ action }) => action)).toEqual(["rekeyed", "insert"]);
    expect(baseId).not.toBe("");
  });

  it("follows a key of several columns, and back", async () => {
    await people("follow_key_several");
    await keep();
    await newKey("num, id");
    await refresh();
    expect(await kept()).toEqual({
      Ana: ["[2, 1]", "Call Ana", "locked"],
      Bob: ["[1, 2]", null, "draft"],
      Cleo: ["[9, 3]", "Call Cleo", "draft"],
    });
    await newKey("id");
    await refresh();
    expect(await kept()).toEqual({
      Ana: ["1", "Call Ana", "locked"],
      Bob: ["2", null, "draft"],
      Cleo: ["3", "Call Cleo", "draft"],
    });
    expect(await said("1")).toEqual(["Ana is away"]);
  });

  it.each([
    [
      "has none",
      "alter table people drop constraint people_key",
      "alter table people add constraint people_key primary key (id)",
      "none",
    ],
    [
      "lost the column of the one before",
      `alter table people drop constraint people_key,
         add primary key (num), drop column id`,
      undefined,
      "gone",
    ],
    [
      "finds two rows by the one before",
      `alter table people drop constraint people_key, add primary key (num);
       insert into people values (1, 5, 'Ana too')`,
      "delete from people where num = 5",
      "twice",
    ],
    [
      "writes the one before otherwise",
      `alter table people drop constraint people_key, add primary key (num),
         alter column id type text using '0' || id`,
      "alter table people alter column id type int using id::int",
      "type",
    ],
  ])("is read, and not written, while it %s", async (_, change, back, why) => {
    await people("follow_key_held");
    await keep();
    await client(change);
    const result = await refresh();
    expect(result.key?.held).toBe(why);
    expect(await held()).toEqual({
      externalKey: [],
      externalFormerKey: [{ name: "id", type: "integer" }],
      externalKeyHeld: why,
    });
    const { rows, columns } = await listed();
    expect(rows.length).toBeGreaterThan(2);
    expect(columns.every((column) => column.access === "read")).toBe(true);
    const named = String(rows[0]?.id);
    const { engine } = await scopeOf();
    const deps = { ...source.services(), notify: () => Promise.resolve() };
    await expect(
      commentOnRow(deps, engine, {
        rowId: named,
        authorId: source.actor,
        body: "Here",
        source: "web",
      }),
    ).rejects.toThrow("External table has no primary key");
    await expect(write(named, { [field("name")]: "X" })).rejects.toThrow(
      "External table has no primary key",
    );
    // The lock is not taken for one whose row is gone meanwhile.
    await checkSeals({ db: source.db, log: () => undefined });
    if (!back) return;
    await client(back);
    await refresh();
    const now = await kept();
    expect(now.Ana?.slice(1)).toEqual(["Call Ana", "locked"]);
    expect(now.Bob?.slice(1)).toEqual([null, "draft"]);
    expect(now.Cleo?.slice(1)).toEqual(["Call Cleo", "draft"]);
    expect((await held()).externalKeyHeld).toBeNull();
    await expect(
      write(String(now.Ana?.[0]), { [field("name")]: "Anna" }),
    ).rejects.toThrow("Row locked");
  });

  it("takes the new key where only the history names its rows", async () => {
    await people("follow_key_trail");
    await write("1", { [field("name")]: "Anna" });
    await client(`alter table people drop constraint people_key,
      add primary key (num), drop column id`);
    expect((await refresh()).key?.held).toBeNull();
    expect((await held()).externalKey).toEqual(["num"]);
    // What was done to Ana is not told of Bob, who has the key she had.
    const { events } = await readClientHistory(source.db, source.tableId, "1");
    expect(events).toEqual([]);
  });

  it("has the values of a side schema follow too", async () => {
    await people("follow_key_side");
    await updateSource(source.deps, source.actor, {
      id: source.sourceId,
      sideSchema: "side",
    });
    const mark = await addColumn(source.db, source.actor, source.tableId, {
      label: "Mark",
      fieldType: "text",
    });
    await write("1", { [mark.name]: "Seen" });
    await newKey("num");
    const marks = async () => {
      const { engine } = await scopeOf();
      const { rows } = await readPage(
        source.db,
        engine,
        { limit: 10, timeZone: "UTC" },
        { total: false },
      );
      return Object.fromEntries(
        rows.map((row) => [row[field("name")], row[mark.name]]),
      );
    };
    const { rows } = await client("select current_database() as name");
    const role = (
      await client(
        "select nspowner::regrole::text as role from pg_namespace where nspname = 'side'",
      )
    ).rows[0] as { role: string };
    // The account may no longer make a table there.
    await client(`alter schema side owner to current_user;
      grant usage on schema side to ${role.role}`);
    expect((await refresh()).key?.held).toBe("side");
    expect(rows).toHaveLength(1);
    expect(await marks()).toEqual({ Ana: null, Bob: null, Cleo: null });
    await client(`grant create on schema side to ${role.role}`);
    expect((await refresh()).key?.held).toBeNull();
    expect(await marks()).toEqual({ Ana: "Seen", Bob: null, Cleo: null });
    await write("1", { [mark.name]: "New" });
    expect(await marks()).toEqual({ Ana: "Seen", Bob: "New", Cleo: null });
  });

  it("makes plain a link that holds another key than its own", async () => {
    await people("follow_key_links", [
      `create table orders (id int primary key,
         person_id int references people (id))`,
      "insert into orders values (1, 1), (2, 2)",
    ]);
    const { db, actor, deps, sourceId, baseId } = source;
    const {
      tableIds: [orders = ""],
    } = await exposeTables(deps, actor, {
      sourceId,
      baseId,
      tables: [{ schema: "public", name: "orders" }],
    });
    const fields = async (tableId: string) =>
      Object.fromEntries(
        (
          await db
            .selectFrom("dataColumns")
            .select(["name", "fieldType"])
            .where("tableId", "=", tableId)
            .where("deletedAt", "is", null)
            .execute()
        ).map(({ name, fieldType }) => [name, fieldType]),
      );
    expect(await fields(orders)).toMatchObject({
      person_id: "relation_one_to_many",
    });
    expect(await fields(source.tableId)).toHaveProperty("orders");
    await client(`alter table people add unique (id);
      alter table orders drop constraint orders_person_id_fkey`);
    await newKey("num");
    const leadsTo = (column: string) =>
      client(`alter table orders drop constraint if exists leads;
        alter table orders add constraint leads
          foreign key (person_id) references people (${column})`);
    await leadsTo("id");
    const result = await refresh();
    expect(result.unlinked).toEqual([{ table: "orders", field: "person_id" }]);
    expect(await fields(orders)).toMatchObject({ person_id: "number" });
    expect(await fields(source.tableId)).not.toHaveProperty("orders");
    const engineOf = async () => (await scopeOf(orders)).engine;
    const { rows } = await readPage(
      db,
      await engineOf(),
      { limit: 10, timeZone: "UTC" },
      { total: false },
    );
    expect(rows.map((row) => row.person_id)).toEqual(["1", "2"]);
    // A column that names the key the rows go by is a link again.
    await leadsTo("num");
    await refresh(orders);
    expect(await fields(orders)).toMatchObject({
      person_id: "relation_one_to_many",
    });
    // And stays one where its foreign key follows that key.
    await client("alter table orders drop constraint leads");
    await newKey("id");
    await leadsTo("id");
    expect((await refresh()).unlinked).toEqual([]);
    expect(await fields(orders)).toMatchObject({
      person_id: "relation_one_to_many",
    });
  });

  it("lists a table whose link cannot be built, the rest of it read", async () => {
    await people("follow_key_listed", [
      `create table orders (id int primary key,
         person_id int references people (id))`,
      "insert into orders values (1, 1), (2, 2)",
    ]);
    const { db, actor: userId, deps, sourceId, baseId, tableId } = source;
    const {
      tableIds: [orders = ""],
    } = await exposeTables(deps, userId, {
      sourceId,
      baseId,
      tables: [{ schema: "public", name: "orders" }],
    });
    // As a refresh left it before links were made plain again.
    await withAudit(db, { userId, tableId }, (tx) =>
      tx
        .updateTable("dataTables")
        .set({ externalKey: ["num", "id"] })
        .where("id", "=", tableId)
        .execute(),
    );
    const { engine, rows: catalog } = await loadEngine(db, orders, () => true);
    const [id, link] = publicColumns(engine, catalog);
    expect(id?.error).toBeNull();
    expect(link).toMatchObject({
      name: "person_id",
      error: "Invalid relation",
    });
    const { rows } = await readPage(
      db,
      engine,
      { limit: 10, timeZone: "UTC" },
      { total: false },
    );
    expect(rows.map((row) => [row.id, row.person_id])).toEqual([
      ["1", null],
      ["2", null],
    ]);
  });

  it("lists a table that cannot be read at all, each field in error", async () => {
    await people("follow_key_unread");
    const { engine, rows } = await loadEngine(
      source.db,
      source.tableId,
      () => true,
    );
    const { external, ...table } = engine.table;
    if (!external) throw new Error("not a client's table");
    const { contentSecret: _, ...unnamed } = external;
    const columns = publicColumns(
      { ...engine, table: { ...table, external: { ...unnamed, key: [] } } },
      rows,
    );
    expect(columns).toHaveLength(4);
    for (const { error } of columns) {
      expect(error).toMatch(/^Internal error/);
    }
  });
});
