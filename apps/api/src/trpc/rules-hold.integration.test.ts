/**
 * A rule keeps someone to some rows, or shows them a field on some rows,
 * by what fields hold. Whoever one keeps from part of a table does not manage
 * its fields, whatever their role gives (ADR 0310). Where they read a table
 * whole and a rule keeps them from another, they manage the fields of the
 * first: not how one is worked out that the rule reads, nor what a button
 * would act by, unseen.
 */
import { tmpdir } from "node:os";
import type { Permission } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withAudit } from "../data/audit-context.js";
import { lockColumnPositions } from "../data/column-lock.js";
import { openStep, settledOrWaiting } from "../data/races.test-helpers.js";
import { DiskStore } from "../files/index.js";
import { jobRunners } from "../job-runners.js";
import { claimJob, enqueueJob, type JobRow } from "../jobs.js";
import { unnoted } from "../jobs.test-helpers.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { adminBench } from "./admin-bench.test-helpers.js";
import {
  enrollTotp,
  errorCode,
  signUpProved,
  type TestBrowser,
} from "./caller.test-helpers.js";

const PASSWORD = "correct horse battery staple";

const north = (column: string) => ({
  conjunction: "and" as const,
  conditions: [{ column, op: "is" as const, value: "North" }],
});

describe("the fields a rule reads", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  const { browser, account, start } = adminBench("rules_hold", PASSWORD);
  let owner: TestBrowser;
  let clerk: TestBrowser;
  let auditor: TestBrowser;
  let admin: TestBrowser;
  let ownerId = "";
  let clerkId = "";
  let auditorId = "";
  let baseId = "";
  let sites = "";
  /** A formula of `region`, and one of `zone`: what the rules read. */
  const names = { zone: "", tag: "", shout: "", badge: "", stand: "" };

  /** A made role given on one table alone, where a rule then narrows it. */
  async function madeOn(
    userId: string,
    permissions: Permission[],
    tableId = sites,
  ): Promise<void> {
    const role = await admin.call().admin.roles.create({
      name: `Clerk ${userId} ${tableId.slice(-4)}`,
      permissions,
    });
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
  }

  /** The titles someone reads, and those whose salary they are shown. */
  async function seen(who: TestBrowser) {
    const { rows } = await who.call().rows.read({ tableId: sites, limit: 100 });
    return {
      titles: rows.map((row) => String(row.title)).sort(),
      salaries: rows
        .filter((row) => row.salary !== null && row.salary !== undefined)
        .map((row) => String(row.title))
        .sort(),
    };
  }

  const formula = (who: TestBrowser, name: string, formulaSource: string) =>
    errorCode(
      who.call().catalog.updateColumn({ tableId: sites, name, formulaSource }),
    );

  /** Puts back the field's settings as they were before their last change. */
  async function putBackSettings(who: TestBrowser, name: string) {
    const column = await db
      .selectFrom("dataColumns")
      .select(["id", "config"])
      .where("tableId", "=", sites)
      .where("name", "=", name)
      .where("deletedAt", "is", null)
      .executeTakeFirstOrThrow();
    const { events } = await owner
      .call()
      .catalog.earlier({ kind: "column", id: column.id });
    const event = events.find((item) =>
      item.changes.some((change) => change.field === "config"),
    );
    if (!event) throw new Error(`no earlier settings of ${name}`);
    return errorCode(
      who.call().catalog.revert({
        kind: "column",
        id: column.id,
        eventId: event.id,
        field: "config",
        seen: { config: column.config },
      }),
    );
  }

  beforeAll(async () => {
    const bench = await start();
    ({ db, close, admin } = bench);
    owner = browser();
    ownerId = await signUpProved(owner, db, account("owner"));
    await enrollTotp(owner);
    baseId = (await owner.call().catalog.createBase({ name: "Sites" })).id;
    sites = (
      await owner.call().catalog.createTable({
        baseId,
        name: "Sites",
        columns: ["title", "region", "salary"].map((name) => ({
          name,
          label: name,
          fieldType: "text" as const,
        })),
      })
    ).id;
    const add = async (label: string, formulaSource: string) =>
      (
        await owner.call().catalog.addColumn({
          tableId: sites,
          label,
          fieldType: "formula",
          formulaSource,
        })
      ).name;
    names.zone = await add("Zone", "{region}");
    names.tag = await add("Tag", `{${names.zone}}`);
    names.shout = await add("Shout", "UPPER({title})");
    names.badge = await add("Badge", "{region}");
    await owner.call().rows.insertMany({
      tableId: sites,
      rows: [
        { title: "Alba", region: "North", salary: "1" },
        { title: "Boris", region: "South", salary: "2" },
        { title: "Cora", region: "East", salary: "3" },
      ],
    });
    // Every field read, and the salary only on some rows when asked.
    const columns = async (salaryOn?: ReturnType<typeof north>) =>
      (
        await db
          .selectFrom("dataColumns")
          .select("name")
          .where("tableId", "=", sites)
          .where("deletedAt", "is", null)
          .execute()
      ).map(({ name }) =>
        salaryOn && name === "salary"
          ? { column: name, access: "read" as const, rows: salaryOn }
          : { column: name, access: "read" as const },
      );
    const asks: Permission[] = ["rows.read", "schema.manage"];

    // The clerk reads the rows whose tag is North; the auditor reads every
    // row, and the salary where the badge is North.
    clerk = browser();
    clerkId = await signUpProved(clerk, db, account("clerk"));
    await enrollTotp(clerk);
    await madeOn(clerkId, asks);
    await owner.call().catalog.setTableAcl({
      tableId: sites,
      userId: clerkId,
      rowFilter: north(names.tag),
      columns: await columns(),
    });
    auditor = browser();
    auditorId = await signUpProved(auditor, db, account("auditor"));
    await enrollTotp(auditor);
    await madeOn(auditorId, asks);
    await owner.call().catalog.setTableAcl({
      tableId: sites,
      userId: auditorId,
      rowFilter: null,
      columns: await columns(north(names.badge)),
    });
  }, 180_000);

  afterAll(async () => {
    await close?.();
  });

  it("keeps a rule's reader to what it lets through", async () => {
    expect(await seen(clerk)).toEqual({
      titles: ["Alba"],
      salaries: ["Alba"],
    });
    expect(await seen(auditor)).toEqual({
      titles: ["Alba", "Boris", "Cora"],
      salaries: ["Alba"],
    });
  });

  it("leaves its reader none of the table's fields to change", async () => {
    // Answered, then read: changed, the rule would let every row through.
    const tried = async (answer: Promise<string>) => ({
      answer: await answer,
      titles: (await seen(clerk)).titles,
    });
    const refused = { answer: "access_denied", titles: ["Alba"] };
    expect(await tried(formula(clerk, names.tag, '"North"'))).toEqual(refused);
    expect(await tried(formula(clerk, names.zone, '"North"'))).toEqual(refused);
    // Its stored field, converted; its options renamed; one of no rule.
    const { updateColumn, addColumn } = clerk.call().catalog;
    const changes = [
      { name: "region", fieldType: "number" as const },
      { name: "region", optionRenames: [{ from: "South", to: "North" }] },
      { name: names.shout, label: "Loud" },
    ];
    for (const change of changes) {
      expect(
        await tried(errorCode(updateColumn({ tableId: sites, ...change }))),
      ).toEqual(refused);
    }
    const added = addColumn({
      tableId: sites,
      label: "Other",
      fieldType: "text",
    });
    expect(await tried(errorCode(added))).toEqual(refused);
  });

  it("leaves none to someone a field is shown to on some rows", async () => {
    const answer = await formula(auditor, names.badge, '"North"');
    expect({ answer, salaries: (await seen(auditor)).salaries }).toEqual({
      answer: "access_denied",
      salaries: ["Alba"],
    });
  });

  it("gives them back once the rule is taken off", async () => {
    const mason = browser();
    const masonId = await signUpProved(mason, db, account("mason"));
    await enrollTotp(mason);
    await madeOn(masonId, ["rows.read", "schema.manage"]);
    const change = () => formula(mason, names.shout, "UPPER({title})");
    expect(await change()).toBe("ok");
    const rule = { tableId: sites, userId: masonId };
    await owner.call().catalog.setTableAcl({
      ...rule,
      rowFilter: north(names.badge),
      columns: [],
    });
    expect(await change()).toBe("access_denied");
    await owner.call().catalog.clearTableAcl(rule);
    expect(await change()).toBe("ok");
  });

  it("lets whoever no rule keeps change it, and the rule reads the change", async () => {
    expect(await formula(owner, names.tag, '"North"')).toBe("ok");
    expect((await seen(clerk)).titles).toEqual(["Alba", "Boris", "Cora"]);
    expect(await formula(owner, names.tag, `{${names.zone}}`)).toBe("ok");
    expect((await seen(clerk)).titles).toEqual(["Alba"]);
  });

  it("refuses to put back an earlier formula, to whoever it keeps", async () => {
    // The owner's last change made the tag a formula of the zone again.
    const answer = await putBackSettings(clerk, names.tag);
    expect({ answer, titles: (await seen(clerk)).titles }).toEqual({
      answer: "access_denied",
      titles: ["Alba"],
    });
    expect(await putBackSettings(owner, names.tag)).toBe("ok");
    expect((await seen(clerk)).titles).toEqual(["Alba", "Boris", "Cora"]);
    expect(await formula(owner, names.tag, `{${names.zone}}`)).toBe("ok");
  });

  describe("a rule on a linked table", () => {
    /** Manages the fields of the sites, and is kept from part of the staff. */
    let builder: TestBrowser;
    /** On the sites: the highest pay of those who keep each. */
    let pays = "";
    /** A formula of the title, which nothing keeps from them. */
    let mood = "";
    let staff = "";
    /** On the staff: what the rule reads, a lookup of the sites' stand. */
    let stands = "";

    beforeAll(async () => {
      const { catalog } = owner.call();
      ({ id: staff } = await catalog.createTable({
        baseId,
        name: "Staff",
        columns: [
          { name: "name", label: "Name", fieldType: "text" },
          { name: "region", label: "Region", fieldType: "text" },
          { name: "pay", label: "Pay", fieldType: "number" },
        ],
      }));
      const keeper = await catalog.addRelation({
        tableId: sites,
        label: "Keeper",
        kind: "many_to_many",
        targetTableId: staff,
        twoWay: true,
      });
      pays = (
        await catalog.addRollup({
          tableId: sites,
          relation: keeper.name,
          target: "pay",
          fn: "max",
          label: "Pays",
        })
      ).name;
      const add = async (label: string) =>
        (
          await catalog.addColumn({
            tableId: sites,
            label,
            fieldType: "formula",
            formulaSource: "{title}",
          })
        ).name;
      mood = await add("Mood");
      names.stand = await add("Stand");
      const back = await db
        .selectFrom("dataColumns")
        .select("name")
        .where("tableId", "=", staff)
        .where("fieldType", "in", [
          "relation_one_to_many",
          "relation_many_to_many",
        ])
        .executeTakeFirstOrThrow();
      ({ name: stands } = await catalog.addLookup({
        tableId: staff,
        relation: back.name,
        target: names.stand,
        label: "Stands",
      }));
      builder = browser();
      const userId = await signUpProved(builder, db, account("builder"));
      await enrollTotp(builder);
      await madeOn(userId, ["rows.read", "schema.manage"]);
      await madeOn(userId, ["rows.read"], staff);
      await catalog.setTableAcl({
        tableId: staff,
        userId,
        rowFilter: {
          conjunction: "and",
          conditions: [{ column: stands, op: "is_not_empty" }],
        },
        columns: ["name", "region", stands].map((column) => ({
          column,
          access: "read" as const,
        })),
      });
    }, 60_000);

    it("keeps to whoever it does not limit how the field it reads is worked out", async () => {
      expect(await formula(builder, names.stand, '"here"')).toBe(
        "field_in_rule",
      );
      expect(await formula(builder, mood, "UPPER({title})")).toBe("ok");
      expect(await formula(owner, names.stand, '"here"')).toBe("ok");
    });

    it("keeps out of a new lookup, and of its condition, what it hides", async () => {
      const { relation = "" } = (
        await db
          .selectFrom("dataColumns")
          .select("config")
          .where("tableId", "=", sites)
          .where("name", "=", pays)
          .executeTakeFirstOrThrow()
      ).config as { relation?: string };
      const looks = (who: TestBrowser, target: string, by?: string) =>
        errorCode(
          who.call().catalog.addLookup({
            tableId: sites,
            relation,
            target,
            label: `${target} by ${by ?? "none"}`,
            ...(by === undefined ? {} : { filter: north(by) }),
          }),
        );
      expect(await looks(builder, "pay")).toBe("unknown_column");
      expect(await looks(builder, "name", "pay")).toBe("unknown_column");
      expect(await looks(builder, "name", "region")).toBe("ok");
      expect(await looks(owner, "pay", "region")).toBe("ok");
      // Nor by a change of the condition.
      const { name } = await db
        .selectFrom("dataColumns")
        .select("name")
        .where("tableId", "=", sites)
        .where("label", "=", "name by region")
        .executeTakeFirstOrThrow();
      const chooses = (column: string) =>
        errorCode(
          builder.call().catalog.updateColumn({
            tableId: sites,
            name,
            config: { filter: north(column) },
          }),
        );
      expect(await chooses("pay")).toBe("unknown_column");
      expect(await chooses("name")).toBe("ok");
    });

    const button = (label: string, column?: string, value = "2") => ({
      button: {
        label,
        action: "run_automation" as const,
        ...(column === undefined
          ? {}
          : {
              when: {
                conjunction: "and" as const,
                conditions: [{ column, op: "is" as const, value }],
              },
            }),
      },
    });
    const adds = (who: TestBrowser, name: string, column: string) =>
      errorCode(
        who.call().catalog.addColumn({
          tableId: sites,
          name,
          label: name,
          fieldType: "button",
          config: button("Go", column),
        }),
      );
    const changes = (
      who: TestBrowser,
      name: string,
      config: ReturnType<typeof button>,
    ) =>
      errorCode(
        who.call().catalog.updateColumn({ tableId: sites, name, config }),
      );
    const kept = async (name: string) => {
      const { config } = await db
        .selectFrom("dataColumns")
        .select("config")
        .where("tableId", "=", sites)
        .where("name", "=", name)
        .executeTakeFirstOrThrow();
      return (config as Partial<ReturnType<typeof button>>).button;
    };

    it("has no button act by what it keeps, nor by what is worked out from it", async () => {
      // Pressed, it would say of any row whether its pay is the one named.
      expect(await adds(builder, "guess", pays)).toBe("unknown_column");
      expect(await adds(builder, "greet", "title")).toBe("ok");
      const cost = (
        await owner.call().catalog.addColumn({
          tableId: sites,
          label: "Cost",
          fieldType: "formula",
          formulaSource: `{${pays}}`,
        })
      ).name;
      expect(await adds(builder, "guess", cost)).toBe("unknown_column");
      expect(await adds(owner, "charge", cost)).toBe("ok");
    });

    it("leaves a button's condition as it was under the settings of someone it is kept from", async () => {
      expect(await adds(owner, "pay", pays)).toBe("ok");
      const { when } = button("Pay", pays).button;
      expect(await changes(builder, "pay", button("Pay"))).toBe("ok");
      expect(await kept("pay")).toMatchObject({ label: "Pay", when });
      // Theirs would take its place without a word.
      for (const column of [pays, "title"]) {
        expect(await changes(builder, "pay", button("Pay", column, "3"))).toBe(
          "condition_untold",
        );
      }
      expect(await changes(owner, "pay", button("Pay"))).toBe("ok");
      expect((await kept("pay"))?.when).toBeUndefined();
    });

    it("leaves it so once the field it names is in the trash", async () => {
      await owner.call().catalog.addColumn({
        tableId: sites,
        name: "bonus",
        label: "Bonus",
        fieldType: "text",
      });
      expect(await adds(owner, "grant", "bonus")).toBe("ok");
      await owner
        .call()
        .catalog.deleteColumn({ tableId: sites, name: "bonus" });
      expect(await changes(builder, "grant", button("Give"))).toBe("ok");
      expect(await kept("grant")).toMatchObject({
        label: "Give",
        when: button("Give", "bonus").button.when,
      });
    });

    it("leads no button to what it keeps, by a field worked out otherwise", async () => {
      expect(await adds(owner, "cheer", mood)).toBe("ok");
      expect(await formula(builder, mood, `{${pays}}`)).toBe(
        "field_in_shared_filter",
      );
      expect(await formula(builder, mood, "LOWER({title})")).toBe("ok");
      expect(await formula(owner, mood, `{${pays}}`)).toBe("ok");
      expect(await formula(owner, mood, "UPPER({title})")).toBe("ok");
      // Nor while the button is in the trash: it comes back with its condition.
      await owner
        .call()
        .catalog.deleteColumn({ tableId: sites, name: "cheer" });
      expect(await formula(builder, mood, `{${pays}}`)).toBe(
        "field_in_shared_filter",
      );
    });

    it("keeps an earlier formula out once what it reads comes to follow it, as it waits", async () => {
      // A rule of rows alone, so that every field's past is theirs to read.
      const warden = browser();
      const userId = await signUpProved(warden, db, account("warden"));
      await enrollTotp(warden);
      await madeOn(userId, ["rows.read", "schema.manage"]);
      await madeOn(userId, ["rows.read"], staff);
      await owner.call().catalog.setTableAcl({
        tableId: staff,
        userId,
        rowFilter: {
          conjunction: "and",
          conditions: [{ column: stands, op: "is_not_empty" }],
        },
        columns: [],
      });
      const { name: tone } = await owner.call().catalog.addColumn({
        tableId: sites,
        label: "Tone",
        fieldType: "formula",
        formulaSource: "{title}",
      });
      expect(await formula(owner, tone, "UPPER({title})")).toBe("ok");
      expect(await putBackSettings(warden, tone)).toBe("ok");
      // The rule reads the stand, which the owner makes a formula of the tone.
      const under = await openStep(
        db,
        { userId: ownerId, tableId: sites, source: "web" },
        (tx) => lockColumnPositions(tx, sites),
      );
      const theirs = formula(owner, names.stand, `{${tone}}`);
      await settledOrWaiting(db, theirs);
      const back = putBackSettings(warden, tone);
      await settledOrWaiting(db, back, 2);
      under.release();
      await under.done;
      expect(await Promise.all([theirs, back])).toEqual([
        "ok",
        "field_in_rule",
      ]);
      expect(await formula(owner, names.stand, '"here"')).toBe("ok");
    });

    it("shows no earlier settings of a field that may name what it keeps", async () => {
      const earlier = async (who: TestBrowser, name: string) => {
        const { id } = await db
          .selectFrom("dataColumns")
          .select("id")
          .where("tableId", "=", sites)
          .where("name", "=", name)
          .executeTakeFirstOrThrow();
        return errorCode(who.call().catalog.earlier({ kind: "column", id }));
      };
      // The mood is a formula of the title now: only its past names the pay.
      for (const name of ["pay", mood]) {
        expect(await earlier(builder, name)).toBe("access_denied");
        expect(await earlier(owner, name)).toBe("ok");
      }
      expect(await earlier(builder, "title")).toBe("ok");
    });
  });

  describe("the last change of chosen fields", () => {
    let guest: TestBrowser;
    const follows = (who: TestBrowser, name: string, watch: string[]) =>
      errorCode(
        who.call().catalog.addColumn({
          tableId: sites,
          name,
          label: name,
          fieldType: "last_modified_time",
          config: { watch },
        }),
      );
    /** The titles of the rows someone is told the date of. */
    const dated = async (who: TestBrowser, name: string) => {
      const { rows } = await who
        .call()
        .rows.read({ tableId: sites, limit: 100 });
      return rows
        .filter((row) => row[name] !== null && row[name] !== undefined)
        .map((row) => String(row.title))
        .sort();
    };
    /** Every field there is now, and the salary on some rows or on none. */
    const showAll = async (
      userId: string,
      salaryOn?: ReturnType<typeof north>,
    ) => {
      const others = await db
        .selectFrom("dataColumns")
        .select("name")
        .where("tableId", "=", sites)
        .where("deletedAt", "is", null)
        .where("name", "!=", "salary")
        .execute();
      const read = { access: "read" as const };
      await owner.call().catalog.setTableAcl({
        tableId: sites,
        userId,
        rowFilter: null,
        columns: [
          ...others.map(({ name }) => ({ column: name, ...read })),
          ...(salaryOn ? [{ column: "salary", rows: salaryOn, ...read }] : []),
        ],
      });
    };

    beforeAll(async () => {
      // The guest is shown every field but the salary.
      guest = browser();
      const guestId = await signUpProved(guest, db, account("guest"));
      await enrollTotp(guest);
      await madeOn(guestId, ["rows.read", "schema.manage"]);
      expect(await follows(owner, "raised", ["salary"])).toBe("ok");
      await showAll(guestId);
      await showAll(auditorId, north(names.badge));
      const { rows } = await owner
        .call()
        .rows.read({ tableId: sites, limit: 100 });
      await owner.call().rows.updateMany({
        tableId: sites,
        updates: rows.map((row) => ({
          rowId: row.id,
          values: { salary: `${String(row.salary)}0` },
        })),
      });
    }, 60_000);

    it("is told where the fields it follows are shown, and nowhere else", async () => {
      expect(await dated(owner, "raised")).toEqual(["Alba", "Boris", "Cora"]);
      expect(await dated(auditor, "raised")).toEqual(["Alba"]);
      expect(await dated(guest, "raised")).toEqual([]);
    });

    it("is in no history, which would tell who it is empty for", async () => {
      const [row] = await db
        .selectFrom("auditEvents")
        .select(["recordId", "newValue"])
        .where("tableId", "=", sites)
        .where("action", "=", "update")
        .orderBy("occurredAt", "desc")
        .limit(1)
        .execute();
      // The trail keeps it, for a deleted row to come back with.
      expect(Object.keys(row?.newValue ?? {})).toContain("tableurdb_at_raised");
      const told = async (who: TestBrowser) => {
        const { events } = await who.call().rows.audit({
          tableId: sites,
          recordId: row?.recordId ?? "",
        });
        expect(events.length).toBeGreaterThan(0);
        return JSON.stringify(events);
      };
      for (const who of [owner, guest]) {
        expect(await told(who)).not.toContain("tableurdb_at_");
      }
      expect(await told(owner)).toContain("salary");
      expect(await told(guest)).not.toContain("salary");
    });

    it("shows its earlier settings to whoever sees every field", async () => {
      const { id } = await db
        .selectFrom("dataColumns")
        .select("id")
        .where("tableId", "=", sites)
        .where("name", "=", "raised")
        .executeTakeFirstOrThrow();
      const earlier = (who: TestBrowser) =>
        errorCode(who.call().catalog.earlier({ kind: "column", id }));
      expect(await earlier(guest)).toBe("access_denied");
      expect(await earlier(owner)).toBe("ok");
    });
  });

  it("refuses, when it runs, a conversion asked before the rule was given", async () => {
    const { bus } = recordingBus();
    const job = await enqueueJob(
      { db, bus, log: () => undefined },
      {
        kind: "convert_column",
        userId: clerkId,
        baseId,
        tableId: sites,
        input: { tableId: sites, name: "region", fieldType: "number" },
      },
    );
    const claimed = await claimJob(db, job.id);
    const runners = jobRunners({
      db,
      bus,
      files: new DiskStore(tmpdir()),
      log: () => undefined,
    });
    await expect(
      runners.convert_column({
        job: claimed as JobRow,
        making: unnoted,
        progress: () => Promise.resolve(),
      }),
    ).rejects.toMatchObject({ code: "access_denied" });
    expect((await seen(clerk)).titles).toEqual(["Alba"]);
  });
});
