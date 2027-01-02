/**
 * What uses a field, told before it is deleted (`catalog.fieldUses`):
 * everything that would stop or change without it is found, named to whom
 * may read it and counted for anyone else, and nothing is changed.
 */
import { definitionOf } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withAudit } from "../data/audit-context.js";
import { giveOnTableOnly } from "../data/sharing.test-helpers.js";
import { adminBench } from "./admin-bench.test-helpers.js";
import {
  enrollTotp,
  errorCode,
  joinBase,
  signUpProved,
  type TestBrowser,
} from "./caller.test-helpers.js";

const PASSWORD = "correct horse battery staple";

const NORTH = {
  conjunction: "and" as const,
  conditions: [{ column: "ward", op: "is" as const, value: "north" }],
};

const NONE = {
  blocking: [],
  blockingElsewhere: 0,
  views: [],
  automations: [],
  dashboards: [],
  choosing: [],
  buttons: [],
  addresses: [],
  steps: [],
  states: [],
  templates: [],
  webhooks: 0,
  rules: 0,
  elsewhere: 0,
};

describe("what uses a field", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let owner: TestBrowser;
  let keeper: TestBrowser;
  let baseId = "";
  let patients = "";
  let visits = "";
  let north = "";
  let asking = "";
  let ownerId = "";
  let keeperId = "";
  let flow = "";
  let board = "";
  let template = "";
  const { browser, account, start } = adminBench("field_uses", PASSWORD);

  const uses = (who: TestBrowser, name: string, tableId = patients) =>
    who.call().catalog.fieldUses({ tableId, name });

  beforeAll(async () => {
    const bench = await start();
    ({ db, close } = bench);
    owner = browser();
    ownerId = await signUpProved(owner, db, account("owner"));
    await enrollTotp(owner);
    baseId = (await owner.call().catalog.createBase({ name: "Care" })).id;
    const table = async (name: string, columns: string[]) =>
      (
        await owner.call().catalog.createTable({
          baseId,
          name,
          columns: columns.map((column) => ({
            name: column,
            label: column[0]?.toUpperCase() + column.slice(1),
            fieldType: "text" as const,
          })),
        })
      ).id;
    patients = await table("Patients", ["title", "ward", "remark"]);
    visits = await table("Visits", ["title"]);

    const view = async (
      who: TestBrowser,
      name: string,
      viewType: "grid" | "form",
      config: Record<string, unknown>,
      personal = false,
    ) => {
      const { id } = await who
        .call()
        .catalog.createView({ tableId: patients, name, viewType, personal });
      await who.call().catalog.updateView({ viewId: id, config });
      return id;
    };
    north = await view(owner, "North", "grid", { filter: NORTH });
    asking = await view(owner, "Arrival", "form", {
      form: { fields: [{ column: "title" }, { column: "ward" }] },
    });
    // How a view shows a field reads nothing of it.
    await view(owner, "Narrow", "grid", {
      hiddenFields: ["ward"],
      columnWidths: { ward: 90 },
    });

    flow = (
      await owner.call().automations.create({
        tableId: visits,
        name: "Admit",
        enabled: true,
        trigger: { type: "row_created" },
        actions: [
          {
            type: "create_record",
            tableId: patients,
            values: { title: "{{title}}", ward: "north" },
          },
        ],
      })
    ).id;
    board = (await owner.call().dashboards.create({ baseId, name: "Wards" }))
      .id;
    await owner.call().dashboards.upsertWidget({
      dashboardId: board,
      title: "Named",
      kind: "metric",
      config: { tableId: patients, column: "ward", fn: "count_filled" },
    });
    await owner.call().catalog.createWebhook({
      tableId: patients,
      kind: "smtp",
      target: "desk@example.org",
      events: ["update"],
      name: "Desk",
      filter: NORTH,
      watchColumns: ["ward"],
    });
    await owner.call().catalog.addRelation({
      tableId: visits,
      name: "patient",
      label: "Patient",
      kind: "many_to_many",
      targetTableId: patients,
      twoWay: true,
      inverseLabel: "Visits",
    });
    await owner.call().catalog.updateColumn({
      tableId: visits,
      name: "patient",
      config: { selectFrom: { filter: NORTH } },
    });
    await owner.call().catalog.addColumn({
      tableId: patients,
      name: "call",
      label: "Call",
      fieldType: "button",
      config: {
        button: { label: "Call", action: "run_automation", when: NORTH },
      },
    });
    await owner.call().catalog.addColumn({
      tableId: patients,
      name: "map",
      label: "Map",
      fieldType: "button",
      config: {
        button: {
          label: "Map",
          action: "open_url",
          url: "https://example.org/{{ward}}/plan",
        },
      },
    });
    const circuit = definitionOf(
      await owner.call().catalog.getCircuit({ tableId: patients }),
    );
    await owner.call().catalog.saveCircuit({
      tableId: patients,
      circuit: {
        ...circuit,
        states: circuit.states.map((state) =>
          state.key === "locked"
            ? { ...state, writableFields: ["ward"] }
            : state,
        ),
        steps: circuit.steps.map((step) =>
          step.key === "submit" ? { ...step, fields: ["ward"] } : step,
        ),
      },
    });
    template = (
      await owner.call().catalog.createRowTemplate({
        tableId: patients,
        name: "From the north",
        values: { ward: "north" },
      })
    ).id;
    await owner.call().catalog.addLookup({
      tableId: visits,
      name: "its_remark",
      label: "Its remark",
      relation: "patient",
      target: "remark",
    });

    // One who keeps the fields of Patients, and reads nothing else.
    const role = await bench.admin.call().admin.roles.create({
      name: "Field keeper",
      permissions: ["rows.read", "schema.manage"],
    });
    keeper = browser();
    keeperId = await signUpProved(keeper, db, account("keeper"));
    await enrollTotp(keeper);
    await withAudit(
      db,
      { userId: ownerId, tableId: patients, source: "web" },
      (tx) =>
        tx
          .insertInto("attributions")
          .values({
            userId: keeperId,
            madeRoleId: role.id,
            scope: "table",
            scopeId: patients,
            givenBy: ownerId,
          })
          .execute(),
    );

    const nurse = browser();
    const nurseId = await signUpProved(nurse, db, account("nurse"));
    await joinBase(db, { baseId, userId: nurseId, role: "editor" });
    await owner.call().catalog.splitBaseRole({ baseId, userId: nurseId });
    await owner.call().catalog.setTableAcl({
      tableId: patients,
      userId: nurseId,
      rowFilter: NORTH,
      columns: [],
    });
  }, 240_000);

  afterAll(async () => {
    await close?.();
  });

  it("finds each thing that would stop or change without it", async () => {
    expect(await uses(owner, "ward")).toEqual({
      blocking: [],
      blockingElsewhere: 0,
      views: [
        { id: north, name: "North" },
        { id: asking, name: "Arrival" },
      ],
      automations: [{ id: flow, name: "Admit" }],
      dashboards: [{ id: board, name: "Wards" }],
      choosing: [{ tableId: visits, name: "patient", label: "Patient" }],
      buttons: [{ tableId: patients, name: "call", label: "Call" }],
      addresses: [{ tableId: patients, name: "map", label: "Map" }],
      steps: [{ key: "submit", label: "Submit" }],
      states: [{ key: "locked", label: "Locked" }],
      templates: [{ id: template, name: "From the north" }],
      webhooks: 1,
      rules: 1,
      elsewhere: 0,
    });
  });

  it("says which fields keep it from being deleted, as the deletion does", async () => {
    expect(await uses(owner, "remark")).toEqual({
      ...NONE,
      blocking: [{ tableId: visits, name: "its_remark", label: "Its remark" }],
    });
    // The other side of a link goes with it: what reads either is told.
    expect((await uses(owner, "patient", visits)).blocking).toEqual([
      { tableId: visits, name: "its_remark", label: "Its remark" },
    ]);
    expect(
      await errorCode(
        owner
          .call()
          .catalog.deleteColumn({ tableId: patients, name: "remark" }),
      ),
    ).toBe("column_in_use");
  });

  it("counts what its reader may not be told the name of", async () => {
    expect(await uses(keeper, "ward")).toEqual({
      blocking: [],
      blockingElsewhere: 0,
      views: [
        { id: north, name: "North" },
        { id: asking, name: "Arrival" },
      ],
      automations: [],
      // Every widget of it reads a table they read.
      dashboards: [{ id: board, name: "Wards" }],
      choosing: [],
      buttons: [{ tableId: patients, name: "call", label: "Call" }],
      addresses: [{ tableId: patients, name: "map", label: "Map" }],
      steps: [{ key: "submit", label: "Submit" }],
      states: [{ key: "locked", label: "Locked" }],
      templates: [{ id: template, name: "From the north" }],
      webhooks: 1,
      rules: 1,
      elsewhere: 2,
    });
    expect(await uses(keeper, "remark")).toEqual({
      ...NONE,
      blockingElsewhere: 1,
    });
    // Nor does the refusal name it.
    expect(
      await errorCode(
        keeper
          .call()
          .catalog.deleteColumn({ tableId: patients, name: "remark" }),
      ),
    ).toBe("column_in_use_elsewhere");
  });

  it("names a field to no one it is kept from", async () => {
    // Read from now on, but for one field.
    await giveOnTableOnly(db, ownerId, visits, keeperId, "viewer");
    const { setTableAcl, clearTableAcl } = owner.call().catalog;
    await setTableAcl({
      tableId: visits,
      userId: keeperId,
      rowFilter: null,
      // A rule on fields hides those it does not name.
      columns: [{ column: "patient", access: "read" }],
    });
    const ward = await uses(keeper, "ward");
    expect(ward.choosing.map(({ label }) => label)).toEqual(["Patient"]);
    // The automation.
    expect(ward.elsewhere).toBe(1);
    expect(await uses(keeper, "remark")).toEqual({
      ...NONE,
      blockingElsewhere: 1,
    });
    expect(
      await errorCode(
        keeper
          .call()
          .catalog.deleteColumn({ tableId: patients, name: "remark" }),
      ),
    ).toBe("column_in_use_elsewhere");
    await clearTableAcl({ tableId: visits, userId: keeperId });
    expect((await uses(keeper, "remark")).blocking).toHaveLength(1);
  });

  it("counts a view of a table its reader does not read, or of one they may not open", async () => {
    const { catalog } = owner.call();
    const { id: stays } = await catalog.createTable({
      baseId,
      name: "Stays",
      columns: [{ name: "title", label: "Title", fieldType: "text" }],
    });
    const { name } = await catalog.addRelation({
      tableId: patients,
      name: "stay",
      label: "Stay",
      kind: "many_to_many",
      targetTableId: stays,
      twoWay: true,
      inverseLabel: "Patient",
    });
    const view = await catalog.createView({
      tableId: stays,
      name: "Taken",
      viewType: "grid",
    });
    await catalog.updateView({
      viewId: view.id,
      config: {
        filter: {
          conjunction: "and",
          conditions: [{ column: "patient", op: "is_not_empty" }],
        },
      },
    });
    await catalog.addColumn({
      tableId: stays,
      name: "file",
      label: "File",
      fieldType: "button",
      config: {
        button: {
          label: "File",
          action: "open_url",
          url: "https://example.org/{{patient}}",
        },
      },
    });
    expect(await uses(owner, name)).toEqual({
      ...NONE,
      views: [{ id: view.id, name: "Taken" }],
      addresses: [{ tableId: stays, name: "file", label: "File" }],
    });
    expect(await uses(keeper, name)).toEqual({ ...NONE, elsewhere: 2 });
    // Read by one of its views alone.
    const other = await catalog.createView({
      tableId: stays,
      name: "Open",
      viewType: "grid",
    });
    await giveOnTableOnly(db, ownerId, stays, keeperId, "viewer");
    const opens = (viewId: string) =>
      catalog.setTableAcl({
        tableId: stays,
        userId: keeperId,
        rowFilter: null,
        columns: [],
        viewIds: [viewId],
      });
    await opens(other.id);
    expect(await uses(keeper, name)).toEqual({
      ...NONE,
      addresses: [{ tableId: stays, name: "file", label: "File" }],
      elsewhere: 1,
    });
    await opens(view.id);
    expect(await uses(keeper, name)).toEqual(await uses(owner, name));
  });

  it("leaves out someone else's own view, and a view in the trash", async () => {
    const own = await owner.call().catalog.createView({
      tableId: patients,
      name: "Mine",
      viewType: "grid",
      personal: true,
    });
    await owner
      .call()
      .catalog.updateView({ viewId: own.id, config: { filter: NORTH } });
    const names = async (who: TestBrowser) =>
      (await uses(who, "ward")).views.map((view) => view.name);
    expect(await names(owner)).toContain("Mine");
    expect(await names(keeper)).not.toContain("Mine");
    await owner.call().catalog.deleteView({ viewId: own.id });
    expect(await names(owner)).not.toContain("Mine");
  });

  it("refuses a field that is not there, and whoever changes no field", async () => {
    expect(await errorCode(uses(owner, "nothing"))).toBe("unknown_column");
    expect(await errorCode(uses(keeper, "title", visits))).toBe(
      "access_denied",
    );
  });
});
