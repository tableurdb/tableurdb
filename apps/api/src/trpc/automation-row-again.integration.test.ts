/**
 * What follows an action that wrote the run's row reads the row as it is now:
 * its texts as its conditions, in the run itself, in a loop and in a trial.
 */
import { randomBytes, randomUUID } from "node:crypto";
import type {
  AutomationAction,
  AutomationTrigger,
  Permission,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import type pg from "pg";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { keyRing } from "../auth/key-ring.js";
import {
  askedNow,
  runAutomation,
  runQueuedAutomation,
  takeUpRuns,
  tryAutomation,
} from "../automations.js";
import { withAudit } from "../data/audit-context.js";
import { addLocalGroupMember, createLocalGroup } from "../scim/groups.js";
import { queueBench } from "../queue/queue-bench.test-helpers.js";
import { writeSettings } from "../settings.js";
import {
  type ClientSource,
  clientSource,
} from "../sources/client-source.test-helpers.js";
import { adminBench } from "./admin-bench.test-helpers.js";
import { signUpProved, type TestBrowser } from "./caller.test-helpers.js";

/** What was posted, by address; what is done as a call to one of them is made. */
const posted = vi.hoisted((): Array<{ to: string; body: string }> => []);
const meanwhile = vi.hoisted(() => new Map<string, () => Promise<unknown>>());
const refusing = vi.hoisted(() => new Set<string>());

vi.mock("../outbound/index.js", async (original) => ({
  ...(await original<typeof import("../outbound/index.js")>()),
  assertOutboundTarget: (address: string) => Promise.resolve(new URL(address)),
  requestOutbound: async ({
    url,
    body = "",
  }: {
    url: string;
    body?: string;
  }) => {
    const to = new URL(url).pathname.slice(1);
    posted.push({ to, body });
    await meanwhile.get(to)?.();
    return {
      status: refusing.has(to) ? 422 : 200,
      headers: {},
      body: JSON.stringify({ id: "N-7" }),
    };
  },
}));

/** The rows read by their identifier alone: a run's own, and read again. */
const readAlone = vi.hoisted((): string[] => []);
vi.mock("../data/rows.js", async (original) => {
  const actual = await original<typeof import("../data/rows.js")>();
  return {
    ...actual,
    readPage: (...asked: Parameters<typeof actual.readPage>) => {
      const { rowIds, filter } = asked[2];
      if (rowIds && !filter) readAlone.push(...rowIds);
      return actual.readPage(...asked);
    },
  };
});

const PASSWORD = "correct horse battery staple";
const MANAGES: Permission[] = [
  "rows.read",
  "rows.write",
  "automations.manage",
  "webhooks.manage",
];

describe("a row that its run wrote", () => {
  const { env, browser, account, start } = adminBench(
    "automation_row_again",
    PASSWORD,
  );
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let pool: pg.Pool;
  let work: () => Promise<void>;
  let owner: TestBrowser;
  let ownerId = "";
  let baseId = "";
  let serial = 0;

  beforeAll(async () => {
    const bench = await start();
    ({ db, close, admin: owner, adminId: ownerId } = bench);
    ({ pool, work } = await queueBench({
      db,
      url: bench.url,
      key: env.AUTH_ENCRYPTION_KEY,
    }));
    await writeSettings(db, ownerId, { automationScripts: true });
    baseId = (await owner.call().catalog.createBase({ name: "Desk" })).id;
  }, 180_000);

  afterAll(async () => {
    await pool.end();
    await close?.();
  });

  beforeEach(() => {
    posted.length = 0;
    meanwhile.clear();
    refusing.clear();
  });

  /** A table of orders, each with a total worked out from its price. */
  const newTable = async () => {
    serial += 1;
    const { catalog } = owner.call();
    const { id } = await catalog.createTable({
      baseId,
      name: `Orders ${String(serial)}`,
      columns: [
        { name: "title", label: "Title", fieldType: "text" },
        { name: "stage", label: "Stage", fieldType: "text" },
        { name: "price", label: "Price", fieldType: "number" },
        { name: "note", label: "Note", fieldType: "text" },
      ],
    });
    await catalog.addColumn({
      tableId: id,
      label: "Total",
      fieldType: "formula",
      formulaSource: "{price} * 2",
    });
    return id;
  };
  const add = async (
    tableId: string,
    values: Record<string, string | number>,
    who = owner,
  ) => (await who.call().rows.insert({ tableId, values })).id;
  const rowOf = async (tableId: string, id: string) =>
    (await owner.call().rows.read({ tableId, limit: 100 })).rows.find(
      (row) => row.id === id,
    );
  const update = (values: Record<string, string>) =>
    ({ type: "update_record", values }) as const;
  /** A message to an address, whose text is read back by `said`. */
  const say = (to: string, message: string) =>
    ({
      type: "call_webhook",
      url: `https://hooks.example.org/${to}`,
      body: message,
    }) as const;
  const said = () => posted.map(({ to, body }) => `${to}: ${body}`);
  const save = async (
    tableId: string,
    actions: AutomationAction[],
    /** What starts it by itself: none, when it is started by hand. */
    trigger?: AutomationTrigger,
  ) =>
    (
      await owner.call().automations.create({
        tableId,
        name: "Approve",
        enabled: trigger !== undefined,
        trigger: trigger ?? { type: "row_created" },
        actions,
      })
    ).id;
  /** A run about a new order, started by hand. */
  const run = async (
    tableId: string,
    actions: AutomationAction[],
    who = owner,
  ) => {
    const automationId = await save(tableId, actions);
    const rowId = await add(tableId, { title: "One", stage: "Open", price: 1 });
    readAlone.length = 0;
    const end = await who.call().automations.runNow({ automationId, rowId });
    return { ...end, automationId, rowId };
  };
  /** A role made for the test, held on one table by a person or a group. */
  const hold = async (
    tableId: string,
    holder: { userId: string } | { groupId: string },
    permissions: Permission[],
  ) => {
    const { id: madeRoleId } = await owner.call().admin.roles.create({
      name: `Role ${randomUUID()}`,
      permissions,
    });
    await withAudit(db, { userId: ownerId, tableId, source: "web" }, (tx) =>
      tx
        .insertInto("attributions")
        .values({
          ...holder,
          madeRoleId,
          scope: "table",
          scopeId: tableId,
          givenBy: ownerId,
        })
        .execute(),
    );
  };
  const newMember = async (tableId: string, permissions: Permission[]) => {
    const member = browser();
    const userId = await signUpProved(
      member,
      db,
      account(`member-${String(serial)}`),
    );
    await hold(tableId, { userId }, permissions);
    return { member, userId };
  };
  const lastRun = async (automationId: string) =>
    (await owner.call().automations.runs({ automationId })).runs[0];

  it("is told as it is now by every action after the one that wrote it", async () => {
    const tableId = await newTable();
    const { id: journal } = await owner.call().catalog.createTable({
      baseId,
      name: "Journal",
      columns: [{ name: "said", label: "Said", fieldType: "text" }],
    });
    const { status } = await run(tableId, [
      say("before", "{{stage}} at {{price}}, {{total}}"),
      update({ stage: "Approved", price: "50" }),
      {
        type: "run_script",
        code: 'return [input.record.fields.stage, input.values.price, input.values.total].join(" ");',
      },
      say("script", "{{script_result}}"),
      say("text", "{{stage}} at {{price}}, {{total}}"),
      {
        type: "call_webhook",
        url: "https://hooks.example.org/summary",
      },
      {
        type: "send_slack",
        url: "https://hooks.example.org/slack",
        message: "{{stage}}",
      },
      { type: "notify", users: [ownerId], message: "Told {{stage}}" },
      {
        type: "create_record",
        tableId: journal,
        values: { said: "{{stage}} at {{price}}" },
      },
      // What it writes next is written from what it has just written.
      update({ note: "{{stage}}, then {{title}}" }),
      {
        type: "branch",
        when: {
          conjunction: "and",
          conditions: [{ column: "stage", op: "is", value: "Approved" }],
        },
        then: [say("condition", "met: {{note}}")],
      },
    ]);
    expect(status).toBe("success");
    const summary = posted.find(({ to }) => to === "summary")?.body ?? "{}";
    expect(JSON.parse(summary)).toMatchObject({
      row: { fields: { stage: "Approved", price: "50", total: "100" } },
    });
    expect(said().filter((line) => !line.startsWith("summary"))).toEqual([
      "before: Open at 1, 2",
      "script: Approved 50 100",
      "text: Approved at 50, 100",
      'slack: {"text":"Approved"}',
      "condition: met: Approved, then One",
    ]);
    const { rows } = await owner
      .call()
      .rows.read({ tableId: journal, limit: 10 });
    expect(rows.map((row) => row.said)).toEqual(["Approved at 50"]);
    const told = await db
      .selectFrom("notifications")
      .select("data")
      .where("kind", "=", "automation")
      .execute();
    expect(told.map(({ data }) => data)).toMatchObject([
      { message: "Told Approved" },
    ]);
  });

  it("is told after each of the writes of its loop, and after the loop that wrote it", async () => {
    const tableId = await newTable();
    const clients = (
      await owner.call().catalog.createTable({
        baseId,
        name: `Clients ${String(serial)}`,
        columns: [
          { name: "name", label: "Name", fieldType: "text" },
          { name: "stage", label: "Stage", fieldType: "text" },
        ],
      })
    ).id;
    for (const name of ["Ada", "Bea"]) await add(clients, { name });
    await add(tableId, { title: "Two", stage: "Open", price: 2 });
    const { status } = await run(tableId, [
      update({ price: "5" }),
      // Another table's rows: what its fields say comes before the trigger's.
      {
        type: "for_each",
        tableId: clients,
        limit: 10,
        actions: [
          update({ stage: "Called" }),
          say("client", "{{name}} {{stage}} for {{title}}, {{total}}"),
        ],
      },
      // The run's own row is among these.
      {
        type: "for_each",
        tableId,
        limit: 10,
        actions: [
          say("before", "{{title}} {{stage}}"),
          update({ stage: "Sent", price: "9" }),
          say("after", "{{title}} {{stage}} {{total}}"),
        ],
      },
      say("top", "{{title}} {{stage}} {{total}}"),
    ]);
    expect(status).toBe("success");
    expect(said()).toEqual([
      "client: Ada Called for One, 10",
      "client: Bea Called for One, 10",
      "before: Two Open",
      "after: Two Sent 18",
      "before: One Open",
      "after: One Sent 18",
      "top: One Sent 18",
    ]);
  });

  it("is read again only for what makes use of it, once for each write", async () => {
    const tableId = await newTable();
    const { rowId, status } = await run(tableId, [
      update({ stage: "One" }),
      update({ stage: "Two" }),
      // Neither names a field of the row.
      say("plain", "An order, {{record_id}} of {{table}}"),
      update({ note: "Written" }),
    ]);
    expect(status).toBe("success");
    expect(readAlone).toEqual([rowId]);

    const again = await run(tableId, [
      say("first", "{{stage}}"),
      update({ stage: "One" }),
      say("second", "{{stage}}"),
      say("third", "{{stage}} {{price}}"),
    ]);
    expect(readAlone).toEqual([again.rowId, again.rowId]);

    const loop = await run(tableId, [
      {
        type: "for_each",
        tableId,
        limit: 10,
        actions: [say("row", "{{stage}}"), update({ stage: "Three" })],
      },
    ]);
    expect(loop.status).toBe("success");
    expect(readAlone).toEqual([loop.rowId]);
  });

  it("is read again after what a script wrote, and told as it was once one deleted it", async () => {
    const tableId = await newTable();
    const script = (code: string) =>
      ({ type: "run_script", code }) satisfies AutomationAction;
    const table = JSON.stringify(tableId);
    const end = await run(tableId, [
      script(
        `await records.update(${table}, input.record.id, { stage: "Checked" });`,
      ),
      say("updated", "{{title}} {{stage}}"),
      script(`await records.delete(${table}, input.record.id);`),
      say("deleted", "{{title}} {{stage}}"),
    ]);
    expect(end.status).toBe("success");
    expect(said()).toEqual(["updated: One Checked", "deleted: One Checked"]);
    expect(await rowOf(tableId, end.rowId)).toBeUndefined();
  });

  it("is read again once a row made, by an action or by a script, leads to it", async () => {
    const tableId = await newTable();
    const { catalog } = owner.call();
    const { id: lines } = await catalog.createTable({
      baseId,
      name: `Lines ${String(serial)}`,
      columns: [{ name: "qty", label: "Qty", fieldType: "number" }],
    });
    const order = await catalog.addRelation({
      tableId: lines,
      label: "Order",
      kind: "many_to_many",
      targetTableId: tableId,
      twoWay: true,
      inverseLabel: "Lines",
    });
    const { name: inverse } = await db
      .selectFrom("dataColumns")
      .select("name")
      .where("tableId", "=", tableId)
      .where("label", "=", "Lines")
      .executeTakeFirstOrThrow();
    const { name: quantity } = await catalog.addRollup({
      tableId,
      label: "Quantity",
      relation: inverse,
      target: "qty",
      fn: "sum",
    });
    const { status } = await run(tableId, [
      say("none", `{{${quantity}}}`),
      {
        type: "create_record",
        tableId: lines,
        values: { qty: "3", [order.name]: "{{record_id}}" },
      },
      say("one", `{{${quantity}}}`),
      {
        type: "run_script",
        code: `await records.create(${JSON.stringify(lines)}, { qty: 4, ${order.name}: [input.record.id] });`,
      },
      say("two", `{{${quantity}}}`),
    ]);
    expect(status).toBe("success");
    expect(said()).toEqual(["none: 0", "one: 3", "two: 7"]);
  });

  it("is told to whom its fields name by then", async () => {
    const tableId = await newTable();
    const { userId } = await newMember(tableId, ["rows.read"]);
    const { name: column } = await owner.call().catalog.addColumn({
      tableId,
      label: "Who",
      fieldType: "user",
    });
    const { status } = await run(tableId, [
      update({ [column]: `member-${String(serial)}` }),
      { type: "notify", users: [], columns: [column], message: "Yours" },
    ]);
    expect(status).toBe("success");
    const told = await db
      .selectFrom("notifications")
      .select("userId")
      .where("kind", "=", "automation")
      .where("tableId", "=", tableId)
      .execute();
    expect(told).toEqual([{ userId }]);
  });

  it("ends the run once it is there no more, as after a wait", async () => {
    const tableId = await newTable();
    const gone = async () => {
      const { rows } = await owner.call().rows.read({ tableId, limit: 10 });
      await owner.call().rows.deleteMany({
        tableId,
        rowIds: rows.map(({ id }) => id),
      });
    };
    meanwhile.set("meanwhile", gone);
    const end = await run(tableId, [
      update({ stage: "Approved" }),
      say("meanwhile", "called"),
      say("after", "{{stage}}"),
      say("last", "nothing of the row"),
    ]);
    expect(end).toMatchObject({ status: "skipped", error: "No row" });
    expect(said()).toEqual(["meanwhile: called"]);
    expect(await lastRun(end.automationId)).toMatchObject({
      status: "skipped",
      error: "No row",
      steps: [{ type: "1.update_record" }, { type: "2.call_webhook" }],
    });
  });

  it("ends the run once its values may no longer leave, whoever still reads it", async () => {
    const tableId = await newTable();
    const { member, userId } = await newMember(tableId, MANAGES);
    // They write every order, and may send out those that are open.
    const { id: groupId } = await createLocalGroup(db, ownerId, {
      displayName: `Open ${String(serial)}`,
      description: null,
    });
    await addLocalGroupMember(db, ownerId, { groupId, userId });
    await hold(tableId, { groupId }, ["rows.read", "data.export"]);
    await owner.call().catalog.setTableAcl({
      tableId,
      groupId,
      rowFilter: {
        conjunction: "and",
        conditions: [{ column: "stage", op: "is", value: "Open" }],
      },
      columns: [],
    });
    const actions = [
      say("before", "{{title}} {{stage}}"),
      update({ stage: "Closed" }),
      say("after", "{{title}} {{stage}}"),
    ];
    const end = await run(tableId, actions, member);
    expect(end).toMatchObject({ status: "skipped", error: "No row" });
    expect(said()).toEqual(["before: One Open"]);
    expect((await rowOf(tableId, end.rowId))?.stage).toBe("Closed");
  });

  it("leaves a loop's row that is there no more, and goes on with the next", async () => {
    const tableId = await newTable();
    const other = await newTable();
    const first = await add(other, { title: "First" });
    const second = await add(other, { title: "Second" });
    // As its own turn goes, once it is written.
    meanwhile.set("meanwhile", async () => {
      meanwhile.clear();
      await owner.call().rows.deleteMany({ tableId: other, rowIds: [first] });
    });
    const end = await run(tableId, [
      {
        type: "for_each",
        tableId: other,
        limit: 10,
        actions: [
          update({ stage: "Sent" }),
          say("meanwhile", "called"),
          say("after", "{{title}} {{stage}}"),
        ],
      },
      say("last", "{{title}}"),
    ]);
    expect(end.status).toBe("success");
    expect(said()).toEqual([
      "meanwhile: called",
      "meanwhile: called",
      "after: Second Sent",
      "last: One",
    ]);
    const { steps } = (await lastRun(end.automationId)) ?? {};
    expect(steps).toContainEqual(
      expect.objectContaining({
        ok: false,
        error: "No row",
        row: { tableId: other, id: first, title: null },
      }),
    );
    expect((await rowOf(other, second))?.stage).toBe("Sent");
  });

  it("keeps what is left of a run that had failed, until its row is back", async () => {
    const tableId = await newTable();
    refusing.add("meanwhile");
    const automationId = await save(
      tableId,
      [
        say("meanwhile", "called"),
        update({ stage: "Approved" }),
        say("pause", "then"),
        say("after", "{{title}} {{stage}}"),
      ],
      { type: "row_created" },
    );
    const rowId = await add(tableId, { title: "One", stage: "Open" });
    await work();
    expect(await lastRun(automationId)).toMatchObject({ status: "failed" });
    refusing.clear();
    meanwhile.set("pause", () =>
      owner.call().rows.deleteMany({ tableId, rowIds: [rowId] }),
    );
    await owner.call().automations.takeUp({ automationId });
    await work();
    expect(await lastRun(automationId)).toMatchObject({
      status: "failed",
      error: "No row",
    });
    meanwhile.clear();
    await owner.call().rows.restore({ tableId, rowIds: [rowId] });
    await owner.call().automations.takeUp({ automationId });
    await work();
    expect(await lastRun(automationId)).toMatchObject({ status: "success" });
    // Only what was left: the call, the update and the pause are not made anew.
    expect(said()).toEqual([
      "meanwhile: called",
      "meanwhile: called",
      "pause: then",
      "after: One Approved",
    ]);
  });

  it("is told as it was last once the run itself deleted it", async () => {
    const tableId = await newTable();
    const end = await run(tableId, [
      update({ stage: "Closed" }),
      { type: "delete_record" },
      say("after", "{{title}} {{stage}}"),
    ]);
    expect(end.status).toBe("success");
    expect(said()).toEqual(["after: One Closed"]);
    expect(await rowOf(tableId, end.rowId)).toBeUndefined();
  });

  it("leaves what started the run, and what its steps gave, as they were", async () => {
    const tableId = await newTable();
    await owner.call().catalog.addColumn({
      tableId,
      label: "Comment by",
      fieldType: "text",
    });
    await save(
      tableId,
      [
        say("first", "{{now}}"),
        update({ stage: "Seen", title: "Two" }),
        say("second", "{{now}}{{title}}"),
        say(
          "third",
          "{{stage}} {{comment_text}} {{comment_by}} {{response_id}}",
        ),
      ],
      { type: "commented", on: "added" },
    );
    const rowId = await add(tableId, { title: "One", stage: "Open" });
    await owner.call().rows.addComment({ tableId, rowId, body: "Please look" });
    await work();
    const [first, second, third] = posted.map(({ body }) => body);
    expect(third).toBe("Seen Please look admin N-7");
    expect(first).toMatch(/^\d{4}-/);
    expect(second).toBe(`${first ?? ""}Two`);
  });

  describe("in a trial", () => {
    const TYPED = [
      ["Title", "text", "Two"],
      ["Body", "long_text", "Several\nlines"],
      ["Price", "number", "1234.5"],
      ["Done", "boolean", "true"],
      ["Due", "date", "2027-02-03"],
      ["Starts", "datetime", "2027-02-03T10:30:00Z"],
      ["State", "single_select", "Paid"],
      ["Tags", "multi_select", "red, blue"],
      ["Mail", "email", "ada@example.org"],
      ["Mark", "rating", "4"],
      ["Spent", "duration", "1:30"],
      ["Who", "user", "admin"],
    ] as const;

    it("tells the values the update would have written, as the run then does", async () => {
      const { catalog } = owner.call();
      const clients = (
        await catalog.createTable({
          baseId,
          name: "Typed clients",
          columns: [{ name: "name", label: "Name", fieldType: "text" }],
        })
      ).id;
      for (const name of ["Ada", "Bea"]) await add(clients, { name });
      const tableId = (
        await catalog.createTable({
          baseId,
          name: "Typed",
          columns: [{ name: "title", label: "Title", fieldType: "text" }],
        })
      ).id;
      const names: Record<string, string> = { Title: "title" };
      for (const [label, fieldType] of TYPED.slice(1)) {
        const made = await catalog.addColumn({
          tableId,
          label,
          fieldType,
          ...(fieldType === "single_select"
            ? { config: { options: ["Open", "Paid"] } }
            : {}),
          ...(fieldType === "multi_select"
            ? { config: { options: ["red", "blue"] } }
            : {}),
        });
        names[label] = made.name;
      }
      const link = await catalog.addRelation({
        tableId,
        label: "Client",
        kind: "many_to_many",
        targetTableId: clients,
      });
      names.Client = link.name;
      names.Total = (
        await catalog.addColumn({
          tableId,
          label: "Total",
          fieldType: "formula",
          formulaSource: "{Price} * 2",
        })
      ).name;
      names.Named = (
        await catalog.addLookup({
          tableId,
          label: "Named",
          relation: link.name,
          target: "name",
        })
      ).name;
      const rowId = await add(tableId, { title: "One" });
      const key = (label: string) => `{{${names[label] ?? ""}}}`;
      const typed = [...TYPED, ["Client", "", "Bea"]] as const;
      const message = typed
        .map(([label]) => `${label}: ${key(label)}`)
        .join("\n");
      const actions: AutomationAction[] = [
        update(
          Object.fromEntries(
            typed.map(([label, , value]) => [names[label] ?? "", value]),
          ),
        ),
        { type: "notify", users: [ownerId], message },
        say("values", message),
        say("worked out", `${key("Total")} ${key("Named")}`),
      ];
      const draft = {
        tableId,
        name: "Typed",
        trigger: { type: "row_created" } as const,
        actions,
      };
      const trial = await owner.call().automations.try(draft);
      expect(trial.status).toBe("success");
      const told = trial.steps.map(({ would }) => would?.text);
      expect((await rowOf(tableId, rowId))?.title).toBe("One");

      const automationId = await save(tableId, actions);
      const { status } = await owner
        .call()
        .automations.runNow({ automationId, rowId });
      expect(status).toBe("success");
      const { data } = await db
        .selectFrom("notifications")
        .select("data")
        .where("kind", "=", "automation")
        .orderBy("id", "desc")
        .limit(1)
        .executeTakeFirstOrThrow();
      expect(told[1]).toBe((data as { message: string }).message);
      // The same moment, as the update spells it and as the database does.
      expect(told[2]).toBe(posted[0]?.body.replace("+00:00", "Z"));
      // What only the write works out is told by its key.
      expect(told[3]).toBe(`${key("Total")} ${key("Named")}`);
      expect(posted[1]?.body).toBe("2469 Bea");
    });

    const tell = async (
      tableId: string,
      actions: AutomationAction[],
      who = owner,
    ) => {
      const trial = await who.call().automations.try({
        tableId,
        name: "Approve",
        trigger: { type: "row_created" },
        actions,
      });
      expect(trial).toMatchObject({ status: "success" });
      return trial.steps.flatMap(({ would }) => would?.text ?? []);
    };

    it("tells what a loop's update, or a later one, would have left", async () => {
      const tableId = await newTable();
      await add(tableId, { title: "One", stage: "Open", price: 1 });
      const actions: AutomationAction[] = [
        // Nothing is called: what it would be answered is not known.
        say("made", "called"),
        update({ note: "{{response_id}}", stage: "Called" }),
        say("note", "{{title}} {{stage}} {{note}}"),
        update({ note: "Known" }),
        say("note", "{{title}} {{stage}} {{note}}"),
        {
          type: "for_each",
          tableId,
          limit: 10,
          actions: [
            say("loop", "{{stage}}"),
            update({ stage: "Sent", price: "2" }),
            say("loop", "{{stage}} {{price}} {{total}}"),
          ],
        },
        say("top", "{{stage}} {{price}} {{total}} {{note}}"),
      ];
      expect(await tell(tableId, actions)).toEqual([
        "called",
        "One Called {{note}}",
        "One Called Known",
        "Called",
        "Sent 2 {{total}}",
        "Sent 2 {{total}} Known",
      ]);
      expect(posted).toEqual([]);
      const { rows } = await owner.call().rows.read({ tableId, limit: 10 });
      expect(rows).toMatchObject([{ title: "One", stage: "Open", note: null }]);
    });

    it("gives a script what only the write would tell as it was last read", async () => {
      const tableId = await newTable();
      await add(tableId, { title: "One", stage: "Open", price: 1 });
      // Each fails on a total that is not a number.
      const script = (read: string) =>
        ({
          type: "run_script",
          code: `const total = Number(${read}); if (!(total > 0)) throw new Error("No total"); return { total, price: input.record.fields.price };`,
        }) satisfies AutomationAction;
      const said = "{{script_total}} {{script_price}} {{total}}";
      expect(
        await tell(tableId, [
          update({ price: "10" }),
          script("input.record.fields.total"),
          say("record", said),
          update({ price: "20" }),
          script("input.values.total"),
          say("values", said),
        ]),
      ).toEqual(["2 10 {{total}}", "2 20 {{total}}"]);
    });

    it("tells by its key what a write would change through a link, whatever its row", async () => {
      const tableId = await newTable();
      const { catalog, rows } = owner.call();
      const { id: lines } = await catalog.createTable({
        baseId,
        name: `Tried lines ${String(serial)}`,
        columns: [
          { name: "what", label: "What", fieldType: "text" },
          { name: "qty", label: "Qty", fieldType: "number" },
        ],
      });
      const order = await catalog.addRelation({
        tableId: lines,
        label: "Order",
        kind: "one_to_many",
        targetTableId: tableId,
        twoWay: true,
        inverseLabel: "Lines",
      });
      const { name: inverse } = await db
        .selectFrom("dataColumns")
        .select("name")
        .where("tableId", "=", tableId)
        .where("label", "=", "Lines")
        .executeTakeFirstOrThrow();
      const { name: quantity } = await catalog.addRollup({
        tableId,
        label: "Quantity",
        relation: inverse,
        target: "qty",
        fn: "sum",
      });
      const { name: back } = await catalog.addLookup({
        tableId: lines,
        label: "Order quantity",
        relation: order.name,
        target: quantity,
      });
      const rowId = await add(tableId, { title: "One", price: 1 });
      const line = await add(lines, { what: "Bolt", qty: 2 });
      await rows.setLinks({
        tableId: lines,
        rowId: line,
        column: order.name,
        targetIds: [rowId],
      });
      const top = say("top", `{{title}} {{price}} {{${quantity}}}`);
      const each = (actions: AutomationAction[]) =>
        ({
          type: "for_each",
          tableId: lines,
          limit: 10,
          actions,
        }) as AutomationAction;
      const untold = `One 1 {{${quantity}}}`;
      // What the row itself writes reaches nothing of its lines.
      expect(
        await tell(tableId, [
          update({ note: "Seen" }),
          each([say("line", `{{what}} {{${back}}}`)]),
          top,
        ]),
      ).toEqual(["Bolt 2", "One 1 2"]);
      expect(
        await tell(tableId, [
          each([update({ qty: "5" }), say("line", `{{qty}} {{${back}}}`)]),
          top,
        ]),
      ).toEqual([`5 {{${back}}}`, untold]);
      expect(
        await tell(tableId, [
          top,
          {
            type: "create_record",
            tableId: lines,
            values: { qty: "3", [order.name]: "{{record_id}}" },
          },
          top,
        ]),
      ).toEqual(["One 1 2", untold]);
      // A row that nothing links changes nothing here.
      expect(
        await tell(tableId, [
          { type: "create_record", tableId: lines, values: { qty: "3" } },
          top,
        ]),
      ).toEqual(["One 1 2"]);
      expect(
        await tell(tableId, [
          each([{ type: "delete_record" }, say("line", "{{what}} {{qty}}")]),
          top,
        ]),
      ).toEqual(["Bolt 2", untold]);
    });

    it("names by their field the files that only the write would bring", async () => {
      const tableId = await newTable();
      const { catalog } = owner.call();
      const { id: folders } = await catalog.createTable({
        baseId,
        name: `Folders ${String(serial)}`,
        columns: [
          { name: "name", label: "Name", fieldType: "text" },
          { name: "scans", label: "Scans", fieldType: "attachment" },
        ],
      });
      const folder = await catalog.addRelation({
        tableId,
        label: "Folder",
        kind: "one_to_many",
        targetTableId: folders,
      });
      const { name: scans } = await catalog.addLookup({
        tableId,
        label: "Scans",
        relation: folder.name,
        target: "scans",
      });
      await add(folders, { name: "Blue" });
      await add(tableId, { title: "One" });
      const mail = {
        type: "send_email",
        to: "ada@example.org",
        subject: "Scans",
        body: "{{title}}",
        attachments: [scans],
      } satisfies AutomationAction;
      const trial = await owner.call().automations.try({
        tableId,
        name: "Approve",
        trigger: { type: "row_created" },
        actions: [mail, update({ [folder.name]: "Blue" }), mail],
      });
      expect(
        trial.steps.flatMap(({ type, would }) =>
          type.endsWith("send_email") ? [would?.files] : [],
        ),
      ).toEqual([undefined, [`{{${scans}}}`]]);
    });

    it("names by its field whom only the write would name", async () => {
      const tableId = await newTable();
      await owner.call().catalog.addColumn({
        tableId,
        label: "Changed by",
        fieldType: "last_modified_by",
      });
      await add(tableId, { title: "One" });
      const notice = {
        type: "notify",
        users: [],
        columns: ["changed_by"],
        message: "{{title}}",
      } satisfies AutomationAction;
      const trial = await owner.call().automations.try({
        tableId,
        name: "Approve",
        trigger: { type: "row_created" },
        actions: [notice, update({ title: "Two" }), notice],
      });
      expect(
        trial.steps.flatMap(({ type, would }) =>
          would?.to ? [[type, would.to]] : [],
        ),
      ).toEqual([
        ["1.notify", ["admin"]],
        ["3.notify", ["{{changed_by}}"]],
      ]);
    });

    it("says nothing of a field that whoever tries it is not shown", async () => {
      const tableId = await newTable();
      const { member, userId } = await newMember(tableId, [
        "data.export",
        ...MANAGES,
      ]);
      await owner.call().catalog.setTableAcl({
        tableId,
        userId,
        rowFilter: null,
        columns: [
          { column: "total", access: "hide" },
          { column: "stage", access: "write" },
          { column: "price", access: "write" },
        ],
      });
      await add(tableId, { title: "One", stage: "Open", price: 1 });
      const actions: AutomationAction[] = [
        update({ stage: "Sent", price: "2" }),
        // Without a body of its own, a call sends every value there is.
        { type: "call_webhook", url: "https://hooks.example.org/summary" },
      ];
      const fields = (body = "{}") =>
        (JSON.parse(body) as { row: { fields: object } }).row.fields;
      const [tried] = await tell(tableId, actions, member);
      const known = { stage: "Sent", price: "2", total: "" };
      expect(fields(tried)).toMatchObject(known);
      const end = await run(tableId, actions, member);
      expect(end.status).toBe("success");
      expect(fields(posted[0]?.body)).toMatchObject(known);
    });
  });
});

describe("a row of a client's table that its run wrote", () => {
  let source: ClientSource;
  const key = keyRing(randomBytes(32));

  beforeAll(async () => {
    const table =
      "create table entries (id int primary key, label text, price numeric(10, 2), total numeric(12, 2) generated always as (price * 2) stored)";
    const rows = (label: string) =>
      `insert into entries (id, label, price) values (1, '${label}', 10)`;
    source = await clientSource({
      name: "automation_client_row",
      table: "entries",
      tables: (role) => [
        table,
        rows("Open"),
        `grant select, update on entries to ${role}`,
      ],
      // What was written is not there yet.
      replica: (role) => [
        table,
        rows("Late"),
        `grant select on entries to ${role}`,
      ],
      writes: { update: true, insert: false, delete: false },
    });
    await writeSettings(source.db, source.actor, { automationScripts: true });
  }, 180_000);

  afterAll(async () => {
    await source.close();
  });

  beforeEach(async () => {
    posted.length = 0;
    refusing.clear();
    await source.client.query(
      "delete from entries; insert into entries (id, label, price) values (1, 'Open', 10)",
    );
  });

  const deps = () => ({
    ...source.services(),
    smtp: {},
    files: {} as never,
    webOrigin: "https://grid.example.org",
    key,
  });
  const text = (names: string[]) =>
    names.map((name) => `{{${source.field(name)}}}`).join(" ");
  /** What it says by its key, and where its address leads. */
  const named = "{{record_id}} {{record_url}}";
  const call = (to: string, body: string) =>
    ({
      type: "call_webhook",
      url: `https://hooks.example.org/${to}`,
      body,
    }) satisfies AutomationAction;
  const update = (values: Record<string, string>) =>
    ({
      type: "update_record",
      values: Object.fromEntries(
        Object.entries(values).map(([name, value]) => [
          source.field(name),
          value,
        ]),
      ),
    }) satisfies AutomationAction;
  const said = () =>
    posted.map(({ to, body }) =>
      `${to}: ${body}`.replace(/https:\S+row=/, "row="),
    );
  const save = ({ db, actor, tableId } = source, actions: AutomationAction[]) =>
    withAudit(db, { userId: actor, tableId, source: "web" }, (tx) =>
      tx
        .insertInto("automations")
        .values({
          tableId,
          createdBy: actor,
          name: "Close",
          enabled: true,
          trigger: { type: "row_created" },
          actions: JSON.stringify(actions),
        })
        .returningAll()
        .executeTakeFirstOrThrow(),
    );
  const run = async (actions: AutomationAction[]) => {
    const automation = await save(source, actions);
    const end = await runAutomation(deps(), automation, {
      rowId: "1",
      trigger: "manual",
      depth: 0,
      triggeredBy: source.actor,
    });
    const { rowId, steps } = await source.db
      .selectFrom("automationRuns")
      .select(["rowId", "steps"])
      .where("automationId", "=", automation.id)
      .executeTakeFirstOrThrow();
    return { ...end, rowId, steps };
  };

  it("is told as it is now, from where it is written", async () => {
    const message = text(["label", "price", "total"]);
    const end = await run([
      call("before", message),
      update({ label: "Closed", price: "25" }),
      call("after", message),
    ]);
    expect(end).toMatchObject({ status: "success", rowId: "1" });
    expect(said()).toEqual([
      "before: Open 10.00 20.00",
      "after: Closed 25.00 50.00",
    ]);
  });

  it("is followed to the key that its run gave it, by an action or a script", async () => {
    const id = source.field("id");
    const end = await run([
      update({ id: "7" }),
      call("named", named),
      // Found there by a condition, and written again.
      {
        type: "branch",
        when: {
          conjunction: "and",
          conditions: [{ column: id, op: "is", value: 7 }],
        },
        then: [update({ label: "Found" })],
      },
      {
        type: "run_script",
        code: `return records.update(${JSON.stringify(source.tableId)}, input.record.id, { ${id}: 9 });`,
      },
      call("again", `${text(["id", "label"])} ${named} {{script_id}}`),
    ]);
    expect(said()).toEqual(["named: 7 row=7", "again: 9 Found 9 row=9 9"]);
    // Where its history leads, and what would be taken up again.
    expect(end).toMatchObject({ status: "success", rowId: "9" });
  });

  it("is followed in a loop, and by the run that began about it", async () => {
    await source.client.query(
      "insert into entries (id, label, price) values (2, 'Other', 5)",
    );
    refusing.add("refused");
    const { tableId } = source;
    const end = await run([
      {
        type: "for_each",
        tableId,
        limit: 10,
        actions: [
          update({ id: `${text(["id"])}0` }),
          call("loop", `${text(["id", "label"])} {{record_id}}`),
          call("refused", "no"),
        ],
        goOn: true,
      },
      call("top", `${text(["id", "label"])} {{record_id}}`),
    ]);
    expect(said()).toEqual([
      "loop: 10 Open 10",
      "refused: no",
      "loop: 20 Other 20",
      "refused: no",
    ]);
    expect(end).toMatchObject({ status: "failed", rowId: "10" });
    expect(
      (end.steps as Array<{ ok: boolean; row?: object }>)
        .filter(({ ok }) => !ok)
        .map(({ row }) => row),
    ).toEqual([
      { tableId, id: "10" },
      { tableId, id: "20" },
    ]);
    const { place } = await source.db
      .selectFrom("automationRests")
      .select("place")
      .orderBy("keptAt", "desc")
      .limit(1)
      .executeTakeFirstOrThrow();
    expect(place).toMatchObject({ rows: [{ id: "10" }, { id: "20" }] });
  });

  it("is found by its key once what was left of its run goes on", async () => {
    refusing.add("refused");
    const end = await run([
      update({ id: "7" }),
      call("refused", "{{record_id}}"),
      update({ id: "8", label: "Closed" }),
      call("after", `${text(["label"])} {{record_id}}`),
    ]);
    expect(end).toMatchObject({ status: "failed", rowId: "7" });
    refusing.clear();
    const { db, actor: by } = source;
    const automation = await db
      .selectFrom("automations")
      .selectAll()
      .orderBy("createdAt", "desc")
      .limit(1)
      .executeTakeFirstOrThrow();
    const { id: automationId } = automation;
    const line = db
      .selectFrom("automationRuns")
      .select(["id", "status", "rowId"])
      .where("automationId", "=", automationId);
    const { id: resumed } = await line.executeTakeFirstOrThrow();
    await takeUpRuns(db, automation, [resumed], {
      by,
      at: await askedNow(db, automationId),
    });
    await runQueuedAutomation(deps(), { automationId, resumed });
    expect(said()).toEqual(["refused: 7", "refused: 7", "after: Closed 8"]);
    expect(await line.execute()).toEqual([
      { id: resumed, status: "success", rowId: "8" },
    ]);
  });

  it("tells by its key, in a trial, what its database would compute, and where it would be", async () => {
    const message = `${text(["id", "label", "price", "total"])} ${named}`;
    const automation = await save(source, [
      update({ price: "25" }),
      call("priced", message),
      update({ id: "7" }),
      call("named", message),
    ]);
    const trial = await tryAutomation(deps(), automation, {
      depth: 0,
      triggeredBy: source.actor,
    });
    const total = `{{${source.field("total")}}}`;
    expect(trial.steps.flatMap(({ would }) => would?.text ?? [])).toEqual([
      expect.stringMatching(
        new RegExp(`^1 Open 25 ${total.replace(/[{}]/g, "\\$&")} 1 https:`),
      ),
      `7 Open 25 ${total} {{record_id}} {{record_url}}`,
    ]);
    expect(posted).toEqual([]);
  });
});
