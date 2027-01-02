import {
  boardColumns,
  type LinkDates,
  linkDates,
  type LinkGroup,
  linkGroups,
  linkKanban,
  publicConfig,
  boardCounts,
  placeRows,
  ROWS_OFFERED,
} from "./share-config.js";
import { paintedShareRows } from "./share-format.js";
import {
  andFilters,
  AppError,
  dashboardChoicesSchema,
  type EngineCatalog,
  fieldsHolding,
  type ReadSpec,
  resolveAttachmentMaxBytes,
  ROW_ERRORS,
  ROW_FORMAT,
  ROW_HIDDEN,
  columnNameSchema,
  rowsAcross,
  rowValuesSchema,
  shownDaysSchema,
  type ViewConfig,
  timeZoneInputSchema,
  widgetConfigForReader,
  widgetFields,
  widgetSettings,
} from "@tableurdb/core";
import { z } from "zod";
import type { CatalogRows } from "../data/engine.js";
import {
  dashboardOnLink,
  linkedWidgetData,
  oldestCopyRead,
  openDashboardShare,
} from "../data/dashboard-links.js";
import { openBaseShare, openShare as openLink } from "../data/open-share.js";
import { assertUnlocked } from "../data/sharing.js";
import {
  type GroupRow,
  ranOutOfTime,
  readPage,
  type RowRecord,
  safeTimeZone,
} from "../data/rows.js";
import { offeredBy } from "../data/form-links.js";
import { assertTaking } from "../data/form-places.js";
import { rowShown, writeAnswer } from "../services/form-answers.js";
import { viewScope } from "../data/stored-filter.js";
import { readGateSettings } from "../settings.js";
import { linkColumns, publicColumns } from "./catalog-shared.js";
import type { Context } from "./context.js";
import { authorize, handle } from "./guard.js";
import { asking, callSession, t } from "./init.js";
import { logFault } from "../http.js";

const tokenSchema = z.string().regex(/^[A-Za-z0-9_-]{32,64}$/);
const accessSchema = z.string().max(200).optional();
/** What a form's page called an answer it sent, to correct it (ADR 0308). */
const answerSchema = z.uuid().optional();
const passwordSchema = z.object({
  token: tokenSchema,
  password: z.string().max(200),
});
const readerSort = z
  .array(
    z.object({
      column: columnNameSchema,
      direction: z.enum(["asc", "desc"]),
    }),
  )
  .max(1)
  .optional();

/**
 * A reader's order replaces the view's for this request only, and only
 * for a column the link already shows. Anything else keeps the saved order.
 */
function shareSort<T extends { column: string }>(
  fields: readonly string[],
  asked: readonly T[] | undefined,
  saved: readonly T[] | undefined,
): readonly T[] | undefined {
  const kept = asked?.filter((item) => fields.includes(item.column));
  return kept && kept.length > 0 ? kept : saved;
}

/**
 * The groups a link's rows are read in: a level whose field its reader sorts
 * by turns that way, the rows of each group keeping the view's order.
 */
function shareGroups(
  groups: readonly LinkGroup[],
  asked: readonly LinkGroup[] | undefined,
): LinkGroup[] {
  return groups.map(
    (group) => asked?.find((item) => item.column === group.column) ?? group,
  );
}

/**
 * A page of rows as a link shows them: the fields it shows, the row's id
 * and number, and their formula errors. Public links have no file route:
 * the keys of `files`, the fields that hold some, stay behind.
 */
function publicRows(
  rows: readonly RowRecord[],
  fields: readonly string[],
  files: ReadonlyMap<string, string>,
) {
  return rows.map((row) =>
    Object.fromEntries(
      Object.entries(row).flatMap(([key, value]) => {
        if (key === "id" || key === "tableurdb_seq" || fields.includes(key)) {
          if (files.has(key)) return [[key, []]];
          return [[key, value]];
        }
        // Formula errors (ADR 0036), and the fields a row hides from its
        // link's maker (ADR 0144), and their styles (ADR 0217), of the
        // fields shown only.
        if (
          (key === ROW_ERRORS || key === ROW_HIDDEN || key === ROW_FORMAT) &&
          value &&
          typeof value === "object"
        )
          return [
            [
              key,
              Object.fromEntries(
                Object.entries(value).filter(([name]) => fields.includes(name)),
              ),
            ],
          ];
        return [];
      }),
    ),
  );
}

/**
 * What opens a link for this call. Whoever it is kept to signs in as for the
 * rest of the instance: a second factor owed, or a maintenance, is said.
 */
function doorOf(ctx: Context) {
  return {
    db: ctx.db,
    encryptionKey: ctx.env.AUTH_ENCRYPTION_KEY,
    visitor: async () =>
      (await callSession(ctx)) ? (await authorize(ctx)).user : null,
  };
}

function openShare(
  ctx: Context,
  input: Parameters<typeof openLink>[1],
  permission: "rows.read" | "rows.write",
) {
  return openLink(doorOf(ctx), input, permission);
}

/**
 * Whether the page that sent an answer may offer to correct it: whether its
 * link opens on it. The answer is written: failing to tell is a "no", never
 * the visitor told to begin again.
 */
async function mayCorrect(
  ctx: Context,
  input: Parameters<typeof openLink>[1] & { answer: string },
): Promise<boolean> {
  try {
    const { completes, fields } = await openShare(ctx, input, "rows.write");
    return completes !== null && fields.length > 0;
  } catch (error) {
    if (!(error instanceof AppError)) {
      logFault(ctx.req, error, "whether an answer may be corrected is unknown");
    }
    return false;
  }
}

/** What a link's page is drawn from, beyond its rows. */
type OpenedView = {
  view: { viewType: string };
  config: ViewConfig;
  engine: EngineCatalog;
  rows: CatalogRows;
  fields: readonly string[];
};

/** The dates an opened link's view places its rows by, or none. */
function datesOf(opened: OpenedView) {
  return linkDates(
    opened.view.viewType,
    opened.config,
    publicColumns(opened.engine, opened.rows),
    opened.fields,
  );
}

/**
 * How many of the rows asked start on each day and, where the link shows it,
 * end on each. One read more, which gives none where it takes too long: a
 * calendar then counts the rows its page holds.
 */
async function countedByDay(
  ctx: Context,
  opened: OpenedView,
  { start, end }: LinkDates,
  asked: ReadSpec,
): Promise<GroupRow[]> {
  const placedBy = end ? [start, end] : [start];
  try {
    const { groups } = await readPage(
      ctx.db,
      opened.engine,
      {
        ...asked,
        groupBy: placedBy.map((column) => ({ column, direction: "asc" })),
        offset: 0,
        limit: 1,
      },
      { total: false, budget: ctx.readBudget },
    );
    return groups;
  } catch (error) {
    if (ranOutOfTime(error)) return [];
    throw error;
  }
}

/** The fields an opened link's board is laid out by, or none. */
function kanbanOf(opened: OpenedView) {
  return linkKanban(
    opened.view.viewType,
    opened.config,
    publicColumns(opened.engine, opened.rows),
    opened.fields,
  );
}

/** What an opened link's form asks; null for any other view. */
function formOf(opened: OpenedView) {
  return opened.view.viewType === "form" ? (opened.config.form ?? {}) : null;
}

/** The fields an opened link shows, as its page reads them. */
function columnsOf(opened: OpenedView) {
  return boardColumns(
    opened.view.viewType,
    opened.config,
    publicColumns(opened.engine, opened.rows),
    linkColumns(opened.engine, opened.rows, opened.fields, formOf(opened)),
  );
}

/** The fields an opened link's rows are grouped by, the outermost first. */
function groupsOf(opened: OpenedView) {
  return linkGroups(
    opened.view.viewType,
    opened.config,
    publicColumns(opened.engine, opened.rows),
    opened.fields,
  );
}

export const shareRouter = t.router({
  /**
   * A link to a whole base (ROADMAP row 93): its name, and each of its
   * tables the link's creator reads, with the fields they see. Locked
   * until the password, when it has one.
   */
  openBase: asking({
    exception: "publicLink",
    asks: ["rows.read", "base.manage", "publish", "data.export"],
  })
    .input(z.object({ token: tokenSchema, access: accessSchema }))
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const opened = await openBaseShare(doorOf(ctx), input);
        if (opened.locked) {
          return {
            locked: true as const,
            access: null,
            base: null,
            tables: [],
          };
        }
        const tables = [];
        for (const table of opened.tables) {
          const { engine, rows, fields } = await opened.read(table.id);
          tables.push({
            id: table.id,
            name: table.name,
            columns: linkColumns(engine, rows, fields),
          });
        }
        return {
          locked: false as const,
          access: opened.access,
          base: { name: opened.base.name },
          tables,
        };
      }),
    ),
  /** A page of one table's rows through a base's link, read-only. */
  baseRows: asking({
    exception: "publicLink",
    asks: ["rows.read", "base.manage", "publish", "data.export"],
  })
    .input(
      z.object({
        token: tokenSchema,
        access: accessSchema,
        tableId: z.uuid(),
        offset: z.int().min(0).max(1_000_000).default(0),
        limit: z.int().min(1).max(1000).default(100),
        search: z.string().trim().min(1).max(200).optional(),
        timeZone: z.string().max(64).optional(),
        sort: readerSort,
      }),
    )
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const opened = await openBaseShare(doorOf(ctx), input);
        assertUnlocked(opened);
        const { engine, fields } = await opened.read(input.tableId);
        const page = await readPage(
          ctx.db,
          engine,
          {
            search: input.search,
            sort: shareSort(fields, input.sort, undefined),
            fields,
            offset: input.offset,
            limit: input.limit,
            timeZone: safeTimeZone(input.timeZone),
          },
          { total: true, budget: ctx.readBudget },
        );
        return {
          rows: publicRows(page.rows, fields, fieldsHolding(engine, "files")),
          total: page.total ?? 0,
        };
      }),
    ),
  /**
   * A link's password, given once, for the proof its readings then carry.
   * It travels in a request's body: a reading is an address, which a
   * proxy on the way writes to its log.
   */
  unlock: asking({
    exception: "publicLink",
    asks: ["rows.read", "publish"],
    also: ["rows.write", "data.export"],
  })
    .input(passwordSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const opened = await openShare(ctx, input, "rows.read");
        return opened.locked
          ? { locked: true as const, access: null }
          : { locked: false as const, access: opened.access };
      }),
    ),
  /** The same, for a link to a whole base. */
  unlockBase: asking({
    exception: "publicLink",
    asks: ["rows.read", "base.manage", "publish", "data.export"],
  })
    .input(passwordSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const opened = await openBaseShare(doorOf(ctx), input);
        return opened.locked
          ? { locked: true as const, access: null }
          : { locked: false as const, access: opened.access };
      }),
    ),
  /**
   * A link to a dashboard (ADR 0265): the widgets it shows, where they stand,
   * its filters, and of each table they read the fields they name, which say
   * how a figure is written and what a filter offers.
   */
  openDashboard: asking({
    exception: "publicLink",
    asks: ["rows.read", "dashboards.manage", "publish", "data.export"],
  })
    .input(z.object({ token: tokenSchema, access: accessSchema }))
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const opened = await openDashboardShare(doorOf(ctx), input);
        if (opened.locked) {
          return {
            locked: true as const,
            access: null,
            dashboard: null,
            widgets: [],
            tables: [],
            copiedAt: null,
            partial: false,
          };
        }
        const { widgets, leftOut, filters, tables, rows } =
          await dashboardOnLink(ctx.db, opened.maker, opened.dashboard);
        const shown = [...tables].flatMap(([id, { engine }]) => {
          const named = new Set([
            ...widgets.flatMap(({ config }) =>
              config.tableId === id ? widgetFields(config) : [],
            ),
            ...filters.flatMap(({ fields }) =>
              fields.flatMap(({ tableId, column }) =>
                tableId === id ? [column] : [],
              ),
            ),
          ]);
          return named.size === 0
            ? []
            : [{ id, columns: linkColumns(engine, rows, [...named]) }];
        });
        return {
          locked: false as const,
          access: opened.access,
          dashboard: {
            name: opened.dashboard.name,
            filters,
          },
          widgets: widgets.map(({ id, title, kind, x, y, w, h, config }) => {
            const read = widgetFields(config);
            return {
              id,
              title,
              kind,
              x,
              y,
              w,
              h,
              // Not the view its rows come from, which the link does not open,
              // nor a field its settings name and its figure does not read.
              config: {
                ...widgetConfigForReader(
                  widgetSettings(config),
                  (name) => !read.includes(name),
                ),
                tableId: config.tableId,
              },
            };
          }),
          tables: shown,
          /** Of when its rows are, where some come from a copy of a client's table. */
          copiedAt:
            (await oldestCopyRead(ctx.db, widgets))?.toISOString() ?? null,
          /** Some of its widgets are left out: the others close the gaps. */
          partial: leftOut.length > 0,
        };
      }),
    ),
  /** What one widget of a dashboard's link shows, under its filters. */
  dashboardWidget: asking({
    exception: "publicLink",
    asks: ["rows.read", "dashboards.manage", "publish", "data.export"],
  })
    .input(
      z.object({
        token: tokenSchema,
        access: accessSchema,
        widgetId: z.uuid(),
        choices: dashboardChoicesSchema.default({}),
        timeZone: timeZoneInputSchema.optional(),
      }),
    )
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const opened = await openDashboardShare(doorOf(ctx), input);
        assertUnlocked(opened);
        return linkedWidgetData(ctx.db, opened, {
          widgetId: input.widgetId,
          choices: input.choices,
          timeZone: input.timeZone,
        });
      }),
    ),
  /** The password's proof, for a link to a dashboard. */
  unlockDashboard: asking({
    exception: "publicLink",
    asks: ["rows.read", "dashboards.manage", "publish", "data.export"],
  })
    .input(passwordSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const opened = await openDashboardShare(doorOf(ctx), input);
        return opened.locked
          ? { locked: true as const, access: null }
          : { locked: false as const, access: opened.access };
      }),
    ),
  open: asking({
    exception: "publicLink",
    asks: ["rows.read", "publish"],
    also: ["rows.write", "data.export"],
  })
    .input(
      z.object({
        token: tokenSchema,
        access: accessSchema,
        answer: answerSchema,
      }),
    )
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const opened = await openShare(ctx, input, "rows.read");
        if (opened.locked) {
          return {
            locked: true as const,
            access: null,
            view: null,
            table: null,
            columns: [],
            allowCopy: false,
            visitor: null,
            row: null,
            largestFile: null,
          };
        }
        // Whether a form takes answers now, by the server's clock.
        const window = opened.standing;
        const form = formOf(opened);
        return {
          locked: false as const,
          access: opened.access,
          view: {
            // A form's visitor is told its title, and none of the names its
            // view and its table have for who works in them.
            name: form?.title || opened.view.name,
            viewType: opened.view.viewType,
            config: publicConfig(opened.config, opened.fields),
            window,
            // The dates a calendar's or a timeline's link places its rows
            // by, when it shows them: its page is then drawn as its view.
            calendar:
              opened.view.viewType === "calendar" ? datesOf(opened) : null,
            timeline:
              opened.view.viewType === "timeline" ? datesOf(opened) : null,
            // The field a kanban's link stacks its cards by, when it
            // shows it: its page is then a board, in lanes where it shows
            // the field of its view's.
            kanban: kanbanOf(opened),
          },
          table: form ? null : { name: opened.table.name },
          columns: columnsOf(opened),
          allowCopy: opened.share.allowCopy,
          // Who opened a link kept to signed-in people: their answer to its
          // form is recorded under this name.
          visitor: opened.visitor?.displayName ?? null,
          // What the row it completes or corrects holds, while it may be answered.
          row:
            opened.completes && window === "open"
              ? await rowShown(ctx.db, opened, opened.completes)
              : null,
          // The most bytes a file given to its form may weigh, where it asks
          // for some.
          largestFile:
            opened.view.viewType === "form" &&
            opened.rows.columns.some(
              ({ name, fieldType }) =>
                fieldType === "attachment" && opened.fields.includes(name),
            )
              ? resolveAttachmentMaxBytes(
                  await readGateSettings(ctx.db),
                  ctx.env.ATTACHMENT_MAX_BYTES,
                )
              : null,
        };
      }),
    ),
  rows: asking({
    exception: "publicLink",
    asks: ["rows.read", "publish"],
    also: ["rows.write", "data.export"],
  })
    .input(
      z.object({
        token: tokenSchema,
        access: accessSchema,
        offset: z.int().min(0).max(1_000_000).default(0),
        limit: z.int().min(1).max(1000).default(100),
        search: z.string().trim().min(1).max(200).optional(),
        timeZone: z.string().max(64).optional(),
        sort: readerSort,
        // The days a calendar's or a timeline's link shows: the rows on
        // them, and no other.
        days: shownDaysSchema.optional(),
        // A kanban's link reads its board in two ways. `stacks` asks how
        // many rows each stack holds, by its field's value; `stack` asks
        // the rows of one, by that value: the empty one names the rows
        // whose field holds nothing; `lane`, beside it, those of one lane
        // alone. A list option's name is far shorter than what is taken
        // here; a client's own text may not be.
        stacks: z.literal(true).optional(),
        stack: z.string().max(1_000).optional(),
        lane: z.string().max(1_000).optional(),
      }),
    )
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const opened = await openShare(ctx, input, "rows.read");
        assertUnlocked(opened);
        if (opened.view.viewType === "form") {
          throw new AppError("unknown_share");
        }
        // "Me" is who made the link: it reads as they do.
        const scope = viewScope(
          opened.engine,
          { id: opened.view.id, config: opened.config },
          opened.share.createdBy,
        );
        const dates = input.days ? datesOf(opened) : null;
        // Days are asked of a view that shows its dates, and of no other
        // link: they would choose rows by a field it keeps to itself.
        if (input.days && !dates) throw new AppError("invalid_filter");
        const stacked = input.stacks === true || input.stack !== undefined;
        const kanban = stacked ? kanbanOf(opened) : null;
        // Stacks are asked of a board that shows the field it stacks by,
        // and of no other link: they would count rows, or choose them, by
        // a field it keeps to itself.
        if (stacked && !kanban) throw new AppError("invalid_group");
        // Nor is a lane asked of a board that shows none, or for no stack.
        if (
          input.lane !== undefined &&
          (input.stack === undefined || !kanban?.lane)
        ) {
          throw new AppError("invalid_group");
        }
        const groupBy = shareGroups(groupsOf(opened), input.sort);
        const grouped = new Set(groupBy.map((group) => group.column));
        const asked = {
          ...scope,
          ...(input.days && dates
            ? {
                filter: andFilters(
                  scope.filter,
                  rowsAcross(dates.start, dates.end, input.days),
                ),
              }
            : {}),
          search: input.search,
          fields: opened.fields,
          offset: input.offset,
          limit: input.limit,
          timeZone: safeTimeZone(input.timeZone),
        };
        const page = await readPage(
          ctx.db,
          opened.engine,
          {
            ...asked,
            ...(groupBy.length > 0 ? { groupBy } : {}),
            ...(kanban && input.stack !== undefined
              ? {
                  filter: andFilters(
                    scope.filter,
                    placeRows(kanban, {
                      stack: input.stack,
                      lane: input.lane,
                    }),
                  ),
                }
              : {}),
            ...(kanban && input.stacks
              ? {
                  groupBy: [
                    ...(kanban.lane ? [kanban.lane.column] : []),
                    kanban.stack,
                  ].map((column) => ({ column, direction: "asc" as const })),
                }
              : {}),
            sort: shareSort(
              opened.fields.filter((name) => !grouped.has(name)),
              input.sort,
              opened.config.sort,
            ),
          },
          {
            total: true,
            groupsInTime: groupBy.length > 0,
            // Lane after lane, for what a board of many stops at: see
            // `boardCounts`.
            groups:
              input.stacks && !kanban?.lane
                ? "counts"
                : input.stacks || groupBy.length > 0
                  ? "starts"
                  : "none",
            budget: ctx.readBudget,
          },
        );
        const groups = grouped.size > 0 ? page.groups : [];
        const cut = (page.total ?? 0) > input.offset + page.rows.length;
        return {
          rows: publicRows(
            paintedShareRows(
              page.rows,
              opened.engine,
              opened.fields,
              opened.config.format,
              safeTimeZone(input.timeZone),
            ),
            opened.fields,
            fieldsHolding(opened.engine, "files"),
          ),
          total: page.total ?? 0,
          // How many rows each stack holds, by its field's value, each lane
          // and each stack in it: asked with `stacks`, a board is laid out
          // from them.
          ...boardCounts(
            input.stacks ? page.groups : [],
            Boolean(kanban?.lane),
          ),
          // The fields a grid's or a gallery's rows are grouped by, as they
          // were read, and each group's rows: how many, and from which on.
          // Neither where counting them took too long: the rows come alone.
          groupBy: groups.length > 0 ? groupBy.map(({ column }) => column) : [],
          groups,
          // What a calendar counts the rows of its days by, where the page
          // does not hold them all.
          days:
            cut && dates && opened.view.viewType === "calendar"
              ? await countedByDay(ctx, opened, dates, asked)
              : [],
        };
      }),
    ),
  /**
   * The rows a form offers for one of its links, to be chosen by their names:
   * those a search finds, or the ones `ids` names, chosen before the page was
   * opened. Nothing else of them leaves.
   */
  linkRows: asking({
    exception: "publicLink",
    asks: ["rows.write", "publish"],
    also: ["rows.read", "data.export"],
  })
    .input(
      z.object({
        token: tokenSchema,
        access: accessSchema,
        answer: answerSchema,
        ...ROWS_OFFERED,
      }),
    )
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const opened = await openShare(ctx, input, "rows.write");
        assertUnlocked(opened);
        if (opened.view.viewType !== "form") {
          throw new AppError("unknown_share");
        }
        // A form that takes no answers offers none of its choices either.
        assertTaking(opened.standing);
        return { rows: await offeredBy(ctx.db, opened, input) };
      }),
    ),
  submit: asking({
    exception: "publicLink",
    asks: ["rows.write", "publish"],
    also: ["rows.read", "data.export"],
  })
    .input(
      z.object({
        token: tokenSchema,
        access: accessSchema,
        // The one it corrects, by its key.
        answer: answerSchema,
        values: rowValuesSchema,
        // Of a row that is there: what the fields sent held on the page.
        seen: rowValuesSchema.optional(),
        // Of a new row: what its page calls this answer until it is taken.
        key: z.uuid().optional(),
        // The person's zone, for conditions on relative dates.
        timeZone: z.string().max(64).optional(),
      }),
    )
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const opened = await openShare(ctx, input, "rows.write");
        assertUnlocked(opened);
        if (opened.view.viewType !== "form") {
          throw new AppError("unknown_share");
        }
        const { given, ending } = await writeAnswer(
          {
            db: ctx.db,
            bus: ctx.bus,
            log: (error: unknown, message: string) =>
              logFault(ctx.req, error, message),
          },
          opened,
          input,
        );
        // Only what the form's own texts put in, and nothing else of the row.
        const { key, token, access } = input;
        const correctable =
          !opened.completes &&
          key !== undefined &&
          opened.config.form?.correctDays !== undefined &&
          (await mayCorrect(ctx, { token, access, answer: key }));
        return { ok: true as const, given, ending, correctable };
      }),
    ),
});
