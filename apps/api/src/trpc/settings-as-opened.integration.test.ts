/**
 * A setting saved from a page opened earlier (ADR 0311), through the real
 * router on a migrated database: it never undoes what someone else set since.
 */
import {
  type CircuitDefinition,
  definitionOf,
  parseColumnConfig,
} from "@tableurdb/core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type AuditTx, withAudit } from "../data/audit-context.js";
import { lockColumnPositions } from "../data/column-lock.js";
import { createMadeRole } from "../data/made-roles.js";
import { openStep, settledOrWaiting } from "../data/races.test-helpers.js";
import {
  type BaseWorld,
  baseWorld,
  PASSWORD,
} from "./base-world.test-helpers.js";
import { errorCode } from "./caller.test-helpers.js";

let world: BaseWorld;
const call = () => world.owner.call();

beforeAll(async () => {
  world = await baseWorld("settings_as_opened", "Shop");
}, 120_000);

afterAll(async () => {
  await world.close();
});

/**
 * What was asked while somebody else's change was not ended yet, which ends
 * once as many as `waiting` wait for it.
 */
async function askedDuring<Answer>(
  tableId: string,
  change: (tx: AuditTx) => Promise<unknown>,
  waiting: number,
  ask: () => Promise<Answer>,
): Promise<Answer> {
  const under = await openStep(
    world.db,
    { userId: world.ownerId, tableId, source: "web" },
    change,
  );
  const asked = ask();
  await settledOrWaiting(world.db, asked, waiting);
  under.release();
  await under.done;
  return asked;
}

describe("the rules of a table", () => {
  let tableId = "";
  const NO_RULE = { rowFilter: null, columns: [], viewIds: null };
  const every = (
    pay: "hide" | "read" | "write",
    note: "hide" | "read" | "write" = "write",
  ) => [
    { column: "name", access: "write" as const },
    { column: "pay", access: pay },
    { column: "note", access: note },
  ];
  const mine = {
    conjunction: "and" as const,
    conditions: [{ column: "name", op: "is" as const, value: "Ada" }],
  };
  const save = (rule: object, opened?: object) =>
    errorCode(
      call().catalog.setTableAcl({
        tableId,
        userId: world.viewerId,
        rowFilter: null,
        columns: [],
        ...rule,
        ...(opened ? { opened } : {}),
      } as never),
    );
  const clear = (opened?: object) =>
    errorCode(
      call().catalog.clearTableAcl({
        tableId,
        userId: world.viewerId,
        ...(opened ? { opened } : {}),
      } as never),
    );
  /** The rule as a page is given it. */
  const shown = async () => {
    const { rules } = await call().catalog.tableAcl({ tableId });
    const rule = rules.find(
      (one) => "userId" in one && one.userId === world.viewerId,
    );
    if (!rule) return NO_RULE;
    const { rowFilter, columns, viewIds } = rule;
    return { rowFilter, columns, viewIds };
  };

  beforeAll(async () => {
    tableId = (
      await call().catalog.createTable({
        baseId: world.baseId,
        name: "People",
        columns: [
          { name: "name", label: "Name", fieldType: "text" },
          { name: "pay", label: "Pay", fieldType: "number" },
          { name: "note", label: "Note", fieldType: "text" },
        ],
      })
    ).id;
    // A rule narrows a role given on the table, never one on its base.
    await call().catalog.splitBaseRole({
      baseId: world.baseId,
      userId: world.viewerId,
    });
  });

  it("refuses one opened on another than the one kept, and keeps that one", async () => {
    const opened = await shown();
    expect(opened).toEqual(NO_RULE);
    // A colleague hides the pay, from a page opened at the same moment.
    expect(await save({ columns: every("hide") }, opened)).toBe("ok");
    const theirs = await shown();
    expect(await save({ rowFilter: mine }, opened)).toBe("saved_meanwhile");
    expect(await shown()).toEqual(theirs);
    // Opened on theirs, whoever saves knows what it replaces.
    expect(
      await save({ rowFilter: mine, columns: every("hide") }, theirs),
    ).toBe("ok");
    expect(await shown()).toEqual({ ...theirs, rowFilter: mine });
  });

  it("takes again what is already kept, and a caller that names nothing", async () => {
    const opened = await shown();
    const next = { columns: every("read", "hide"), viewIds: null };
    expect(await save(next, opened)).toBe("ok");
    // Its answer lost, the same is sent again from the same page, its fields
    // in another order.
    const again = { ...next, columns: [...next.columns].reverse() };
    expect(await save(again, opened)).toBe("ok");
    expect(await save({ columns: every("hide") })).toBe("ok");
  });

  it("takes away no rule that whoever asks was not shown", async () => {
    const opened = await shown();
    expect(await save({ columns: every("hide", "hide") }, opened)).toBe("ok");
    expect(await clear(opened)).toBe("saved_meanwhile");
    const now = await shown();
    expect(now.columns).toContainEqual({ column: "pay", access: "hide" });
    expect(await clear(now)).toBe("ok");
    expect(await clear(now)).toBe("ok");
    expect(await shown()).toEqual(NO_RULE);
  });

  it("is saved by one of two who ask at once", async () => {
    const opened = await shown();
    const sent = await Promise.all([
      save({ columns: every("hide") }, opened),
      save({ columns: every("write", "hide") }, opened),
    ]);
    expect([...sent].sort()).toEqual(["ok", "saved_meanwhile"]);
    expect((await shown()).columns).toContainEqual({
      column: sent[0] === "ok" ? "pay" : "note",
      access: "hide",
    });
  });
});

describe("the settings of a field", () => {
  let tableId = "";
  type Config = Record<string, unknown>;
  const list = (...names: string[]): Config => ({
    options: names.map((name) => ({ name, color: "gray" })),
  });
  /** A field as a page is given it. */
  const shown = async (name: string) => {
    const bases = await call().catalog.list();
    const field = bases
      .flatMap((base) => base.tables)
      .find((table) => table.id === tableId)
      ?.columns.find((column) => column.name === name);
    if (!field) throw new Error(`No field ${name}`);
    return field;
  };
  const openedOn = async (name: string) => {
    const { fieldType, config } = await shown(name);
    return { fieldType, config: config as Config };
  };
  const save = (change: object) =>
    errorCode(call().catalog.updateColumn({ tableId, ...change } as never));
  const optionsOf = async (name: string) => (await shown(name)).options;

  beforeAll(async () => {
    tableId = (
      await call().catalog.createTable({
        baseId: world.baseId,
        name: "Files",
        columns: [
          { name: "ref", label: "Ref", fieldType: "text" },
          {
            name: "state",
            label: "State",
            fieldType: "single_select",
            config: list("Open", "Shut"),
          },
          { name: "amount", label: "Amount", fieldType: "number" },
          { name: "due", label: "Due", fieldType: "date" },
          {
            name: "go",
            label: "Go",
            fieldType: "button",
            config: {
              button: {
                label: "Go",
                action: "open_url",
                url: "https://example.org/{{ref}}",
                when: {
                  conjunction: "and",
                  conditions: [{ column: "ref", op: "is_not_empty" }],
                },
              },
            },
          },
          { name: "seen", label: "Seen", fieldType: "last_modified_time" },
        ],
      } as never)
    ).id;
    await call().catalog.addColumn({
      tableId,
      column: {
        label: "Twice",
        fieldType: "formula",
        formulaSource: "{Amount} * 2",
      },
    } as never);
  });

  it("refuses those worked out from others than it has, and keeps its own", async () => {
    const opened = await openedOn("state");
    await call().rows.insert({
      tableId,
      values: { ref: "A-1", state: "Open" },
    });
    // A colleague renames one and adds another, which the rows follow.
    expect(
      await save({
        name: "state",
        config: list("To do", "Shut", "Waiting"),
        optionRenames: [{ from: "Open", to: "To do" }],
        opened,
      }),
    ).toBe("ok");
    const mine = { name: "state", config: list("Open", "Shut", "Late") };
    expect(await save({ ...mine, opened })).toBe("saved_meanwhile");
    expect(await optionsOf("state")).toEqual(["To do", "Shut", "Waiting"]);
    // Its type is one of them: of a date, nothing is kept of a number's.
    const amount = await openedOn("amount");
    expect(await save({ name: "amount", fieldType: "text" })).toBe("ok");
    expect(
      await save({
        name: "amount",
        config: { number: { style: "percent" } },
        opened: amount,
      }),
    ).toBe("saved_meanwhile");
    expect(await save({ name: "amount", fieldType: "number" })).toBe("ok");
  });

  it("takes again what it has already, and a caller that names nothing", async () => {
    const opened = await openedOn("state");
    const next = {
      name: "state",
      config: list("Doing", "Shut"),
      optionRenames: [{ from: "To do", to: "Doing" }],
      opened,
    };
    expect(await save(next)).toBe("ok");
    // Its answer lost, the same is sent again from the same page.
    expect(await save(next)).toBe("ok");
    expect(await optionsOf("state")).toEqual(["Doing", "Shut"]);
    expect(await save({ name: "state", config: list("Open", "Shut") })).toBe(
      "ok",
    );
    // A formula is named by what it works out.
    const twice = await openedOn("twice");
    const formula = { name: "twice", formulaSource: "{Amount} * 3" };
    expect(await save({ ...formula, opened: twice })).toBe("ok");
    expect(await save({ ...formula, opened: twice })).toBe("ok");
    expect(
      await save({
        name: "twice",
        formulaSource: "{Amount} * 4",
        opened: twice,
      }),
    ).toBe("saved_meanwhile");
    expect((await shown("twice")).formulaSource).toBe("{Amount} * 3");
  });

  it("is not refused from the page that was just given it, whatever its type", async () => {
    for (const name of [
      "ref",
      "state",
      "amount",
      "due",
      "go",
      "seen",
      "twice",
    ]) {
      const opened = await openedOn(name);
      const config =
        name === "twice" ? undefined : { config: { ...opened.config } };
      expect(await save({ name, label: name, ...config, opened })).toBe("ok");
    }
  });

  it("keeps an option added as its name or its description is saved", async () => {
    const column = await world.db
      .selectFrom("dataColumns")
      .select(["id", "config"])
      .where("tableId", "=", tableId)
      .where("name", "=", "state")
      .executeTakeFirstOrThrow();
    // A cell adds one, and has not ended yet.
    const said = await askedDuring(
      tableId,
      async (tx) => {
        await lockColumnPositions(tx, tableId);
        await tx
          .updateTable("dataColumns")
          .set({
            config: parseColumnConfig(
              "single_select",
              list("Open", "Shut", "Waiting"),
            ) as Config,
          })
          .where("id", "=", column.id)
          .execute();
      },
      1,
      () => save({ name: "state", description: "Where it stands" }),
    );
    expect(said).toBe("ok");
    const now = await shown("state");
    expect(now.description).toBe("Where it stands");
    expect(now.options).toEqual(["Open", "Shut", "Waiting"]);
  });

  it("are saved by one of two who ask at once", async () => {
    const opened = await openedOn("state");
    const mine = (name: string) =>
      save({ name: "state", config: list("Open", "Shut", name), opened });
    const sent = await askedDuring(
      tableId,
      (tx) => lockColumnPositions(tx, tableId),
      2,
      () => Promise.all([mine("One"), mine("Two")]),
    );
    expect([...sent].sort()).toEqual(["ok", "saved_meanwhile"]);
    expect(await optionsOf("state")).toEqual([
      "Open",
      "Shut",
      sent[0] === "ok" ? "One" : "Two",
    ]);
  });

  describe("put back as they were", () => {
    /** Puts back what its last change replaced, from the page as it is now. */
    const puttingBack = async (name: string, field = "config") => {
      const { id, label, config } = await shown(name);
      const { events } = await call().catalog.earlier({ kind: "column", id });
      const last = events.find(
        ({ verb, changes }) =>
          verb === "edited" && changes.some((change) => change.field === field),
      );
      return () =>
        errorCode(
          call().catalog.revert({
            kind: "column",
            id,
            eventId: last?.id ?? "",
            field,
            seen: { label, config },
          }),
        );
    };
    /** Both ask while the table's fields are held, `first` before `second`. */
    const inTurn = (
      first: () => Promise<string>,
      second: () => Promise<string>,
    ) =>
      askedDuring(
        tableId,
        (tx) => lockColumnPositions(tx, tableId),
        2,
        async () => {
          const one = first();
          await settledOrWaiting(world.db, one);
          return Promise.all([one, second()]);
        },
      );
    const colleague = (change: object) => () =>
      save({ name: "state", ...change });

    beforeEach(async () => {
      expect(await save({ name: "state", config: list("Open") })).toBe("ok");
      expect(await save({ name: "state", config: list("Open", "Shut") })).toBe(
        "ok",
      );
    });

    it.each([
      {
        what: "renames one",
        theirs: {
          config: list("Begun", "Shut"),
          optionRenames: [{ from: "Open", to: "Begun" }],
        },
        kept: ["Begun", "Shut"],
      },
      {
        what: "adds one",
        theirs: { config: list("Open", "Shut", "Theirs") },
        kept: ["Open", "Shut", "Theirs"],
      },
    ])(
      "goes over nothing a colleague saves just ahead, who $what",
      async ({ theirs, kept }) => {
        const mine = await puttingBack("state");
        expect(await inTurn(colleague(theirs), mine)).toEqual([
          "ok",
          "revert_stale",
        ]);
        expect(await optionsOf("state")).toEqual(kept);
      },
    );

    it("is refused once the field was converted, or deleted, just ahead", async () => {
      expect(await save({ name: "amount", label: "Sum" })).toBe("ok");
      const label = await puttingBack("amount", "label");
      const convert = (fieldType: string) => () =>
        save({ name: "amount", fieldType });
      expect(await inTurn(convert("text"), label)).toEqual([
        "ok",
        "revert_unavailable",
      ]);
      expect((await shown("amount")).label).toBe("Sum");
      expect(await convert("number")()).toBe("ok");
      const mine = await puttingBack("state");
      const gone = () =>
        errorCode(call().catalog.deleteColumn({ tableId, name: "state" }));
      expect(await inTurn(gone, mine)).toEqual(["ok", "unknown_column"]);
      const { id } = await world.db
        .selectFrom("dataColumns")
        .select("id")
        .where("tableId", "=", tableId)
        .where("name", "=", "state")
        .executeTakeFirstOrThrow();
      await call().catalog.restore({ kind: "column", id });
    });

    it("goes through where what was saved just ahead is not what it replaces", async () => {
      const mine = await puttingBack("state");
      const described = colleague({ description: "Theirs" });
      expect(await inTurn(described, mine)).toEqual(["ok", "ok"]);
      expect(await shown("state")).toMatchObject({
        description: "Theirs",
        options: ["Open"],
      });
    });

    it("is refused where another field's option, which they name, is renamed just ahead", async () => {
      const waits = (option: string) => ({
        name: "go",
        config: {
          button: {
            label: "Go",
            action: "open_url",
            url: "https://example.org/{{ref}}",
            when: {
              conjunction: "and",
              conditions: [{ column: "state", op: "is", value: option }],
            },
          },
        },
      });
      expect(await save(waits("Open"))).toBe("ok");
      expect(await save(waits("Shut"))).toBe("ok");
      const mine = await puttingBack("go");
      const renames = colleague({
        config: list("Begun", "Shut"),
        optionRenames: [{ from: "Open", to: "Begun" }],
      });
      expect(await inTurn(renames, mine)).toEqual(["ok", "revert_stale"]);
      // Asked again, it follows the name the option has now.
      expect(await (await puttingBack("go"))()).toBe("ok");
      expect((await openedOn("go")).config).toMatchObject(
        waits("Begun").config,
      );
    });
  });

  it("compares what whoever saves is shown, and tells nothing of the rest", async () => {
    const { db, ownerId, viewerId } = world;
    const sites = (
      await call().catalog.createTable({
        baseId: world.baseId,
        name: "Sites",
        columns: [
          { name: "name", label: "Name", fieldType: "text" },
          { name: "secret", label: "Secret", fieldType: "text" },
        ],
      })
    ).id;
    const { name: link } = await call().catalog.addRelation({
      tableId,
      label: "Site",
      kind: "many_to_many",
      targetTableId: sites,
      twoWay: false,
    });
    const keep = (value: string) =>
      save({
        name: link,
        config: {
          selectFrom: {
            filter: {
              conjunction: "and",
              conditions: [{ column: "secret", op: "is", value }],
            },
          },
        },
      });
    expect(await keep("north")).toBe("ok");
    // Vera manages the fields of this table alone, and a rule keeps the
    // secret of the other one from her.
    const role = await createMadeRole(db, ownerId, {
      name: "Keeper",
      permissions: ["rows.read", "schema.manage"],
    });
    await withAudit(db, { userId: ownerId, source: "web" }, async (tx) => {
      await tx
        .insertInto("attributions")
        .values({
          scope: "table",
          scopeId: tableId,
          userId: viewerId,
          madeRoleId: role.id,
        })
        .execute();
      await tx
        .insertInto("attributions")
        .values({
          scope: "table",
          scopeId: sites,
          userId: viewerId,
          role: "viewer",
        })
        .execute();
    });
    await call().catalog.setTableAcl({
      tableId: sites,
      userId: viewerId,
      rowFilter: null,
      columns: [
        { column: "name", access: "read" },
        { column: "secret", access: "hide" },
      ],
    });
    const hers = async () => {
      const field = (await world.viewer.call().catalog.list())
        .flatMap((base) => base.tables)
        .find((table) => table.id === tableId)
        ?.columns.find((column) => column.name === link);
      if (!field) throw new Error(`No field ${link}`);
      return { fieldType: field.fieldType, config: field.config as Config };
    };
    const opened = await hers();
    expect(JSON.stringify(opened)).not.toContain("secret");
    expect(await keep("south")).toBe("ok");
    expect(await hers()).toEqual(opened);
    const change = (more: object) =>
      errorCode(
        world.viewer
          .call()
          .catalog.updateColumn({ tableId, name: link, opened, ...more }),
      );
    expect(await change({ label: "Place" })).toBe("ok");
    const named = {
      conjunction: "and",
      conditions: [{ column: "name", op: "is_not_empty" }],
    };
    expect(await change({ config: { selectFrom: { filter: named } } })).toBe(
      "ok",
    );
  });
});

describe("the circuit of a table", () => {
  let tableId = "";
  const now = async () =>
    definitionOf(await call().catalog.getCircuit({ tableId }));
  const named = (
    circuit: CircuitDefinition,
    key: string,
    label: string,
  ): CircuitDefinition => ({
    ...circuit,
    states: circuit.states.map((state) =>
      state.key === key ? { ...state, label } : state,
    ),
  });
  const save = (circuit: CircuitDefinition, opened?: CircuitDefinition) =>
    errorCode(
      call().catalog.saveCircuit({
        tableId,
        circuit,
        ...(opened ? { opened } : {}),
      }),
    );

  beforeAll(async () => {
    tableId = (
      await call().catalog.createTable({
        baseId: world.baseId,
        name: "Acts",
        columns: [{ name: "name", label: "Name", fieldType: "text" }],
      })
    ).id;
  });

  it("is saved over no other than the one its page was opened on", async () => {
    const opened = await now();
    const theirs = named(opened, "submitted", "Received");
    expect(await save(theirs, opened)).toBe("ok");
    const mine = named(opened, "draft", "Prepared");
    expect(await save(mine, opened)).toBe("saved_meanwhile");
    expect(await now()).toEqual(theirs);
    // Sent again, its answer lost, its steps' roles in another order.
    const again = {
      ...theirs,
      steps: theirs.steps.map((step) => ({
        ...step,
        roles: [...step.roles].reverse(),
      })),
    };
    expect(await save(again, opened)).toBe("ok");
    // Opened on theirs, or naming nothing.
    const both = named(await now(), "draft", "Prepared");
    expect(await save(both, await now())).toBe("ok");
    expect(await now()).toEqual(both);
    expect(await save(opened)).toBe("ok");
  });

  it("is saved by one of two who ask at once", async () => {
    const opened = await now();
    const sent = await askedDuring(
      tableId,
      (tx) =>
        tx
          .selectFrom("dataTables")
          .select("id")
          .where("id", "=", tableId)
          .forUpdate()
          .execute(),
      2,
      () =>
        Promise.all([
          save(named(opened, "draft", "One"), opened),
          save(named(opened, "draft", "Two"), opened),
        ]),
    );
    expect([...sent].sort()).toEqual(["ok", "saved_meanwhile"]);
    expect((await now()).states[0]?.label).toBe(
      sent[0] === "ok" ? "One" : "Two",
    );
  });
});

describe("what holds several things, each set by itself", () => {
  const settings = async () => await call().admin.settings();

  beforeAll(async () => {
    await call().admin.stepUp({ password: PASSWORD });
  });

  it("keeps the permission and the name someone else gave a role", async () => {
    const { id } = await call().admin.roles.create({
      name: "Helper",
      permissions: ["rows.read"],
    });
    // Two pages were opened on it: one renames it, the other gives a right.
    await Promise.all([
      call().admin.roles.update({ id, name: "Reader of rows" }),
      call().admin.roles.update({ id, permissions: { "data.export": true } }),
      call().admin.roles.update({ id, permissions: { "rows.comment": true } }),
    ]);
    const { made } = await call().admin.roles.list();
    const role = made.find((one) => one.id === id);
    expect(role?.name).toBe("Reader of rows");
    expect([...(role?.permissions ?? [])].sort()).toEqual([
      "data.export",
      "rows.comment",
      "rows.read",
    ]);
    // What a role must keep to is asked of what the two make together.
    expect(
      await errorCode(
        call().admin.roles.update({ id, permissions: { "rows.read": null } }),
      ),
    ).toBe("invalid_permissions");
  });

  it("keeps the limits someone else set, and every one of several lists", async () => {
    await Promise.all([
      call().admin.updateSettings({ limits: { "rate.auth": 40 } }),
      call().admin.updateSettings({ limits: { "rate.share": 60 } }),
      call().admin.updateSettings({ signupDomains: { "a.example": true } }),
      call().admin.updateSettings({ signupDomains: { "b.example": true } }),
      call().admin.updateSettings({ attachmentRefusedKinds: { page: true } }),
      call().admin.updateSettings({ attachmentRefusedKinds: { script: true } }),
    ]);
    const held = await settings();
    expect(held.limits).toEqual({ "rate.auth": 40, "rate.share": 60 });
    expect([...held.signupDomains].sort()).toEqual(["a.example", "b.example"]);
    expect([...held.attachmentRefusedKinds].sort()).toEqual(["page", "script"]);
    await call().admin.updateSettings({
      limits: { "rate.auth": null },
      signupDomains: { "a.example": null },
    });
    const left = await settings();
    expect(left.limits).toEqual({ "rate.share": 60 });
    expect(left.signupDomains).toEqual(["b.example"]);
  });

  it("keeps the address someone else corrected beside the name", async () => {
    const userId = world.viewerId;
    await Promise.all([
      call().admin.updateAccount({ userId, displayName: "Vera Reader" }),
      call().admin.updateAccount({ userId, email: "vera@example.org" }),
    ]);
    await call().admin.updateAccount({ userId });
    expect(
      await world.db
        .selectFrom("users")
        .select(["displayName", "email"])
        .where("id", "=", userId)
        .executeTakeFirst(),
    ).toEqual({ displayName: "Vera Reader", email: "vera@example.org" });
  });

  it("keeps the channels someone else chose for a kind of notice", async () => {
    const chosen = { event: "mention" as const };
    await Promise.all([
      call().notifications.setPreference({
        ...chosen,
        channels: { email_daily: true },
      }),
      call().notifications.setPreference({
        ...chosen,
        channels: { email_weekly: true },
      }),
      call().admin.notificationDefaults.set({
        ...chosen,
        channels: { email_daily: true },
      }),
      call().admin.notificationDefaults.set({
        ...chosen,
        channels: { email_weekly: true },
      }),
    ]);
    const { events } = await call().notifications.preferences();
    const defaults = await call().admin.notificationDefaults.get();
    for (const list of [events, defaults.events]) {
      const channels = list.find((one) => one.id === "mention")?.channels;
      expect(channels).toContain("email_daily");
      expect(channels).toContain("email_weekly");
    }
  });
});
