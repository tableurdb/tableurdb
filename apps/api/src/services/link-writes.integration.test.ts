/**
 * What a link may name, on a migrated database: rows its writer sees on
 * the other side, where reading them is enough; and, where the field
 * keeps to a selection, rows inside it, the links already there staying
 * when the selection changes. Whatever writes the link: a new row, a
 * row's update, its list of links or what changes in it.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { type LinkSelection, publicError } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { loadBindings } from "../auth/access.js";
import { setTableAcl } from "../data/acl.js";
import { setMemberRole } from "../data/members.js";
import { linkCandidates } from "../data/link-candidates.js";
import { addRelation } from "../data/relations.js";
import { readByIds } from "../data/rows.js";
import { narrowOn } from "../data/rules.test-helpers.js";
import { insertBase, insertTable, updateColumn } from "../data/schema-ops.js";
import { setTableRole } from "../data/sharing.js";
import { purgeItem } from "../data/trash.js";
import { createView, loadView, trashView, updateView } from "../data/views.js";
import { noFiles } from "../jobs.test-helpers.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import {
  addLocalGroupMember,
  createLocalGroup,
  removeLocalGroupMember,
} from "../scim/groups.js";
import { createTestDatabase } from "../test-database.js";
import {
  createRows,
  findLiveTable,
  loadRowScope,
  replaceLinks,
  updateRows,
} from "./rows.js";
import { ownerOf } from "../data/views.test-helpers.js";

const suffix = randomBytes(6).toString("hex");
const { bus, published } = recordingBus();
const META = { source: "test" };

describe("what a link may name", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let owner = "";
  let editor = "";
  let baseId = "";
  let shelves = "";
  let books = "";
  const shelf: Record<string, string> = {};

  const deps = () => ({ db, bus, log: () => undefined });
  const scopeOf = async (id: string, userId: string) => {
    const table = await findLiveTable(db, id);
    if (!table) throw new Error("no table");
    return loadRowScope(
      db,
      { userId, bindings: await loadBindings(db, userId) },
      table,
    );
  };
  /** What a write answers: `ok`, or the code it was refused with. */
  const answer = (work: Promise<unknown>) =>
    work.then(
      () => "ok",
      (error: unknown) => (error as { code?: string }).code ?? String(error),
    );
  /** The refusal of a batch, and the record and field it names. */
  const named = (work: Promise<unknown>) =>
    work.catch((error: unknown) => {
      const { code, record, field } = publicError(error);
      return [code, record, field];
    });
  const book = async (userId: string, targetIds: readonly string[]) => {
    const [id] = await createRows(
      deps(),
      await scopeOf(books, userId),
      [
        {
          values: { title: "A book" },
          links: [{ column: "shelf", targetIds: [...targetIds] }],
        },
      ],
      META,
    );
    return id ?? "";
  };
  /** The shelves a book is on, by name. */
  const on = async (bookId: string) => {
    const [row] = await readByIds(
      db,
      (await scopeOf(books, owner)).engine,
      [bookId],
      "UTC",
      ["shelf"],
    );
    const ids = ((row?.shelf ?? []) as Array<{ id: string }>).map(
      (item) => item.id,
    );
    return Object.keys(shelf)
      .filter((name) => ids.includes(shelf[name] ?? ""))
      .sort();
  };

  beforeAll(async () => {
    const created = await createTestDatabase("link_writes");
    db = created.db;
    close = created.close;
    [owner, editor] = (
      await db
        .insertInto("users")
        .values(
          ["owner", "editor"].map((name) => ({
            email: `${name}-${suffix}@example.org`,
            displayName: name,
          })),
        )
        .returning("id")
        .execute()
    ).map((row) => row.id) as [string, string];
    baseId = (await insertBase(db, owner, { name: "Library" })).id;
    await setMemberRole(db, owner, { baseId, userId: editor, role: "editor" });
    shelves = (
      await insertTable(db, owner, {
        baseId,
        name: "Shelves",
        columns: [
          { name: "title", label: "Title", fieldType: "text" },
          { name: "state", label: "State", fieldType: "text" },
        ],
      })
    ).id;
    books = (
      await insertTable(db, owner, {
        baseId,
        name: "Books",
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      })
    ).id;
    await addRelation(db, owner, {
      tableId: books,
      name: "shelf",
      kind: "many_to_many",
      targetTableId: shelves,
    });
    for (const [title, state] of [
      ["open", "open"],
      ["also", "open"],
      ["closed", "closed"],
      ["hidden", "open"],
    ] as const) {
      const [id] = await createRows(
        deps(),
        await scopeOf(shelves, owner),
        [{ values: { title, state } }],
        META,
      );
      shelf[title] = id ?? "";
    }
    // The editor writes the books, and reads the shelves but one.
    await narrowOn(db, owner, {
      tableId: shelves,
      userId: editor,
      rowFilter: {
        conjunction: "and",
        conditions: [{ column: "title", op: "is_not", value: "hidden" }],
      },
      columns: [],
    });
    await setTableRole(
      db,
      owner,
      { id: shelves, baseId },
      { userId: editor },
      "viewer",
    );
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("links the rows its writer reads on the other side, and no other", async () => {
    const id = await book(editor, [shelf.open ?? ""]);
    expect(await on(id)).toEqual(["open"]);
    expect(await answer(book(editor, [shelf.hidden ?? ""]))).toBe(
      "access_denied",
    );
    const scope = await scopeOf(books, editor);
    for (const link of [
      { column: "shelf", targetIds: [shelf.open ?? "", shelf.hidden ?? ""] },
      { column: "shelf", add: [shelf.hidden ?? ""], remove: [] },
    ]) {
      expect(await answer(replaceLinks(deps(), scope, id, link, META))).toBe(
        "access_denied",
      );
    }
    expect(
      await named(
        updateRows(
          deps(),
          scope,
          [
            {
              rowId: id,
              values: {},
              links: [{ column: "shelf", targetIds: [shelf.hidden ?? ""] }],
            },
          ],
          META,
        ),
      ),
    ).toEqual(["access_denied", 0, "shelf"]);
    // Nor takes away a link to a row it does not see.
    const placed = await book(owner, [shelf.open ?? "", shelf.hidden ?? ""]);
    expect(
      await answer(
        replaceLinks(
          deps(),
          scope,
          placed,
          { column: "shelf", add: [], remove: [shelf.hidden ?? ""] },
          META,
        ),
      ),
    ).toBe("access_denied");
    expect(await on(placed)).toEqual(["hidden", "open"]);
    expect(await on(id)).toEqual(["open"]);
    // What it sees, it adds, and the books' grids are told.
    const before = published.length;
    await replaceLinks(
      deps(),
      scope,
      id,
      { column: "shelf", add: [shelf.also ?? ""], remove: [] },
      META,
    );
    expect(await on(id)).toEqual(["also", "open"]);
    expect(published.slice(before)).toContainEqual({
      channel: `grid:${books}`,
      message: { type: "rows", channel: books, op: "update", rowIds: [id] },
    });
  });

  it("keeps a link it cannot see when a whole list is written without it", async () => {
    // The owner puts a book on a shelf the editor sees and one it does not.
    const placed = await book(owner, [shelf.open ?? "", shelf.hidden ?? ""]);
    const scope = await scopeOf(books, editor);
    // A whole list of what the editor sees must not drop the hidden shelf:
    // the editor never knew it was there.
    await replaceLinks(
      deps(),
      scope,
      placed,
      { column: "shelf", targetIds: [shelf.open ?? ""] },
      META,
    );
    expect(await on(placed)).toEqual(["hidden", "open"]);
    // Adding one it sees keeps the hidden shelf too.
    await replaceLinks(
      deps(),
      scope,
      placed,
      { column: "shelf", targetIds: [shelf.open ?? "", shelf.also ?? ""] },
      META,
    );
    expect(await on(placed)).toEqual(["also", "hidden", "open"]);
    // Emptying its own view leaves the hidden shelf.
    await replaceLinks(
      deps(),
      scope,
      placed,
      { column: "shelf", targetIds: [] },
      META,
    );
    expect(await on(placed)).toEqual(["hidden"]);
  });

  it("keeps a field's selection, and the links already there when it changes", async () => {
    const table = await findLiveTable(db, books);
    if (!table) throw new Error("no table");
    await updateColumn(db, owner, table, {
      name: "shelf",
      config: {
        selectFrom: {
          filter: {
            conjunction: "and",
            conditions: [{ column: "state", op: "is", value: "open" }],
          },
        },
      },
    });
    expect(await answer(book(owner, [shelf.closed ?? ""]))).toBe(
      "link_outside_selection",
    );
    const id = await book(owner, [shelf.open ?? ""]);
    // The open shelf leaves the selection: its link stays, and goes with
    // whatever is added beside it, but nothing outside is added.
    await updateRows(
      deps(),
      await scopeOf(shelves, owner),
      [{ rowId: shelf.open ?? "", values: { state: "closed" } }],
      META,
    );
    const scope = await scopeOf(books, owner);
    await updateRows(
      deps(),
      scope,
      [
        {
          rowId: id,
          values: {},
          links: [
            {
              column: "shelf",
              targetIds: [shelf.open ?? "", shelf.also ?? ""],
            },
          ],
        },
      ],
      META,
    );
    expect(await on(id)).toEqual(["also", "open"]);
    for (const link of [
      { column: "shelf", add: [shelf.closed ?? ""], remove: [] },
      {
        column: "shelf",
        targetIds: [shelf.open ?? "", shelf.also ?? "", shelf.closed ?? ""],
      },
    ]) {
      expect(await answer(replaceLinks(deps(), scope, id, link, META))).toBe(
        "link_outside_selection",
      );
    }
    expect(
      await named(
        updateRows(
          deps(),
          scope,
          [
            {
              rowId: id,
              values: {},
              links: [{ column: "shelf", targetIds: [shelf.closed ?? ""] }],
            },
          ],
          META,
        ),
      ),
    ).toEqual(["link_outside_selection", 0, "shelf"]);
    expect(await on(id)).toEqual(["also", "open"]);
  });

  it("chooses from a shared view of the linked table as it reads now, and from none once it is gone", async () => {
    const table = await findLiveTable(db, books);
    if (!table) throw new Error("no table");
    await addRelation(db, owner, {
      tableId: books,
      name: "pick",
      kind: "many_to_many",
      targetTableId: shelves,
    });
    const engineOf = async (id: string) => (await scopeOf(id, owner)).engine;
    const titled = (value: string) => ({
      filter: {
        conjunction: "and" as const,
        conditions: [{ column: "title", op: "is" as const, value }],
      },
    });
    const view = async (name: string, ownerId: string | null, on = shelves) =>
      (
        await createView(db, await engineOf(on), owner, {
          tableId: on,
          name,
          viewType: "grid",
          config: titled("also"),
          ownerId,
        })
      ).id;
    const [shared, personal, elsewhere, trashed] = [
      await view("Also", null),
      await view("Mine", owner),
      await view("Books", null, books),
      await view("Gone", null),
    ];
    await trashView(db, owner, await loadView(db, trashed));
    const select = (selectFrom: LinkSelection) =>
      answer(
        updateColumn(db, owner, table, {
          name: "pick",
          config: { selectFrom },
        }),
      );
    // Only a view shared on the linked table, in use, is taken.
    for (const id of [personal, elsewhere, trashed, randomUUID()]) {
      expect(await select({ view: id })).toBe("invalid_link_selection");
    }
    expect(
      await select({
        filter: {
          conjunction: "and",
          conditions: [{ column: "nowhere", op: "is", value: "x" }],
        },
      }),
    ).toBe("unknown_column");
    expect(await select({ view: shared })).toBe("ok");
    const offered = async () => {
      const engine = await engineOf(books);
      const column = engine.table.columns.find((item) => item.name === "pick");
      if (!column) throw new Error("no field");
      const reader = {
        userId: owner,
        bindings: await loadBindings(db, owner),
      };
      return (await linkCandidates(db, engine, column, reader, { limit: 10 }))
        .map((row) => row.label)
        .sort();
    };
    const pick = async (targetIds: string[]) =>
      answer(
        createRows(
          deps(),
          await scopeOf(books, owner),
          [
            {
              values: { title: "Picked" },
              links: [{ column: "pick", targetIds }],
            },
          ],
          META,
        ),
      );
    expect(await offered()).toEqual(["also"]);
    expect(await pick([shelf.also ?? ""])).toBe("ok");
    // One row of the view and one outside it: refused whole.
    expect(await pick([shelf.also ?? "", shelf.closed ?? ""])).toBe(
      "link_outside_selection",
    );
    // The view's filter changed: the field takes what it shows now.
    await updateView(
      db,
      await engineOf(shelves),
      ownerOf(owner),
      await loadView(db, shared),
      { config: titled("closed") },
    );
    expect(await offered()).toEqual(["closed"]);
    expect(await pick([shelf.also ?? ""])).toBe("link_outside_selection");
    expect(await pick([shelf.closed ?? ""])).toBe("ok");
    // The view in the trash, then deleted for good: nothing is offered,
    // nothing linked, rather than every row.
    await trashView(db, owner, await loadView(db, shared));
    for (let gone = 0; gone < 2; gone += 1) {
      expect(await answer(offered())).toBe("invalid_link_selection");
      expect(await pick([shelf.closed ?? ""])).toBe("invalid_link_selection");
      await purgeItem(
        { db, files: noFiles, log: () => undefined },
        { kind: "view", id: shared, actorId: owner },
      );
    }
  });
});

describe("an inverse one-to-many written from the one side", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let owner = "";
  let editor = "";
  let baseId = "";
  let orders = "";
  let lines = "";
  const line: Record<string, string> = {};
  let order = "";
  let renamersId = "";

  const deps = () => ({ db, bus, log: () => undefined });
  const scopeOf = async (id: string, userId: string) => {
    const table = await findLiveTable(db, id);
    if (!table) throw new Error("no table");
    return loadRowScope(
      db,
      { userId, bindings: await loadBindings(db, userId) },
      table,
    );
  };
  const answer = (work: Promise<unknown>) =>
    work.then(
      () => "ok",
      (error: unknown) => (error as { code?: string }).code ?? String(error),
    );
  /** The lines held under the order, by name, read as the owner. */
  const under = async () => {
    const [row] = await readByIds(
      db,
      (await scopeOf(orders, owner)).engine,
      [order],
      "UTC",
      ["children"],
    );
    const ids = ((row?.children ?? []) as Array<{ id: string }>).map(
      (item) => item.id,
    );
    return Object.keys(line)
      .filter((name) => ids.includes(line[name] ?? ""))
      .sort();
  };
  /** Whether a line still names the order, read as the owner. */
  const stillUnder = async (name: string) => {
    const [row] = await readByIds(
      db,
      (await scopeOf(lines, owner)).engine,
      [line[name] ?? ""],
      "UTC",
      ["order"],
    );
    const held = (row?.order ?? []) as Array<{ id: string }>;
    return held.some((item) => item.id === order);
  };
  const setChildren = (userId: string, ids: readonly string[]) =>
    scopeOf(orders, userId).then((scope) =>
      replaceLinks(
        deps(),
        scope,
        order,
        { column: "children", targetIds: [...ids] },
        META,
      ),
    );

  beforeAll(async () => {
    const created = await createTestDatabase("inverse_links");
    db = created.db;
    close = created.close;
    [owner, editor] = (
      await db
        .insertInto("users")
        .values(
          ["owner2", "editor2"].map((name) => ({
            email: `${name}-${suffix}@example.org`,
            displayName: name,
          })),
        )
        .returning("id")
        .execute()
    ).map((row) => row.id) as [string, string];
    baseId = (await insertBase(db, owner, { name: "Depot" })).id;
    await setMemberRole(db, owner, { baseId, userId: editor, role: "editor" });
    orders = (
      await insertTable(db, owner, {
        baseId,
        name: "Orders",
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      })
    ).id;
    lines = (
      await insertTable(db, owner, {
        baseId,
        name: "Lines",
        columns: [
          { name: "title", label: "Title", fieldType: "text" },
          { name: "ward", label: "Ward", fieldType: "text" },
        ],
      })
    ).id;
    // A line names one order (`order`); the order holds many (`children`).
    await addRelation(db, owner, {
      tableId: lines,
      name: "order",
      kind: "one_to_many",
      targetTableId: orders,
      twoWay: true,
      inverseName: "children",
    });
    [order] = (await createRows(
      deps(),
      await scopeOf(orders, owner),
      [{ values: { title: "An order" } }],
      META,
    )) as [string];
    for (const [title, ward] of [
      ["seen", "a"],
      ["seen2", "a"],
      ["hidden", "b"],
      ["readable", "c"],
      ["readable2", "c"],
      ["keyless", "d"],
    ] as const) {
      const [id] = await createRows(
        deps(),
        await scopeOf(lines, owner),
        [{ values: { title, ward } }],
        META,
      );
      line[title] = id ?? "";
    }
    // The editor writes ward a of the lines, and sees no other.
    await narrowOn(db, owner, {
      tableId: lines,
      userId: editor,
      rowFilter: {
        conjunction: "and",
        conditions: [{ column: "ward", op: "is", value: "a" }],
      },
      columns: [
        { column: "title", access: "write" },
        { column: "ward", access: "write" },
        { column: "order", access: "write" },
      ],
    });
    // Through a group, they read ward c as well, and write none of it.
    const readers = await createLocalGroup(db, owner, {
      displayName: `Readers ${suffix}`,
      description: null,
    });
    const table = { id: lines, baseId };
    await setTableRole(db, owner, table, { groupId: readers.id }, "viewer");
    await setTableAcl(db, owner, {
      tableId: lines,
      groupId: readers.id,
      rowFilter: {
        conjunction: "and",
        conditions: [{ column: "ward", op: "is", value: "c" }],
      },
      columns: [],
    });
    await addLocalGroupMember(db, owner, {
      groupId: readers.id,
      userId: editor,
    });
    // Another writes ward d, its order apart: joined for one test alone.
    const renamers = await createLocalGroup(db, owner, {
      displayName: `Renamers ${suffix}`,
      description: null,
    });
    await setTableRole(db, owner, table, { groupId: renamers.id }, "editor");
    await setTableAcl(db, owner, {
      tableId: lines,
      groupId: renamers.id,
      rowFilter: {
        conjunction: "and",
        conditions: [{ column: "ward", op: "is", value: "d" }],
      },
      columns: [
        { column: "title", access: "write" },
        { column: "ward", access: "read" },
        { column: "order", access: "read" },
      ],
    });
    renamersId = renamers.id;
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("holds none of the rows a batch is shown on while it waits for another", async () => {
    const scope = await scopeOf(orders, owner);
    const [low, high] = (
      await createRows(
        deps(),
        scope,
        [{ values: { title: "One" } }, { values: { title: "Two" } }],
        META,
      )
    ).sort() as [string, string];
    const table = sql.table(scope.table.physicalName);
    let batch: Promise<string> = Promise.resolve("");
    await db.transaction().execute(async (tx) => {
      await sql`select 1 from ${table} where id = ${low} for update`.execute(
        tx,
      );
      // Its first line names the order nobody holds, its second the other.
      batch = answer(
        createRows(
          deps(),
          await scopeOf(lines, owner),
          [high, low].map((id) => ({
            values: { title: "In a batch", ward: "z" },
            links: [{ column: "order", targetIds: [id] }],
          })),
          META,
        ),
      );
      await vi.waitFor(
        async () => {
          const { rows } = await sql<{ n: number }>`
            select count(*)::int as n from pg_stat_activity
             where datname = current_database() and wait_event_type = 'Lock'
          `.execute(db);
          expect(rows[0]?.n).toBe(1);
        },
        { timeout: 10_000, interval: 50 },
      );
      const free = await sql<{ id: string }>`
        select id from ${table} where id = ${high} for update skip locked
      `.execute(db);
      expect(free.rows.map((row) => row.id)).toEqual([high]);
    });
    expect(await batch).toBe("ok");
    const read = await readByIds(db, scope.engine, [low, high], "UTC", [
      "children",
    ]);
    expect(read.map((row) => (row.children as unknown[]).length)).toEqual([
      1, 1,
    ]);
  });

  it("writes no link of a batch when one of them names a row that is not there", async () => {
    const [parent] = await createRows(
      deps(),
      await scopeOf(orders, owner),
      [{ values: { title: "Asked for" } }],
      META,
    );
    const refused = await answer(
      createRows(
        deps(),
        await scopeOf(lines, owner),
        [parent ?? "", randomUUID()].map((id) => ({
          values: { title: "Refused", ward: "z" },
          links: [{ column: "order", targetIds: [id] }],
        })),
        META,
      ),
    );
    expect(refused).not.toBe("ok");
    // Nothing in the order's own history says it was ever listed there.
    const { rows } = await sql<{ n: number }>`
      select count(*)::int as n from audit_events
       where record_id = ${parent} and action = 'update'
    `.execute(db);
    expect(rows[0]?.n).toBe(0);
  });

  it("keeps a child it cannot see when the one side is written without it", async () => {
    await setChildren(owner, [line.seen ?? "", line.hidden ?? ""]);
    expect(await under()).toEqual(["hidden", "seen"]);
    // The editor sees only `seen`; writing the children it sees must not
    // clear the key of the line it cannot see.
    await setChildren(editor, [line.seen ?? "", line.seen2 ?? ""]);
    expect(await stillUnder("hidden")).toBe(true);
    expect(await under()).toEqual(["hidden", "seen", "seen2"]);
    // Emptying its own view leaves the hidden line under the order.
    await setChildren(editor, []);
    expect(await stillUnder("hidden")).toBe(true);
    expect(await under()).toEqual(["hidden"]);
  });

  it("refuses to name a child it cannot see, added or removed", async () => {
    await setChildren(owner, [line.seen ?? "", line.hidden ?? ""]);
    const scope = await scopeOf(orders, editor);
    for (const link of [
      { column: "children", add: [line.hidden ?? ""], remove: [] },
      { column: "children", add: [], remove: [line.hidden ?? ""] },
    ]) {
      expect(await answer(replaceLinks(deps(), scope, order, link, META))).toBe(
        "access_denied",
      );
    }
    // Nothing moved.
    expect(await stillUnder("hidden")).toBe(true);
    expect(await under()).toEqual(["hidden", "seen"]);
  });

  it("leaves in the list a child it reads and may not write", async () => {
    await setChildren(owner, [line.seen ?? "", line.readable ?? ""]);
    // The whole list names every child the cell shows, the one that does
    // not change included: only a child that changes asks the right to
    // write it.
    expect(
      await answer(
        setChildren(editor, [
          line.seen ?? "",
          line.readable ?? "",
          line.seen2 ?? "",
        ]),
      ),
    ).toBe("ok");
    expect(await under()).toEqual(["readable", "seen", "seen2"]);
  });

  it("refuses to add or take away a child it reads and may not write", async () => {
    await setChildren(owner, [line.seen ?? "", line.readable ?? ""]);
    const scope = await scopeOf(orders, editor);
    for (const link of [
      // Left out of a whole list, then named.
      { column: "children", targetIds: [line.seen ?? ""] },
      { column: "children", add: [], remove: [line.readable ?? ""] },
      {
        column: "children",
        targetIds: [line.seen ?? "", line.readable ?? "", line.readable2 ?? ""],
      },
      { column: "children", add: [line.readable2 ?? ""], remove: [] },
    ]) {
      expect(await answer(replaceLinks(deps(), scope, order, link, META))).toBe(
        "access_denied",
      );
    }
    expect(await under()).toEqual(["readable", "seen"]);
  });

  it("refuses a child it writes whose key it may only read", async () => {
    await setChildren(owner, [line.seen ?? ""]);
    const renamer = { groupId: renamersId, userId: editor };
    await addLocalGroupMember(db, owner, renamer);
    try {
      const lineScope = await scopeOf(lines, editor);
      const rename = [{ rowId: line.keyless ?? "", values: { title: "Line" } }];
      expect(await answer(updateRows(deps(), lineScope, rename, META))).toBe(
        "ok",
      );
      // As from the line itself.
      expect(
        await answer(
          replaceLinks(
            deps(),
            lineScope,
            line.keyless ?? "",
            { column: "order", targetIds: [order] },
            META,
          ),
        ),
      ).toBe("access_denied");
      expect(
        await answer(
          setChildren(editor, [line.seen ?? "", line.keyless ?? ""]),
        ),
      ).toBe("access_denied");
      expect(await under()).toEqual(["seen"]);
    } finally {
      await removeLocalGroupMember(db, owner, renamer);
    }
  });

  it("applies two lists for one row in order, the hidden child kept", async () => {
    await setChildren(owner, [line.seen ?? "", line.hidden ?? ""]);
    const list = (ids: string[]) => ({
      // An id is the same in capitals.
      rowId: order.toUpperCase(),
      values: {},
      links: [{ column: "children", targetIds: ids }],
    });
    await updateRows(
      deps(),
      await scopeOf(orders, editor),
      [list([line.seen ?? "", line.seen2 ?? ""]), list([line.seen2 ?? ""])],
      META,
    );
    expect(await under()).toEqual(["hidden", "seen2"]);
    // The row's history says what it holds, the hidden child with the rest.
    const event = await db
      .selectFrom("auditEvents")
      .select("newValue")
      .where("tableId", "=", orders)
      .where("recordId", "=", order)
      .orderBy("occurredAt", "desc")
      .orderBy("writeOrder", "desc")
      .executeTakeFirstOrThrow();
    expect(
      [...(event.newValue as { children: string[] }).children].sort(),
    ).toEqual([line.hidden ?? "", line.seen2 ?? ""].sort());
    await updateRows(deps(), await scopeOf(orders, editor), [list([])], META);
    expect(await under()).toEqual(["hidden"]);
  });

  it("writes none of a row's values when one of its links is refused", async () => {
    await setChildren(owner, [line.seen ?? "", line.readable ?? ""]);
    expect(
      await answer(
        updateRows(
          deps(),
          await scopeOf(orders, editor),
          [
            {
              rowId: order,
              values: { title: "Renamed" },
              links: [{ column: "children", targetIds: [line.seen ?? ""] }],
            },
          ],
          META,
        ),
      ),
    ).toBe("access_denied");
    const [row] = await readByIds(
      db,
      (await scopeOf(orders, owner)).engine,
      [order],
      "UTC",
      ["title"],
    );
    expect(row?.title).toBe("An order");
  });

  it("holds a child to its writer's rule once the link is written", async () => {
    // Written on the line itself, a key that pushes the line out of the
    // rule is refused (ADR 0112): from the other side too.
    await setChildren(owner, [line.seen ?? ""]);
    const rules = (linked: boolean) =>
      setTableAcl(db, owner, {
        tableId: lines,
        userId: editor,
        rowFilter: {
          conjunction: "and",
          conditions: [
            { column: "ward", op: "is", value: "a" },
            ...(linked
              ? [{ column: "order", op: "is_not_empty" as const }]
              : []),
          ],
        },
        columns: [
          { column: "title", access: "write" },
          { column: "ward", access: "write" },
          { column: "order", access: "write" },
        ],
      });
    await rules(true);
    try {
      expect(
        await answer(
          replaceLinks(
            deps(),
            await scopeOf(lines, editor),
            line.seen ?? "",
            { column: "order", targetIds: [] },
            META,
          ),
        ),
      ).toBe("row_outside_rule");
      expect(await answer(setChildren(editor, []))).toBe("row_outside_rule");
      expect(await under()).toEqual(["seen"]);
    } finally {
      await rules(false);
    }
  });

  it("keeps a hidden row a single link names when the cell is emptied", async () => {
    // From the lines, the order is one key: an editor who does not see the
    // order it names sees an empty cell, and emptying it changes nothing.
    await setChildren(owner, [line.seen ?? ""]);
    const rule = (hidden: boolean) =>
      narrowOn(db, owner, {
        tableId: orders,
        userId: editor,
        rowFilter: hidden
          ? {
              conjunction: "and",
              conditions: [{ column: "title", op: "is", value: "Another" }],
            }
          : null,
        columns: [],
      });
    await rule(true);
    try {
      const scope = await scopeOf(lines, editor);
      const [shown] = await readByIds(
        db,
        scope.engine,
        [line.seen ?? ""],
        "UTC",
        ["order"],
      );
      expect(shown?.order ?? []).toEqual([]);
      await replaceLinks(
        deps(),
        scope,
        line.seen ?? "",
        { column: "order", targetIds: [] },
        META,
      );
      expect(await stillUnder("seen")).toBe(true);
    } finally {
      await rule(false);
    }
  });
});

describe("a field's selection, written from the other table", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let owner = "";
  let shelves = "";
  let books = "";
  let shelf: { open: string; closed: string; later: string };
  let book: { one: string; two: string };

  const deps = () => ({ db, bus, log: () => undefined });
  const scopeOf = async (id: string) => {
    const table = await findLiveTable(db, id);
    if (!table) throw new Error("no table");
    return loadRowScope(
      db,
      { userId: owner, bindings: await loadBindings(db, owner) },
      table,
    );
  };
  /** What a write answers: `ok`, or its refusal and the record it names. */
  const answer = (work: Promise<unknown>) =>
    work.then(
      () => "ok",
      (error: unknown) => {
        const { code, record } = error as { code?: string; record?: number };
        return record === undefined ? (code ?? String(error)) : [code, record];
      },
    );
  const add = async (
    table: string,
    rows: ReadonlyArray<{
      title: string;
      state: string;
      links?: { column: string; targetIds: string[] }[];
    }>,
  ) =>
    createRows(
      deps(),
      await scopeOf(table),
      rows.map(({ links, ...values }) => ({
        values,
        ...(links ? { links } : {}),
      })),
      META,
    );
  const link = async (
    table: string,
    rowId: string,
    change:
      | { column: string; targetIds: string[] }
      | { column: string; add: string[]; remove: string[] },
  ) => answer(replaceLinks(deps(), await scopeOf(table), rowId, change, META));
  /** The titles a row's link field shows, and the row's own state. */
  const shown = async (table: string, rowId: string, column: string) => {
    const [row] = await readByIds(
      db,
      (await scopeOf(table)).engine,
      [rowId],
      "UTC",
      [column, "state"],
    );
    const labels = (row?.[column] ?? []) as Array<{ label: string }>;
    return [row?.state, ...labels.map((item) => item.label).sort()];
  };
  const limit = async (table: string, name: string, state: string) => {
    const found = await findLiveTable(db, table);
    if (!found) throw new Error("no table");
    await updateColumn(db, owner, found, {
      name,
      config: {
        selectFrom: {
          filter: {
            conjunction: "and",
            conditions: [{ column: "state", op: "is", value: state }],
          },
        },
      },
    });
  };

  beforeAll(async () => {
    const created = await createTestDatabase("other_sides");
    db = created.db;
    close = created.close;
    owner = (
      await db
        .insertInto("users")
        .values({
          email: `owner3-${suffix}@example.org`,
          displayName: "owner3",
        })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    const baseId = (await insertBase(db, owner, { name: "Two sides" })).id;
    const table = async (name: string) =>
      (
        await insertTable(db, owner, {
          baseId,
          name,
          columns: [
            { name: "title", label: "Title", fieldType: "text" },
            { name: "state", label: "State", fieldType: "text" },
          ],
        })
      ).id;
    shelves = await table("Shelves");
    books = await table("Books");
    // A book is on many shelves, has one home among them, and a next one
    // where it goes whatever its state.
    for (const [name, kind, inverseName] of [
      ["on", "many_to_many", "holds"],
      ["home", "one_to_many", "houses"],
      ["next", "one_to_many", "awaits"],
    ] as const) {
      await addRelation(db, owner, {
        tableId: books,
        name,
        kind,
        targetTableId: shelves,
        twoWay: true,
        inverseName,
      });
    }
    await addRelation(db, owner, {
      tableId: books,
      name: "sequel",
      kind: "one_to_many",
      targetTableId: books,
    });
    const [open = "", closed = "", later = ""] = await add(shelves, [
      { title: "Open", state: "open" },
      { title: "Closed", state: "closed" },
      { title: "Later", state: "closed" },
    ]);
    shelf = { open, closed, later };
    const [one = "", two = ""] = await add(books, [
      { title: "One", state: "new" },
      { title: "Two", state: "worn" },
    ]);
    book = { one, two };
    await limit(books, "on", "open");
    await limit(books, "home", "open");
    await limit(books, "sequel", "new");
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it.each(["holds", "houses"])(
    "takes a row the field offers and refuses another, through %s",
    async (column) => {
      for (const change of [
        { column, targetIds: [book.one] },
        { column, add: [book.one], remove: [] },
      ]) {
        expect(await link(shelves, shelf.closed, change)).toBe(
          "row_outside_selection",
        );
      }
      expect(await shown(shelves, shelf.closed, column)).toEqual(["closed"]);
      expect(
        await link(shelves, shelf.open, { column, targetIds: [book.one] }),
      ).toBe("ok");
      expect(await shown(shelves, shelf.open, column)).toEqual(["open", "One"]);
    },
  );

  it("keeps the links there before, once the row has left the selection", async () => {
    const [was = ""] = await add(shelves, [
      {
        title: "Was open",
        state: "open",
        links: [{ column: "holds", targetIds: [book.one, book.two] }],
      },
    ]);
    await updateRows(
      deps(),
      await scopeOf(shelves),
      [{ rowId: was, values: { state: "closed" } }],
      META,
    );
    // Written again as it is, then with one taken out: nothing is added.
    for (const targetIds of [[book.two, book.one], [book.two]]) {
      expect(await link(shelves, was, { column: "holds", targetIds })).toBe(
        "ok",
      );
    }
    expect(
      await link(shelves, was, {
        column: "holds",
        add: [book.one],
        remove: [],
      }),
    ).toBe("row_outside_selection");
    expect(await shown(shelves, was, "holds")).toEqual(["closed", "Two"]);
  });

  it("asks the row as the write leaves it, its values and its links together", async () => {
    const both = async (state: string) =>
      answer(
        updateRows(
          deps(),
          await scopeOf(shelves),
          [
            {
              rowId: shelf.later,
              values: { state },
              links: [{ column: "holds", targetIds: [book.two] }],
            },
          ],
          META,
        ),
      );
    expect(await both("shut")).toEqual(["row_outside_selection", 0]);
    expect(await shown(shelves, shelf.later, "holds")).toEqual(["closed"]);
    expect(await both("open")).toBe("ok");
    expect(await shown(shelves, shelf.later, "holds")).toEqual(["open", "Two"]);
  });

  it("creates none of a batch when one row is outside, and names it", async () => {
    const made = (state: string) => ({
      title: "Made",
      state,
      links: [{ column: "holds", targetIds: [book.one] }],
    });
    expect(await shown(books, book.one, "on")).toEqual(["new", "Open"]);
    expect(await answer(add(shelves, [made("open"), made("closed")]))).toEqual([
      "row_outside_selection",
      1,
    ]);
    expect(await shown(books, book.one, "on")).toEqual(["new", "Open"]);
    expect(await answer(add(shelves, [made("open")]))).toBe("ok");
    expect(await shown(books, book.one, "on")).toEqual(["new", "Made", "Open"]);
  });

  it("asks nothing of a row for another field between the same tables, nor for its own", async () => {
    expect(
      await link(shelves, shelf.closed, {
        column: "awaits",
        targetIds: [book.one],
      }),
    ).toBe("ok");
    // A field of a table linked to itself chooses the row it names, and says
    // nothing of the row it is on.
    const sequel = (id: string) => ({ column: "sequel", targetIds: [id] });
    expect(await link(books, book.two, sequel(book.one))).toBe("ok");
    expect(await link(books, book.one, sequel(book.two))).toEqual([
      "link_outside_selection",
      0,
    ]);
  });

  it("holds the inverse field's own selection when the link is written from its table", async () => {
    await limit(shelves, "houses", "fresh");
    const home = { column: "home", targetIds: [shelf.open] };
    expect(await link(books, book.two, home)).toBe("row_outside_selection");
    expect(await shown(books, book.two, "home")).toEqual(["worn"]);
    // The book it has already stays, written again as it is.
    expect(await shown(books, book.one, "home")).toEqual(["new", "Open"]);
    expect(await link(books, book.one, home)).toBe("ok");
    const [fresh = ""] = await add(books, [{ title: "New", state: "fresh" }]);
    expect(await link(books, fresh, home)).toBe("ok");
    expect(await shown(books, fresh, "home")).toEqual(["fresh", "Open"]);
  });
});
