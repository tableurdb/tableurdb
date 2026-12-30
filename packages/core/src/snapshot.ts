import { isStampColumn } from "./field-stamp";
import { AppError } from "./errors";
import { ownValue } from "./own-value";
import { ceilingOf, MAX_TABLE_FIELDS } from "./limits";
import { z } from "zod";
import { columnAclEntrySchema } from "./acl";
import {
  DASHBOARD_WIDGET_KINDS,
  dashboardWidgetConfigSchema,
  MAX_DASHBOARD_WIDGETS,
  widgetConfigOn,
  widgetPlace,
  widgetRowsMin,
} from "./dashboards";
import {
  type DashboardFilter,
  dashboardFiltersSchema,
  MAX_DASHBOARD_FILTERS,
} from "./dashboard-filters";
import {
  numberFormatSchema,
  rollupFnSchema,
  settingsFromBefore,
} from "./field-config";
import { filterGroupSchema } from "./filter";
import { zonedInstantSchema } from "./iso-date";
import { columnNameSchema, labelSchema } from "./names";
import {
  circuitDefinitionSchema,
  circuitKeySchema,
  columnDefinitionSchema,
  descriptionSchema,
  importIdSchema,
  MAX_COMMENT_FILES,
} from "./schemas";
import { snapshotViewConfigSchema, viewTypeSchema } from "./view-config";
import { PERMISSIONS, ROLES } from "./rbac";
import { MAX_ROW_TEMPLATES, rowTemplateValuesSchema } from "./row-template";
import { trimRuns } from "./plain-text";

/**
 * Portable JSON of one base: schema, views, optional rows. Versioned.
 * Version 2 adds members, people by email, and attachments: with files,
 * the JSON is `snapshot.json` in a ZIP archive that holds them
 * (`files/<id>`). Version 3 takes the rows out of the JSON (ADR 0076):
 * each table's rows are lines of their own entry, `rows/<key>.ndjson`,
 * written and read one at a time, so a snapshot holds as many rows as the
 * instance's export and import ceilings allow. Versions 1 and 2 still
 * import. Version 4 (ADR 0117) is version 3 with each row's dates, authors,
 * and status, and each table's circuit (ADR 0167): only what an instance
 * writes for itself, a restore point or a base's copy. It never leaves the
 * instance, and is refused from a file.
 */
export const SNAPSHOT_KIND = "tableurdb.base" as const;
export const SNAPSHOT_VERSION = 3 as const;
export const SNAPSHOT_KEPT_VERSION = 4 as const;

/** The most rows a version 1 or 2 snapshot carries inside its JSON. */
export const MAX_SNAPSHOT_ROWS = ceilingOf("snapshot.rows");
/** One row's line in a version 3 entry. */
export const MAX_SNAPSHOT_LINE_BYTES = ceilingOf("snapshot.line_bytes");
export const MAX_SNAPSHOT_TABLES = ceilingOf("snapshot.tables");
/** The views everyone has, of one table. */
export const MAX_SNAPSHOT_VIEWS = ceilingOf("snapshot.views");
/** A base's links, and as many lookups and rollups read through them. */
export const MAX_SNAPSHOT_LINKS = ceilingOf("snapshot.links");
/** Past these, a snapshot keeps the folders that hold a table. */
export const MAX_SNAPSHOT_FOLDERS = ceilingOf("snapshot.folders");
export const MAX_SNAPSHOT_BYTES = ceilingOf("snapshot.bytes");
/** An archive with files: under ZIP's 4 GiB without ZIP64. */
export const MAX_SNAPSHOT_ARCHIVE_BYTES = ceilingOf("snapshot.archive_bytes");
/**
 * What an archive's entries declare they hold, together, read before any
 * is inflated: deflate packs a run of one byte a thousand times over.
 */
export const MAX_SNAPSHOT_INFLATED_BYTES = ceilingOf("snapshot.inflated_bytes");
export const MAX_SNAPSHOT_FILES = ceilingOf("snapshot.files");
/** The most comments one table brings in an instance's own copy. */
export const MAX_SNAPSHOT_COMMENTS = ceilingOf("snapshot.comments");
export const MAX_SNAPSHOT_DASHBOARDS = ceilingOf("snapshot.dashboards");
/** The widgets of one dashboard. */
export const MAX_SNAPSHOT_WIDGETS = MAX_DASHBOARD_WIDGETS;
/** The JSON inside an archive. */
export const SNAPSHOT_ENTRY = "snapshot.json";

/**
 * Refuses an archive no instance reads back: past its size, or past what
 * its entries hold once inflated. Asked of an archive written, and of one
 * read before any entry is inflated.
 */
export function assertArchiveWeight(archive: {
  bytes: number;
  inflated: number;
}): void {
  if (
    archive.bytes > MAX_SNAPSHOT_ARCHIVE_BYTES ||
    archive.inflated > MAX_SNAPSHOT_INFLATED_BYTES
  ) {
    throw new AppError("too_large_snapshot");
  }
}

/** A file's id inside a snapshot: its entry is `files/<id>`. */
const fileIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

/** An attachment cell's file, by its id in the snapshot. */
export const snapshotFileRefSchema = z
  .object({ file: fileIdSchema, name: z.string().min(1).max(255) })
  .strict();

/**
 * A list read one item after the other, up to the first that is wrong: a
 * file may hold millions of wrong ones, and saying what is wrong with each
 * takes hundreds of times the room the file does.
 */
function listOf<Item extends z.ZodType>(
  item: Item,
  bounds: { min?: number; max: number },
) {
  return z
    .array(z.unknown())
    .min(bounds.min ?? 0)
    .max(bounds.max)
    .transform((values, context): Array<z.output<Item>> => {
      const read: Array<z.output<Item>> = [];
      for (const [index, value] of values.entries()) {
        const parsed = item.safeParse(value);
        if (!parsed.success) {
          const issue = parsed.error.issues[0];
          context.addIssue({
            code: "custom",
            message: issue?.message ?? "Invalid input",
            path: [index, ...(issue?.path ?? [])],
          });
          return z.NEVER;
        }
        read.push(parsed.data);
      }
      return read;
    });
}

/** The files a cell of a snapshot names at most. */
const MAX_CELL_REFS = ceilingOf("cell.list_items");

type SnapshotCell =
  | string
  | number
  | boolean
  | null
  | string[]
  | Array<z.infer<typeof snapshotFileRefSchema>>;

/** Whether a value is a cell's, its list read up to the first wrong item. */
function isCell(value: unknown): value is SnapshotCell {
  if (value === null) return true;
  if (Array.isArray(value)) {
    return (
      value.every((item) => typeof item === "string") ||
      (value.length <= MAX_CELL_REFS &&
        value.every((item) => snapshotFileRefSchema.safeParse(item).success))
    );
  }
  return (
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

const cellSchema = z.custom<SnapshotCell>(isCell);

/**
 * Whether what stands under each name is a cell, up to the first that is
 * not, but for the names told: a line's own keys, which are read apart.
 */
const holdsCells =
  (apart: readonly string[] = []) =>
  (row: unknown): boolean =>
    typeof row === "object" &&
    row !== null &&
    Object.entries(row).every(
      ([name, value]) => apart.includes(name) || isCell(value),
    );

/** A file an archive holds, checked against its size and SHA-256. */
const snapshotFileSchema = z
  .object({
    id: fileIdSchema,
    name: z.string().min(1).max(255),
    size: z.int().min(0),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();

/** A member's role on the base, by email: given back on request. */
/**
 * A role a member holds: one of the four, or a made role by its name and
 * what it gives (ADR 0128). The import finds the made role of that name
 * and those permissions where it lands, or gives that person nothing.
 */
const snapshotRoleSchema = z.union([
  z.enum(ROLES),
  z
    .object({
      name: z.string().trim().min(1).max(60),
      permissions: z.array(z.enum(PERMISSIONS)).min(1).max(PERMISSIONS.length),
    })
    .strict(),
]);
export type SnapshotRole = z.infer<typeof snapshotRoleSchema>;

/** When a role a snapshot keeps ends (ADR 0146): absent, it does not. */
const untilSchema = zonedInstantSchema.optional();

const snapshotMemberSchema = z
  .object({
    email: z.email().max(254),
    role: snapshotRoleSchema,
    until: untilSchema,
  })
  .strict();

/** A shared view of a table, by its place in the table's `views`. */
const viewPlaceSchema = z
  .int()
  .min(0)
  .max(MAX_SNAPSHOT_VIEWS - 1);

/**
 * The shared views an access may open (ADR 0211), by their places.
 * Absent: every one.
 */
const snapshotViewPlacesSchema = z
  .array(viewPlaceSchema)
  .max(MAX_SNAPSHOT_VIEWS)
  .optional();

/**
 * A person's own access to one table: the role that replaces the base's
 * there, and the rows and fields their rules leave them. Given back with
 * the members, so that nobody sees more of the new base than of the old.
 */
const snapshotTableAccessSchema = z
  .object({
    email: z.email().max(254),
    role: snapshotRoleSchema.optional(),
    until: untilSchema,
    rowFilter: filterGroupSchema.optional(),
    columns: listOf(columnAclEntrySchema, { max: MAX_TABLE_FIELDS }).optional(),
    views: snapshotViewPlacesSchema,
  })
  .strict();

/**
 * A group's role on the base, or on one table with the rules it carries,
 * as a restore point keeps it (version 4 only, ADR 0117): by the group's
 * id, which only the instance that made it knows.
 */
const snapshotGroupRoleSchema = z
  .object({ group: z.uuid(), role: snapshotRoleSchema, until: untilSchema })
  .strict();
const snapshotGroupAccessSchema = snapshotGroupRoleSchema
  .extend({
    rowFilter: filterGroupSchema.optional(),
    columns: listOf(columnAclEntrySchema, { max: MAX_TABLE_FIELDS }).optional(),
    views: snapshotViewPlacesSchema,
  })
  .strict();

/** The most groups a restore point keeps on the base, or on one table. */
const MAX_SNAPSHOT_GROUPS = ceilingOf("snapshot.groups");

/** A field as the file keeps it, its settings read as this version reads them. */
const snapshotColumnSchema = columnDefinitionSchema.transform((column) =>
  column.config
    ? { ...column, config: settingsFromBefore(column.fieldType, column.config) }
    : column,
);

const snapshotViewSchema = z
  .object({
    name: labelSchema,
    viewType: viewTypeSchema,
    config: snapshotViewConfigSchema.optional(),
    /**
     * Only who may change the table changes it. Written only when it is,
     * so that the version before reads the others.
     */
    locked: z.literal(true).optional(),
  })
  .strict();

const snapshotTableSchema = z
  .object({
    key: z
      .string()
      .regex(/^[a-z][a-z0-9_]{0,62}$/)
      .max(63),
    name: labelSchema,
    description: descriptionSchema.optional(),
    columns: listOf(snapshotColumnSchema, { min: 1, max: MAX_TABLE_FIELDS }),
    primary: columnNameSchema.optional(),
    views: listOf(snapshotViewSchema, { max: MAX_SNAPSHOT_VIEWS }).default([]),
    /**
     * Versions 1 and 2: row cells keyed by column name; `__id` is the
     * source row id for links.
     */
    rows: listOf(
      z.custom(holdsCells()).pipe(z.record(z.string(), cellSchema)),
      { max: MAX_SNAPSHOT_ROWS },
    ).optional(),
    /** Version 3: how many lines the table's entry holds. */
    rowCount: z.int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
    /** Version 3, with the members: each person's own access to the table. */
    access: listOf(snapshotTableAccessSchema, { max: 5_000 }).optional(),
    /** Version 4: each group's role on the table, with its rules. */
    groups: listOf(snapshotGroupAccessSchema, {
      max: MAX_SNAPSHOT_GROUPS,
    }).optional(),
    /** The folder the table is kept in, by its name; none: the base's root. */
    folder: labelSchema.optional(),
    /**
     * Version 4: how many lines the table's comments' entry holds, written
     * only for a table whose rows have some.
     */
    comments: z.int().min(1).max(MAX_SNAPSHOT_COMMENTS).optional(),
    /**
     * Version 4: the table's status circuit, its made roles by their ids
     * (ADR 0167). Written only when it is not the one a new table has, so
     * that the version before reads the others.
     */
    circuit: circuitDefinitionSchema.optional(),
    /**
     * Its opens are on the trail (ADR 0093). Written only when they are,
     * so that the version before reads the others.
     */
    trailReads: z.literal(true).optional(),
    /**
     * What a new row may start from (ADR 0228), people left out. Written
     * only when the table has some, for the same reason.
     */
    rowTemplates: listOf(
      z.strictObject({ name: labelSchema, values: rowTemplateValuesSchema }),
      { max: MAX_ROW_TEMPLATES },
    ).optional(),
    /**
     * The fields in their order, links and computed ones with the others.
     * Written only when it is not the order an import gives them by itself
     * (its `columns`, its links, its lookups and rollups, its formulas).
     */
    order: z
      .array(columnNameSchema)
      .max(MAX_TABLE_FIELDS + 3 * MAX_SNAPSHOT_LINKS)
      .optional(),
  })
  .strict();

/**
 * A dashboard's widget: its settings as the dashboard keeps them, but for
 * the table and the view it reads. Those are ids of the base it was made
 * in: a snapshot names the table by its key, and the view by its rank
 * among that table's views. A text reads neither.
 */
const snapshotWidgetSchema = z
  .object({
    title: labelSchema,
    kind: z.enum(DASHBOARD_WIDGET_KINDS),
    ...widgetPlace,
    table: z.string().min(1).max(63).optional(),
    view: viewPlaceSchema.optional(),
    config: z.record(z.string(), z.unknown()),
  })
  .strict();

/** A dashboard: its name, and its widgets where they sit. */
const snapshotDashboardSchema = z
  .object({
    name: labelSchema,
    description: descriptionSchema.optional(),
    /**
     * The filters it shares (ADR 0253), each field's table named by its
     * key, as a widget's is. Written only for a dashboard that has some.
     */
    filters: z
      .array(
        z
          .object({
            id: z.string(),
            label: labelSchema,
            fields: z.array(
              z
                .object({
                  table: z.string().min(1).max(63),
                  column: columnNameSchema,
                })
                .strict(),
            ),
          })
          .strict(),
      )
      .max(MAX_DASHBOARD_FILTERS)
      .optional(),
    widgets: listOf(snapshotWidgetSchema, { max: MAX_SNAPSHOT_WIDGETS }),
    /**
     * The widgets the snapshot could not hold: those that read a table
     * that lives in a client's database, or a view only one person has.
     */
    left: z.int().min(1).max(Number.MAX_SAFE_INTEGER).optional(),
  })
  .strict();

/** An id that stands for the table or the view a widget will read. */
const SOME_ID = "00000000-0000-4000-8000-000000000000";

type SnapshotFilter = NonNullable<
  z.infer<typeof snapshotDashboardSchema>["filters"]
>[number];

/**
 * A dashboard's filters over the tables made from a snapshot, by the id each
 * key was given; none when they do not read, or name a table it does not
 * list.
 */
export function dashboardFiltersOn(
  filters: readonly SnapshotFilter[],
  idOf: (key: string) => string | undefined,
): DashboardFilter[] | undefined {
  const read = dashboardFiltersSchema.safeParse(
    filters.map((filter) => ({
      ...filter,
      fields: filter.fields.map(({ table, column }) => ({
        tableId: idOf(table),
        column,
      })),
    })),
  );
  return read.success ? read.data : undefined;
}

/** A folder of tables: a name, and its place by its rank in the list. */
const snapshotFolderSchema = z.object({ name: labelSchema }).strict();

/**
 * The rows a link field offers: those of a shared view of the linked
 * table, by its place there, or those a filter keeps.
 */
const snapshotSelectionSchema = z.union([
  z.object({ view: viewPlaceSchema }).strict(),
  z.object({ filter: filterGroupSchema }).strict(),
]);
export type SnapshotSelection = z.infer<typeof snapshotSelectionSchema>;

const snapshotLinkSchema = z
  .object({
    from: z.string().min(1).max(63),
    to: z.string().min(1).max(63),
    name: columnNameSchema.optional(),
    label: labelSchema,
    inverseLabel: labelSchema,
    /** The other end's field name, so lookups and views that use it resolve. */
    inverseName: columnNameSchema.optional(),
    /** False for a one-way link: no field on the other table. */
    twoWay: z.boolean().default(true),
    multiple: z.boolean(),
    /**
     * What each end says of itself and the rows it offers. Written only
     * when it has some, so that the version before reads the others.
     */
    description: descriptionSchema.optional(),
    selectFrom: snapshotSelectionSchema.optional(),
    inverseDescription: descriptionSchema.optional(),
    inverseSelectFrom: snapshotSelectionSchema.optional(),
    /**
     * Versions 1 and 2: source row `__id` → target `__id` list. In version
     * 3 a row's line names its targets' sequence numbers under `name`.
     */
    links: listOf(
      z
        .object({
          from: z.string().min(1).max(64),
          to: listOf(z.string().min(1).max(64), {
            min: 1,
            max: MAX_SNAPSHOT_ROWS,
          }),
        })
        .strict(),
      { max: MAX_SNAPSHOT_ROWS },
    ).optional(),
  })
  .strict();

const snapshotComputedSchema = z
  .object({
    table: z.string().min(1).max(63),
    name: columnNameSchema.optional(),
    label: labelSchema,
    relation: columnNameSchema,
    target: columnNameSchema,
    fn: rollupFnSchema.optional(),
    /**
     * Its description, the linked rows it reads (absent: every one), and
     * how a rollup shows its figure. Written only when it has some.
     */
    description: descriptionSchema.optional(),
    filter: filterGroupSchema.optional(),
    number: numberFormatSchema.optional(),
  })
  .strict();

export const baseSnapshotSchema = z
  .object({
    kind: z.literal(SNAPSHOT_KIND),
    version: z.union([
      z.literal(1),
      z.literal(2),
      z.literal(SNAPSHOT_VERSION),
      z.literal(SNAPSHOT_KEPT_VERSION),
    ]),
    exportedAt: z.string().min(1).max(40).optional(),
    base: z
      .object({
        name: labelSchema,
        description: descriptionSchema.optional(),
      })
      .strict(),
    tables: listOf(snapshotTableSchema, { min: 1, max: MAX_SNAPSHOT_TABLES }),
    links: listOf(snapshotLinkSchema, { max: MAX_SNAPSHOT_LINKS }).default([]),
    computed: listOf(snapshotComputedSchema, {
      max: MAX_SNAPSHOT_LINKS,
    }).default([]),
    /** Version 2: the base's members. User cells hold their emails. */
    members: listOf(snapshotMemberSchema, { max: 5_000 }).optional(),
    /**
     * Version 4: each group's role on the base, as it was. Absent from a
     * restore point made before it was kept, whose groups are read as they
     * are now.
     */
    groups: listOf(snapshotGroupRoleSchema, {
      max: MAX_SNAPSHOT_GROUPS,
    }).optional(),
    /** Version 2, with an archive: the files attachment cells name. */
    files: listOf(snapshotFileSchema, { max: MAX_SNAPSHOT_FILES }).optional(),
    /**
     * The folders the base keeps its tables in, in their order. Written
     * only for a base that has some: a base without folders gives the
     * snapshot it always gave.
     */
    folders: listOf(snapshotFolderSchema, {
      max: MAX_SNAPSHOT_FOLDERS,
    }).optional(),
    /**
     * The base's dashboards, in their order. Written only for a base that
     * has some, as the folders are.
     */
    dashboards: listOf(snapshotDashboardSchema, {
      max: MAX_SNAPSHOT_DASHBOARDS,
    }).optional(),
  })
  .strict()
  .superRefine((snapshot, context) => {
    // Groups are an instance's own, and so are the roles a circuit's steps
    // name: only its own copy has them.
    if (
      snapshot.version !== SNAPSHOT_KEPT_VERSION &&
      (snapshot.groups !== undefined ||
        snapshot.tables.some(
          (table) => table.groups !== undefined || table.circuit !== undefined,
        ))
    ) {
      context.addIssue({ code: "custom", message: "Invalid snapshot" });
    }
    // A base names each dashboard once. A widget reads a table the
    // snapshot lists and, when it reads a view, one of that table's;
    // its settings are those of its kind, and name no id of another base.
    const dashboards = snapshot.dashboards ?? [];
    const views = new Map(
      snapshot.tables.map((table) => [table.key, table.views.length]),
    );
    const ranks = new Map(
      snapshot.tables.map((table, rank) => [
        table.key,
        `${SOME_ID.slice(0, -6)}${String(rank).padStart(6, "0")}`,
      ]),
    );
    const readable = dashboards.every(
      (dashboard) =>
        dashboardFiltersOn(dashboard.filters ?? [], (key) => ranks.get(key)) !==
          undefined &&
        dashboard.widgets.every((widget) => {
          const reads = widget.table !== undefined;
          const listed = reads ? views.get(widget.table ?? "") : 0;
          return (
            listed !== undefined &&
            (widget.view === undefined || widget.view < listed) &&
            widget.h >= widgetRowsMin(widget.kind) &&
            !("tableId" in widget.config) &&
            !("viewId" in widget.config) &&
            dashboardWidgetConfigSchema.safeParse({
              kind: widget.kind,
              config: widgetConfigOn(
                widget.config,
                reads ? SOME_ID : undefined,
                widget.view === undefined ? undefined : SOME_ID,
              ),
            }).success
          );
        }),
    );
    if (
      !readable ||
      new Set(dashboards.map((dashboard) => dashboard.name)).size !==
        dashboards.length
    ) {
      context.addIssue({ code: "custom", message: "dashboards" });
    }
    // A link joins two tables the snapshot lists, and a lookup or a rollup
    // sits on one: the import would leave it out, and its values with it.
    const keys = new Set(snapshot.tables.map((table) => table.key));
    const listed = (from: SnapshotSelection | undefined, key: string) =>
      !from || !("view" in from) || from.view < (views.get(key) ?? 0);
    if (
      snapshot.links.some(
        (link) =>
          !keys.has(link.from) ||
          !keys.has(link.to) ||
          !listed(link.selectFrom, link.to) ||
          !listed(link.inverseSelectFrom, link.from),
      ) ||
      snapshot.computed.some((item) => !keys.has(item.table))
    ) {
      context.addIssue({ code: "custom", message: "links" });
    }
    // A table sits in a folder the snapshot lists, and a base names each
    // folder once.
    const folders = new Set(snapshot.folders?.map((folder) => folder.name));
    if (
      folders.size !== (snapshot.folders?.length ?? 0) ||
      snapshot.tables.some(
        (table) => table.folder !== undefined && !folders.has(table.folder),
      )
    ) {
      context.addIssue({ code: "custom", message: "folders" });
    }
    // Versions 3 and 4 keep their rows in their entries, versions 1 and 2
    // in the JSON: one place each, never both.
    const lines = snapshot.version >= SNAPSHOT_VERSION;
    for (const table of snapshot.tables) {
      if (lines ? table.rows !== undefined : table.rowCount !== undefined) {
        context.addIssue({ code: "custom", message: "rows" });
      }
    }
    if (lines && snapshot.links.some((link) => link.links !== undefined)) {
      context.addIssue({ code: "custom", message: "links" });
    }
    // Comments come only in an instance's own copy, beside rows.
    for (const table of snapshot.tables) {
      if (
        table.comments !== undefined &&
        (snapshot.version !== SNAPSHOT_KEPT_VERSION || !table.rowCount)
      ) {
        context.addIssue({ code: "custom", message: "comments" });
      }
    }
  });

/** The entry of a version 3 archive that holds a table's rows. */
export function snapshotRowsEntry(key: string): string {
  return `rows/${key}.ndjson`;
}

/**
 * Version 4: a table's comments, a line each, in the order they were
 * written. Only an instance's own copy carries them (ADR 0122).
 */
export function snapshotCommentsEntry(key: string): string {
  return `comments/${key}.ndjson`;
}

/**
 * The highest sequence number or place a file may give a row. A table goes
 * on from the highest number it holds, and every table's new rows from the
 * highest place: past this, they could soon take no new row.
 */
const MAX_LINE_NUMBER = BigInt(Number.MAX_SAFE_INTEGER);

/** Digits within that bound, read only once they are few enough to read. */
function withinLineNumbers(digits: string): boolean {
  return (
    digits.length <= 16 &&
    /^\d+$/.test(digits) &&
    BigInt(digits) <= MAX_LINE_NUMBER
  );
}

/** A row's sequence number and place, as a version 3 line names them. */
const lineSeqSchema = z
  .string()
  .regex(/^[1-9]\d{0,15}$/)
  .refine(withinLineNumbers);
/** A number and a place as a table of this instance holds them. */
const ownLineSeqSchema = z.string().regex(/^[1-9]\d{0,18}$/);
const ownLinePositionSchema = z
  .string()
  .regex(/^-?\d{1,19}(?:\.\d{1,16000})?$/)
  .max(16_100);
const linePositionSchema = ownLinePositionSchema.refine((value) =>
  withinLineNumbers((value.split(".", 1)[0] ?? "").replace("-", "")),
);

/**
 * Where a version 4 line keeps its row's state: a key no field can be
 * named, so that it never stands for a cell.
 */
export const ROW_STATE_KEY = "@row";

/** An instant to the microsecond, in UTC, as the database gives it. */
const rowInstantSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/);
const rowAuthorSchema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
  .nullable();

/** What a row was when an instance copied it for itself (version 4). */
export const snapshotRowStateSchema = z
  .object({
    status: circuitKeySchema,
    createdAt: rowInstantSchema,
    updatedAt: rowInstantSchema,
    createdBy: rowAuthorSchema,
    updatedBy: rowAuthorSchema,
    /**
     * When, or by whom, chosen fields last changed (ADR 0274), by the column
     * that keeps it, written only when a field says it, so that the version
     * before reads the others.
     */
    fields: z
      .record(
        z.string().max(63).refine(isStampColumn),
        z.union([rowInstantSchema, rowAuthorSchema]),
      )
      .optional(),
  })
  .strict();

export type SnapshotRowState = z.infer<typeof snapshotRowStateSchema>;

const commentIdSchema = rowAuthorSchema.unwrap();

/**
 * A comment as an instance copies it for itself (version 4): on the row of
 * that number, by those accounts, with its replies, its edit, its removal
 * and its resolution as they were.
 */
export const snapshotCommentSchema = z
  .object({
    id: commentIdSchema,
    row: ownLineSeqSchema,
    parent: commentIdSchema.nullable(),
    author: commentIdSchema,
    body: z.string().max(4_000),
    createdAt: rowInstantSchema,
    updatedAt: rowInstantSchema.nullable(),
    deletedAt: rowInstantSchema.nullable(),
    resolvedAt: rowInstantSchema.nullable(),
    resolvedBy: rowAuthorSchema,
    /**
     * The field it is about, by name, written only when it is about one, so
     * that the version before reads the others.
     */
    field: columnNameSchema.optional(),
    /** The files it carries, written only when it carries some. */
    files: z.array(snapshotFileRefSchema).max(MAX_COMMENT_FILES).optional(),
  })
  .strict();

export type SnapshotComment = z.infer<typeof snapshotCommentSchema>;

/**
 * Where a line keeps the values of fields named like its own keys: a field
 * may be called `__seq` or `__position`, and is not the row's number.
 */
const LINE_FIELDS_KEY = "@fields";
const lineFieldsSchema = z
  .object({ __seq: cellSchema.optional(), __position: cellSchema.optional() })
  .strict();

/**
 * One row of a version 3 entry: its cells by column name, its sequence
 * number (`__seq`) and place (`__position`), and under each link's name the
 * sequence numbers of the rows it links to.
 */
export const snapshotLineSchema = z.custom(holdsCells([LINE_FIELDS_KEY])).pipe(
  z
    .object({
      __seq: lineSeqSchema,
      __position: linePositionSchema,
      [LINE_FIELDS_KEY]: lineFieldsSchema.optional(),
    })
    .catchall(cellSchema),
);

/**
 * A line of a copy the instance made of its own table: the row's number as
 * that table holds it and, in version 4, its state.
 */
export const ownSnapshotLineSchema = z
  .custom(holdsCells([LINE_FIELDS_KEY, ROW_STATE_KEY]))
  .pipe(
    z
      .object({
        __seq: ownLineSeqSchema,
        __position: ownLinePositionSchema,
        [LINE_FIELDS_KEY]: lineFieldsSchema.optional(),
        [ROW_STATE_KEY]: snapshotRowStateSchema.optional(),
      })
      .catchall(cellSchema),
  );

export type SnapshotLine = {
  __seq: string;
  __position: string;
  [key: string]: unknown;
};

/** A row as a line holds it: its number, place, state, and cells. */
export function writeSnapshotLine(input: {
  seq: string;
  position: string;
  cells: Readonly<Record<string, unknown>>;
  state?: SnapshotRowState | undefined;
}): SnapshotLine {
  const { __seq: seqField, __position: placeField, ...cells } = input.cells;
  const apart = {
    ...(seqField === undefined ? {} : { __seq: seqField }),
    ...(placeField === undefined ? {} : { __position: placeField }),
  };
  return {
    __seq: input.seq,
    __position: input.position,
    ...cells,
    ...(Object.keys(apart).length > 0 ? { [LINE_FIELDS_KEY]: apart } : {}),
    ...(input.state ? { [ROW_STATE_KEY]: input.state } : {}),
  };
}

/** A line's fields by name, those kept apart among them. */
export function snapshotLineCells(line: SnapshotLine): Record<string, unknown> {
  const {
    __seq: _seq,
    __position: _position,
    [ROW_STATE_KEY]: _state,
    [LINE_FIELDS_KEY]: apart,
    ...cells
  } = line;
  return { ...cells, ...(apart as Record<string, unknown> | undefined) };
}

/** One field of a line, by its name. */
export function snapshotLineField(line: SnapshotLine, name: string): unknown {
  if (name !== "__seq" && name !== "__position") return ownValue(line, name);
  return (line[LINE_FIELDS_KEY] as Record<string, unknown> | undefined)?.[name];
}

/** The keys with which a row would say what state it is in. */
const ROW_STATE_CLAIMS = [
  ROW_STATE_KEY,
  "__status",
  "__created_at",
  "__updated_at",
  "__created_by",
  "__updated_by",
];

/**
 * Whether a row from a file says what state it is in, by a key that is none
 * of its table's fields. Only an instance's own copy is believed on that.
 */
export function claimsRowState(
  row: Readonly<Record<string, unknown>>,
  fields: ReadonlySet<string>,
): boolean {
  return ROW_STATE_CLAIMS.some(
    (key) => Object.hasOwn(row, key) && !fields.has(key),
  );
}

/** The rows a snapshot carries, in its JSON or in its entries. */
export function snapshotRowCount(snapshot: {
  tables: ReadonlyArray<{ rows?: readonly unknown[]; rowCount?: number }>;
}): number {
  return snapshot.tables.reduce(
    (sum, table) => sum + (table.rows?.length ?? table.rowCount ?? 0),
    0,
  );
}

/**
 * What a snapshot holds, for the person about to import it. Its members
 * are counted without that person: whoever imports a base owns it,
 * whatever role the file gave them, so they have none to be given back.
 */
export function snapshotSummary(
  snapshot: BaseSnapshot,
  importer: string,
): {
  name: string;
  tables: number;
  dashboards: number;
  rows: number;
  files: number;
  members: number;
} {
  const self = importer.toLowerCase();
  return {
    name: snapshot.base.name,
    tables: snapshot.tables.length,
    dashboards: snapshot.dashboards?.length ?? 0,
    rows: snapshotRowCount(snapshot),
    files: snapshot.files?.length ?? 0,
    members: (snapshot.members ?? []).filter(
      (member) => member.email.toLowerCase() !== self,
    ).length,
  };
}

export type SnapshotFile = z.infer<typeof snapshotFileSchema>;
export type SnapshotFileRef = z.infer<typeof snapshotFileRefSchema>;
export type BaseSnapshot = z.infer<typeof baseSnapshotSchema>;
export type SnapshotTable = z.infer<typeof snapshotTableSchema>;
export type SnapshotLink = z.infer<typeof snapshotLinkSchema>;
export type SnapshotDashboard = z.infer<typeof snapshotDashboardSchema>;

export const exportSnapshotJobInputSchema = z
  .object({
    baseId: z.uuid(),
    withData: z.boolean().default(true),
  })
  .strict();
/**
 * A copy of a base in one step: its snapshot read into a new base, so the
 * copy carries what a snapshot does (rows, attachments, and user cells by
 * email).
 */
export const duplicateBaseJobInputSchema = z
  .object({
    baseId: z.uuid(),
    name: labelSchema,
    withData: z.boolean().default(true),
  })
  .strict();
export const duplicateBaseInputSchema = z
  .object({
    baseId: z.uuid(),
    name: labelSchema.optional(),
    withData: z.boolean().default(true),
  })
  .strict();

export const importSnapshotJobInputSchema = z
  .object({
    /** Staged upload id from `POST /api/snapshot/upload`. */
    snapshotId: importIdSchema,
    name: labelSchema.optional(),
    /** Gives members with an account here their role back. */
    restoreMembers: z.boolean().default(false),
    /** Where the base is created, as for `createBase`. */
    workspaceId: z.uuid().optional(),
  })
  .strict();
/** Filename for a downloaded snapshot: an archive when it holds files. */
export function snapshotFilename(baseName: string, archive = false): string {
  const safe = trimRuns(
    baseName
      .normalize("NFKD")
      .replace(/\p{M}+/gu, "")
      .replace(/[^\w.-]+/g, "_"),
    "_",
  ).slice(0, 80);
  return `${safe || "base"}.tableurdb.${archive ? "zip" : "json"}`;
}
