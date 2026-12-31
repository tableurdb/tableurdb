/**
 * An automation that a figure of its table starts (ADR 0305): once as the
 * figure passes its value, and again only after it has come back.
 */
import {
  type AutomationAction,
  type AutomationTrigger,
  parseFormula,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { setTimeout as sleep } from "node:timers/promises";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { lookAtFiguresSoon } from "../automation-figures.js";
import { lookAtFigures } from "../automations.js";
import { withAudit } from "../data/audit-context.js";
import { queueBench } from "../queue/queue-bench.test-helpers.js";
import { adminBench } from "./admin-bench.test-helpers.js";
import {
  errorCode,
  signUpProved,
  type TestBrowser,
} from "./caller.test-helpers.js";

/** What happens while a figure is read, and what its engine then answers. */
const during = vi.hoisted(() => ({
  run: [] as Array<() => Promise<void>>,
  given: [] as unknown[][],
}));
vi.mock("../data/rows.js", async (original) => {
  const actual = await original<typeof import("../data/rows.js")>();
  return {
    ...actual,
    aggregateRows: async (
      ...asked: Parameters<typeof actual.aggregateRows>
    ) => {
      const figures = await actual.aggregateRows(...asked);
      await during.run.shift()?.();
      return during.given.shift() ?? figures;
    },
  };
});

const PASSWORD = "correct horse battery staple";

type Figure = Extract<AutomationTrigger, { type: "figure_passes" }>;

describe("an automation that watches a figure", () => {
  const { env, browser, account, start } = adminBench(
    "automation_figures",
    PASSWORD,
  );
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let pool: pg.Pool;
  let work: () => Promise<void>;
  let owner: TestBrowser;
  let ownerId = "";
  let baseId = "";
  let logId = "";
  let serial = 0;

  beforeAll(async () => {
    const bench = await start();
    ({ db, close, admin: owner, adminId: ownerId } = bench);
    ({ pool, work } = await queueBench({
      db,
      url: bench.url,
      key: env.AUTH_ENCRYPTION_KEY,
    }));
    baseId = (await owner.call().catalog.createBase({ name: "Store" })).id;
    logId = (
      await owner.call().catalog.createTable({
        baseId,
        name: "Log",
        columns: [{ name: "said", label: "Said", fieldType: "text" }],
      })
    ).id;
  }, 180_000);

  afterAll(async () => {
    await pool.end();
    await close?.();
  });

  /**
   * The scheduler's minute, and the jobs it queues. That minute has gone by
   * for what is noted: a figure rests twenty times as long as its reading
   * took, and a test that goes on at once would find it resting still.
   */
  const tick = async () => {
    await pool.query(
      "update automation_figures set read_at = read_at - interval '1 minute', look_at = look_at - interval '1 minute'",
    );
    await pool.query(
      "select graphile_worker.add_job('automation_figures', '{}')",
    );
    await work();
  };
  const look = () =>
    lookAtFigures({ db } as Parameters<typeof lookAtFigures>[0]);
  /** A quarter of an hour goes by. */
  const letBe = async (automationId: string) => {
    await pool.query(
      "update automation_figures set look_at = now() - interval '1 second' where automation_id = $1",
      [automationId],
    );
    await tick();
  };
  const newTable = async () => {
    serial += 1;
    return (
      await owner.call().catalog.createTable({
        baseId,
        name: `Stock ${String(serial)}`,
        columns: [
          { name: "item", label: "Item", fieldType: "text" },
          { name: "quantity", label: "Quantity", fieldType: "number" },
          { name: "spent", label: "Spent", fieldType: "duration" },
          { name: "due", label: "Due", fieldType: "date" },
        ],
      })
    ).id;
  };
  const UNDER_TEN = {
    type: "figure_passes",
    fn: "sum",
    column: "quantity",
    is: "lt",
    value: "10",
  } as const satisfies Figure;
  const logs = (name: string): AutomationAction[] => [
    {
      type: "create_record",
      tableId: logId,
      values: { said: `${name} {{figure}}` },
    },
  ];
  const watch = async (
    tableId: string,
    trigger: Figure,
    as: TestBrowser = owner,
  ) => {
    serial += 1;
    const name = `Watch ${String(serial)}`;
    const { id } = await as.call().automations.create({
      tableId,
      name,
      enabled: true,
      trigger,
      actions: logs(name),
    });
    const said = async () =>
      (await owner.call().rows.read({ tableId: logId, limit: 1000 })).rows
        .map((row) => String(row.said))
        .filter((text) => text.startsWith(`${name} `))
        .map((text) => text.slice(name.length + 1));
    return { id, name, said };
  };
  const add = async (tableId: string, values: object) =>
    (
      await owner
        .call()
        .rows.insert({ tableId, values: { item: "Bolt", ...values } })
    ).id;
  const edit = (tableId: string, rowId: string, values: object) =>
    owner.call().rows.updateMany({
      tableId,
      updates: [{ rowId, values: values as never }],
    });
  /** In how many seconds its figure is read again, at the soonest. */
  const readIn = async (automationId: string) => {
    const { rows } = await pool.query<{ wait: number }>(
      "select extract(epoch from look_at - now())::float8 as wait from automation_figures where automation_id = $1",
      [automationId],
    );
    return rows[0]?.wait ?? Number.NaN;
  };
  const runsOf = async (automationId: string) =>
    (await owner.call().automations.runs({ automationId })).runs;
  const listed = async (tableId: string, id: string) =>
    (await owner.call().automations.list({ tableId })).automations.find(
      (item) => item.id === id,
    );

  it("starts it once as the figure passes, and again once it has come back", async () => {
    const tableId = await newTable();
    const bolts = await add(tableId, { quantity: "12.5" });
    const { id, said } = await watch(tableId, UNDER_TEN);
    await tick();
    expect(await said()).toEqual([]);

    // The change alone has it read, at the next minute.
    await edit(tableId, bolts, { quantity: "8.25" });
    await work();
    expect(await said()).toEqual([]);
    await tick();
    expect(await said()).toEqual(["8.25"]);
    // Lower still: it has passed already.
    await edit(tableId, bolts, { quantity: "3" });
    await work();
    await tick();
    await letBe(id);
    expect(await said()).toEqual(["8.25"]);
    // At ten it is not under ten.
    await edit(tableId, bolts, { quantity: "10" });
    await work();
    await tick();
    expect(await said()).toEqual(["8.25"]);
    await edit(tableId, bolts, { quantity: "9.999" });
    await work();
    await tick();
    expect(await said()).toEqual(["8.25", "9.999"]);
    expect(await runsOf(id)).toMatchObject([
      { status: "success", trigger: "figure_passes", row: null },
      { status: "success", trigger: "figure_passes", row: null },
    ]);
  });

  it("leaves a figure past its value as it is saved, until it comes back", async () => {
    const tableId = await newTable();
    const bolts = await add(tableId, { quantity: "4" });
    const { id, name, said } = await watch(tableId, UNDER_TEN);
    await letBe(id);
    expect(await said()).toEqual([]);
    const save = (trigger: Figure) =>
      owner.call().automations.update({
        automationId: id,
        name,
        enabled: true,
        trigger,
        actions: logs(name),
      });
    // Held to another value, it is noted again as it is then.
    await save({ ...UNDER_TEN, value: "3" });
    await letBe(id);
    await edit(tableId, bolts, { quantity: "2" });
    await work();
    await tick();
    expect(await said()).toEqual(["2"]);
    // Saved as it was, it does not start over, nor forgets what it saw.
    await edit(tableId, bolts, { quantity: "20" });
    await work();
    await tick();
    await edit(tableId, bolts, { quantity: "1" });
    await work();
    await save({ ...UNDER_TEN, value: "3" });
    await tick();
    expect(await said()).toEqual(["2", "1"]);
  });

  it("notes the figure anew when it is switched on again, and reads none when off", async () => {
    const tableId = await newTable();
    const bolts = await add(tableId, { quantity: "40" });
    const { id, said } = await watch(tableId, UNDER_TEN);
    const turn = (enabled: boolean) =>
      owner.call().automations.setEnabled({ automationId: id, enabled });
    await turn(false);
    await edit(tableId, bolts, { quantity: "5" });
    await work();
    await letBe(id);
    await turn(true);
    // Read then and there: an automation switched on says so at once.
    expect((await listed(tableId, id))?.figureReadAt).not.toBeNull();
    await letBe(id);
    expect(await said()).toEqual([]);
    await edit(tableId, bolts, { quantity: "50" });
    await work();
    await tick();
    await edit(tableId, bolts, { quantity: "6" });
    await work();
    await tick();
    expect(await said()).toEqual(["6"]);
  });

  it("counts the rows of its filter, a day that comes among them", async () => {
    const tableId = await newTable();
    const { id, said } = await watch(tableId, {
      type: "figure_passes",
      fn: "count_all",
      filter: {
        conjunction: "and",
        conditions: [
          { column: "due", op: "is_before", value: { mode: "today" } },
        ],
      },
      is: "gte",
      value: "2",
    });
    await add(tableId, { due: "2020-01-01" });
    await add(tableId, { due: "2999-01-01" });
    await work();
    await tick();
    expect(await said()).toEqual([]);
    // What no event tells is read a quarter of an hour later, and not before.
    await add(tableId, { due: "2021-01-01" });
    await pool.query(
      "update automation_figures set look_at = now() + interval '10 minutes' where automation_id = $1",
      [id],
    );
    await tick();
    expect(await said()).toEqual([]);
    await letBe(id);
    expect(await said()).toEqual(["2"]);
  });

  it("reads again a figure whose rows changed as it was read", async () => {
    const tableId = await newTable();
    const bolts = await add(tableId, { quantity: "30" });
    const { id, said } = await watch(tableId, UNDER_TEN);
    during.run.push(async () => {
      await edit(tableId, bolts, { quantity: "7" });
      // As the change is told to the automations, while the figure is read.
      await lookAtFiguresSoon(db, tableId);
      await sleep(200);
    });
    await letBe(id);
    expect(await said()).toEqual([]);
    // Within the minute, not in a quarter of an hour, once it has rested.
    const wait = await readIn(id);
    expect(wait).toBeLessThan(60);
    expect(wait).toBeGreaterThan(1);
    await letBe(id);
    expect(await said()).toEqual(["7"]);
  });

  it("starts nothing for an automation saved or switched off as its figure was read", async () => {
    const tableId = await newTable();
    const bolts = await add(tableId, { quantity: "30" });
    const { id, said } = await watch(tableId, UNDER_TEN);
    await edit(tableId, bolts, { quantity: "7" });
    during.run.push(async () => {
      await owner
        .call()
        .automations.setEnabled({ automationId: id, enabled: false });
    });
    await letBe(id);
    await tick();
    expect(await said()).toEqual([]);
  });

  it("starts nothing by the value an automation had before it was saved", async () => {
    const tableId = await newTable();
    const bolts = await add(tableId, { quantity: "30" });
    const { id, name, said } = await watch(tableId, UNDER_TEN);
    await edit(tableId, bolts, { quantity: "7" });
    during.run.push(async () => {
      await owner.call().automations.update({
        automationId: id,
        name,
        enabled: true,
        trigger: { ...UNDER_TEN, value: "5" },
        actions: logs(name),
      });
    });
    await letBe(id);
    await letBe(id);
    expect(await said()).toEqual([]);
    await edit(tableId, bolts, { quantity: "4" });
    await work();
    await letBe(id);
    expect(await said()).toEqual(["4"]);
  });

  it("reads a figure once, whoever looks", async () => {
    const tableId = await newTable();
    await add(tableId, { quantity: "30" });
    const first = await watch(tableId, UNDER_TEN);
    const second = await watch(tableId, UNDER_TEN);
    await pool.query(
      `update automation_figures set look_at = case
         when automation_id = any($1::uuid[]) then now() - interval '1 second'
         else now() + interval '1 hour' end`,
      [[first.id, second.id]],
    );
    let reads = 0;
    const counted = async () => {
      reads += 1;
      if (reads < 4) during.run.push(counted);
      // Another looks while the first figure is read, and takes the second.
      if (reads === 1) await look();
    };
    during.run.push(counted);
    await look();
    during.run.length = 0;
    expect(reads).toBe(2);
    expect(await readIn(first.id)).toBeGreaterThan(600);
    expect(await readIn(second.id)).toBeGreaterThan(600);
  });

  it("reads it again soon when it was saved as it was read", async () => {
    const tableId = await newTable();
    const bolts = await add(tableId, { quantity: "30" });
    const { id, name, said } = await watch(tableId, UNDER_TEN);
    await edit(tableId, bolts, { quantity: "7" });
    await work();
    during.run.push(async () => {
      await owner.call().automations.update({
        automationId: id,
        name,
        description: "Order again",
        enabled: true,
        trigger: UNDER_TEN,
        actions: logs(name),
      });
    });
    await letBe(id);
    expect(await said()).toEqual([]);
    expect(await readIn(id)).toBeLessThan(60);
    await tick();
    expect(await said()).toEqual(["7"]);
  });

  it("goes on when one is deleted as another is read, for a minute at a time", async () => {
    const tableId = await newTable();
    await add(tableId, { quantity: "30" });
    const watched = [
      await watch(tableId, UNDER_TEN),
      await watch(tableId, UNDER_TEN),
      await watch(tableId, UNDER_TEN),
      await watch(tableId, UNDER_TEN),
    ];
    const at = Date.now();
    await pool.query(
      `update automation_figures set read_at = null, look_at =
         case when automation_id = any($1::uuid[])
         then $2::timestamptz + array_position($1::uuid[], automation_id) * interval '1 millisecond'
         else $2::timestamptz + interval '1 day' end`,
      [watched.map(({ id }) => id), new Date(at - 1000)],
    );
    let now = at;
    during.run.push(
      async () => {
        now += 40_000;
        await owner
          .call()
          .automations.delete({ automationId: watched[1]?.id ?? "" });
      },
      async () => {
        now += 40_000;
      },
    );
    await lookAtFigures({
      db,
      clock: () => new Date(now),
    } as Parameters<typeof lookAtFigures>[0]);
    const { rows } = await pool.query<{
      id: string;
      read: Date | null;
      next: Date;
    }>(
      `select automation_id as id, read_at as read, look_at as next
       from automation_figures where automation_id = any($1::uuid[])`,
      [watched.map(({ id }) => id)],
    );
    const kept = (index: number) =>
      rows.find(({ id }) => id === watched[index]?.id);
    const readOf = (index: number) => kept(index)?.read?.getTime();
    // Each is dated by its own reading, not by the look's beginning.
    expect(readOf(0)).toBe(at + 40_000);
    expect(readOf(1)).toBeUndefined();
    expect(readOf(2)).toBe(at + 80_000);
    expect(kept(2)?.next.getTime()).toBe(at + 40_000 + 15 * 60_000);
    // A minute has gone by: the last one is the first of the next look.
    expect(readOf(3)).toBeUndefined();
  });

  it("leaves a figure long to read alone for a while", async () => {
    const tableId = await newTable();
    const bolts = await add(tableId, { quantity: "30" });
    await work();
    const { id, said } = await watch(tableId, UNDER_TEN);
    await tick();
    // Read a moment ago, in fifteen seconds: not before five minutes.
    await pool.query(
      "update automation_figures set took_ms = 15000 where automation_id = $1",
      [id],
    );
    await edit(tableId, bolts, { quantity: "7" });
    await work();
    await tick();
    expect(await said()).toEqual([]);
    const { rows } = await pool.query<{ wait: number }>(
      "select extract(epoch from look_at - read_at)::float8 as wait from automation_figures where automation_id = $1",
      [id],
    );
    expect(rows[0]?.wait).toBeCloseTo(300, 0);
    await letBe(id);
    expect(await said()).toEqual(["7"]);
  });

  it("asks no more often a figure that cannot be read, whatever changes", async () => {
    const tableId = await newTable();
    const bolts = await add(tableId, { quantity: "30" });
    await work();
    const { id, said } = await watch(tableId, UNDER_TEN);
    during.run.push(() => Promise.reject(new Error("given up")));
    await letBe(id);
    expect((await listed(tableId, id))?.figureMissedAt).not.toBeNull();
    await edit(tableId, bolts, { quantity: "7" });
    await work();
    expect(await readIn(id)).toBeGreaterThan(600);
    await tick();
    expect(await said()).toEqual([]);
    // Read again, it has passed its value meanwhile, and a change is heard of.
    await letBe(id);
    expect(await said()).toEqual(["7"]);
    expect((await listed(tableId, id))?.figureMissedAt).toBeNull();
    await edit(tableId, bolts, { quantity: "20" });
    await work();
    expect(await readIn(id)).toBeLessThan(60);
  });

  it("takes a sum of no row for none in stock, and a mean of none for no figure", async () => {
    const tableId = await newTable();
    const bolts = await add(tableId, { quantity: "30" });
    const sum = await watch(tableId, UNDER_TEN);
    const mean = await watch(tableId, { ...UNDER_TEN, fn: "avg" });
    await work();
    await tick();
    // A row deleted moves them as one written does.
    expect(await readIn(sum.id)).toBeGreaterThan(600);
    await owner.call().rows.deleteMany({ tableId, rowIds: [bolts] });
    await work();
    await tick();
    expect(await sum.said()).toEqual(["0"]);
    expect(await mean.said()).toEqual([]);
  });

  /** Someone who keeps the bolts of a table: its other rows are not theirs. */
  const keeperOf = async (tableId: string) => {
    serial += 1;
    const person = browser();
    const userId = await signUpProved(
      person,
      db,
      account(`keeper${String(serial)}`),
    );
    const role = await owner.call().admin.roles.create({
      name: `Keeper ${String(serial)}`,
      permissions: [
        "rows.read",
        "rows.write",
        "automations.manage",
        "data.export",
      ],
    });
    await withAudit(db, { userId: ownerId, tableId, source: "web" }, (tx) =>
      tx
        .insertInto("attributions")
        .values(
          [
            { madeRoleId: role.id, scopeId: tableId },
            { role: "editor" as const, scopeId: logId },
          ].map((given) => ({
            ...given,
            userId,
            scope: "table" as const,
            givenBy: ownerId,
          })),
        )
        .execute(),
    );
    const rules = (hidden: string[]) =>
      owner.call().catalog.setTableAcl({
        tableId,
        userId,
        rowFilter: {
          conjunction: "and",
          conditions: [{ column: "item", op: "is", value: "Bolt" }],
        },
        columns: hidden.map((column) => ({ column, access: "hide" as const })),
      });
    await rules([]);
    return { person, userId, rules };
  };

  it("reads what its author reads: their rows, and no field they are not shown", async () => {
    const tableId = await newTable();
    await add(tableId, { item: "Nut", quantity: "100" });
    const bolts = await add(tableId, { quantity: "30" });
    const { person, rules } = await keeperOf(tableId);
    const { id, said } = await watch(tableId, UNDER_TEN, person);
    await edit(tableId, bolts, { quantity: "9" });
    await work();
    await tick();
    expect(await said()).toEqual(["9"]);

    // Hidden since, it is not read as nothing, which is under ten.
    await edit(tableId, bolts, { quantity: "90" });
    await work();
    await tick();
    await rules(["quantity"]);
    await letBe(id);
    await letBe(id);
    expect(await said()).toEqual(["9"]);
    expect(await runsOf(id)).toHaveLength(1);
    expect(await listed(tableId, id)).toMatchObject({
      figureMissedAt: expect.any(String) as string,
    });
    // Said once, when it has been so for an hour.
    await pool.query(
      "update automation_figures set missed_at = now() - interval '61 minutes' where automation_id = $1",
      [id],
    );
    await letBe(id);
    await letBe(id);
    expect(await runsOf(id)).toMatchObject([
      // Nothing passed: there is nothing to go on with.
      {
        status: "failed",
        error: "Figure not read",
        steps: [],
        goesOnAt: null,
      },
      { status: "success" },
    ]);
    // Another switches it on again: what is refused to its author does not
    // stop them, and is said by its first look.
    for (const enabled of [false, true]) {
      await owner.call().automations.setEnabled({ automationId: id, enabled });
    }
    expect(await listed(tableId, id)).toMatchObject({
      enabled: true,
      figureReadAt: null,
    });
    await tick();
    expect((await listed(tableId, id))?.figureMissedAt).not.toBeNull();
    await rules([]);
    await letBe(id);
    expect(await listed(tableId, id)).toMatchObject({ figureMissedAt: null });
  });

  it("reads nothing worked out from what its author is not shown", async () => {
    const tableId = await newTable();
    await add(tableId, { quantity: "5000" });
    await owner.call().catalog.addColumn({
      tableId,
      name: "left_over",
      label: "Left over",
      fieldType: "formula",
      config: {
        expr: parseFormula("{Quantity} - 100", [
          { name: "quantity", label: "Quantity" },
        ]),
      },
    });
    const { person, rules } = await keeperOf(tableId);
    const trigger = { ...UNDER_TEN, column: "left_over" } as const;
    const theirs = await watch(tableId, trigger, person);
    const own = await watch(tableId, trigger);
    await rules(["quantity"]);
    await letBe(theirs.id);
    // Empty for them, its sum would be none: under ten.
    expect(await theirs.said()).toEqual([]);
    expect((await listed(tableId, theirs.id))?.figureMissedAt).not.toBeNull();
    // Whoever is shown it reads it still.
    await letBe(own.id);
    expect((await listed(tableId, own.id))?.figureMissedAt).toBeNull();
    // One that computes nothing more is empty on every row, and says so.
    const empty = await watch(tableId, {
      ...trigger,
      fn: "count_empty",
      is: "gt",
      value: "0",
    });
    const circular = parseFormula("{Left over} * 1", [
      { name: "left_over", label: "Left over" },
    ]);
    await withAudit(db, { userId: ownerId, source: "test" }, (tx) =>
      tx
        .updateTable("dataColumns")
        .set({ config: { expr: circular } })
        .where("tableId", "=", tableId)
        .where("name", "=", "left_over")
        .execute(),
    );
    await letBe(empty.id);
    expect(await empty.said()).toEqual([]);
    expect((await listed(tableId, empty.id))?.figureMissedAt).not.toBeNull();
  });

  it("refuses a figure its engine cannot give, or that is no number", async () => {
    const tableId = await newTable();
    await add(tableId, { quantity: "30" });
    const { id, said } = await watch(tableId, UNDER_TEN);
    // The others that are due are read first: what is given is this one's.
    await tick();
    for (const given of [
      // A sum past what it computes: values, and nothing to say of them.
      [null, "3"],
      ["NaN", "3"],
    ]) {
      during.given.push(given);
      await letBe(id);
      expect(await said()).toEqual([]);
      expect((await listed(tableId, id))?.figureMissedAt).not.toBeNull();
      await letBe(id);
      expect((await listed(tableId, id))?.figureMissedAt).toBeNull();
    }
  });

  it("starts nothing when another answers for it, who reads another figure", async () => {
    const tableId = await newTable();
    await add(tableId, { item: "Nut", quantity: "1" });
    const bolts = await add(tableId, { quantity: "50" });
    const { person, userId } = await keeperOf(tableId);
    const least = { ...UNDER_TEN, fn: "min" } as const;
    const handed = await watch(tableId, least, person);
    const saved = await watch(tableId, least, person);
    await owner.call().admin.stepUp({ password: PASSWORD });
    // Handed over: the owner reads the nut, which is under ten.
    await edit(tableId, bolts, { quantity: "9" });
    await look();
    await owner.call().automations.update({
      automationId: saved.id,
      name: saved.name,
      enabled: true,
      trigger: least,
      actions: logs(saved.name),
    });
    await work();
    // Read as theirs before it was saved, it is not sent as the owner's.
    expect(await saved.said()).toEqual([]);
    expect(await handed.said()).toEqual(["9"]);
    await edit(tableId, bolts, { quantity: "50" });
    await work();
    await letBe(handed.id);
    await owner
      .call()
      .admin.handOver({ fromUserId: userId, toUserId: ownerId });
    await tick();
    await letBe(handed.id);
    expect(await handed.said()).toEqual(["9"]);
  });

  it("is said with its decimals when it would read as the value it has passed", async () => {
    const tableId = await newTable();
    const bolts = await add(tableId, { quantity: "9.999" });
    const { id } = await watch(tableId, UNDER_TEN);
    const figureOf = async (automationId: string) => {
      const list = await owner.call().automations.list({ tableId });
      const kept = list.automations.find((item) => item.id === automationId);
      if (!kept) throw new Error("no automation");
      const { name, trigger, actions } = kept;
      const tried = await owner
        .call()
        .automations.try({ tableId, name, trigger, actions });
      return tried.figure;
    };
    expect(await figureOf(id)).toEqual({ shown: "9.999", past: true });
    await edit(tableId, bolts, { quantity: "8.1234" });
    expect(await figureOf(id)).toEqual({ shown: "8.12", past: true });
    // The mean of no row is no figure.
    const mean = await watch(tableId, { ...UNDER_TEN, fn: "avg" });
    await owner.call().rows.deleteMany({ tableId, rowIds: [bolts] });
    expect(await figureOf(mean.id)).toEqual({ shown: "", past: false });
  });

  it("is tried, and started by hand, on the figure as it is now", async () => {
    const tableId = await newTable();
    await add(tableId, { quantity: "4", spent: 27_000 });
    const trigger = {
      type: "figure_passes",
      fn: "max",
      column: "spent",
      is: "gt",
      value: "3600",
    } as const satisfies Figure;
    const { id, name, said } = await watch(tableId, trigger);
    const tried = await owner.call().automations.try({
      tableId,
      automationId: id,
      name,
      trigger,
      actions: [
        {
          type: "notify",
          message: "{{figure}} spent",
          users: [ownerId],
        },
      ],
    });
    // As its field is written, in a message; as it is kept, in a field.
    expect(tried).toMatchObject({
      status: "success",
      figure: { shown: "7:30", past: true },
      steps: [{ would: { text: "7:30 spent" } }],
    });
    await owner.call().automations.runNow({ automationId: id });
    await work();
    expect(await said()).toEqual(["27000"]);
  });

  it("refuses a figure its field does not give, or a value that is no number", async () => {
    const tableId = await newTable();
    const asked = (trigger: object) =>
      errorCode(watch(tableId, { ...UNDER_TEN, ...trigger }));
    expect(await asked({})).toBe("ok");
    expect(await asked({ column: "item" })).toBe("invalid_automation");
    expect(await asked({ column: "nothing" })).toBe("invalid_automation");
    expect(await asked({ value: "ten" })).toBe("BAD_REQUEST");
    expect(await asked({ fn: "latest", column: "due" })).toBe("BAD_REQUEST");
    expect(await asked({ column: undefined })).toBe("BAD_REQUEST");
    expect(
      await asked({
        filter: {
          conjunction: "and",
          conditions: [{ column: "item", op: "is" }],
        },
      }),
    ).toBe("invalid_filter");
  });

  it("stops at a field in the trash, and starts from there once it is back", async () => {
    const tableId = await newTable();
    const bolts = await add(tableId, { quantity: "30" });
    const { id, said } = await watch(tableId, UNDER_TEN);
    await owner.call().catalog.deleteColumn({ tableId, name: "quantity" });
    await letBe(id);
    expect(await listed(tableId, id)).toMatchObject({
      fieldsGone: true,
      figureMissedAt: null,
    });
    const { items } = await owner.call().catalog.trash({ baseId });
    const trashed = items.find((item) => item.tableId === tableId)?.id ?? "";
    await owner.call().catalog.restore({ kind: "column", id: trashed });
    await edit(tableId, bolts, { quantity: "7" });
    await letBe(id);
    expect(await said()).toEqual(["7"]);
  });
});
