/**
 * The demo, as the people who sign in to it find it: opened with no
 * second factor to set up first, its rows along their circuit, a field its
 * reader is never shown. An instance in use stays as it is.
 */
import { emptyStore } from "../files/store.test-helpers.js";
import type { Database } from "@tableurdb/db";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
} from "vitest";
import { runAutomation } from "../automations.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { createTestDatabase } from "../test-database.js";
import {
  errorCode,
  plainBrowsers,
  type TestBrowser,
} from "../trpc/caller.test-helpers.js";
import { CORRECTED, SAMPLE_COUNT, sampleStep } from "./content.js";
import { GATE_TTL_MS } from "../settings.js";
import { DEMO_PEOPLE, fillDemo } from "./fill.js";
import {
  CONDITION_COUNT,
  CORRECTED_FINDING,
  conditionStep,
} from "./observations.js";

const PASSWORD = "correct horse battery staple";

describe("a demo", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let owner: TestBrowser;
  let reader: TestBrowser;
  let bases: Awaited<ReturnType<typeof catalog>> = [];
  let samples = "";
  let people = "";
  let conditions = "";
  const signedIn = new Map<string, TestBrowser>();
  /** Each pause the fill asked for, and how long after its start. */
  const waited: Array<{ ms: number; after: number }> = [];
  const browser = plainBrowsers(() => db);

  const catalog = () => owner.call().catalog.list();

  const as = (who: keyof typeof DEMO_PEOPLE): TestBrowser => {
    const found = signedIn.get(who);
    if (!found) throw new Error(`${who} has not signed in`);
    return found;
  };

  const tableOf = (base: string, name: string): string => {
    const id = bases
      .find((item) => item.name === base)
      ?.tables.find((item) => item.name === name)?.id;
    if (!id) throw new Error(`no table ${name} in ${base}`);
    return id;
  };

  /** A table's rows in the order of their first field. */
  const rowsIn = async (who: TestBrowser, base: string, name: string) =>
    (await who.call().rows.read({ tableId: tableOf(base, name), limit: 100 }))
      .rows;

  /** What a field of each row holds, or several, in order. */
  const named = (rows: Array<Record<string, unknown>>, ...fields: string[]) =>
    rows
      .map((row) =>
        fields.length === 1
          ? row[fields[0] ?? ""]
          : fields.map((field) =>
              typeof row[field] === "string" && /^\d+$/.test(row[field])
                ? Number(row[field])
                : row[field],
            ),
      )
      .sort((a, b) => String(a).localeCompare(String(b)));

  const rowNamed = async (
    base: string,
    table: string,
    field: string,
    value: string,
  ): Promise<string> => {
    const rows = await rowsIn(owner, base, table);
    const id = rows.find((row) => row[field] === value)?.id;
    expect([value, typeof id]).toEqual([value, "string"]);
    return String(id);
  };

  const read = async (who: TestBrowser) =>
    (
      await who.call().rows.read({
        tableId: samples,
        sort: [{ column: "code", direction: "asc" }],
        limit: 100,
      })
    ).rows;

  beforeAll(async () => {
    ({ db, close } = await createTestDatabase("demo"));
    const started = Date.now();
    expect(
      await fillDemo(db, PASSWORD, (ms) => {
        waited.push({ ms, after: Date.now() - started });
        return Promise.resolve();
      }),
    ).toBe("filled");
    for (const [who, { email }] of Object.entries(DEMO_PEOPLE)) {
      const person = browser();
      expect(
        await person.call().auth.login({ email, password: PASSWORD }),
      ).toMatchObject({ status: "session" });
      signedIn.set(who, person);
    }
    owner = as("owner");
    reader = as("reader");
    bases = await catalog();
    samples = tableOf("Water quality", "Samples");
    people = tableOf("Clinic observations", "People");
    conditions = tableOf("Clinic observations", "Conditions");
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("opens on its rows, each along the circuit", async () => {
    const rows = await read(owner);
    expect(rows).toHaveLength(SAMPLE_COUNT);
    expect(rows.map((row) => row.tableurdb_status)).toEqual(
      rows.map((_, index) => sampleStep(index)),
    );
    // Every sample has its site, and a site its figures.
    expect(rows.every((row) => row.site !== null)).toBe(true);
    const corrected = rows[CORRECTED.sample];
    expect(Number(corrected?.nitrates)).toBe(CORRECTED.read);
    const { events } = await owner.call().rows.audit({
      tableId: samples,
      recordId: String(corrected?.id),
    });
    expect(events.map((event) => event.reason)).toContain(
      "Typed without its decimal point",
    );
  });

  it("lets its owner work at once, and keeps Administration shut", async () => {
    await owner.call().rows.insert({
      tableId: samples,
      values: { code: "W-0100" },
    });
    await owner.call().catalog.createBase({ name: "Mine" });
    expect(await errorCode(owner.call().admin.audit({}))).toBe("access_denied");
  });

  it("opens on its clinic findings, each along the circuit", async () => {
    const rows = (
      await owner.call().rows.read({
        tableId: conditions,
        sort: [{ column: "code", direction: "asc" }],
        limit: 100,
      })
    ).rows;
    expect(rows).toHaveLength(CONDITION_COUNT);
    expect(rows.map((row) => row.tableurdb_status)).toEqual(
      rows.map((_, index) => conditionStep(index)),
    );
    expect(rows.every((row) => row.visit !== null)).toBe(true);
    const corrected = rows[CORRECTED_FINDING.condition];
    expect(corrected?.finding).toBe(CORRECTED_FINDING.read);
    const { events } = await owner.call().rows.audit({
      tableId: conditions,
      recordId: String(corrected?.id),
    });
    expect(events.map((event) => event.reason)).toContain(
      "Typed as another finding",
    );
  });

  it("never shows its reader who took a sample, nor lets them write", async () => {
    const [seen] = await read(reader);
    const [whole] = await read(owner);
    expect(whole).toHaveProperty("taken_by", "Ada");
    expect(Object.keys(seen ?? {}).sort()).toEqual(
      Object.keys(whole ?? {})
        .filter((name) => name !== "taken_by")
        .sort(),
    );
    expect(
      await errorCode(
        reader.call().rows.insert({ tableId: samples, values: { code: "X" } }),
      ),
    ).toBe("access_denied");
  });

  it("never shows its reader the year a person was born", async () => {
    const seen = (
      await reader.call().rows.read({
        tableId: people,
        sort: [{ column: "code", direction: "asc" }],
        limit: 100,
      })
    ).rows;
    const whole = (
      await owner.call().rows.read({
        tableId: people,
        sort: [{ column: "code", direction: "asc" }],
        limit: 100,
      })
    ).rows;
    expect(whole[0]).toHaveProperty("born");
    expect(Object.keys(seen[0] ?? {}).sort()).toEqual(
      Object.keys(whole[0] ?? {})
        .filter((name) => name !== "born")
        .sort(),
    );
  });

  it("shows its reader the sites of the north and the consultations alone", async () => {
    const sites = await rowsIn(reader, "Water quality", "Sites");
    expect(named(sites, "name")).toEqual([
      "Alder Bridge",
      "Birch Weir",
      "Fern Spring",
    ]);
    const visits = await rowsIn(reader, "Clinic observations", "Visits");
    expect(visits).toHaveLength(11);
    expect(new Set(named(visits, "kind"))).toEqual(new Set(["Consultation"]));
  });

  it("fills nine bases in two workspaces", async () => {
    const bases = await db
      .selectFrom("bases as b")
      .innerJoin("workspaces as w", "w.id", "b.workspaceId")
      .select(["b.name", "w.name as workspace"])
      .where("b.name", "!=", "Mine")
      .orderBy("b.name")
      .execute();
    const of = (workspace: string) =>
      bases.filter((base) => base.workspace === workspace).map((b) => b.name);
    expect(of("Laboratory")).toEqual(["Clinic observations", "Water quality"]);
    expect(of("Operations")).toEqual([
      "CRM",
      "Events",
      "Every field",
      "Hiring",
      "Inventory",
      "Issue tracking",
      "Project management",
    ]);
    expect(bases).toHaveLength(9);
  });

  it("counts what its titles say", async () => {
    const companies = await rowsIn(owner, "CRM", "Companies");
    expect(named(companies, "name", "open_deals")).toEqual([
      ["Acme", 1],
      ["Boreal", 1],
      ["City of Sète", 0],
    ]);
    const projects = await rowsIn(owner, "Project management", "Projects");
    expect(named(projects, "name", "tasks_still_open")).toEqual([
      ["Data migration", 0],
      ["Website redesign", 2],
    ]);
  });

  it("reads every widget of its dashboards", async () => {
    const figures = new Map<string, unknown>();
    for (const base of await owner.call().catalog.list()) {
      const { dashboards } = await owner
        .call()
        .dashboards.list({ baseId: base.id });
      for (const { id: dashboardId } of dashboards) {
        const { widgets } = await owner.call().dashboards.get({ dashboardId });
        // Side by side on the twelve columns, with no hole above the last.
        const filled = widgets.reduce((sum, { w, h }) => sum + w * h, 0);
        const height = Math.max(...widgets.map(({ y, h }) => y + h));
        expect([base.name, filled]).toEqual([base.name, 12 * height]);
        for (const { id: widgetId, title } of widgets) {
          const data = await owner
            .call()
            .dashboards.widgetData({ dashboardId, widgetId });
          if (data.kind === "metric") figures.set(title, Number(data.value));
          if (data.kind === "chart") {
            expect([title, data.categories.length > 0]).toEqual([title, true]);
          }
        }
      }
    }
    expect(Object.fromEntries(figures)).toMatchObject({
      "Products to reorder": 1,
      "Amount of the last deal to close": 12_000,
      "Total amount": 90_000,
      Visits: 32,
      "Hours estimated": 68,
      Records: 6,
    });
  });

  it("runs each of its automations, on a row still open to change", async () => {
    const deps = {
      db,
      bus: recordingBus().bus,
      smtp: {},
      files: emptyStore,
      webOrigin: "https://grid.example.org",
      log: () => undefined,
    };
    const automations = await db
      .selectFrom("automations")
      .selectAll()
      .orderBy("name")
      .execute();
    expect(automations).toHaveLength(13);
    const ran: Array<[string, string, string | undefined]> = [];
    for (const automation of automations) {
      const page = await owner.call().rows.read({
        tableId: automation.tableId,
        limit: 100,
      });
      const open = page.rows.find(
        (row) => !row.tableurdb_status || row.tableurdb_status === "draft",
      );
      const { status, error } = await runAutomation(deps, automation, {
        rowId: String(open?.id),
        depth: 0,
        trigger: "test",
      });
      ran.push([automation.name, status, error]);
    }
    expect(ran.filter(([, status]) => status !== "success")).toEqual([]);
    const told = await db
      .selectFrom("notifications")
      .select("data")
      .where("kind", "=", "automation")
      .execute();
    expect(told.map(({ data }) => data?.message)).toContain(
      "A4 paper ream: 12 left, reorder at 20.",
    );
    const tasks = await rowsIn(owner, "Project management", "Tasks");
    expect(
      named(tasks, "task").filter((task) => String(task).startsWith("Plan ")),
    ).toHaveLength(1);
  });

  it("lets each person do what their role is there to show", async () => {
    const samples = tableOf("Water quality", "Samples");
    await as("editor")
      .call()
      .rows.insert({
        tableId: samples,
        values: { code: "W-0200" },
      });
    const deals = tableOf("CRM", "Deals");
    const inReview = await rowNamed("CRM", "Deals", "title", "Production line");
    await as("commenter").call().rows.addComment({
      tableId: deals,
      rowId: inReview,
      body: "Seen again.",
    });
    for (const who of ["commenter", "validator", "contributor"] as const) {
      expect([
        who,
        await errorCode(
          as(who)
            .call()
            .rows.insert({
              tableId: samples,
              values: { code: "W-0201" },
            }),
        ),
      ]).toEqual([who, "access_denied"]);
    }
    // A shipped circuit names no validator: the demo's do.
    await as("validator").call().rows.transition({
      tableId: deals,
      rowId: inReview,
      transitionKey: "approve",
    });
    await as("contributor")
      .call()
      .rows.insert({
        tableId: tableOf("Events", "Attendees"),
        values: { name: "Ada Byron", email: "ada.byron@example.org" },
      });
    const candidates = {
      tableId: tableOf("Hiring", "Candidates"),
      rowId: await rowNamed("Hiring", "Candidates", "name", "Hugo Petit"),
      transitionKey: "approve_second",
    };
    // Whoever gave the first approval does not give the second.
    expect(await errorCode(owner.call().rows.transition(candidates))).toBe(
      "four_eyes",
    );
    await as("approver").call().rows.transition(candidates);
  });

  it("keeps a correction's reason, and a row taken out", async () => {
    const { rows } = await owner
      .call()
      .rows.trash({ tableId: tableOf("Water quality", "Samples") });
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows[0])).toContain("W-0048 bis");
  });

  it("answers once the application no longer serves the policy of before", () => {
    // Another process keeps a setting it read for GATE_TTL_MS: from the
    // moment the demo set its own, that long has passed or is waited for.
    expect(waited).toHaveLength(1);
    const [{ ms, after } = { ms: -1, after: 0 }] = waited;
    expect(ms).toBeGreaterThanOrEqual(0);
    expect(ms).toBeLessThanOrEqual(GATE_TTL_MS);
    expect(after + ms).toBeGreaterThanOrEqual(GATE_TTL_MS);
  });

  it("starts again as it was left, its passwords too", async () => {
    const before = await owner.call().catalog.list();
    expect(
      await fillDemo(db, "another password, as long", () => {
        throw new Error("a demo kept as it was waits for nothing");
      }),
    ).toBe("kept");
    expect(await owner.call().catalog.list()).toEqual(before);
    const again = browser();
    expect(
      await errorCode(
        again.call().auth.login({
          email: DEMO_PEOPLE.owner.email,
          password: "another password, as long",
        }),
      ),
    ).toBe("invalid_credentials");
  });

  it("never touches an instance that has people of its own", async () => {
    const other = await createTestDatabase("demo_in_use");
    onTestFinished(other.close);
    await other.db
      .insertInto("users")
      .values({ email: "someone@example.org", displayName: "Someone" })
      .execute();
    expect(await fillDemo(other.db, PASSWORD)).toBe("in_use");
    expect(await other.db.selectFrom("bases").select("id").execute()).toEqual(
      [],
    );
  });
});
