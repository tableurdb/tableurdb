/**
 * What an automation writes in a field of links, and the row it makes given to
 * the actions after it (ADR 0289): found by identifier or by title, among the
 * rows its author reads, and never guessed.
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { AutomationAction, AutomationTrigger } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withAudit } from "../data/audit-context.js";
import { narrowOn } from "../data/rules.test-helpers.js";
import { type BaseWorld, baseWorld } from "./base-world.test-helpers.js";
import {
  enrollTotp,
  errorCode,
  joinBase,
  plainBrowsers,
  signUpProved,
  type TestBrowser,
} from "./caller.test-helpers.js";

const PASSWORD = "correct horse battery staple";

describe("the rows an automation links", () => {
  let world: BaseWorld;
  let db: Database;
  let clients = "";
  let orders = "";
  let lines = "";
  /** Each field of links, by what it leads to. */
  let client = "";
  let tags = "";
  let order = "";
  let acme = "";
  let fjord = "";

  const rows = (who = world.owner) => who.call().rows;
  const add = async (
    tableId: string,
    values: Record<string, string | number>,
  ): Promise<string> => (await rows().insert({ tableId, values })).id;
  const all = async (tableId: string) =>
    (await rows().read({ tableId, limit: 100 })).rows;
  const linksOf = async (tableId: string, rowId: string, name: string) => {
    const { rows: read } = await rows().get({ tableId, rowIds: [rowId] });
    return ((read[0]?.[name] ?? []) as Array<{ id: string }>).map(
      ({ id }) => id,
    );
  };
  const input = (
    actions: AutomationAction[],
    trigger: AutomationTrigger = { type: "row_created" },
    tableId = orders,
  ) => ({ tableId, name: "Link", enabled: false, trigger, actions });
  const save = async (
    actions: AutomationAction[],
    who: TestBrowser = world.owner,
  ) => (await who.call().automations.create(input(actions))).id;
  /** What a run about a new order says, and that order. */
  const run = async (
    actions: AutomationAction[],
    values: Record<string, string> = { title: "Order" },
    who: TestBrowser = world.owner,
  ) => {
    const automationId = await save(actions, who);
    const rowId = await add(orders, values);
    const said = await who.call().automations.runNow({ automationId, rowId });
    return { ...said, rowId };
  };
  const write = (values: Record<string, string>): AutomationAction => ({
    type: "update_record",
    values,
  });
  const make = (
    tableId: string,
    values: Record<string, string>,
  ): AutomationAction => ({ type: "create_record", tableId, values });

  beforeAll(async () => {
    world = await baseWorld("automation_row_links", "Orders");
    ({ db } = world);
    const { catalog } = world.owner.call();
    const table = async (name: string, more: object[] = []) =>
      (
        await catalog.createTable({
          baseId: world.baseId,
          name,
          columns: [
            { name: "title", label: "Title", fieldType: "text" },
            { name: "note", label: "Note", fieldType: "text" },
            ...more,
          ] as never,
        })
      ).id;
    clients = await table("Clients");
    orders = await table("Orders");
    lines = await table("Lines");
    const link = async (
      tableId: string,
      targetTableId: string,
      kind: "one_to_many" | "many_to_many",
      label: string,
    ) =>
      (
        await catalog.addRelation({
          tableId,
          targetTableId,
          kind,
          label,
          twoWay: false,
        })
      ).name;
    client = await link(orders, clients, "one_to_many", "Client");
    tags = await link(orders, clients, "many_to_many", "Others");
    order = await link(lines, orders, "one_to_many", "Order");
    acme = await add(clients, { title: "Acme, Inc." });
    fjord = await add(clients, { title: "Fjord" });
  }, 120_000);

  afterAll(async () => {
    await world.close();
  });

  it("links a new row to the one it is about, and that one to the new row", async () => {
    const made = await run([
      make(lines, { title: "Of {{title}}", [order]: "{{record_id}}" }),
      make(clients, { title: "Made for {{title}}" }),
      write({
        [client]: "{{created_record_id}}",
        note: "{{created_record_url}}",
      }),
    ]);
    expect(made.status).toBe("success");
    const line = (await all(lines)).at(-1);
    expect(line).toMatchObject({ title: "Of Order" });
    expect(await linksOf(lines, String(line?.id), order)).toEqual([made.rowId]);
    const [linked = ""] = await linksOf(orders, made.rowId, client);
    const { rows: read } = await rows().get({
      tableId: clients,
      rowIds: [linked],
    });
    expect(read[0]?.title).toBe("Made for Order");
    const { rows: about } = await rows().get({
      tableId: orders,
      rowIds: [made.rowId],
    });
    expect(about[0]?.note).toBe(
      `https://grid.example.org/b/${world.baseId}/t/${clients}?row=${linked}`,
    );
  });

  it("gives a second row the first one, then takes its place", async () => {
    const made = await run([
      make(orders, { title: "First" }),
      make(lines, { title: "Second", [order]: "{{created_record_id}}" }),
      write({ note: "{{created_record_id}}" }),
    ]);
    expect(made.status).toBe("success");
    const line = (await all(lines)).at(-1);
    const first = (await all(orders)).find((row) => row.title === "First");
    expect(await linksOf(lines, String(line?.id), order)).toEqual([first?.id]);
    const { rows: read } = await rows().get({
      tableId: orders,
      rowIds: [made.rowId],
    });
    expect(read[0]?.note).toBe(line?.id);
  });

  it("finds a row by its title, whole first, then as a list", async () => {
    const by = async (text: string, field = tags) => {
      const { status, rowId, ...said } = await run([write({ [field]: text })]);
      return status === "success"
        ? (await linksOf(orders, rowId, field)).sort()
        : said;
    };
    expect(await by("Acme, Inc.")).toEqual([acme]);
    expect(await by("fjord")).toEqual([fjord]);
    expect(await by(`Fjord; ${acme.toUpperCase()}`)).toEqual(
      [acme, fjord].sort(),
    );
    expect(await by(`{{title}}, ${fjord}`)).toMatchObject({
      error: expect.stringMatching(/No row of the linked table/) as string,
    });
    expect(await by(randomUUID())).toMatchObject({
      error: expect.stringMatching(/No row of the linked table/) as string,
    });
    // Two that differ by their capitals: the one written so, or neither.
    const small = await add(clients, { title: "bolt" });
    const big = await add(clients, { title: "BOLT" });
    expect(await by("bolt")).toEqual([small]);
    expect(await by("BOLT")).toEqual([big]);
    expect(await by("Bolt")).toMatchObject({
      error: expect.stringMatching(/several rows go by this title/) as string,
    });
    // One row at most on this side: two are not one.
    expect(await by(`${acme}, ${fjord}`, client)).toMatchObject({
      error: expect.stringMatching(/Invalid relation/) as string,
    });
    expect(await by("", client)).toEqual([]);
  });

  it("copies the links of a row, and empties them where nothing is written", async () => {
    const automationId = await save([
      make(orders, { title: "Copy", [tags]: "{{" + tags + "}}" }),
      write({ [tags]: "" }),
    ]);
    const rowId = await add(orders, { title: "Copied" });
    await rows().setLinks({
      tableId: orders,
      rowId,
      column: tags,
      targetIds: [acme, fjord],
    });
    expect(
      await world.owner.call().automations.runNow({ automationId, rowId }),
    ).toMatchObject({ status: "success" });
    const copy = (await all(orders)).find((row) => row.title === "Copy");
    expect((await linksOf(orders, String(copy?.id), tags)).sort()).toEqual(
      [acme, fjord].sort(),
    );
    expect(await linksOf(orders, rowId, tags)).toEqual([]);
  });

  it("says in a trial what it would link, and links nothing", async () => {
    const before = [await all(orders), await all(lines), await all(clients)];
    const tryIt = (actions: AutomationAction[]) =>
      world.owner.call().automations.try(input(actions));
    const trial = await tryIt([
      make(lines, { title: "New", [order]: "{{record_id}}" }),
      write({ [client]: fjord, note: "See {{created_record_url}}" }),
      write({ [tags]: "{{created_record_id}}, Fjord" }),
    ]);
    expect(trial.status).toBe("success");
    expect(trial.steps.map((step) => step.would?.values)).toEqual([
      [
        { field: "Title", value: "New" },
        { field: "Order", value: trial.row?.title },
      ],
      [
        { field: "Note", value: "See {{created_record_url}}" },
        { field: "Client", value: "Fjord" },
      ],
      [{ field: "Others", value: "{{created_record_id}}, Fjord" }],
    ]);
    expect(await tryIt([write({ [client]: "Nobody" })])).toMatchObject({
      status: "failed",
      steps: [
        { ok: false, error: expect.stringMatching(/No row.*Client|client/) },
      ],
    });
    expect([await all(orders), await all(lines), await all(clients)]).toEqual(
      before,
    );
  });

  it("gives no row where none was made, and never the one before", async () => {
    const made = await run([
      make(clients, { title: "Before" }),
      { ...make(lines, { [order]: "Nobody" }), goOn: true } as AutomationAction,
      write({ note: "[{{created_record_id}}]" }),
    ]);
    expect(made.status).toBe("success");
    const { rows: read } = await rows().get({
      tableId: orders,
      rowIds: [made.rowId],
    });
    expect(read[0]?.note).toBe("[]");
  });

  it("fails, and leaves the links there are, where the row to link was not made", async () => {
    const unmade: AutomationAction[] = [
      { ...make(lines, { [order]: "Nobody" }), goOn: true } as AutomationAction,
      write({ note: "went on", [client]: "{{created_record_id}}" }),
    ];
    const inLoop: AutomationAction[] = [
      {
        type: "for_each",
        tableId: clients,
        limit: 1,
        actions: [
          { type: "create_record", tableId: lines, values: { title: "Made" } },
        ],
      },
      write({ note: "went on", [client]: "{{created_record_id}}" }),
    ];
    // A save refuses the second now; one saved before runs all the same.
    expect(
      await errorCode(world.owner.call().automations.create(input(inLoop))),
    ).toBe("unknown_text_key");
    for (const actions of [unmade, inLoop]) {
      const automationId = await save(unmade);
      await withAudit(db, { userId: world.ownerId, source: "test" }, (tx) =>
        tx
          .updateTable("automations")
          .set({ actions: JSON.stringify(actions) })
          .where("id", "=", automationId)
          .execute(),
      );
      const rowId = await add(orders, { title: "Kept" });
      await rows().setLinks({
        tableId: orders,
        rowId,
        column: client,
        targetIds: [acme],
      });
      expect(
        await world.owner.call().automations.runNow({ automationId, rowId }),
      ).toMatchObject({
        status: "failed",
        error: expect.stringMatching(/No row of the linked table/) as string,
      });
      expect(await linksOf(orders, rowId, client)).toEqual([acme]);
      const { rows: read } = await rows().get({
        tableId: orders,
        rowIds: [rowId],
      });
      expect(read[0]?.note ?? "").toBe("");
    }
  });

  it("links each row of a loop to the row made for it", async () => {
    const [one, two] = [
      await add(clients, { title: "Loop one", note: "loop" }),
      await add(clients, { title: "Loop two", note: "loop" }),
    ];
    const made = await run([
      {
        type: "for_each",
        tableId: clients,
        limit: 10,
        filter: {
          conjunction: "and",
          conditions: [{ column: "note", op: "is", value: "loop" }],
        },
        actions: [
          {
            type: "create_record",
            tableId: orders,
            values: { title: "For {{title}}", [client]: "{{record_id}}" },
          },
          {
            type: "update_record",
            values: { note: "{{created_record_id}}" },
          },
        ],
      },
    ]);
    expect(made.status).toBe("success");
    const read = await all(orders);
    for (const [id, title] of [
      [one, "For Loop one"],
      [two, "For Loop two"],
    ] as const) {
      const forIt = read.find((row) => row.title === title);
      expect(forIt?.[client]).toMatchObject([{ id }]);
      const { rows: about } = await rows().get({
        tableId: clients,
        rowIds: [id],
      });
      expect(about[0]?.note).toBe(forIt?.id);
    }
  });

  it("finds a title among the rows the field offers, and tries by the same rule", async () => {
    const { catalog } = world.owner.call();
    const [kept, left] = [
      await add(clients, { title: "Twin", note: "active" }),
      await add(clients, { title: "Twin", note: "closed" }),
    ];
    const chosen = await catalog.addRelation({
      tableId: orders,
      targetTableId: clients,
      kind: "one_to_many",
      label: "Active client",
      twoWay: false,
    });
    await catalog.updateColumn({
      tableId: orders,
      name: chosen.name,
      config: {
        selectFrom: {
          filter: {
            conjunction: "and",
            conditions: [{ column: "note", op: "is", value: "active" }],
          },
        },
      },
    });
    const by = (text: string) => run([write({ [chosen.name]: text })]);
    const found = await by("Twin");
    expect(found.status).toBe("success");
    expect(await linksOf(orders, found.rowId, chosen.name)).toEqual([kept]);
    const outside = expect.stringMatching(
      /outside the field's selection/,
    ) as string;
    expect(await by(left)).toMatchObject({ status: "failed", error: outside });
    expect(
      await world.owner
        .call()
        .automations.try(input([write({ [chosen.name]: left })])),
    ).toMatchObject({ status: "failed", steps: [{ error: outside }] });
  });

  it("finds a row named by a number, however it is written", async () => {
    const { catalog } = world.owner.call();
    const { id: invoices } = await catalog.createTable({
      baseId: world.baseId,
      name: "Invoices",
      columns: [{ name: "number", label: "Number", fieldType: "number" }],
    });
    const { name: invoice } = await catalog.addRelation({
      tableId: orders,
      targetTableId: invoices,
      kind: "one_to_many",
      label: "Invoice",
      twoWay: false,
    });
    const id = await add(invoices, { number: "1042" });
    await add(invoices, { number: "7" });
    const by = async (text: string) => {
      const { status, rowId, error } = await run([write({ [invoice]: text })]);
      return status === "success" ? linksOf(orders, rowId, invoice) : error;
    };
    expect(await by("1042")).toEqual([id]);
    expect(await by("1042.0")).toEqual([id]);
    expect(await by("No. 1042")).toMatch(/No row of the linked table/);
    // Nor is the whole table read for a word that is no number.
    for (let hundred = 0; hundred < 1_000; hundred += 100) {
      await rows().insertMany({
        tableId: invoices,
        rows: Array.from({ length: 100 }, (_, at) => ({
          number: String(10_000 + hundred + at),
        })),
      });
    }
    expect(await by("No. 1042")).toMatch(/No row of the linked table/);
    expect(await by("1042")).toEqual([id]);
  });

  it("links only what its author reads, and finds no other by its title", async () => {
    const browsers = plainBrowsers(() => db);
    const lee = browsers();
    const userId = await signUpProved(lee, db, {
      email: `lee-${randomBytes(6).toString("hex")}@example.org`,
      displayName: "Lee Limited",
      password: PASSWORD,
    });
    await joinBase(db, { baseId: world.baseId, userId, role: "editor" });
    await narrowOn(db, world.ownerId, {
      tableId: clients,
      userId,
      rowFilter: {
        conjunction: "and",
        conditions: [{ column: "title", op: "is", value: "Fjord" }],
      },
      columns: [],
    });
    await enrollTotp(lee);
    await world.owner
      .call()
      .catalog.setTableRole({ tableId: orders, userId, role: "owner" });
    const by = async (text: string) => {
      const { status, rowId, ...said } = await run(
        [write({ [client]: text })],
        { title: "Lee's" },
        lee,
      );
      return status === "success" ? linksOf(orders, rowId, client) : said;
    };
    expect(await by("Fjord")).toEqual([fjord]);
    const unknown = {
      error: expect.stringMatching(/No row of the linked table/) as string,
    };
    expect(await by("Acme, Inc.")).toMatchObject(unknown);
    expect(await by(acme)).toMatchObject(unknown);
  });

  it("leaves a row the links it has, whatever the field offers now", async () => {
    const { catalog } = world.owner.call();
    const { name } = await catalog.addRelation({
      tableId: orders,
      targetTableId: clients,
      kind: "many_to_many",
      label: "Open clients",
      twoWay: false,
    });
    const rowId = await add(orders, { title: "Held" });
    const other = await add(orders, { title: "Other" });
    await rows().setLinks({
      tableId: orders,
      rowId,
      column: name,
      targetIds: [acme],
    });
    await catalog.updateColumn({
      tableId: orders,
      name,
      config: {
        selectFrom: {
          filter: {
            conjunction: "and",
            conditions: [{ column: "title", op: "is", value: "Fjord" }],
          },
        },
      },
    });
    const automationId = await save([write({ [name]: `${acme}, Fjord` })]);
    const on = (id: string) =>
      world.owner.call().automations.runNow({ automationId, rowId: id });
    expect(await on(rowId)).toMatchObject({ status: "success" });
    expect((await linksOf(orders, rowId, name)).sort()).toEqual(
      [acme, fjord].sort(),
    );
    expect(await on(other)).toMatchObject({ status: "failed" });

    // Those the run itself gave it are its own too.
    const passing = await add(clients, { title: "Fjord", note: "passing" });
    const giving = await save([
      write({ [name]: passing }),
      {
        type: "for_each",
        tableId: clients,
        limit: 1,
        filter: {
          conjunction: "and",
          conditions: [{ column: "note", op: "is", value: "passing" }],
        },
        actions: [{ type: "update_record", values: { title: "No more" } }],
      },
      write({ [name]: passing }),
    ]);
    expect(
      await world.owner
        .call()
        .automations.runNow({ automationId: giving, rowId: other }),
    ).toMatchObject({ status: "success" });
    expect(await linksOf(orders, other, name)).toEqual([passing]);
  });

  it("gives way to a field of the row that has such a name", async () => {
    const { catalog } = world.owner.call();
    const { id: named } = await catalog.createTable({
      baseId: world.baseId,
      name: "Named",
      columns: [
        { name: "created_record_id", label: "Its own", fieldType: "text" },
        { name: "copy", label: "Copy", fieldType: "text" },
      ],
    });
    const rowId = await add(named, { created_record_id: "own" });
    const { id: automationId } = await world.owner.call().automations.create(
      input(
        [
          make(clients, { title: "Beside it" }),
          write({
            copy: "{{created_record_id}} {{created_record_url}}",
          }),
        ],
        { type: "row_created" },
        named,
      ),
    );
    expect(
      await world.owner.call().automations.runNow({ automationId, rowId }),
    ).toMatchObject({ status: "success" });
    const beside = (await all(clients)).find(
      (row) => row.title === "Beside it",
    );
    expect((await all(named))[0]?.copy).toBe(
      `own https://grid.example.org/b/${world.baseId}/t/${clients}?row=${String(beside?.id)}`,
    );
  });

  it("reads in a loop the loop's own field, not the links of one so named", async () => {
    const { catalog } = world.owner.call();
    const { id: notes } = await catalog.createTable({
      baseId: world.baseId,
      name: "Notes",
      columns: [{ name: client, label: "Client", fieldType: "text" }],
    });
    await add(notes, { [client]: "Fjord" });
    const automationId = await save([
      {
        type: "for_each",
        tableId: notes,
        limit: 5,
        actions: [
          {
            type: "create_record",
            tableId: orders,
            values: { title: "Of a note", [client]: `{{${client}}}` },
          },
        ],
      },
    ]);
    const rowId = await add(orders, { title: "Read beside" });
    await rows().setLinks({
      tableId: orders,
      rowId,
      column: client,
      targetIds: [acme],
    });
    expect(
      await world.owner.call().automations.runNow({ automationId, rowId }),
    ).toMatchObject({ status: "success" });
    const made = (await all(orders)).find((row) => row.title === "Of a note");
    expect(await linksOf(orders, String(made?.id), client)).toEqual([fjord]);
  });

  it("is saved with a field of links, and with no other it cannot write", async () => {
    const lookup = await world.owner.call().catalog.addLookup({
      tableId: orders,
      label: "Their note",
      relation: client,
      target: "note",
    });
    const code = (values: Record<string, string>) =>
      errorCode(world.owner.call().automations.create(input([write(values)])));
    expect(await code({ [client]: "{{record_id}}" })).toBe("ok");
    expect(await code({ [lookup.name]: "x" })).toBe("invalid_automation");
    expect(await code({ note: "{{created_record_id}}" })).toBe(
      "unknown_text_key",
    );
  });
});
