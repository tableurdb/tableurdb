/**
 * An automation someone starts: a button pressed acts as the automation's
 * author, on a row the presser's rule lets them write and through a
 * button they see; a run started now acts as whoever started it. Neither
 * reaches, through someone else's automation, a row or a right their own
 * role and rules keep from them. Nor do its runs, or a webhook's
 * deliveries, tell them which of those rows changed, or what was done on
 * them.
 */
import type { AutomationAction, Permission } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withAudit } from "../data/audit-context.js";
import { writeSettings } from "../settings.js";
import { adminBench } from "./admin-bench.test-helpers.js";
import {
  enrollTotp,
  errorCode,
  joinBase,
  signUpProved,
  type TestBrowser,
} from "./caller.test-helpers.js";

const PASSWORD = "correct horse battery staple";
const DISCHARGE: AutomationAction[] = [
  { type: "update_record", values: { state: "discharged" } },
];
/** What stands where a script's words were, for who may not read them. */
const WITHHELD = "Script reason withheld";
const NORTH = {
  conjunction: "and" as const,
  conditions: [{ column: "ward", op: "is" as const, value: "north" }],
};

describe("an automation started by hand", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  const { browser, account, start } = adminBench(
    "automation_by_hand",
    PASSWORD,
  );
  let bench: Awaited<ReturnType<typeof start>>;
  let owner: TestBrowser;
  let nurse: TestBrowser;
  let keeper: TestBrowser;
  let planner: TestBrowser;
  let ownerId = "";
  let baseId = "";
  let tableId = "";
  let button = "";
  let archive = "";
  let flow = "";

  const stateOf = async (rowId: string) =>
    (await owner.call().rows.read({ tableId, limit: 100 })).rows.find(
      (row) => row.id === rowId,
    )?.state ?? null;
  const patient = async (title: string, ward: string) =>
    (await owner.call().rows.insert({ tableId, values: { title, ward } })).id;
  const runsOf = async (automationId: string) =>
    (await owner.call().automations.runs({ automationId })).runs;
  const press = (who: TestBrowser, rowId: string, column = button) =>
    who.call().automations.pressButton({ tableId, rowId, column });

  /** A made role given on the table alone, where a rule then narrows it. */
  async function madeOnTable(
    who: TestBrowser,
    name: string,
    permissions: Permission[],
    admin: TestBrowser,
  ): Promise<string> {
    const userId = await signUpProved(who, db, account(name));
    const role = await admin.call().admin.roles.create({ name, permissions });
    await withAudit(db, { userId: ownerId, tableId, source: "web" }, (tx) =>
      tx
        .insertInto("attributions")
        .values({
          userId,
          madeRoleId: role.id,
          scope: "table",
          scopeId: tableId,
          givenBy: ownerId,
        })
        .execute(),
    );
    return userId;
  }

  beforeAll(async () => {
    bench = await start();
    ({ db, close } = bench);
    owner = browser();
    ownerId = await signUpProved(owner, db, account("owner"));
    await enrollTotp(owner);
    baseId = (await owner.call().catalog.createBase({ name: "Wards" })).id;
    tableId = (
      await owner.call().catalog.createTable({
        baseId,
        name: "Patients",
        columns: [
          { name: "title", label: "Title", fieldType: "text" },
          { name: "ward", label: "Ward", fieldType: "text" },
          { name: "state", label: "State", fieldType: "text" },
        ],
      })
    ).id;
    const buttonField = async (label: string) =>
      (
        await owner.call().catalog.addColumn({
          tableId,
          label,
          fieldType: "button",
          config: { button: { label, action: "run_automation" } },
        })
      ).name;
    button = await buttonField("Discharge");
    archive = await buttonField("Archive");
    flow = (
      await owner.call().automations.create({
        tableId,
        name: "Discharge",
        enabled: true,
        trigger: { type: "button", column: button },
        actions: DISCHARGE,
      })
    ).id;
    await owner.call().automations.create({
      tableId,
      name: "Archive",
      enabled: true,
      trigger: { type: "button", column: archive },
      actions: DISCHARGE,
    });

    // A nurse writes her ward's rows, and does not see the archive's button.
    nurse = browser();
    const nurseId = await signUpProved(nurse, db, account("nurse"));
    await joinBase(db, { baseId, userId: nurseId, role: "editor" });
    await owner.call().catalog.splitBaseRole({ baseId, userId: nurseId });
    await owner.call().catalog.setTableAcl({
      tableId,
      userId: nurseId,
      rowFilter: NORTH,
      columns: [
        ...["title", "ward", "state", button].map((column) => ({
          column,
          access: "write" as const,
        })),
        { column: archive, access: "hide" },
      ],
    });

    // One who manages automations and writes no row; one who writes the
    // north ward's rows only, and manages its automations and webhooks.
    keeper = browser();
    await madeOnTable(
      keeper,
      "keeper",
      ["rows.read", "automations.manage"],
      bench.admin,
    );
    planner = browser();
    const plannerId = await madeOnTable(
      planner,
      "planner",
      [
        "rows.read",
        "rows.write",
        "automations.manage",
        "webhooks.manage",
        "data.export",
      ],
      bench.admin,
    );
    await owner.call().catalog.setTableAcl({
      tableId,
      userId: plannerId,
      rowFilter: NORTH,
      columns: [],
    });
  }, 180_000);

  afterAll(async () => {
    await close?.();
  });

  it("presses a button on a row the presser's rule lets them write", async () => {
    const mine = await patient("Ada", "north");
    expect(await press(nurse, mine)).toEqual({
      results: [{ status: "success" }],
    });
    expect(await stateOf(mine)).toBe("discharged");
  });

  it("presses no button on a row the presser's rule keeps from them", async () => {
    const theirs = await patient("Bea", "south");
    const before = (await runsOf(flow)).length;
    expect(await errorCode(press(nurse, theirs))).toBe("access_denied");
    expect(await stateOf(theirs)).toBeNull();
    expect(await runsOf(flow)).toHaveLength(before);
  });

  it("presses no button the presser does not see", async () => {
    const mine = await patient("Cid", "north");
    expect(await errorCode(press(nurse, mine, archive))).toBe(
      "invalid_automation",
    );
    expect(await stateOf(mine)).toBeNull();
  });

  it("runs now as whoever starts it: without the right to write rows, nothing is written", async () => {
    const mine = await patient("Dee", "north");
    expect(
      await keeper
        .call()
        .automations.runNow({ automationId: flow, rowId: mine }),
    ).toEqual({ status: "failed", error: "Access denied" });
    expect(await stateOf(mine)).toBeNull();
  });

  it("runs now on no row the starter's rule keeps from them", async () => {
    const theirs = await patient("Eve", "south");
    expect(
      await planner
        .call()
        .automations.runNow({ automationId: flow, rowId: theirs }),
    ).toEqual({ status: "skipped", error: "No row" });
    expect(await stateOf(theirs)).toBeNull();
  });

  it("runs now, as whoever starts it, on a row their rule lets them write", async () => {
    const mine = await patient("Fay", "north");
    expect(
      await planner
        .call()
        .automations.runNow({ automationId: flow, rowId: mine }),
    ).toEqual({ status: "success" });
    expect(await stateOf(mine)).toBe("discharged");
    expect((await runsOf(flow))[0]).toMatchObject({
      row: { id: mine, title: "Fay" },
      trigger: "manual",
      triggeredBy: "planner",
    });
  });

  it("tries as whoever tries it: on a row they read, showing them no other", async () => {
    const draft = {
      tableId,
      name: "Say who came",
      trigger: { type: "row_created" as const },
      actions: [
        {
          type: "for_each" as const,
          tableId,
          actions: [
            {
              type: "notify" as const,
              users: [ownerId],
              message: "{{title}} came",
            },
          ],
        },
      ],
    };
    const south = await patient("Aaron", "south");
    await patient("Nell", "north");
    const whole = await owner.call().automations.try(draft);
    expect(JSON.stringify(whole)).toContain("Aaron came");
    const seen = await planner.call().automations.try(draft);
    expect(seen.status).toBe("success");
    expect(JSON.stringify(seen)).toContain("Nell came");
    expect(JSON.stringify(seen)).not.toContain("Aaron");
    expect(JSON.stringify(seen)).not.toContain(south);
    // Who may not manage the table's automations tries none.
    expect(await errorCode(nurse.call().automations.try(draft))).toBe(
      "access_denied",
    );
  });

  it("tries no write for who may not write the rows", async () => {
    const trial = await keeper.call().automations.try({
      tableId,
      name: "Discharge",
      trigger: { type: "row_created" },
      actions: DISCHARGE,
    });
    expect(trial).toMatchObject({ status: "failed", error: "Access denied" });
    expect(JSON.stringify(trial)).not.toContain("discharged");
  });

  describe("its runs and a webhook's deliveries, under a row rule", () => {
    it("name to the manager only the rows their rule lets them read, and tell nothing of what was done on the others", async () => {
      await writeSettings(db, ownerId, { automationScripts: true });
      const telling = (
        await owner.call().automations.create({
          tableId,
          name: "Telling",
          enabled: true,
          trigger: {
            type: "schedule",
            every: "week",
            at: "09:00",
            weekday: 0,
            timeZone: "UTC",
          },
          actions: [
            {
              type: "run_script",
              code: 'console.log("Seen", input.values.title); throw new Error(input.values.title);',
            },
          ],
        })
      ).id;
      const south = await patient("Gus", "south");
      const north = await patient("Hal", "north");
      for (const rowId of [south, north]) {
        await owner.call().automations.runNow({ automationId: telling, rowId });
      }
      const told = (
        await planner.call().automations.runs({ automationId: telling })
      ).runs;
      expect(JSON.stringify(told)).not.toContain("Gus");
      expect(told).toEqual([
        expect.objectContaining({
          row: { id: north, title: "Hal" },
          status: "failed",
          error: WITHHELD,
          steps: [{ type: "1.run_script", ok: false, error: WITHHELD }],
        }),
        expect.objectContaining({
          row: null,
          status: "failed",
          error: null,
          steps: [{ type: "1.run_script", ok: false }],
        }),
      ]);
      // Whoever no rule narrows is told both, and what was written.
      const whole = await runsOf(telling);
      expect(whole.map((run) => run.row?.title)).toEqual(["Hal", "Gus"]);
      expect(whole[0]).toMatchObject({
        error: "Error: Hal (line 1)",
        steps: [{ log: ["Seen Hal"] }],
      });
      // Whoever starts it reads what it wrote under their own rules.
      await planner
        .call()
        .automations.runNow({ automationId: telling, rowId: north });
      const [own, ...others] = (
        await planner.call().automations.runs({ automationId: telling })
      ).runs;
      expect(own).toMatchObject({
        error: "Error: Hal (line 1)",
        steps: [{ log: ["Seen Hal"] }],
      });
      expect(others.map(({ error, steps }) => [error, steps])).toEqual([
        [WITHHELD, [{ type: "1.run_script", ok: false, error: WITHHELD }]],
        [null, [{ type: "1.run_script", ok: false }]],
      ]);
    });

    it("tell a manager who reads less than its scripts nothing they wrote, on no row either", async () => {
      const weekly = (
        await owner.call().automations.create({
          tableId,
          name: "Weekly",
          enabled: true,
          trigger: {
            type: "schedule",
            every: "week",
            at: "09:00",
            weekday: 0,
            timeZone: "UTC",
          },
          actions: [{ type: "run_script", code: 'console.log("ready");' }],
        })
      ).id;
      // As the queue leaves one: about no row, started by no one.
      await db
        .insertInto("automationRuns")
        .values({
          automationId: weekly,
          rowId: null,
          trigger: "schedule",
          status: "failed",
          steps: sql`${JSON.stringify([
            { type: "1.update_record", ok: true },
            {
              type: "2.run_script",
              ok: false,
              error: "Error: Kim",
              log: ["Seen Kim"],
            },
          ])}::jsonb`,
          error: "Error: Kim",
          finishedAt: new Date(),
        })
        .execute();
      const told = async (who: TestBrowser) =>
        (await who.call().automations.runs({ automationId: weekly })).runs;
      expect(JSON.stringify(await told(planner))).not.toContain("Kim");
      expect(await told(planner)).toEqual([
        expect.objectContaining({
          trigger: "schedule",
          status: "failed",
          error: WITHHELD,
          steps: [
            { type: "1.update_record", ok: true },
            { type: "2.run_script", ok: false, error: WITHHELD },
          ],
        }),
      ]);
      expect((await told(owner))[0]).toMatchObject({ error: "Error: Kim" });
      // Passed over, a script is not what the run stopped at: that is said.
      const stopped = (error: string) =>
        db
          .updateTable("automationRuns")
          .set({ error })
          .where("automationId", "=", weekly)
          .execute();
      await stopped("HTTP 404");
      expect((await told(planner))[0]).toMatchObject({ error: "HTTP 404" });
      await stopped("Error: Kim");
      // The keeper reads the whole of the base, until it holds a table that
      // no role gives them: the script may have read it.
      expect((await told(keeper))[0]).toMatchObject({ error: "Error: Kim" });
      await owner.call().catalog.createTable({
        baseId,
        name: "Salaries",
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      });
      expect(JSON.stringify(await told(keeper))).not.toContain("Kim");
    });

    it("tell whoever pressed a button what a script wrote only when they read all it may have", async () => {
      const buttonDoing = async (
        label: string,
        actions: AutomationAction[],
        author = owner,
      ) => {
        const { name: column } = await owner.call().catalog.addColumn({
          tableId,
          label,
          fieldType: "button",
          config: { button: { label, action: "run_automation" } },
        });
        await author.call().automations.create({
          tableId,
          name: label,
          enabled: true,
          trigger: { type: "button", column },
          actions,
        });
        return column;
      };
      const counting: AutomationAction[] = [
        {
          type: "run_script",
          code: "const found = await records.list(input.table.id, {}); throw new Error(found.records.map((row) => row.fields.title).join());",
        },
      ];
      const count = await buttonDoing("Count", counting);
      const write = await buttonDoing("Write", [
        { type: "send_email", to: "{{title}}", subject: "x", body: "" },
      ]);
      const aide = browser();
      await owner.call().catalog.setTableAcl({
        tableId,
        userId: await madeOnTable(
          aide,
          "aide",
          ["rows.read", "rows.write"],
          bench.admin,
        ),
        rowFilter: NORTH,
        columns: [],
      });
      await patient("Ned", "south");
      const north = await patient("Oda", "north");
      const second = await patient("Pia", "north");
      const pressed = await press(aide, north, count);
      expect(JSON.stringify(pressed)).not.toContain("Ned");
      const withheld = { status: "failed", error: WITHHELD };
      expect(pressed).toEqual({ results: [withheld] });
      // The same, on several rows at once.
      expect(
        await aide.call().automations.pressButtonOnRows({
          tableId,
          rowIds: [second],
          column: count,
        }),
      ).toEqual({ rows: [{ rowId: second, ...withheld }], paced: false });
      const whole = await press(owner, await patient("Rex", "north"), count);
      expect(whole.results[0]?.error).toContain("Ned");
      // Its author too: their script read what they do, and nothing else.
      const theirs = await buttonDoing("Tally", counting, planner);
      const own = await press(planner, await patient("Tia", "north"), theirs);
      expect(own.results[0]?.error).toContain("Oda");
      expect(own.results[0]?.error).not.toContain("Ned");
      const other = await press(owner, await patient("Zoe", "north"), theirs);
      expect(other.results[0]?.error).toContain("Oda");
      expect(
        await press(planner, await patient("Una", "north"), count),
      ).toEqual({ results: [withheld] });
      expect(await press(aide, await patient("Val", "north"), theirs)).toEqual({
        results: [withheld],
      });
      // Any other step says to whoever pressed why it failed.
      expect(await press(aide, await patient("Sam", "north"), write)).toEqual({
        results: [
          {
            status: "failed",
            error: "Recipients that are not email addresses",
          },
        ],
      });
    });

    it("tell neither the row a loop stopped at, nor how a hidden row went", async () => {
      const south = await patient("Lou", "south");
      const { id } = await owner.call().automations.create({
        tableId,
        name: "Round",
        enabled: true,
        trigger: { type: "row_created" },
        actions: [
          {
            type: "branch",
            when: NORTH,
            then: [{ type: "notify", users: [ownerId], message: "North" }],
            otherwise: [{ type: "notify", users: [ownerId], message: "South" }],
          },
          {
            type: "for_each",
            tableId,
            filter: {
              conjunction: "and",
              conditions: [{ column: "title", op: "is", value: "Lou" }],
            },
            limit: 5,
            actions: [
              { type: "send_email", to: "{{title}}", subject: "x", body: "" },
            ],
          },
        ],
      });
      const north = await patient("Moe", "north");
      for (const rowId of [south, north]) {
        await owner.call().automations.runNow({ automationId: id, rowId });
      }
      const told = async (who: TestBrowser) =>
        (await who.call().automations.runs({ automationId: id })).runs;
      const [ofNorth, ofSouth] = await told(planner);
      // The run is about a row they read; the one its loop stopped at is not.
      expect(ofNorth?.row).toEqual({ id: north, title: "Moe" });
      expect(ofNorth?.steps?.at(-1)).toEqual({
        type: "2[1].1.send_email",
        ok: false,
        error: "Recipients that are not email addresses",
      });
      // Which branch it took, or how many it told, would tell of the row.
      expect(ofSouth?.row).toBeNull();
      expect(ofSouth?.steps?.map((step) => step.type)).toEqual([
        "1.branch",
        "1.1.notify",
        "2.for_each",
        "2[1].1.send_email",
      ]);
      expect(JSON.stringify([ofNorth, ofSouth])).not.toContain("Lou");
      expect((await told(owner))[0]?.steps?.at(-1)).toHaveProperty("row", {
        tableId,
        id: south,
        title: "Lou",
      });
    });

    it("name to the manager only the rows their rule lets them read, among a webhook's deliveries", async () => {
      const { id: webhookId } = await owner.call().catalog.createWebhook({
        tableId,
        kind: "smtp",
        target: "ward-desk@example.org",
        events: ["delete"],
        name: "Ward desk",
      });
      const south = await patient("Ida", "south");
      const north = await patient("Jon", "north");
      await db
        .insertInto("deliveries")
        .values(
          [south, north, null].map((rowId) => ({
            webhookId,
            event: "delete",
            rowId,
          })),
        )
        .execute();
      const told = async (who: TestBrowser) =>
        (await who.call().catalog.webhookDeliveries({ webhookId })).deliveries
          .map((delivery) => delivery.row?.title)
          .sort();
      expect(await told(planner)).toEqual(["Jon", undefined, undefined]);
      expect(await told(owner)).toEqual(["Ida", "Jon", undefined]);
    });
  });
});
