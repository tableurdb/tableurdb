/**
 * A row deleted in a client's table, or added there, is a step to undo as on
 * a table of TableurDB's own: what the writer deleted last comes back, what
 * they added goes, and what someone else worked on since stays.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  changeStatus,
  createRows,
  deleteRows,
  findLiveTable,
  loadRowScope,
  putBackRows,
  restoreRows,
  takeBackRows,
  updateRows,
} from "../services/rows.js";
import { errorCode } from "../trpc/caller.test-helpers.js";
import {
  type ClientSource,
  clientSource,
} from "./client-source.test-helpers.js";
import { exposeTables, setTableWrites } from "./expose.js";

const WEB = { source: "web" } as const;

describe("a client's rows, deleted or added and taken back", () => {
  let source: ClientSource;
  let other: string;
  let label: string;

  const scopeOf = async (userId: string) => {
    const table = await findLiveTable(source.db, source.tableId);
    if (!table) throw new Error("no table");
    return loadRowScope(
      source.db,
      { userId, bindings: source.scope.bindings },
      table,
    );
  };
  const mine = () => scopeOf(source.actor);
  const held = async () =>
    (
      await source.client.query<{ id: number; label: string | null }>(
        "select id, label from parts order by id",
      )
    ).rows.map((row) => `${String(row.id)} ${row.label ?? ""}`);
  const add = async (text: string, userId = source.actor) =>
    createRows(
      source.services(),
      await scopeOf(userId),
      [{ values: { [label]: text } }],
      WEB,
    );

  beforeAll(async () => {
    source = await clientSource({
      name: "undone",
      table: "parts",
      tables: (role) => [
        "create table parts (id int generated always as identity primary key, label text, price numeric, doc jsonb, read_at timestamptz)",
        // What a program of the client's writes of itself on every change.
        "create function stamp_part() returns trigger language plpgsql as $$ begin new.read_at = clock_timestamp(); return new; end $$",
        "create trigger stamped before insert or update on parts for each row execute function stamp_part()",
        `grant select, insert, update, delete on parts to ${role}`,
        "create table coded (code text primary key, label text, price numeric, doc int[])",
        `grant select, insert, update, delete on coded to ${role}`,
      ],
      writes: { update: true, insert: true, delete: true },
    });
    label = source.field("label");
    other = (
      await source.db
        .insertInto("users")
        .values({ email: "other@example.com", displayName: "Other" })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
  });
  afterAll(async () => {
    await source.close();
  });
  beforeEach(async () => {
    await source.client.query("truncate parts restart identity");
    await source.db.deleteFrom("comments").execute();
  });

  it("brings back what the writer deleted, says its new key, and deletes it again", async () => {
    await source.client.query("alter table parts alter id restart with 100");
    const [id = ""] = await add("Bolt");
    await deleteRows(source.services(), await mine(), [id], WEB);
    const back = await putBackRows(source.services(), await mine(), [id], WEB);
    // The client's database numbers every row itself.
    expect(back).toMatchObject({
      ids: ["101"],
      left: [],
      became: [{ was: "100", is: "101" }],
    });
    expect(await held()).toEqual(["101 Bolt"]);
    expect(
      await takeBackRows(source.services(), await mine(), ["101"], WEB),
    ).toEqual({ ids: ["101"], kept: [] });
    expect(await held()).toEqual([]);
  });

  it("leaves deleted what someone else deleted since, and passes over a row that is there", async () => {
    await source.client.query("alter table parts alter id restart with 200");
    const [theirs = ""] = await add("Nut");
    const [there = ""] = await add("Washer");
    await deleteRows(source.services(), await scopeOf(other), [theirs], WEB);
    expect(
      await putBackRows(source.services(), await mine(), [theirs, there], WEB),
    ).toMatchObject({ ids: [], left: [theirs] });
    expect(await held()).toEqual([`${there} Washer`]);
  });

  it("keeps a row added that someone else, or another program, has worked on", async () => {
    await source.client.query("alter table parts alter id restart with 300");
    const added: string[] = [];
    for (const text of ["own", "changed", "said", "elsewhere", "gone"]) {
      added.push(...(await add(text)));
    }
    const [own = "", changed = "", said = "", elsewhere = "", gone = ""] =
      added;
    const write = async (userId: string, rowId: string) =>
      updateRows(
        source.services(),
        await scopeOf(userId),
        [{ rowId, values: { [label]: "again" } }],
        WEB,
      );
    await write(source.actor, own);
    await write(other, changed);
    await source.db
      .insertInto("comments")
      .values({
        tableId: source.tableId,
        rowId: said,
        authorId: other,
        body: "Keep it",
      })
      .execute();
    await source.client.query("update parts set label = 'x' where id = $1", [
      elsewhere,
    ]);
    await source.client.query("delete from parts where id = $1", [gone]);
    const taken = await takeBackRows(
      source.services(),
      await mine(),
      added,
      WEB,
    );
    expect(taken.ids).toEqual([own]);
    expect([...taken.kept].sort()).toEqual([changed, said, elsewhere]);
  });

  it("keeps a row added that someone else took a step of its circuit for", async () => {
    await source.client.query("alter table parts alter id restart with 500");
    const [moved = ""] = await add("Cog");
    const [still = ""] = await add("Cam");
    await changeStatus(
      source.services(),
      { ...(await scopeOf(other)), role: "owner" },
      moved,
      "submitted",
      WEB,
    );
    expect(
      await takeBackRows(source.services(), await mine(), [moved, still], WEB),
    ).toEqual({ ids: [still], kept: [moved] });
  });

  it("is not for someone whom a rule keeps from a field", async () => {
    await source.client.query("alter table parts alter id restart with 600");
    const [id = ""] = await add("Rod");
    const scope = await mine();
    const ruled = {
      ...scope,
      engine: {
        ...scope.engine,
        access: {
          rowFilter: () => undefined,
          hidden: (_table: string, column: string) => column === label,
          readOnly: () => false,
        },
      },
    };
    expect(
      await errorCode(takeBackRows(source.services(), ruled, [id], WEB)),
    ).toBe("access_denied");
    await deleteRows(source.services(), scope, [id], WEB);
    expect(
      await errorCode(putBackRows(source.services(), ruled, [id], WEB)),
    ).toBe("access_denied");
    expect(await held()).toEqual([]);
  });

  it("keeps a row whose other fields another program has filled", async () => {
    await source.client.query("alter table parts alter id restart with 700");
    const [priced = "", noted = "", own = ""] = [
      ...(await add("Priced")),
      ...(await add("Noted")),
      ...(await add("Own")),
    ];
    await source.client.query("update parts set price = 12 where id = $1", [
      priced,
    ]);
    await source.client.query(
      `update parts set doc = '{"a": 1}' where id = $1`,
      [noted],
    );
    // Changed from here since, the row is still the writer's, with what the
    // client's own trigger made of it.
    await updateRows(
      source.services(),
      await mine(),
      [{ rowId: own, values: { [label]: "Owned" } }],
      WEB,
    );
    const taken = await takeBackRows(
      source.services(),
      await mine(),
      [priced, noted, own],
      WEB,
    );
    expect(taken.ids).toEqual([own]);
    expect([...taken.kept].sort()).toEqual([priced, noted]);
  });

  it("compares a row again once it is locked", async () => {
    await source.client.query("alter table parts alter id restart with 800");
    const [moved = ""] = await add("Cap");
    const [still = ""] = await add("Cup");
    // Another program holds the row as the undo is asked, and writes in it
    // before it lets go: what was read of it first is no longer so.
    await source.client.query("begin");
    await source.client.query("update parts set price = 3 where id = $1", [
      moved,
    ]);
    const taken = takeBackRows(
      source.services(),
      await mine(),
      [moved, still],
      WEB,
    );
    await vi.waitFor(async () => {
      await source.client.query("select pg_stat_clear_snapshot()");
      const waiting = await source.client.query(
        "select 1 from pg_stat_activity where wait_event_type = 'Lock' and query like '%parts%for update%'",
      );
      expect(waiting.rows).toHaveLength(1);
    }, 5_000);
    await source.client.query("commit");
    expect(await taken).toEqual({ ids: [still], kept: [moved] });
    expect(await held()).toEqual([`${moved} Cap`]);
  });

  describe("under keys that people write", () => {
    let coded: string;
    const scope = async () => {
      const table = await findLiveTable(source.db, coded);
      if (!table) throw new Error("no table");
      return loadRowScope(
        source.db,
        { userId: source.actor, bindings: source.scope.bindings },
        table,
      );
    };
    const make = async (code: string) =>
      createRows(
        source.services(),
        await scope(),
        [{ values: { code, label: "Mine" } }],
        WEB,
      );
    const there = async () =>
      (
        await source.client.query<{ code: string; price: string | null }>(
          "select code, price from coded order by code",
        )
      ).rows.map(({ code, price }) => `${code} ${price ?? "-"}`);

    beforeAll(async () => {
      const exposed = await exposeTables(source.deps, source.actor, {
        sourceId: source.sourceId,
        baseId: source.baseId,
        tables: [{ schema: "public", name: "coded" }],
      });
      coded = exposed.tableIds[0] ?? "";
      await setTableWrites(source.deps, source.actor, {
        tableId: coded,
        update: true,
        insert: true,
        delete: true,
      });
    });
    beforeEach(async () => {
      await source.client.query("truncate coded");
    });

    it("never deletes the row another program added under the same key", async () => {
      await make("T2");
      await deleteRows(source.services(), await scope(), ["T2"], WEB);
      await source.client.query(
        "insert into coded values ('T2', 'Mine', null)",
      );
      expect(
        await takeBackRows(source.services(), await scope(), ["T2"], WEB),
      ).toEqual({ ids: [], kept: ["T2"] });
      expect(await there()).toEqual(["T2 -"]);
    });

    it("counts what the person who deleted the row was not shown", async () => {
      await make("C1");
      await make("C2");
      await source.client.query("update coded set price = 9 where code = 'C1'");
      const whole = await scope();
      const ruled = {
        ...whole,
        engine: {
          ...whole.engine,
          access: {
            rowFilter: () => undefined,
            hidden: (_table: string, column: string) => column === "price",
            readOnly: () => false,
          },
        },
      };
      await deleteRows(source.services(), ruled, ["C1", "C2"], WEB);
      const back = await restoreRows(
        source.services(),
        whole,
        ["C1", "C2"],
        WEB,
      );
      expect(back.valuesCleared).toBe(1);
      expect(await there()).toEqual(["C1 -", "C2 -"]);
    });

    it("leaves out a column the account may not fill, and says so", async () => {
      await source.client.query(
        "insert into coded (code, label, price, doc) values ('D1', 'One', 5, '{1,2}')",
      );
      await source.client.query(`revoke insert on coded from ${source.role}`);
      await source.client.query(
        `grant insert (code, label) on coded to ${source.role}`,
      );
      try {
        await deleteRows(source.services(), await scope(), ["D1"], WEB);
        expect(
          await putBackRows(source.services(), await scope(), ["D1"], WEB),
        ).toMatchObject({ ids: ["D1"], valuesCleared: 2 });
        expect(await there()).toEqual(["D1 -"]);
      } finally {
        await source.client.query(`grant insert on coded to ${source.role}`);
      }
    });

    it("brings back the others where one key has been taken", async () => {
      await make("A1");
      await make("B1");
      await deleteRows(source.services(), await scope(), ["A1", "B1"], WEB);
      await source.client.query("insert into coded values ('A1', 'Theirs', 7)");
      expect(
        await putBackRows(source.services(), await scope(), ["A1", "B1"], WEB),
      ).toMatchObject({ ids: ["B1"], left: ["A1"] });
      expect(await there()).toEqual(["A1 7", "B1 -"]);
    });
  });

  it("takes nothing back where no row can be added again", async () => {
    await source.client.query("alter table parts alter id restart with 400");
    const [id = ""] = await add("Pin");
    const writes = (insert: boolean) =>
      setTableWrites(source.deps, source.actor, {
        tableId: source.tableId,
        insert,
      });
    await writes(false);
    try {
      expect(
        await errorCode(
          takeBackRows(source.services(), await mine(), [id], WEB),
        ),
      ).toBe("external_insert_off");
      await deleteRows(source.services(), await mine(), [id], WEB);
      expect(
        await errorCode(
          putBackRows(source.services(), await mine(), [id], WEB),
        ),
      ).toBe("external_insert_off");
    } finally {
      await writes(true);
    }
  });
});
