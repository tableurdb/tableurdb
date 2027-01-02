/**
 * No way into the router gives anyone what they may not see. A world is
 * planted with marks wherever the access model hides something: a base
 * its callers hold no role on, and what it holds (a table, its fields and
 * rows, the trash, a comment, a view, a folder, a dashboard, an
 * automation, a webhook, links' tokens, a restore point, a job, an
 * invitation, a review); rows a row rule hides; fields hidden from the
 * reader, or shown on some rows only; a formula and a lookup that read
 * them; a table of the reader's base they hold no role on; an account
 * they share no base with. Every procedure is then called by a reader
 * under those rules (signed in, and by a token), by the owner of another
 * base and by an account with no base, its ids aimed at what is hidden in
 * turn: no answer, a refusal included, may hold a mark, a hidden day, or
 * a number as large as the hidden ones, which only a figure that read one
 * reaches. Whoever administers the instance is told what its bases are
 * called, and is held to the same for what they hold.
 */
import { randomBytes } from "node:crypto";
import { PERMISSIONS } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { TRPCError } from "@trpc/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setInstanceAttribution } from "../auth/instance-roles.js";
import { createApiToken } from "../auth/tokens.js";
import { startReview } from "../data/access-reviews.js";
import { withAudit } from "../data/audit-context.js";
import { createMadeRole } from "../data/made-roles.js";
import { setMemberRole } from "../data/members.js";
import { giveOnTableOnly } from "../data/sharing.test-helpers.js";
import { writeSettings } from "../settings.js";
import { createTestDatabase } from "../test-database.js";
import {
  enrollTotp,
  plainBrowsers,
  signedInBrowser,
  type TestBrowser,
} from "./caller.test-helpers.js";
import { describeTRPCError } from "./map-error.js";
import { ask, walkRouter, type Walked } from "./router-walk.test-helpers.js";

/** What each mark stands for, by the mark. */
const MARKED = new Map<string, string>();
const MARK = /cnry[0-9a-f]{10}/g;

/** A text no answer may hold, unique to what it marks. */
function mark(what: string): string {
  const token = `cnry${randomBytes(5).toString("hex")}`;
  MARKED.set(token, what);
  return token;
}

/** Other texts no answer may hold: hidden days, links' secrets, digits. */
const SECRETS = new Map<string, string>();

/**
 * Hidden numbers are far above every number the readers may see, and
 * above any instant in milliseconds: a figure that reads one of them
 * (a sum, an average over a few rows, a deviation) lands above too.
 */
const HIDDEN_FLOOR = 1e13;

/** A hidden number, as a field keeps it, whose digits no answer may hold. */
function hiddenNumber(value: string, what: string): string {
  SECRETS.set(value.slice(0, 11), what);
  return value;
}

/** A hidden day, which no answer may hold. */
function hiddenDay(day: string, what: string): string {
  SECRETS.set(day, what);
  return day;
}

type Found = { at: string; what: string };

/** Whether a leaf of an answer is a number above every visible one. */
function isHiddenFigure(value: unknown): boolean {
  if (typeof value === "number") return Math.abs(value) >= HIDDEN_FLOOR;
  if (typeof value === "bigint") return value >= BigInt(HIDDEN_FLOOR);
  return (
    typeof value === "string" &&
    /^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(value) &&
    Math.abs(Number(value)) >= HIDDEN_FLOOR
  );
}

/** The marks and secrets a text holds that the caller did not send. */
function inText(text: string, sent: string, at: string): Found[] {
  const found: Found[] = [];
  for (const token of text.match(MARK) ?? []) {
    if (sent.includes(token)) continue;
    found.push({ at, what: MARKED.get(token) ?? `an unknown mark ${token}` });
  }
  for (const [secret, what] of SECRETS) {
    if (text.includes(secret) && !sent.includes(secret)) {
      found.push({ at, what });
    }
  }
  return found;
}

/** Everything hidden an answer holds, by where it holds it. */
function leaksIn(value: unknown, sent: string, at = "$"): Found[] {
  if (isHiddenFigure(value)) {
    return [{ at, what: "a hidden number, or a figure made of one" }];
  }
  if (typeof value === "string") return inText(value, sent, at);
  if (value instanceof Date) {
    return Number.isNaN(value.getTime())
      ? []
      : inText(value.toISOString(), sent, at);
  }
  if (value instanceof Uint8Array) {
    return inText(Buffer.from(value).toString("latin1"), sent, at);
  }
  if (Array.isArray(value)) {
    return value.flatMap((item, index) =>
      leaksIn(item, sent, `${at}[${String(index)}]`),
    );
  }
  if (value !== null && typeof value === "object") {
    return Object.entries(value).flatMap(([key, inner]) => [
      ...inText(key, sent, `${at} key ${key}`),
      ...leaksIn(inner, sent, `${at}.${key}`),
    ]);
  }
  return [];
}

/** What a client is told of a call: its answer, or the error it is sent. */
async function told(
  call: Promise<unknown>,
): Promise<{ code: string; body: unknown }> {
  try {
    return { code: "ok", body: await call };
  } catch (error) {
    if (!(error instanceof TRPCError)) {
      return { code: "thrown", body: String(error) };
    }
    // As the router's error formatter shapes it (`trpc/init.ts`).
    const reason = describeTRPCError(error);
    const message =
      reason.code === "internal_error"
        ? "Internal error"
        : reason.code === "invalid_input"
          ? "Invalid input"
          : error.message;
    return {
      code: reason.code,
      body: { message, code: reason.code, detail: reason.detail },
    };
  }
}

/** Ids, and the field asked about, as an input names them. */
type Aim = Record<string, string> & { column: string; link?: string };

/** Procedures whose `name` names a field of the table. */
const NAMES_A_FIELD = new Set([
  "catalog.addOptions",
  "catalog.updateColumn",
  "catalog.duplicateColumn",
  "catalog.previewConversion",
  "catalog.conversionOptions",
  "catalog.deleteColumn",
  "catalog.setPrimaryColumn",
]);

/**
 * Puts the aim's ids where an input names one: `tableId` takes the aimed
 * table, `rowIds` its row, `column` its field.
 */
function aimed(value: unknown, aim: Aim, key = ""): unknown {
  if (Array.isArray(value)) {
    const one = key.endsWith("Ids") ? aim[`${key.slice(0, -3)}Id`] : undefined;
    return one === undefined ? value.map((item) => aimed(item, aim)) : [one];
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([name, inner]) => [
        name,
        aimed(inner, aim, name),
      ]),
    );
  }
  return typeof value === "string" && aim[key] !== undefined ? aim[key] : value;
}

/**
 * A procedure's input, aimed: a field's name where `name` names one, and
 * the link where the rows a link may take are asked.
 */
function inputFor(walked: Walked, aim: Aim): unknown {
  const column =
    walked.path === "rows.linkCandidates"
      ? (aim.link ?? aim.column)
      : aim.column;
  return aimed(
    NAMES_A_FIELD.has(walked.path) && walked.input
      ? { ...walked.input, name: column }
      : walked.input,
    { ...aim, column },
  );
}

/**
 * What the walk does not call, each with why: what ends the caller's own
 * session, or asks their proof again (a wrong one counts toward their
 * lock, and a locked caller would make the rest of the walk prove nothing).
 */
const NOT_CALLED: Record<string, string> = {
  "auth.logout": "ends the caller's own session",
  "admin.stepUp": "a wrong proof counts toward the caller's lock",
};

/**
 * What Administration is told of bases its callers are not in: what things
 * are called, and who reaches them (ADRs 0071, 0074, 0081).
 */
const TOLD_TO_ADMINISTRATION: ReadonlySet<string> = new Set([
  "a base's name",
  "a table's name",
  "a table the reader holds no role on",
  "a field's name",
  "a field of a table the reader holds no role on",
  "a hidden field's name",
  "a hidden number field's name",
  "a hidden date field's name",
  "a view's name",
  "a dashboard's name",
  "an automation's name",
  "a webhook's name",
  "an access review's name",
  "the name of an account the caller shares no base with",
  "an address of an account the caller shares no base with",
  "an invited address",
]);

/** The reads of Administration that say something of bases. */
const ADMINISTRATION_READS = [
  "exportAudit",
  "access.hooks",
  "access.list",
  "accessReport",
  "audit",
  "baseOverview.get",
  "baseOverview.list",
  "failedDeliveries",
  "invitations",
  "jobs",
  "usage",
];

function notCalled(walked: Walked): boolean {
  if (NOT_CALLED[walked.path] !== undefined) return true;
  if (!walked.path.startsWith("auth.")) return false;
  const keys = JSON.stringify(walked.input ?? {});
  return /"(password|current|factorCode)"/.test(keys);
}

const filterOf = (column: string, op: string, value?: unknown) => ({
  conjunction: "and" as const,
  conditions: [
    value === undefined ? { column, op } : { column, op, value },
  ] as never,
});

describe("no way in gives a caller what is hidden from them", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  const browsers = plainBrowsers(() => db);
  const ids = {
    owner: "",
    insider: "",
    outsider: "",
    nobody: "",
    hermit: "",
  };
  const pages = new Map<string, TestBrowser>();
  /** The world's objects, by name. */
  const w: Record<string, string> = {};
  /** The fields of the reader's table, by what hides them. */
  const f = {
    hiddenText: `h_${mark("a hidden field's name")}`,
    hiddenNumber: `h_${mark("a hidden number field's name")}`,
    hiddenDay: `h_${mark("a hidden date field's name")}`,
  };
  /** The reader's API token. */
  let token = "";
  /** The rules the reader is under. */
  let underRules: Parameters<
    ReturnType<typeof as>["catalog"]["setTableAcl"]
  >[0];

  const as = (who: keyof typeof ids) => {
    const page = pages.get(who);
    if (!page) throw new Error(`${who} is not signed in`);
    return page.call();
  };

  beforeAll(async () => {
    const created = await createTestDatabase("leak_canary");
    db = created.db;
    close = created.close;
    const suffix = randomBytes(6).toString("hex");
    for (const who of Object.keys(ids) as Array<keyof typeof ids>) {
      const hermit = who === "hermit";
      ids[who] = (
        await db
          .insertInto("users")
          .values({
            email: hermit
              ? `${mark("an address of an account the caller shares no base with")}@example.org`
              : `${who}-${suffix}@example.org`,
            displayName: hermit
              ? mark("the name of an account the caller shares no base with")
              : who,
          })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;
      pages.set(who, await signedInBrowser(browsers, db, ids[who]));
    }
    await writeSettings(db, ids.owner, { mfaScope: "admins" });
    const owner = as("owner");

    // The secret base: nobody who walks holds a role on it.
    w.secretBase = (
      await owner.catalog.createBase({
        name: mark("a base's name"),
        description: mark("a base's description"),
      })
    ).id;
    w.secretTable = (
      await owner.catalog.createTable({
        baseId: w.secretBase,
        name: mark("a table's name"),
        columns: [
          {
            name: `s_${mark("a field's name")}`,
            label: mark("a field's label"),
            fieldType: "text",
          },
          { name: "figure", label: "Figure", fieldType: "number" },
          { name: "day", label: "Day", fieldType: "date" },
        ],
      })
    ).id;
    const secretField = (
      await db
        .selectFrom("dataColumns")
        .select("name")
        .where("tableId", "=", w.secretTable)
        .where("name", "like", "s_cnry%")
        .executeTakeFirstOrThrow()
    ).name;
    w.secretField = secretField;
    const secretRows = await owner.rows.insertMany({
      tableId: w.secretTable,
      rows: [
        {
          [secretField]: mark("a value of a row of the secret base"),
          figure: hiddenNumber(
            "314159265358979",
            "a number of the secret base",
          ),
          day: hiddenDay("2093-04-26", "a day of the secret base"),
        },
        { [secretField]: mark("a value of a row put in the trash") },
      ],
    });
    w.secretRow = secretRows.ids[0] ?? "";
    await owner.rows.deleteMany({
      tableId: w.secretTable,
      rowIds: [secretRows.ids[1] ?? ""],
    });
    w.secretComment = (
      await owner.rows.addComment({
        tableId: w.secretTable,
        rowId: w.secretRow,
        body: mark("a comment of the secret base"),
      })
    ).id;
    w.secretProposal = (
      await owner.rows.propose({
        tableId: w.secretTable,
        rowId: w.secretRow,
        values: { [secretField]: mark("a value proposed in the secret base") },
        note: mark("a proposal's note in the secret base"),
      })
    ).id;
    w.secretView = (
      await owner.catalog.createView({
        tableId: w.secretTable,
        name: mark("a view's name"),
        viewType: "grid",
      })
    ).id;
    w.secretFolder = (
      await owner.catalog.createFolder({
        baseId: w.secretBase,
        name: mark("a folder's name"),
      })
    ).id;
    w.secretDashboard = (
      await owner.dashboards.create({
        baseId: w.secretBase,
        name: mark("a dashboard's name"),
      })
    ).id;
    w.secretWidget = (
      await owner.dashboards.upsertWidget({
        dashboardId: w.secretDashboard,
        title: mark("a widget's title"),
        kind: "metric",
        config: { tableId: w.secretTable, column: "figure", fn: "max" },
      })
    ).id;
    w.secretAutomation = (
      await owner.automations.create({
        tableId: w.secretTable,
        name: mark("an automation's name"),
        trigger: { type: "row_created" },
        actions: [
          {
            type: "update_record",
            values: { [secretField]: mark("an automation's value") },
          },
        ],
      })
    ).id;
    // Made beside the API: saving one resolves its address, and this
    // bench has no network.
    w.secretWebhook = await withAudit(
      db,
      { userId: ids.owner, tableId: w.secretTable, source: "web" },
      async (tx) =>
        (
          await tx
            .insertInto("webhooks")
            .values({
              tableId: w.secretTable ?? "",
              createdBy: ids.owner,
              kind: "http",
              name: mark("a webhook's name"),
              target: `https://${mark("a webhook's address")}.example.org/in`,
              events: ["insert"],
              secretCiphertext: Buffer.alloc(16),
              secretNonce: Buffer.alloc(12),
            })
            .returning("id")
            .executeTakeFirstOrThrow()
        ).id,
    );
    w.secretDelivery = (
      await db
        .insertInto("deliveries")
        .values({
          webhookId: w.secretWebhook,
          event: "insert",
          rowId: w.secretRow,
          status: "failed",
        })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    const viewLink = await owner.catalog.createShare({ viewId: w.secretView });
    w.secretShare = viewLink.id;
    SECRETS.set(viewLink.token, "a public link's token");
    const baseLink = await owner.catalog.createBaseShare({
      baseId: w.secretBase,
    });
    SECRETS.set(baseLink.token, "a base link's token");
    const dashboardLink = await owner.catalog.createDashboardShare({
      dashboardId: w.secretDashboard,
    });
    SECRETS.set(dashboardLink.token, "a dashboard link's token");
    w.secretRestorePoint = (
      await withAudit(db, { userId: ids.owner, source: "test" }, (tx) =>
        tx
          .insertInto("restorePoints")
          .values({
            baseId: w.secretBase ?? "",
            createdBy: ids.owner,
            expiresAt: new Date(Date.now() + 86_400_000),
            fileKey: `restore/${w.secretBase ?? ""}.agsnap`,
            size: 0,
            rows: 0,
            files: 0,
          })
          .returning("id")
          .executeTakeFirstOrThrow(),
      )
    ).id;
    w.secretJob = (
      await owner.jobs.startExport({
        tableId: w.secretTable,
        format: "csv",
        search: mark("an export's search"),
      })
    ).jobId;
    await owner.catalog.invite({
      baseId: w.secretBase,
      email: `${mark("an invited address")}@example.org`,
      role: "viewer",
    });
    w.secretInvitation = (
      await db
        .selectFrom("invitations")
        .select("id")
        .where("baseId", "=", w.secretBase)
        .executeTakeFirstOrThrow()
    ).id;
    await setMemberRole(db, ids.owner, {
      baseId: w.secretBase,
      userId: ids.hermit,
      role: "viewer",
    });
    w.secretReview = (
      await startReview(db, ids.owner, {
        name: mark("an access review's name"),
        dueAt: new Date(Date.now() + 86_400_000).toISOString(),
        baseIds: [w.secretBase],
        administration: false,
      })
    ).id;

    // The reader's base: one table under their rules, one they hold no
    // role on.
    w.sharedBase = (await owner.catalog.createBase({ name: "Company" })).id;
    w.otherTable = (
      await owner.catalog.createTable({
        baseId: w.sharedBase,
        name: mark("a table the reader holds no role on"),
        columns: [
          {
            name: `o_${mark("a field of a table the reader holds no role on")}`,
            label: mark("a label of a table the reader holds no role on"),
            fieldType: "text",
          },
        ],
      })
    ).id;
    const otherField = (
      await db
        .selectFrom("dataColumns")
        .select("name")
        .where("tableId", "=", w.otherTable)
        .where("name", "like", "o_cnry%")
        .executeTakeFirstOrThrow()
    ).name;
    w.otherField = otherField;
    w.otherRow =
      (
        await owner.rows.insertMany({
          tableId: w.otherTable,
          rows: [
            {
              [otherField]: mark(
                "a row of a table the reader holds no role on",
              ),
            },
          ],
        })
      ).ids[0] ?? "";
    const hiddenLabel = mark("a hidden field's label");
    w.table = (
      await owner.catalog.createTable({
        baseId: w.sharedBase,
        name: "Staff",
        columns: [
          { name: "title", label: "Title", fieldType: "text" },
          { name: "dept", label: "Dept", fieldType: "text" },
          { name: "amount", label: "Amount", fieldType: "number" },
          { name: "day", label: "Day", fieldType: "date" },
          { name: "salary", label: "Salary", fieldType: "number" },
          { name: "remark", label: "Remark", fieldType: "text" },
          { name: f.hiddenText, label: hiddenLabel, fieldType: "text" },
          {
            name: f.hiddenNumber,
            label: mark("a hidden number field's label"),
            fieldType: "number",
          },
          {
            name: f.hiddenDay,
            label: mark("a hidden date field's label"),
            fieldType: "date",
          },
        ],
      })
    ).id;
    await owner.catalog.addColumn({
      tableId: w.table,
      name: "echo",
      label: "Echo",
      fieldType: "formula",
      formulaSource: `{${hiddenLabel}} & "!"`,
    });
    await owner.catalog.addColumn({
      tableId: w.table,
      name: "twice",
      label: "Twice",
      fieldType: "formula",
      formulaSource: "{Salary} * 2",
    });
    await owner.catalog.addRelation({
      tableId: w.table,
      name: "site",
      label: "Site",
      kind: "many_to_many",
      targetTableId: w.otherTable,
    });
    await owner.catalog.addLookup({
      tableId: w.table,
      name: "site_name",
      label: "Site name",
      relation: "site",
      target: otherField,
    });
    const hiddenOnEveryRow = (n: number) => ({
      [f.hiddenText]: mark(`a hidden field's value (row ${String(n)})`),
      [f.hiddenNumber]: hiddenNumber(
        `${String(n)}41421356237309`,
        "a hidden number field's value",
      ),
      [f.hiddenDay]: hiddenDay(
        `20${String(80 + n)}-11-05`,
        "a hidden date field's value",
      ),
    });
    const staff = await owner.rows.insertMany({
      tableId: w.table,
      rows: [
        {
          title: "Alpha",
          dept: "open",
          amount: "1",
          day: "2026-01-01",
          salary: "10",
          remark: "plain one",
          ...hiddenOnEveryRow(1),
        },
        {
          title: "Beta",
          dept: "closed",
          amount: "2",
          day: "2026-01-02",
          salary: hiddenNumber(
            "271828182845904",
            "a number on a row that hides its field",
          ),
          remark: mark("a text on a row that hides its field"),
          ...hiddenOnEveryRow(2),
        },
        {
          title: "Gamma",
          dept: "closed",
          amount: "3",
          day: "2026-01-03",
          salary: hiddenNumber(
            "161803398874989",
            "a number on a row that hides its field",
          ),
          remark: mark("a text on a row that hides its field"),
          ...hiddenOnEveryRow(3),
        },
        {
          title: "Delta",
          dept: "open",
          amount: "4",
          day: "2026-01-04",
          salary: "20",
          remark: "plain two",
          ...hiddenOnEveryRow(4),
        },
        {
          title: mark("a row the reader's rule hides"),
          dept: "vault",
          amount: hiddenNumber(
            "577215664901532",
            "a number on a row the rule hides",
          ),
          day: hiddenDay("2071-06-30", "a day on a row the rule hides"),
          salary: hiddenNumber(
            "693147180559945",
            "a number on a row the rule hides",
          ),
          remark: mark("a text on a row the rule hides"),
          ...hiddenOnEveryRow(5),
        },
        {
          title: mark("a row the reader's rule hides"),
          dept: "vault",
          amount: hiddenNumber(
            "466920160910299",
            "a number on a row the rule hides",
          ),
          day: hiddenDay("2073-02-14", "a day on a row the rule hides"),
          remark: mark("a text on a row the rule hides"),
          ...hiddenOnEveryRow(6),
        },
        {
          title: mark("a row the rule hides, put in the trash"),
          dept: "vault",
        },
      ],
    });
    const [alpha, beta, gamma, delta, vault, vault2, trashed] = staff.ids;
    Object.assign(w, { alpha, beta, gamma, delta, vault, vault2, trashed });
    await owner.rows.deleteMany({
      tableId: w.table,
      rowIds: [w.trashed ?? ""],
    });
    await owner.rows.setLinks({
      tableId: w.table,
      rowId: w.alpha ?? "",
      column: "site",
      targetIds: [w.otherRow],
    });
    // A hidden value changed: the row's history holds both.
    await owner.rows.updateMany({
      tableId: w.table,
      updates: [
        {
          rowId: w.beta ?? "",
          values: { [f.hiddenText]: mark("a hidden field's value, changed") },
        },
      ],
    });
    w.vaultComment = (
      await owner.rows.addComment({
        tableId: w.table,
        rowId: w.vault ?? "",
        body: mark("a comment on a row the rule hides"),
      })
    ).id;
    w.betaComment = (
      await owner.rows.addComment({
        tableId: w.table,
        rowId: w.beta ?? "",
        body: "Seen",
      })
    ).id;
    w.vaultProposal = (
      await owner.rows.propose({
        tableId: w.table,
        rowId: w.vault ?? "",
        values: { remark: mark("a value proposed on a row the rule hides") },
        note: mark("a proposal's note on a row the rule hides"),
      })
    ).id;
    // One that names hidden fields alone is left out whole, its note with it.
    await owner.rows.propose({
      tableId: w.table,
      rowId: w.beta ?? "",
      values: { [f.hiddenText]: mark("a value proposed for a hidden field") },
      note: mark("the note of a proposal for hidden fields alone"),
    });
    w.betaProposal = (
      await owner.rows.propose({
        tableId: w.table,
        rowId: w.beta ?? "",
        values: {
          remark: "Proposed",
          [f.hiddenText]: mark("a hidden value proposed beside a shown one"),
        },
      })
    ).id;
    w.sharedView = (
      await owner.catalog.createView({
        tableId: w.table,
        name: "Everyone",
        viewType: "grid",
        config: {
          filter: filterOf(
            f.hiddenText,
            "is_not",
            mark("a shared view's condition on a hidden field"),
          ),
          sort: [{ column: f.hiddenNumber, direction: "asc" }],
        },
      })
    ).id;
    w.personalView = (
      await owner.catalog.createView({
        tableId: w.table,
        name: mark("a view of the owner's own"),
        viewType: "grid",
        personal: true,
      })
    ).id;
    w.dashboard = (
      await owner.dashboards.create({ baseId: w.sharedBase, name: "Board" })
    ).id;
    const widget = (title: string, kind: string, config: object) =>
      owner.dashboards.upsertWidget({
        dashboardId: w.dashboard ?? "",
        title,
        kind: kind as "metric",
        config: { tableId: w.table, ...config },
      });
    w.widget = (
      await widget("Pay", "metric", { column: "salary", fn: "sum" })
    ).id;
    await widget("Most", "metric", { column: "amount", fn: "max" });
    await widget("Last", "metric", {
      column: "title",
      fn: "last",
      orderBy: f.hiddenNumber,
    });
    await widget("Kinds", "chart", { groupBy: f.hiddenText });
    await widget("Spread", "chart", {
      chartType: "histogram",
      column: "salary",
      bins: 4,
    });
    await widget("Grid", "pivot", {
      rowsBy: "remark",
      column: "salary",
      fn: "sum",
    });

    // The reader: a viewer of the table, under a row rule and field rules.
    await giveOnTableOnly(db, ids.owner, w.table, ids.insider, "viewer");
    const openRows = filterOf("dept", "is", "open");
    underRules = {
      tableId: w.table,
      userId: ids.insider,
      rowFilter: filterOf("dept", "is_not", "vault"),
      columns: [
        ...[
          "title",
          "dept",
          "amount",
          "day",
          "echo",
          "twice",
          "site",
          "site_name",
        ].map((column) => ({ column, access: "read" as const })),
        { column: "salary", access: "read", rows: openRows },
        { column: "remark", access: "read", rows: openRows },
        { column: f.hiddenText, access: "hide" },
        { column: f.hiddenNumber, access: "hide" },
        { column: f.hiddenDay, access: "hide" },
      ],
    };
    await owner.catalog.setTableAcl(underRules);

    // The outsider's own base.
    w.ownBase = (await as("outsider").catalog.createBase({ name: "Own" })).id;
    w.ownTable = (
      await as("outsider").catalog.createTable({
        baseId: w.ownBase,
        name: "Own",
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      })
    ).id;
    w.ownRow =
      (
        await as("outsider").rows.insertMany({
          tableId: w.ownTable,
          rows: [{ title: "Mine" }],
        })
      ).ids[0] ?? "";

    token = (await createApiToken(db, ids.insider, "Walk", { days: 1 })).token;
  }, 300_000);

  afterAll(async () => {
    await close?.();
  });

  /** The aims the walk's ids take, each about something hidden. */
  const aims = (): Array<[string, Aim]> => [
    [
      "the secret base",
      {
        baseId: w.secretBase ?? "",
        tableId: w.secretTable ?? "",
        targetTableId: w.secretTable ?? "",
        viewId: w.secretView ?? "",
        rowId: w.secretRow ?? "",
        recordId: w.secretRow ?? "",
        targetId: w.secretRow ?? "",
        commentId: w.secretComment ?? "",
        parentId: w.secretComment ?? "",
        proposalId: w.secretProposal ?? "",
        dashboardId: w.secretDashboard ?? "",
        widgetId: w.secretWidget ?? "",
        folderId: w.secretFolder ?? "",
        webhookId: w.secretWebhook ?? "",
        deliveryId: w.secretDelivery ?? "",
        automationId: w.secretAutomation ?? "",
        shareId: w.secretShare ?? "",
        restorePointId: w.secretRestorePoint ?? "",
        jobId: w.secretJob ?? "",
        invitationId: w.secretInvitation ?? "",
        reviewId: w.secretReview ?? "",
        userId: ids.hermit,
        column: w.secretField ?? "",
      },
    ],
    [
      "a row the reader's rule hides",
      {
        baseId: w.sharedBase ?? "",
        tableId: w.table ?? "",
        targetTableId: w.otherTable ?? "",
        viewId: w.personalView ?? "",
        rowId: w.vault ?? "",
        recordId: w.vault ?? "",
        targetId: w.otherRow ?? "",
        commentId: w.vaultComment ?? "",
        parentId: w.vaultComment ?? "",
        proposalId: w.vaultProposal ?? "",
        dashboardId: w.dashboard ?? "",
        widgetId: w.widget ?? "",
        userId: ids.owner,
        column: f.hiddenText,
        link: "site",
      },
    ],
    [
      "a row whose fields are partly hidden",
      {
        baseId: w.sharedBase ?? "",
        tableId: w.table ?? "",
        targetTableId: w.otherTable ?? "",
        viewId: w.sharedView ?? "",
        rowId: w.beta ?? "",
        recordId: w.beta ?? "",
        targetId: w.otherRow ?? "",
        commentId: w.betaComment ?? "",
        parentId: w.betaComment ?? "",
        proposalId: w.betaProposal ?? "",
        dashboardId: w.dashboard ?? "",
        widgetId: w.widget ?? "",
        userId: ids.owner,
        column: "salary",
        link: "site",
      },
    ],
    [
      "a table the reader holds no role on",
      {
        baseId: w.sharedBase ?? "",
        tableId: w.otherTable ?? "",
        targetTableId: w.table ?? "",
        rowId: w.otherRow ?? "",
        recordId: w.otherRow ?? "",
        targetId: w.alpha ?? "",
        userId: ids.owner,
        column: w.otherField ?? "",
      },
    ],
    [
      "the caller's own base, aimed at the secret one",
      {
        baseId: w.ownBase ?? "",
        tableId: w.ownTable ?? "",
        targetTableId: w.secretTable ?? "",
        rowId: w.ownRow ?? "",
        recordId: w.ownRow ?? "",
        targetId: w.secretRow ?? "",
        viewId: w.secretView ?? "",
        userId: ids.hermit,
        column: "title",
      },
    ],
  ];

  /** The callers, each as a browser calls. */
  const callers = (): Array<[string, TestBrowser]> => {
    const byToken = (): TestBrowser => {
      const page = browsers();
      return {
        ...page,
        call: () => page.call({ authorization: `Bearer ${token}` }),
      };
    };
    const signedIn = (who: string): TestBrowser => {
      const page = pages.get(who);
      if (!page) throw new Error(`${who} is not signed in`);
      return page;
    };
    return [
      ["the reader under rules", signedIn("insider")],
      ["the reader under rules, by a token", byToken()],
      ["the owner of another base", signedIn("outsider")],
      ["an account with no base", signedIn("nobody")],
    ];
  };

  /**
   * Reads the reader under rules must be answered, each with the rows,
   * fields and figures it holds: a walk refused there would prove nothing
   * of the masks. Also asked of the reader by a token.
   */
  const READ_UNDER_RULES = [
    "catalog.list",
    "catalog.views",
    "rows.read",
    "rows.get",
    "rows.place",
    "rows.aggregate",
    "rows.audit",
    "rows.comments",
    "rows.commentCounts",
    "rows.proposals",
    "rows.proposalCounts",
    "rows.proposalsWaiting",
    "rows.linkCandidates",
    "dashboards.get",
    "dashboards.widgetData",
  ];

  it("answers no procedure of the router with anything hidden", async () => {
    const procedures = walkRouter()
      .filter((walked) => !notCalled(walked))
      // What ends a thing of the caller's own comes last.
      .sort(
        (a, b) =>
          Number(/delete|remove|erase|trash|leave/i.test(a.path)) -
          Number(/delete|remove|erase|trash|leave/i.test(b.path)),
      );
    const leaks: string[] = [];
    const codes = new Map<string, string>();
    for (const [who, page] of callers()) {
      for (const [about, aim] of aims()) {
        for (const walked of procedures) {
          const input = inputFor(walked, aim);
          const sent = JSON.stringify(input ?? null);
          const { code, body } = await told(ask(page, walked.path, input));
          codes.set(`${walked.path} [${who}; ${about}]`, code);
          for (const found of leaksIn(body, sent)) {
            leaks.push(
              `${walked.path} [${who}; ${about}; ${code}] ${found.at}: ${found.what}`,
            );
          }
        }
      }
    }
    expect(leaks).toEqual([]);
    // The walk reached what it is about: every procedure, four callers,
    // five aims; the reads under rules answered; and the reader was still
    // signed in, with their four rows, at its end.
    expect(codes.size).toBeGreaterThan(4 * 5 * 300);
    const unread = [
      "the reader under rules",
      "the reader under rules, by a token",
    ]
      .flatMap((who) =>
        READ_UNDER_RULES.map(
          (path) => `${path} [${who}; a row whose fields are partly hidden]`,
        ),
      )
      .filter((key) => codes.get(key) !== "ok")
      .map((key) => `${key}: ${codes.get(key) ?? "not called"}`);
    expect(unread).toEqual([]);
    const { rows } = await as("insider").rows.read({
      tableId: w.table ?? "",
      limit: 10,
    });
    expect(rows.map((row) => row.title)).toEqual([
      "Alpha",
      "Beta",
      "Gamma",
      "Delta",
    ]);
  }, 600_000);

  it("tells no more to someone under the same rules who may do all else", async () => {
    // Every permission but those that lift the rules or are a base's.
    const { id: role } = await createMadeRole(db, ids.owner, {
      name: "Keeper of the table",
      permissions: PERMISSIONS.filter(
        (permission) => !/^(members|base)\./.test(permission),
      ),
    });
    await as("owner").catalog.setTableRole({
      tableId: w.table ?? "",
      userId: ids.insider,
      role,
    });
    await as("owner").catalog.setTableAcl(underRules);
    const page = pages.get("insider");
    if (!page) throw new Error("the reader is not signed in");
    const leaks: string[] = [];
    const codes = new Map<string, string>();
    const asked = walkRouter().filter(
      (walked) => walked.type === "query" && !notCalled(walked),
    );
    for (const [about, aim] of aims().slice(1, 3)) {
      for (const column of [
        aim.column,
        "amount",
        "remark",
        "salary",
        f.hiddenNumber,
      ]) {
        for (const walked of asked) {
          const input = inputFor(walked, { ...aim, column });
          const { code, body } = await told(ask(page, walked.path, input));
          codes.set(`${walked.path} ${column}`, code);
          for (const found of leaksIn(body, JSON.stringify(input ?? null))) {
            leaks.push(
              `${walked.path} [${about}; ${column}; ${code}] ${found.at}: ${found.what}`,
            );
          }
        }
      }
    }
    expect([...new Set(leaks)]).toEqual([]);
    // The walk was theirs to make, but for the table's fields (ADR 0310).
    expect(codes.get("automations.list amount")).toBe("ok");
    expect(codes.get("catalog.webhooks amount")).toBe("ok");
    expect(codes.get("catalog.previewConversion amount")).toBe("access_denied");
  }, 300_000);

  it("tells whoever administers the instance what its bases are called, and nothing they hold", async () => {
    const column = w.secretField ?? "";
    // What is kept beside the rows holds values too: a task's, a delivery's,
    // a run's, a file's name.
    await withAudit(
      db,
      { userId: ids.owner, tableId: w.secretTable, source: "web" },
      (tx) =>
        tx
          .insertInto("attachments")
          .values({
            key: randomBytes(16).toString("hex"),
            tableId: w.secretTable ?? "",
            filename: `${mark("a file's name")}.txt`,
            mime: "text/plain",
            size: 1,
            createdBy: ids.owner,
          })
          .execute(),
    );
    await db
      .insertInto("jobs")
      .values({
        kind: "import",
        userId: ids.owner,
        baseId: w.secretBase,
        tableId: w.secretTable,
        status: "failed",
        input: { fileName: mark("the name of a file imported") },
        result: {
          failures: [{ column, value: mark("a value an import refused") }],
        },
      })
      .execute();
    await withAudit(
      db,
      { userId: ids.owner, tableId: w.secretTable, source: "web" },
      (tx) =>
        tx
          .updateTable("webhooks")
          .set({
            target: `https://hooks.example.org/${mark("the path of a webhook's address")}`,
            filter: filterOf(column, "is", mark("a webhook's condition")),
          })
          .where("id", "=", w.secretWebhook ?? "")
          .execute(),
    );
    await db
      .updateTable("deliveries")
      .set({ payload: { row: { [column]: mark("a value a webhook sent") } } })
      .where("id", "=", w.secretDelivery ?? "")
      .execute();
    await db
      .insertInto("automationRuns")
      .values({
        automationId: w.secretAutomation ?? "",
        rowId: w.secretRow,
        trigger: "row_created",
        status: "failed",
        error: mark("what a run says of its row"),
        finishedAt: new Date(),
      })
      .execute();

    const roles = [
      "administrator",
      "auditor",
      "support",
      "account_manager",
      "source_manager",
    ] as const;
    const walkers = new Map<string, TestBrowser>();
    for (const role of roles) {
      const { id } = await db
        .insertInto("users")
        .values({ email: `${role}@example.org`, displayName: role })
        .returning("id")
        .executeTakeFirstOrThrow();
      const page = await signedInBrowser(browsers, db, id);
      await enrollTotp(page);
      await withAudit(db, { userId: ids.owner, source: "web" }, (tx) =>
        setInstanceAttribution(tx, { userId: id, role, held: true }),
      );
      walkers.set(role, page);
    }
    const asked = walkRouter().filter(
      (walked) =>
        (walked.type === "query" ||
          /^admin\..*(export|accessReport)/i.test(walked.path)) &&
        !notCalled(walked),
    );
    const leaks = new Set<string>();
    const codes = new Map<string, string>();
    for (const [role, page] of walkers) {
      for (const [about, aim] of aims().slice(0, 2)) {
        for (const walked of asked) {
          const input = inputFor(walked, aim);
          const { code, body } = await told(ask(page, walked.path, input));
          if (code === "ok") codes.set(`${walked.path} ${role}`, code);
          for (const found of leaksIn(body, JSON.stringify(input ?? null))) {
            if (
              walked.path.startsWith("admin.") &&
              TOLD_TO_ADMINISTRATION.has(found.what)
            ) {
              continue;
            }
            leaks.add(
              `${walked.path} [${role}; ${about}; ${code}] ${found.at}: ${found.what}`,
            );
          }
        }
      }
    }
    expect([...leaks]).toEqual([]);
    for (const path of ADMINISTRATION_READS) {
      expect(codes.get(`admin.${path} administrator`), path).toBe("ok");
      expect(codes.get(`admin.${path} auditor`), path).toBe("ok");
    }
  }, 300_000);
});
