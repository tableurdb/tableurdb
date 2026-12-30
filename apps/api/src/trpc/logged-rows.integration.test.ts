/**
 * The rows a log names (an automation's runs, a webhook's deliveries) when
 * they live in a client's database: by their titles, and a log that is
 * still read when that database does not answer. And what someone starts on
 * one of them, by its key: a run once more, or a button.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadBindings } from "../auth/access.js";
import { narrowOn } from "../data/rules.test-helpers.js";
import { writeSettings } from "../settings.js";
import {
  type ClientSource,
  clientSource,
} from "../sources/client-source.test-helpers.js";
import {
  errorCode,
  joinBase,
  plainBrowsers,
  signedInBrowser,
} from "./caller.test-helpers.js";
import type { Context } from "./context.js";
import { rowsTheyRead, type TableAccess } from "./guard.js";

describe("the rows of a client's table that a log names", () => {
  let source: ClientSource;
  let ruled = "";
  let owner = "";

  const named = async (
    userId: string,
    ids: readonly (string | null)[] = ["1", "2", null, "1", "9"],
  ) => [
    ...(
      await rowsTheyRead(
        { db: source.db } as Context,
        {
          user: { id: userId },
          table: source.scope.table,
          role: "viewer",
          bindings: await loadBindings(source.db, userId),
        } as unknown as TableAccess,
        ids,
      )
    ).values(),
  ];

  const calls = async () =>
    (
      await signedInBrowser(
        plainBrowsers(() => source.db),
        source.db,
        owner,
      )
    ).call();

  beforeAll(async () => {
    source = await clientSource({
      name: "logged_rows",
      table: "wells",
      tables: (role) => [
        "create table wells (id integer primary key, label text)",
        "insert into wells values (1, 'North well'), (2, 'South well')",
        `grant select on wells to ${role}`,
      ],
    });
    ruled = (
      await source.db
        .insertInto("users")
        .values({ email: "ruled@example.com", displayName: "Ruled" })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    await joinBase(source.db, {
      baseId: source.baseId,
      userId: ruled,
      role: "viewer",
    });
    await narrowOn(source.db, source.actor, {
      tableId: source.tableId,
      userId: ruled,
      columns: [],
      rowFilter: {
        conjunction: "and",
        conditions: [
          { column: source.field("label"), op: "is", value: "North well" },
        ],
      },
    });
    owner = (
      await source.db
        .insertInto("users")
        .values({ email: "owner@example.com", displayName: "Owner" })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    await joinBase(source.db, {
      baseId: source.baseId,
      userId: owner,
      role: "owner",
    });
    await writeSettings(source.db, owner, { mfaScope: "admins" });
  }, 120_000);

  afterAll(async () => {
    await source.close();
  });

  it("are named however many there are", async () => {
    const many = Array.from({ length: 1_001 }, (_, index) =>
      String(index + 100),
    );
    const read = await named(source.actor, [...many, "2"]);
    expect(read).toHaveLength(1_002);
    expect(read.at(-1)).toEqual({ id: "2", title: "South well" });
  });

  it("are named by their titles, a deleted one said so, unless a rule may keep it", async () => {
    expect(await named(source.actor)).toEqual([
      { id: "1", title: "North well" },
      { id: "2", title: "South well" },
      { id: "9", title: null },
    ]);
    expect(await named(ruled)).toEqual([{ id: "1", title: "North well" }]);
  });

  it("are named by their keys while the client's database does not answer, none of them under a rule", async () => {
    await source.client.query("alter table wells rename to elsewhere");
    try {
      expect(await named(source.actor)).toEqual([
        { id: "1", title: "1" },
        { id: "2", title: "2" },
        { id: "9", title: "9" },
      ]);
      expect(await named(ruled)).toEqual([]);
    } finally {
      await source.client.query("alter table elsewhere rename to wells");
    }
  });

  it("are run on again by their keys", async () => {
    const { automations } = await calls();
    const automation = await automations.create({
      tableId: source.tableId,
      name: "Tell",
      trigger: { type: "row_created" },
      actions: [
        {
          type: "notify",
          users: [owner],
          message: `Seen: {{${source.field("label")}}}`,
        },
      ],
      enabled: false,
    });
    const automationId = automation.id;
    expect(await automations.runNow({ automationId, rowId: "2" })).toEqual(
      expect.objectContaining({ status: "success" }),
    );
    // A key of no row runs nothing.
    expect(
      (await automations.runNow({ automationId, rowId: "9" })).status,
    ).not.toBe("success");
    const { runs } = await automations.runs({ automationId });
    expect(runs.map(({ status, row }) => [status, row?.title])).toEqual([
      [expect.not.stringMatching("success"), null],
      ["success", "South well"],
    ]);
  });

  it("answer a button by their keys", async () => {
    const { automations, catalog } = await calls();
    const { name: column } = await catalog.addColumn({
      tableId: source.tableId,
      label: "Tell",
      fieldType: "button",
      config: { button: { label: "Tell", action: "run_automation" } },
    });
    await automations.create({
      tableId: source.tableId,
      name: "Told",
      trigger: { type: "button", column },
      actions: [{ type: "notify", users: [owner], message: "Pressed" }],
      enabled: true,
    });
    const press = (rowId: string) =>
      errorCode(
        automations
          .pressButton({ tableId: source.tableId, rowId, column })
          .then(({ results }) => {
            expect(results.map(({ status }) => status)).toEqual(["success"]);
          }),
      );
    expect(await press("1")).toBe("ok");
    // A key of no row is refused.
    expect(await press("9")).not.toBe("ok");
  });
});
