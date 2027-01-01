/**
 * A member limited to some shared views (ADR 0211, 0215): every way in
 * reads and writes only what those views show, the views themselves are
 * not theirs to change, and only who manages the members changes what one
 * lets out.
 */
import { randomBytes } from "node:crypto";
import cookie from "@fastify/cookie";
import { takingOut } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadBindings } from "../auth/access.js";
import { sqlArray } from "../auth/delegated.js";
import { keyRing } from "../auth/key-ring.js";
import { createSession, SESSION_COOKIE } from "../auth/session.js";
import { createApiToken } from "../auth/tokens.js";
import { withAudit } from "../data/audit-context.js";
import { effectiveAccess } from "../admin-access.js";
import { listTableAcls, readerEngines, setTableAcl } from "../data/acl.js";
import {
  calendarFeedDocument,
  renewCalendarFeed,
} from "../data/calendar-feeds.js";
import { assertAutomation } from "../automations.js";
import { readViewPrint } from "../data/view-print.js";
import { widgetData } from "../data/dashboards.js";
import { splitBaseRole, grantMember } from "../data/members.js";
import { addRelation } from "../data/relations.js";
import { insertBase, insertTable } from "../data/schema-ops.js";
import { giveOnTableOnly } from "../data/sharing.test-helpers.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { registerRestApi } from "../rest-api.js";
import { writeSettings } from "../settings.js";
import { createTestDatabase } from "../test-database.js";
import { errorCode, plainBrowsers } from "./caller.test-helpers.js";

const suffix = randomBytes(6).toString("hex");
const today = new Date().toISOString().slice(0, 10);

/** Stands for the owner's own session where a helper takes a token. */
const OWNER_SESSION = "session";

describe("a member limited to some views", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let rest: FastifyInstance | undefined;
  const browsers = plainBrowsers(() => db);
  const page = browsers();
  // The owner, signed in: who manages the members, as a person.
  const signedIn = browsers();
  let owner = "";
  let nina = "";
  let ed = "";
  let ownerToken = "";
  let ninaToken = "";
  let edToken = "";
  let baseId = "";
  let tableId = "";
  let northId = "";
  let adaId = "";
  let bobId = "";

  const as = (token: string) => page.call({ authorization: `Bearer ${token}` });
  const names = (rows: ReadonlyArray<Record<string, unknown>>) =>
    rows.map((row) => row.name).sort();

  const ofTeam = (team: string) => ({
    conjunction: "and" as const,
    conditions: [{ column: "team", op: "is" as const, value: team }],
  });
  /** A shared view, its settings written as they are given. */
  const sharedView = (
    name: string,
    config: Record<string, unknown>,
    viewType: "grid" | "calendar" | "form" = "grid",
  ) =>
    withAudit(
      db,
      { userId: owner, tableId, source: "web" },
      async (tx) =>
        (
          await tx
            .insertInto("views")
            .values({
              tableId,
              name,
              viewType,
              position: 1,
              ownerId: null,
              config,
            })
            .returning("id")
            .executeTakeFirstOrThrow()
        ).id,
    );
  const limitNina = (viewIds: string[] | null) =>
    setTableAcl(db, owner, {
      tableId,
      userId: nina,
      rowFilter: null,
      columns: [],
      viewIds,
    });
  const listed = async () =>
    (await listTableAcls(db, tableId)).find(
      (rule) => "userId" in rule && rule.userId === nina,
    )?.viewIds;
  const read = async (viewId?: string) =>
    names(
      (await as(ninaToken).rows.read({ tableId, viewId, limit: 100 })).rows,
    );

  beforeAll(async () => {
    const created = await createTestDatabase("view_allowance");
    db = created.db;
    close = created.close;
    owner = (
      await db
        .insertInto("users")
        .values({ email: `owner-${suffix}@example.org`, displayName: "Owner" })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    nina = (
      await db
        .insertInto("users")
        .values({ email: `nina-${suffix}@example.org`, displayName: "Nina" })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    ed = (
      await db
        .insertInto("users")
        .values({ email: `ed-${suffix}@example.org`, displayName: "Ed" })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    edToken = (await createApiToken(db, ed, "ed", { days: 1 })).token;
    ownerToken = (await createApiToken(db, owner, "owner", { days: 1 })).token;
    signedIn.jar[SESSION_COOKIE] = (await createSession(db, owner)).token;
    ninaToken = (await createApiToken(db, nina, "nina", { days: 1 })).token;
    await writeSettings(db, owner, { mfaScope: "admins" });
    baseId = (await insertBase(db, owner, { name: "Ward" })).id;
    tableId = (
      await insertTable(db, owner, {
        baseId,
        name: "Patients",
        columns: [
          { name: "name", label: "Name", fieldType: "text" },
          { name: "team", label: "Team", fieldType: "text" },
          { name: "diagnosis", label: "Diagnosis", fieldType: "text" },
          { name: "seen", label: "Seen", fieldType: "date" },
        ],
      })
    ).id;
    for (const [name, userId] of [
      ["nina", nina],
      ["ed", ed],
    ] as const) {
      await grantMember(db, owner, {
        baseId,
        email: `${name}-${suffix}@example.org`,
        role: "editor",
      });
      await splitBaseRole(db, owner, { baseId, userId });
    }
    northId = await sharedView("North", {
      filter: ofTeam("North"),
      hiddenFields: ["diagnosis"],
    });
    await limitNina([northId]);
    const made = await as(ownerToken).rows.insertMany({
      tableId,
      rows: [
        { name: "Ada", team: "North", diagnosis: "a", seen: today },
        { name: "Bob", team: "South", diagnosis: "b", seen: today },
      ],
    });
    [adaId = "", bobId = ""] = made.ids;
    rest = Fastify();
    await rest.register(cookie);
    registerRestApi(rest, {
      db,
      bus: recordingBus().bus,
      publicUrl: "https://grid.example.org",
      keys: keyRing(randomBytes(32)),
      notify: () => Promise.resolve(),
    });
    await rest.ready();
  });

  afterAll(async () => {
    await rest?.close();
    await close?.();
  });

  it("reads what the view shows, whichever view or none is named", async () => {
    const all = await as(ownerToken).rows.read({ tableId, limit: 100 });
    expect(names(all.rows)).toEqual(["Ada", "Bob"]);
    expect(all.rows[0]).toHaveProperty("diagnosis");

    const open = await as(ninaToken).rows.read({ tableId, limit: 100 });
    expect(names(open.rows)).toEqual(["Ada"]);
    expect(open.rows[0]).not.toHaveProperty("diagnosis");

    const grid = await as(ownerToken).catalog.views({ tableId });
    const other = grid.views.find((view) => view.name !== "North");
    expect(other).toBeDefined();
    const listed = await as(ninaToken).catalog.views({ tableId });
    expect(listed.views.map((view) => view.name)).toEqual(["North"]);
    // Which says whose settings are stored: none of hers, on a shared view.
    expect([grid.bound, listed.bound]).toEqual([false, true]);
    for (const asked of [
      { viewId: other?.id },
      { viewId: northId, ignoreViewFilter: true },
    ]) {
      const read = await as(ninaToken).rows.read({
        tableId,
        limit: 100,
        ...asked,
      });
      expect(names(read.rows)).toEqual(["Ada"]);
    }
  });

  it("gives no more of them behind a figure, whichever view it reads", async () => {
    const other = await sharedView("South", { filter: ofTeam("South") });
    const behind = (viewId: string, shown?: string) =>
      as(ninaToken)
        .rows.read({ tableId, viewId: shown, limit: 100, behind: { viewId } })
        .then(({ rows }) => names(rows));
    for (const shown of [undefined, northId]) {
      expect(await behind(northId, shown)).toEqual(["Ada"]);
      // One she is not shown: what it keeps, among her own rows.
      expect(await behind(other, shown)).toEqual([]);
    }
    // Shown both, each figure is of its own view, and in the other one of
    // what the two keep.
    await limitNina([northId, other]);
    expect(await read()).toEqual(["Ada", "Bob"]);
    expect(await behind(northId)).toEqual(["Ada"]);
    expect(await behind(other)).toEqual(["Bob"]);
    expect(await behind(other, other)).toEqual(["Bob"]);
    expect(await behind(other, northId)).toEqual([]);
    await limitNina([northId]);
    await withAudit(db, { userId: owner, tableId, source: "web" }, (tx) =>
      tx.deleteFrom("views").where("id", "=", other).execute(),
    );
  });

  it("finds no other row by its id, in the app or by the API", async () => {
    const got = await as(ninaToken).rows.get({
      tableId,
      rowIds: [adaId, bobId],
    });
    expect(names(got.rows)).toEqual(["Ada"]);
    expect(got.rows[0]).not.toHaveProperty("diagnosis");
    // Nor where it stands among those she reads: it is said to be nowhere,
    // as is a row that never was.
    const placed = async (rowId: string) =>
      (await as(ninaToken).rows.place({ tableId, rowId })).before;
    expect(await placed(adaId)).toBe(0);
    expect(await placed(bobId)).toBeNull();
    expect(await placed("0190a1b2-0000-7000-8000-000000000001")).toBeNull();
    expect(await placed("no identifier")).toBeNull();
    // Nor among those a read is kept to.
    const among = async (...rowIds: string[]) => {
      const read = { tableId, limit: 100, rowIds };
      const { rows, total } = await as(ninaToken).rows.read(read);
      return [names(rows), total];
    };
    expect(await among(bobId, adaId, "no identifier")).toEqual([["Ada"], 1]);
    expect(await among(bobId)).toEqual([[], 0]);

    const headers = { authorization: `Bearer ${ninaToken}` };
    const bob = await rest?.inject({
      method: "GET",
      url: `/api/v1/tables/${tableId}/records/${bobId}`,
      headers,
    });
    expect(bob?.statusCode).toBe(404);
    const ada = await rest?.inject({
      method: "GET",
      url: `/api/v1/tables/${tableId}/records/${adaId}`,
      headers,
    });
    expect(ada?.statusCode).toBe(200);
    const shown = ada?.json<{ fields: Record<string, unknown> }>().fields ?? {};
    expect(Object.keys(shown).map((key) => key.toLowerCase())).not.toContain(
      "diagnosis",
    );
    const list = await rest?.inject({
      method: "GET",
      url: `/api/v1/tables/${tableId}/records`,
      headers,
    });
    expect(
      list
        ?.json<{ records: { id: string }[] }>()
        .records.map((record) => record.id),
    ).toEqual([adaId]);
  });

  it("writes only rows the view shows, and keeps them there", async () => {
    expect(
      await errorCode(
        as(ninaToken).rows.updateMany({
          tableId,
          updates: [{ rowId: bobId, values: { name: "Robert" } }],
        }),
      ),
    ).toBe("access_denied");
    expect(
      await errorCode(
        as(ninaToken).rows.updateMany({
          tableId,
          updates: [{ rowId: adaId, values: { team: "South" } }],
        }),
      ),
    ).toBe("row_outside_rule");
    expect(
      await errorCode(
        as(ninaToken).rows.updateMany({
          tableId,
          updates: [{ rowId: adaId, values: { diagnosis: "c" } }],
        }),
      ),
    ).toBe("access_denied");
    expect(
      await errorCode(
        as(ninaToken).rows.deleteMany({ tableId, rowIds: [bobId] }),
      ),
    ).toBe("access_denied");
    expect(
      await errorCode(
        as(ninaToken).rows.updateMany({
          tableId,
          updates: [{ rowId: adaId, values: { name: "Ada North" } }],
        }),
      ),
    ).toBe("ok");
  });

  it("leaves the shared views to others, and her own to her", async () => {
    expect(
      await errorCode(
        as(ninaToken).catalog.updateView({
          viewId: northId,
          config: { filter: { conjunction: "and", conditions: [] } },
        }),
      ),
    ).toBe("access_denied");
    expect(
      await errorCode(as(ninaToken).catalog.deleteView({ viewId: northId })),
    ).toBe("access_denied");
    expect(
      await errorCode(
        as(ninaToken).catalog.createView({
          tableId,
          name: "Everyone",
          viewType: "grid",
        }),
      ),
    ).toBe("access_denied");
    const mine = await as(ninaToken).catalog.createView({
      tableId,
      name: "Mine",
      viewType: "grid",
      personal: true,
    });
    const read = await as(ninaToken).rows.read({
      tableId,
      viewId: mine.id,
      limit: 100,
    });
    expect(names(read.rows)).toEqual(["Ada North"]);
    const copy = await as(ninaToken).catalog.duplicateView({ viewId: northId });
    const views = await as(ownerToken).catalog.views({ tableId });
    expect(views.views.some((view) => view.id === copy.id)).toBe(false);
    // What she sorted on the shared view is kept on her copy.
    const sort = [{ column: "name", direction: "desc" as const }];
    const kept = await as(ninaToken).catalog.updateView({
      viewId: copy.id,
      patch: { sort },
    });
    expect(kept.config).toMatchObject({ sort });
  });

  it("tells nothing of a view left out of her list, by a copy, a link or a calendar's address", async () => {
    const told = { filter: ofTeam("South"), description: "For the board" };
    const [grid, form, calendar] = await Promise.all([
      sharedView("Dossier", told),
      sharedView("Dossier form", { form: { title: "Dossier" } }, "form"),
      sharedView("Dossier days", { ...told, startColumn: "seen" }, "calendar"),
    ]);
    const ids = { grid, form, calendar };
    // Signed in: a token makes no link, and is told so before anything else.
    const herself = browsers();
    herself.jar[SESSION_COOKIE] = (await createSession(db, nina)).token;
    const { catalog } = herself.call();
    const invented = "00000000-0000-4000-8000-000000000000";
    const asks = (viewId: string) => ({
      copy: () => catalog.duplicateView({ viewId }),
      rename: () => catalog.updateView({ viewId, name: "Mine" }),
      remove: () => catalog.deleteView({ viewId }),
      links: () => catalog.shares({ viewId }),
      link: () => catalog.createShare({ viewId }),
      rowLink: () => catalog.createRowShare({ viewId, rowId: adaId }),
      answers: () => catalog.formAnswers({ viewId }),
      feed: () => catalog.calendarFeed({ viewId }),
      address: () => catalog.renewCalendarFeed({ viewId }),
      said: () => catalog.changeCalendarFeed({ viewId, says: [] }),
    });
    const answered = async (viewId: string) => {
      const codes: Record<string, string> = {};
      for (const [name, ask] of Object.entries(asks(viewId))) {
        codes[name] = await errorCode(ask());
      }
      return codes;
    };
    const absent = await answered(invented);
    expect(new Set(Object.values(absent))).toEqual(new Set(["unknown_view"]));
    for (const [kind, viewId] of Object.entries(ids)) {
      expect({ kind, ...(await answered(viewId)) }).toEqual({
        kind,
        ...absent,
      });
    }
    // Nor by an automation of hers: the form its links open, the answers it
    // starts on.
    const table = await db
      .selectFrom("dataTables")
      .selectAll()
      .where("id", "=", tableId)
      .executeTakeFirstOrThrow();
    const automated = async (author: string, viewId: string) => {
      const links = { type: "make_link" as const, viewId };
      const submitted = { type: "form_submitted" as const, viewId };
      const added = { type: "row_created" as const };
      const gone = { type: "delete_record" as const };
      return [
        await errorCode(
          assertAutomation(
            db,
            table,
            { trigger: added, actions: [links] },
            author,
          ),
        ),
        await errorCode(
          assertAutomation(
            db,
            table,
            { trigger: submitted, actions: [gone] },
            author,
          ),
        ),
      ];
    };
    for (const viewId of [form, invented]) {
      expect(await automated(nina, viewId)).toEqual([
        "unknown_view",
        "unknown_view",
      ]);
    }
    expect(await automated(owner, form)).toEqual(["form_asks_all", "ok"]);
    // An address made while the view was on her list tells no more of it.
    await limitNina([northId, calendar]);
    const address = await renewCalendarFeed(db, nina, calendar);
    const document = () =>
      calendarFeedDocument(db, address, "https://grid.example.org");
    expect(await document()).toContain("Dossier");
    await limitNina([northId]);
    expect(await document()).toBeNull();
    expect(
      await errorCode(catalog.revokeCalendarFeed({ viewId: calendar })),
    ).toBe("ok");
    // The ones on her list are hers to copy.
    expect(await errorCode(catalog.duplicateView({ viewId: northId }))).toBe(
      "ok",
    );
  });

  it("offers from the trash a view of her own, and no shared one", async () => {
    const shared = await sharedView("Gone", {});
    await as(ownerToken).catalog.deleteView({ viewId: shared });
    const own = await as(ninaToken).catalog.createView({
      tableId,
      name: "Hers",
      viewType: "grid",
      personal: true,
    });
    await as(ninaToken).catalog.deleteView({ viewId: own.id });
    const offered = async (token: string) =>
      (await as(token).catalog.trash({ baseId })).items.map(({ name }) => name);
    expect(await offered(ownerToken)).toEqual(["Gone"]);
    expect(await offered(ninaToken)).toEqual(["Hers"]);
    // What is offered comes back, and what is not is refused.
    const restored = (token: string, id: string) =>
      errorCode(as(token).catalog.restore({ kind: "view", id }));
    expect(await restored(ninaToken, shared)).toBe("access_denied");
    expect(await restored(ninaToken, own.id)).toBe("ok");
  });

  it("opens a view that hides the field it filters by, on every way in", async () => {
    const config = { hiddenFields: ["team"], startColumn: "seen" };
    const [north, south] = [
      await sharedView(
        "North, no team",
        { ...config, filter: ofTeam("North") },
        "calendar",
      ),
      await sharedView(
        "South, no team",
        { ...config, filter: ofTeam("South") },
        "calendar",
      ),
    ];
    await limitNina([north, south]);
    expect(await read()).toEqual(["Ada North", "Bob"]);
    expect(await read(north)).toEqual(["Ada North"]);
    expect(await read(south)).toEqual(["Bob"]);
    const page = await as(ninaToken).rows.read({
      tableId,
      viewId: north,
      limit: 100,
      withTotal: true,
    });
    expect(page.total).toBe(1);
    expect(page.rows[0]).not.toHaveProperty("team");
    // Kept to what the field holds, the rows are the view's own: nothing to
    // say of it.
    expect(page.hiddenReading).toBeUndefined();

    const counted = await as(ninaToken).rows.aggregate({
      tableId,
      viewId: south,
      items: [{ column: "name", fn: "count_filled" }],
    });
    expect(counted.values.map(Number)).toEqual([1]);
    // Nor by setting its filter aside, stack by stack or not.
    const aside = {
      tableId,
      viewId: south,
      ignoreViewFilter: true,
      items: [{ column: "name", fn: "count_filled" as const }],
    };
    const whole = await as(ninaToken).rows.aggregate(aside);
    expect(whole.values.map(Number)).toEqual([2]);
    const stacked = await as(ninaToken).rows.aggregate({
      ...aside,
      by: [{ column: "name", direction: "asc" }],
    });
    expect(stacked.groups.map(({ keys }) => keys[0]).sort()).toEqual([
      "Ada North",
      "Bob",
    ]);
    // The field it hides reads empty, and its values make one group.
    const hidden = await as(ninaToken).rows.aggregate({
      ...aside,
      by: [{ column: "team", direction: "asc" }],
    });
    expect(hidden.groups).toEqual([{ keys: [null], values: [2] }]);

    const bindings = await loadBindings(db, nina);
    const { engineOf } = await readerEngines(db, [tableId], {
      userId: nina,
      bindings: takingOut(bindings),
    });
    const printed = await readViewPrint(db, engineOf(tableId), nina, {
      viewId: north,
    });
    expect(names(printed.rows)).toEqual(["Ada North"]);
    // What the page itself holds is its reader's: it says nothing of a
    // field hidden from them.
    const guess = await readViewPrint(db, engineOf(tableId), nina, {
      viewId: north,
      settings: { rows: { filter: ofTeam("South") } },
    });
    expect(guess.rows).toEqual([]);

    const list = await rest?.inject({
      method: "GET",
      url: `/api/v1/tables/${tableId}/records?view=${south}`,
      headers: { authorization: `Bearer ${ninaToken}` },
    });
    expect(
      list
        ?.json<{ records: { id: string }[] }>()
        .records.map((record) => record.id),
    ).toEqual([bobId]);

    const feed = await calendarFeedDocument(
      db,
      await renewCalendarFeed(db, nina, north),
      "https://grid.example.org",
    );
    expect(feed?.match(/SUMMARY:.*/g)?.map((line) => line.trim())).toEqual([
      "SUMMARY:Ada North",
    ]);

    const board = await as(ownerToken).dashboards.create({
      baseId,
      name: "Counts",
    });
    const widget = await as(ownerToken).dashboards.upsertWidget({
      dashboardId: board.id,
      title: "South",
      kind: "metric",
      config: { tableId, viewId: south, column: "name", fn: "count_filled" },
    });
    expect(
      await widgetData(
        { db },
        {
          widget: await db
            .selectFrom("dashboardWidgets")
            .selectAll()
            .where("id", "=", widget.id)
            .executeTakeFirstOrThrow(),
          userId: nina,
          bindings,
          canReadTable: () => true,
          timeZone: "UTC",
        },
      ),
    ).toMatchObject({ kind: "metric", value: 1 });

    const visits = (
      await insertTable(db, owner, {
        baseId,
        name: "Visits",
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      })
    ).id;
    await giveOnTableOnly(db, owner, visits, nina, "editor");
    await addRelation(db, owner, {
      tableId: visits,
      name: "patient",
      label: "Patient",
      kind: "many_to_many",
      targetTableId: tableId,
    });
    await as(ownerToken).catalog.updateColumn({
      tableId: visits,
      name: "patient",
      config: { selectFrom: { view: south } },
    });
    const offered = await as(ninaToken).rows.linkCandidates({
      tableId: visits,
      column: "patient",
    });
    expect(offered.rows.map((row) => row.id)).toEqual([bobId]);
    const { ids } = await as(ninaToken).rows.insertMany({
      tableId: visits,
      rows: [{ title: "Monday" }],
    });
    const link = (targetId: string) =>
      errorCode(
        as(ninaToken).rows.setLinks({
          tableId: visits,
          rowId: ids[0] ?? "",
          column: "patient",
          targetIds: [targetId],
        }),
      );
    expect(await link(adaId)).toBe("link_outside_selection");
    expect(await link(bobId)).toBe("ok");
  });

  it("closes a view that does not read alone, never the others", async () => {
    const blank = await sharedView("Blank", { filter: ofTeam("") });
    const gone = await sharedView("Gone", {
      filter: {
        conjunction: "and",
        conditions: [{ column: "tableurdb_removed", op: "is", value: "x" }],
      },
    });
    const unread = await sharedView("Unread", { filter: "nonsense" });
    const unsaid = await sharedView("Unsaid", { hiddenFields: "nonsense" });
    for (const closed of [blank, gone, unread, unsaid]) {
      await limitNina([closed]);
      expect(await read()).toEqual([]);
      await limitNina([northId, closed]);
      expect(await read()).toEqual(["Ada North"]);
    }
    const emptied = await sharedView("Emptied", {
      filter: {
        conjunction: "and",
        conditions: [{ conjunction: "or", conditions: [] }],
      },
    });
    await limitNina([emptied]);
    expect(await read()).toEqual(["Ada North", "Bob"]);
    expect(await read(emptied)).toEqual(["Ada North", "Bob"]);
  });

  it("limits nobody to a form, which shows no row", async () => {
    const form = await sharedView(
      "Intake",
      { form: { fields: [{ column: "name" }] } },
      "form",
    );
    expect(await errorCode(limitNina([form]))).toBe("invalid_view");
    // One a list named before forms were refused opens nothing.
    await limitNina([northId]);
    await withAudit(db, { userId: owner, source: "web" }, (tx) =>
      tx
        .updateTable("attributions")
        .set({ viewIds: sqlArray([form], "uuid") })
        .where("userId", "=", nina)
        .where("scopeId", "=", tableId)
        .execute(),
    );
    expect(await read()).toEqual([]);
    await limitNina([form, northId]);
    expect(await listed()).toEqual([northId]);
  });

  it("keeps in a list the view that waits in the trash, and says no word of the views unasked", async () => {
    const later = await sharedView("Later", { filter: ofTeam("South") });
    await limitNina([northId, later]);
    await signedIn.call().catalog.deleteView({ viewId: later });
    expect(await read()).toEqual(["Ada North"]);
    await limitNina([northId, later]);
    expect(await listed()).toEqual([northId, later]);
    await setTableAcl(db, owner, {
      tableId,
      userId: nina,
      rowFilter: null,
      columns: [],
    });
    expect(await listed()).toEqual([northId, later]);
    await signedIn.call().catalog.restore({ kind: "view", id: later });
    expect(await read()).toEqual(["Ada North", "Bob"]);

    await limitNina([northId]);
    await as(ownerToken).catalog.deleteView({ viewId: later });
    expect(await errorCode(limitNina([northId, later]))).toBe("invalid_view");
  });

  it("is changed in what it lets out by who manages the members alone", async () => {
    const limit = await sharedView("Limit", { filter: ofTeam("North") });
    const free = await sharedView("Free", { filter: ofTeam("North") });
    await limitNina([limit]);
    const caller = (token: string) =>
      token === OWNER_SESSION ? signedIn.call() : as(token);
    const change = (
      token: string,
      viewId: string,
      config: Record<string, unknown>,
    ) => errorCode(caller(token).catalog.updateView({ viewId, config }));
    const wider = { filter: ofTeam("South") };
    for (const config of [
      wider,
      {},
      { filter: ofTeam("North"), filtersDisabled: true },
      { filter: ofTeam("North"), hiddenFields: ["name"] },
    ]) {
      expect(await change(edToken, limit, config)).toBe("view_limits");
    }
    expect(await read()).toEqual(["Ada North"]);
    expect(
      await change(edToken, limit, {
        filter: ofTeam("North"),
        sort: [{ column: "name", direction: "asc" }],
      }),
    ).toBe("ok");
    expect(await change(edToken, free, wider)).toBe("ok");
    const remove = (token: string, viewId: string) =>
      errorCode(caller(token).catalog.deleteView({ viewId }));
    const restore = (token: string, id: string) =>
      errorCode(caller(token).catalog.restore({ kind: "view", id }));
    expect(await remove(edToken, limit)).toBe("view_limits");
    expect(await remove(edToken, free)).toBe("ok");
    expect(await restore(edToken, free)).toBe("ok");
    // A token never changes a member's rule, whoever made it (ADR 0151).
    expect(await remove(ownerToken, limit)).toBe("view_limits");
    expect(await remove(OWNER_SESSION, limit)).toBe("ok");
    // The trash offers it to whoever may bring it back.
    const offered = async (token: string) =>
      (await caller(token).catalog.trash({ baseId })).items.map(({ id }) => id);
    expect(await offered(edToken)).not.toContain(limit);
    expect(await offered(ownerToken)).not.toContain(limit);
    expect(await offered(OWNER_SESSION)).toContain(limit);
    expect(await restore(edToken, limit)).toBe("view_limits");
    expect(await restore(ownerToken, limit)).toBe("view_limits");
    expect(await restore(OWNER_SESSION, limit)).toBe("ok");
    expect(await change(ownerToken, limit, wider)).toBe("view_limits");
    expect(await read()).toEqual(["Ada North"]);
    expect(await change(OWNER_SESSION, limit, wider)).toBe("ok");
    expect(await read()).toEqual(["Bob"]);
    // Put back as it was, by the same rule.
    const earlier = { kind: "view" as const, id: limit };
    const { events } = await signedIn.call().catalog.earlier(earlier);
    const eventId = events[0]?.id ?? "";
    const { views } = await signedIn.call().catalog.views({ tableId });
    const seen = { config: views.find((view) => view.id === limit)?.config };
    const revert = (token: string) =>
      errorCode(
        caller(token).catalog.revert({
          ...earlier,
          eventId,
          field: "config",
          seen,
        }),
      );
    expect(await revert(ownerToken)).toBe("view_limits");
    expect(await read()).toEqual(["Bob"]);
    expect(await revert(OWNER_SESSION)).toBe("ok");
    expect(await read()).toEqual(["Ada North"]);
  });

  it("keeps, on a kanban made by its name alone, the first list its maker reads", async () => {
    const list = (name: string, label: string) => ({
      name,
      label,
      fieldType: "single_select" as const,
      options: ["Open", "Closed"],
    });
    const lists = await as(ownerToken).catalog.createTable({
      baseId,
      name: "Beds",
      columns: [list("ward", "Ward"), list("state", "State")],
    });
    await giveOnTableOnly(db, owner, lists.id, nina, "editor");
    await setTableAcl(db, owner, {
      tableId: lists.id,
      userId: nina,
      rowFilter: null,
      columns: [
        { column: "ward", access: "hide" },
        { column: "state", access: "write" },
      ],
    });
    const made = async (token: string) => {
      const view = await as(token).catalog.createView({
        tableId: lists.id,
        name: "Board",
        viewType: "kanban",
        personal: true,
      });
      return view.config;
    };
    expect(await made(ownerToken)).toEqual({ stackColumn: "ward" });
    expect(await made(ninaToken)).toEqual({ stackColumn: "state" });
  });

  it("keeps, on a list made by its name alone, the first link its maker reads", async () => {
    const parts = await as(ownerToken).catalog.createTable({
      baseId,
      name: "Steps",
      columns: [{ name: "title", label: "Title", fieldType: "text" }],
    });
    const made = async (token: string) =>
      (
        await as(token).catalog.createView({
          tableId: parts.id,
          name: "Plan",
          viewType: "list",
          personal: true,
        })
      ).config;
    // None yet: it nests by the first one the table gets.
    expect(await made(ownerToken)).toEqual({});
    for (const [name, label] of [
      ["part_of", "Part of"],
      ["follows", "Comes after"],
    ] as const) {
      await as(ownerToken).catalog.addRelation({
        tableId: parts.id,
        targetTableId: parts.id,
        name,
        label,
        kind: "one_to_many",
      });
    }
    await giveOnTableOnly(db, owner, parts.id, nina, "editor");
    await setTableAcl(db, owner, {
      tableId: parts.id,
      userId: nina,
      rowFilter: null,
      columns: [
        { column: "part_of", access: "hide" },
        { column: "follows", access: "write" },
      ],
    });
    expect(await made(ownerToken)).toEqual({ parentColumn: "part_of" });
    expect(await made(ninaToken)).toEqual({ parentColumn: "follows" });
  });

  it("has a list nobody chose a link for keep the first once it is deleted, and its copy", async () => {
    const { catalog } = as(ownerToken);
    const tasks = await catalog.createTable({
      baseId,
      name: "Errands",
      columns: [{ name: "title", label: "Title", fieldType: "text" }],
    });
    // Made before its table has a link: it names none.
    const before = await catalog.createView({
      tableId: tasks.id,
      name: "Before",
      viewType: "list",
    });
    const link = (name: string) =>
      catalog.addRelation({
        tableId: tasks.id,
        targetTableId: tasks.id,
        name,
        kind: "one_to_many",
      });
    const first = await link("part_of");
    await link("follows");
    const copy = await catalog.duplicateView({
      viewId: before.id,
      name: "Its copy",
    });
    const configs = async () => {
      const { views } = await catalog.views({ tableId: tasks.id });
      return [before.id, copy.id].map(
        (id) => views.find((view) => view.id === id)?.config,
      );
    };
    const drop = (name: string) =>
      catalog.deleteColumn({ tableId: tasks.id, name });
    // Another than the first says nothing of them.
    await drop("follows");
    expect(await configs()).toEqual([{}, {}]);
    await link("comes_after");
    await drop("part_of");
    expect(await configs()).toEqual([
      { parentColumn: "" },
      { parentColumn: "" },
    ]);
    await catalog.restore({ kind: "column", id: first.id });
    expect(await configs()).toEqual([
      { parentColumn: "part_of" },
      { parentColumn: "part_of" },
    ]);
  });

  it("is said where an administrator reads what someone reaches", async () => {
    await limitNina([northId]);
    const access = await effectiveAccess(db, { userId: nina, baseId });
    const patients = access.tables.find((table) => table.tableId === tableId);
    expect(patients?.narrowed).toEqual({ rows: true, fields: true });
    expect(patients?.origins.map((origin) => origin.narrows)).toEqual([true]);
  });
});
