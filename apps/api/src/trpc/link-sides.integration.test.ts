/**
 * A link shown on both sides is one link: who may only read the field that
 * made it does not change it from the other side.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withAudit } from "../data/audit-context.js";
import { narrowOn } from "../data/rules.test-helpers.js";
import { bindRole } from "../data/members.js";
import { baseWorld, type BaseWorld } from "./base-world.test-helpers.js";
import { errorCode } from "./caller.test-helpers.js";

describe.each(["one_to_many", "many_to_many"] as const)(
  "a link of %s whose field an editor may only read",
  (kind) => {
    let world: BaseWorld;
    let projects = "";
    let people = "";
    let project = "";
    let ada = "";
    let back = "";

    const linked = async (tableId: string, field: string) =>
      (await world.owner.call().rows.read({ tableId, limit: 10 })).rows.flatMap(
        (row) =>
          (
            (row as Record<string, unknown>)[field] as Array<{ id: string }>
          ).map((item) => item.id),
      );

    beforeAll(async () => {
      world = await baseWorld(`link_sides_${kind}`, "Studio");
      const call = world.owner.call();
      const table = async (name: string) =>
        (
          await call.catalog.createTable({
            baseId: world.baseId,
            name,
            columns: [{ name: "title", label: "Title", fieldType: "text" }],
          })
        ).id;
      projects = await table("Projects");
      people = await table("People");
      await call.catalog.addRelation({
        tableId: projects,
        name: "team",
        label: "Team",
        kind,
        targetTableId: people,
        twoWay: true,
        inverseLabel: "Projects",
      });
      const catalog = await call.catalog.list();
      back =
        catalog
          .flatMap((base) => base.tables)
          .find((item) => item.id === people)
          ?.columns.find((column) => column.label === "Projects")?.name ?? "";
      const add = async (tableId: string, title: string) =>
        (await call.rows.insertMany({ tableId, rows: [{ title }] })).ids[0] ??
        "";
      project = await add(projects, "Site");
      ada = await add(people, "Ada");
      await withAudit(
        world.db,
        { userId: world.ownerId, source: "web" },
        (tx) => bindRole(tx, world.viewerId, "editor", world.baseId),
      );
      await narrowOn(world.db, world.ownerId, {
        tableId: projects,
        userId: world.viewerId,
        rowFilter: null,
        columns: [
          { column: "title", access: "write" },
          { column: "team", access: "read" },
        ],
      });
    }, 120_000);

    afterAll(async () => {
      await world.close();
    });

    /** The editor's rules on the projects, or on the people. */
    const narrow = (
      tableId: string,
      columns: NonNullable<Parameters<typeof narrowOn>[2]["columns"]>,
    ) =>
      narrowOn(world.db, world.ownerId, {
        tableId,
        userId: world.viewerId,
        rowFilter: null,
        columns,
      });
    const access = async (tableId: string, name: string) =>
      (await world.viewer.call().catalog.list())
        .flatMap((base) => base.tables)
        .find((item) => item.id === tableId)
        ?.columns.find((column) => column.name === name)?.access;

    it("is said to be read from both", async () => {
      expect(await access(projects, "team")).toBe("read");
      expect(await access(people, back)).toBe("read");
    });

    it("is changed from neither side by them", async () => {
      const editor = world.viewer.call();
      const refused = "access_denied";
      expect(
        await errorCode(
          editor.rows.setLinks({
            tableId: projects,
            rowId: project,
            column: "team",
            add: [ada],
          }),
        ),
      ).toBe(refused);
      expect(
        await errorCode(
          editor.rows.setLinks({
            tableId: people,
            rowId: ada,
            column: back,
            add: [project],
          }),
        ),
      ).toBe(refused);
      expect(
        await errorCode(
          editor.rows.updateMany({
            tableId: people,
            updates: [{ rowId: ada, values: { [back]: [project] } }],
          }),
        ),
      ).toBe(refused);
      expect(
        await errorCode(
          editor.rows.insertMany({
            tableId: people,
            rows: [{ title: "Bob", [back]: [project] }],
          }),
        ),
      ).toBe(refused);
      expect(await linked(projects, "team")).toEqual([]);
    });

    it("is changed from its other side on the rows a rule lets them write", async () => {
      await narrow(projects, [
        { column: "title", access: "write" },
        {
          column: "team",
          access: "write",
          rows: {
            conjunction: "and",
            conditions: [{ column: "title", op: "is", value: "Theirs" }],
          },
        },
      ]);
      const call = world.owner.call();
      const { ids } = await call.rows.insertMany({
        tableId: projects,
        rows: [{ title: "Theirs" }],
      });
      const write = (target: string) =>
        errorCode(
          world.viewer.call().rows.setLinks({
            tableId: people,
            rowId: ada,
            column: back,
            add: [target],
          }),
        );
      expect(await write(project)).toBe("access_denied");
      expect(await write(ids[0] ?? "")).toBe("ok");
      expect(await linked(projects, "team")).toEqual([ada]);
      await call.rows.deleteMany({ tableId: projects, rowIds: ids });
    });

    it("is changed from the field that made it, its other side only read", async () => {
      await narrow(projects, [
        { column: "title", access: "write" },
        { column: "team", access: "write" },
      ]);
      await narrow(people, [
        { column: "title", access: "write" },
        { column: back, access: "read" },
      ]);
      const change = (tableId: string, rowId: string, values: object) =>
        errorCode(
          world.viewer.call().rows.updateMany({
            tableId,
            updates: [{ rowId, values: { ...values } }],
          }),
        );
      expect(await change(people, ada, { [back]: [project] })).toBe(
        "access_denied",
      );
      expect(await change(projects, project, { team: [ada] })).toBe("ok");
      expect(await change(projects, project, { team: [] })).toBe("ok");
    });

    it("is changed by whoever writes the table of the field that made it alone", async () => {
      // No rule on a field: a role on each table, and that alone.
      await narrow(projects, []);
      await narrow(people, []);
      const role = (tableId: string, name: "viewer" | "editor") =>
        world.owner.call().catalog.setTableRole({
          tableId,
          userId: world.viewerId,
          role: name,
        });
      const editor = world.viewer.call();
      await role(projects, "viewer");
      await role(people, "editor");
      expect(await access(people, back)).toBe("read");
      expect(
        await errorCode(
          editor.rows.setLinks({
            tableId: people,
            rowId: ada,
            column: back,
            add: [project],
          }),
        ),
      ).toBe("access_denied");
      expect(
        await errorCode(
          editor.rows.insertMany({
            tableId: people,
            rows: [{ title: "Bob", [back]: [project] }],
          }),
        ),
      ).toBe("access_denied");
      expect(await linked(projects, "team")).toEqual([]);

      // The table that shows it from its other side, only read.
      await role(people, "viewer");
      await role(projects, "editor");
      expect(await access(projects, "team")).toBe("write");
      for (const targets of [[ada], []]) {
        expect(
          await errorCode(
            editor.rows.updateMany({
              tableId: projects,
              updates: [{ rowId: project, values: { team: targets } }],
            }),
          ),
        ).toBe("ok");
      }
    });

    it("is changed from its other side on no row they only read", async () => {
      // Every project through their group, theirs alone by their own role.
      await withAudit(
        world.db,
        { userId: world.ownerId, source: "web" },
        async (tx) => {
          const group = await tx
            .insertInto("groups")
            .values({ displayName: `Readers ${kind}` })
            .returning("id")
            .executeTakeFirstOrThrow();
          await tx
            .insertInto("groupMembers")
            .values({ groupId: group.id, userId: world.viewerId })
            .execute();
          await tx
            .insertInto("attributions")
            .values({
              groupId: group.id,
              role: "viewer",
              scope: "table",
              scopeId: projects,
            })
            .execute();
        },
      );
      const owner = world.owner.call();
      const give = (tableId: string) =>
        owner.catalog.setTableRole({
          tableId,
          userId: world.viewerId,
          role: "editor",
        });
      await give(projects);
      await give(people);
      await owner.catalog.setTableAcl({
        tableId: projects,
        userId: world.viewerId,
        rowFilter: {
          conjunction: "and",
          conditions: [{ column: "title", op: "is", value: "Theirs" }],
        },
        columns: [],
      });
      const { ids } = await owner.rows.insertMany({
        tableId: projects,
        rows: [{ title: "Theirs" }],
      });
      const theirs = ids[0] ?? "";
      const editor = world.viewer.call();
      const seen = await editor.rows.read({ tableId: projects, limit: 10 });
      expect(seen.rows).toHaveLength(2);
      const link = (change: { add?: string[]; remove?: string[] }) =>
        errorCode(
          editor.rows.setLinks({
            tableId: people,
            rowId: ada,
            column: back,
            ...change,
          }),
        );
      expect(await link({ add: [project] })).toBe("access_denied");
      expect(await link({ add: [theirs] })).toBe("ok");
      // One already there, that they only read: kept, and not taken away.
      await owner.rows.setLinks({
        tableId: people,
        rowId: ada,
        column: back,
        add: [project],
      });
      expect(await link({ remove: [project] })).toBe("access_denied");
      expect(
        await errorCode(
          editor.rows.updateMany({
            tableId: people,
            updates: [{ rowId: ada, values: { [back]: [project] } }],
          }),
        ),
      ).toBe("ok");
      expect(await linked(people, back)).toEqual([project]);
      await owner.rows.setLinks({
        tableId: people,
        rowId: ada,
        column: back,
        remove: [project],
      });
      await owner.rows.deleteMany({ tableId: projects, rowIds: ids });
    });

    it("is changed from its other side by who may write it", async () => {
      await world.owner.call().rows.updateMany({
        tableId: people,
        updates: [{ rowId: ada, values: { [back]: [project] } }],
      });
      expect(await linked(projects, "team")).toEqual([ada]);
    });
  },
);
