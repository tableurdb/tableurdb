/**
 * A rule keeps someone to some rows, or shows them a field on some rows,
 * by what fields hold. Someone it keeps so, who may change fields, does
 * not change how a field it reads is worked out, nor a field that one is
 * worked out from: the rule would follow, and let them past it. Whoever
 * no rule keeps changes it, and the rule then reads the new definition.
 */
import { tmpdir } from "node:os";
import type { Permission } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withAudit } from "../data/audit-context.js";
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
  const names = { zone: "", tag: "", shout: "", badge: "" };

  /** A made role given on one table alone, where a rule then narrows it. */
  async function madeOn(
    userId: string,
    permissions: Permission[],
    admin: TestBrowser,
  ): Promise<void> {
    const role = await admin
      .call()
      .admin.roles.create({ name: `Clerk ${userId}`, permissions });
    await withAudit(
      db,
      { userId: ownerId, tableId: sites, source: "web" },
      (tx) =>
        tx
          .insertInto("attributions")
          .values({
            userId,
            madeRoleId: role.id,
            scope: "table",
            scopeId: sites,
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
    await madeOn(clerkId, asks, bench.admin);
    await owner.call().catalog.setTableAcl({
      tableId: sites,
      userId: clerkId,
      rowFilter: north(names.tag),
      columns: await columns(),
    });
    auditor = browser();
    auditorId = await signUpProved(auditor, db, account("auditor"));
    await enrollTotp(auditor);
    await madeOn(auditorId, asks, bench.admin);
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

  it("refuses to change a formula the rows rule reads, or one it reads through", async () => {
    // Answered, then read: changed, the rule would let every row through.
    const tried = async (answer: Promise<string>) => ({
      answer: await answer,
      titles: (await seen(clerk)).titles,
    });
    const refused = { answer: "field_in_rule", titles: ["Alba"] };
    expect(await tried(formula(clerk, names.tag, '"North"'))).toEqual(refused);
    expect(await tried(formula(clerk, names.zone, '"North"'))).toEqual(refused);
    // Its stored field too, converted: what the formulas read would change.
    expect(
      await tried(
        errorCode(
          clerk.call().catalog.updateColumn({
            tableId: sites,
            name: "region",
            fieldType: "number",
          }),
        ),
      ),
    ).toEqual(refused);
    // Or its options renamed, which rewrites what every row holds.
    expect(
      await tried(
        errorCode(
          clerk.call().catalog.updateColumn({
            tableId: sites,
            name: "region",
            optionRenames: [{ from: "South", to: "North" }],
          }),
        ),
      ),
    ).toEqual(refused);
  });

  it("refuses to change the formula that says where a field is shown", async () => {
    const answer = await formula(auditor, names.badge, '"North"');
    expect({ answer, salaries: (await seen(auditor)).salaries }).toEqual({
      answer: "field_in_rule",
      salaries: ["Alba"],
    });
  });

  it("lets them change what no rule of theirs reads, and how a field is named", async () => {
    expect(await formula(clerk, names.shout, "LOWER({title})")).toBe("ok");
    expect(
      await errorCode(
        clerk.call().catalog.updateColumn({
          tableId: sites,
          name: names.tag,
          label: "Tag of the site",
          description: "Where the site stands",
        }),
      ),
    ).toBe("ok");
    // The clerk's rule reads the badge of no one but the auditor's.
    expect(await formula(clerk, names.badge, "{region}")).toBe("ok");
  });

  it("lets whoever no rule keeps change it, and the rule reads the change", async () => {
    expect(await formula(owner, names.tag, '"North"')).toBe("ok");
    expect((await seen(clerk)).titles).toEqual(["Alba", "Boris", "Cora"]);
    expect(await formula(owner, names.tag, `{${names.zone}}`)).toBe("ok");
    expect((await seen(clerk)).titles).toEqual(["Alba"]);
  });

  it("refuses to put back the earlier formula the rule would follow, to whoever it keeps", async () => {
    // The owner's last change made the tag a formula of the zone again.
    const answer = await putBackSettings(clerk, names.tag);
    expect({ answer, titles: (await seen(clerk)).titles }).toEqual({
      answer: "field_in_rule",
      titles: ["Alba"],
    });
    expect(await putBackSettings(owner, names.tag)).toBe("ok");
    expect((await seen(clerk)).titles).toEqual(["Alba", "Boris", "Cora"]);
    expect(await formula(owner, names.tag, `{${names.zone}}`)).toBe("ok");
  });

  describe("a button's condition", () => {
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

    it("is refused on a field they are not shown on every row, or on what is worked out from it", async () => {
      // Pressed, it would say of any row whether its salary is the one named.
      expect(await adds(auditor, "guess", "salary")).toBe("unknown_column");
      expect(await adds(auditor, "greet", "title")).toBe("ok");
      const cost = (
        await owner.call().catalog.addColumn({
          tableId: sites,
          label: "Cost",
          fieldType: "formula",
          formulaSource: "{salary}",
        })
      ).name;
      expect(await adds(auditor, "guess", cost)).toBe("unknown_column");
      expect(await adds(owner, "charge", cost)).toBe("ok");
    });

    it("stays as it was under the settings of someone it is kept from", async () => {
      expect(await adds(owner, "pay", "salary")).toBe("ok");
      const { when } = button("Pay", "salary").button;
      expect(await changes(auditor, "pay", button("Pay"))).toBe("ok");
      expect(await kept("pay")).toMatchObject({ label: "Pay", when });
      // Theirs would take its place without a word.
      for (const column of ["salary", "title"]) {
        expect(await changes(auditor, "pay", button("Pay", column, "3"))).toBe(
          "condition_untold",
        );
      }
      expect(await changes(owner, "pay", button("Pay"))).toBe("ok");
      expect((await kept("pay"))?.when).toBeUndefined();
    });

    it("stays as it was once the field it names is in the trash", async () => {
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
      expect(await changes(auditor, "grant", button("Give"))).toBe("ok");
      expect(await kept("grant")).toMatchObject({
        label: "Give",
        when: button("Give", "bonus").button.when,
      });
    });

    it("is not led to what is kept from them by a field worked out otherwise", async () => {
      expect(await adds(owner, "cheer", names.shout)).toBe("ok");
      expect(await formula(auditor, names.shout, "{salary}")).toBe(
        "field_in_shared_filter",
      );
      expect(await formula(auditor, names.shout, "UPPER({title})")).toBe("ok");
      expect(await formula(owner, names.shout, "{salary}")).toBe("ok");
      expect(await formula(owner, names.shout, "UPPER({title})")).toBe("ok");
    });

    it("is not read in the earlier settings of the button by someone it is kept from", async () => {
      const { id } = await db
        .selectFrom("dataColumns")
        .select("id")
        .where("tableId", "=", sites)
        .where("name", "=", "pay")
        .executeTakeFirstOrThrow();
      const earlier = (who: TestBrowser) =>
        errorCode(who.call().catalog.earlier({ kind: "column", id }));
      expect(await earlier(auditor)).toBe("access_denied");
      expect(await earlier(owner)).toBe("ok");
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
    const changes = (who: TestBrowser, name: string, watch: string[]) =>
      errorCode(
        who
          .call()
          .catalog.updateColumn({ tableId: sites, name, config: { watch } }),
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
    const stored = async (name: string) =>
      (
        await db
          .selectFrom("dataColumns")
          .select("config")
          .where("tableId", "=", sites)
          .where("name", "=", name)
          .executeTakeFirstOrThrow()
      ).config;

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
      await madeOn(guestId, ["rows.read", "schema.manage"], admin);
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

    it("does not follow a field kept from whoever asks", async () => {
      expect(await follows(guest, "guess", ["salary"])).toBe("unknown_column");
      expect(await follows(guest, "renamed", ["title"])).toBe("ok");
      expect(await changes(guest, "renamed", ["title", "salary"])).toBe(
        "unknown_column",
      );
      expect(await stored("renamed")).toEqual({ watch: ["title"] });
    });

    it("goes on following what they cannot see when they change the rest", async () => {
      expect(await changes(guest, "raised", ["title"])).toBe("ok");
      expect(await stored("raised")).toEqual({ watch: ["title", "salary"] });
      expect(await changes(owner, "raised", ["salary"])).toBe("ok");
      expect(await stored("raised")).toEqual({ watch: ["salary"] });
    });

    it("goes on following a hidden link whose table is in the trash", async () => {
      const crews = await owner.call().catalog.createTable({
        baseId,
        name: "Crews",
        columns: [{ name: "name", label: "Name", fieldType: "text" }],
      });
      const crew = await owner.call().catalog.addRelation({
        tableId: sites,
        label: "Crew",
        kind: "one_to_many",
        targetTableId: crews.id,
      });
      // The guest is shown the fields there were: neither the salary, nor it.
      expect(await follows(owner, "joined", ["title", crew.name])).toBe("ok");
      await owner.call().catalog.deleteTable({ tableId: crews.id });
      expect(await changes(guest, "joined", ["region"])).toBe("ok");
      expect(await stored("joined")).toEqual({ watch: ["region", crew.name] });
      expect(await changes(owner, "joined", ["title"])).toBe("ok");
      expect(await stored("joined")).toEqual({ watch: ["title"] });
    });

    it("is not followed otherwise by whoever a rule keeps by it", async () => {
      expect(await follows(owner, "moved", ["region"])).toBe("ok");
      const acl = {
        tableId: sites,
        userId: clerkId,
        columns: ["title", "region", "moved"].map((column) => ({
          column,
          access: "read" as const,
        })),
      };
      await owner.call().catalog.setTableAcl({
        ...acl,
        rowFilter: {
          conjunction: "and",
          conditions: [{ column: "moved", op: "is_not_empty" }],
        },
      });
      expect((await seen(clerk)).titles).toEqual([]);
      expect(await changes(clerk, "moved", ["title"])).toBe("field_in_rule");
      expect(await changes(owner, "moved", ["title"])).toBe("ok");
      await owner
        .call()
        .catalog.setTableAcl({ ...acl, rowFilter: north(names.tag) });
    });

    it("does not lead a button to what is kept from whoever changes it", async () => {
      expect(await follows(owner, "touched", ["title"])).toBe("ok");
      const go = {
        label: "Go",
        action: "run_automation" as const,
        when: {
          conjunction: "and" as const,
          conditions: [{ column: "touched", op: "is_not_empty" as const }],
        },
      };
      await owner.call().catalog.addColumn({
        tableId: sites,
        name: "go",
        label: "Go",
        fieldType: "button",
        config: { button: go },
      });
      await showAll(auditorId, north(names.badge));
      // It would act on the rows whose salary changed, read by them or not.
      expect(await changes(auditor, "touched", ["salary"])).toBe(
        "field_in_shared_filter",
      );
      expect(await changes(auditor, "touched", ["region"])).toBe("ok");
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

  it("keeps the earlier formulas of a field from someone a field is hidden from", async () => {
    const { name, id } = await owner.call().catalog.addColumn({
      tableId: sites,
      label: "Net",
      fieldType: "formula",
      formulaSource: "{salary}",
    });
    // Now a formula of what they read: only its past names the salary.
    expect(await formula(owner, name, "{title}")).toBe("ok");
    const earlier = (who: TestBrowser, columnId: string) =>
      errorCode(who.call().catalog.earlier({ kind: "column", id: columnId }));
    expect(await earlier(auditor, id)).toBe("access_denied");
    expect(await earlier(owner, id)).toBe("ok");
    const { id: title } = await db
      .selectFrom("dataColumns")
      .select("id")
      .where("tableId", "=", sites)
      .where("name", "=", "title")
      .executeTakeFirstOrThrow();
    expect(await earlier(auditor, title)).toBe("ok");
  });

  it("refuses, when it runs, a conversion the rule would follow", async () => {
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
    ).rejects.toMatchObject({ code: "field_in_rule" });
    expect((await seen(clerk)).titles).toEqual(["Alba"]);
  });
});
