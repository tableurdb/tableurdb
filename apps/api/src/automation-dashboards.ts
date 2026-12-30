/**
 * A dashboard as an automation reads it (ADR 0307): with what its author may
 * take out as they are now, each figure worked out then, and written as a text
 * for the messages after it.
 */
import {
  AppError,
  type DashboardFilter,
  dashboardFilterOn,
  dashboardFiltersFor,
  dashboardText,
  dashboardWidgetConfigSchema,
  effectiveTableRole,
  type EngineCatalog,
  figureDatedBy,
  type FilteredField,
  type KeptChoices,
  keysIn,
  roleGrants,
  takingOut,
  type WidgetToSay,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { reachOf } from "./auth/access.js";
import {
  choicesRead,
  type ChoicesRead,
  fieldsChosenIn,
} from "./dashboard-choices.js";
import { type Reader, readerEngines } from "./data/acl.js";
import {
  dashboardShownTo,
  filterTables,
  getDashboard,
  storedFilters,
  widgetData,
} from "./data/dashboards.js";
import { addNames } from "./data/people-named.js";
import {
  fieldsWritten,
  messageStyle,
  type MessageStyle,
  valueSaid,
} from "./message-values.js";

/**
 * How long its figures are read for: those not reached by then are said not
 * read, and the message leaves with the others.
 */
const READING_MS = 60_000;

type Asked = {
  baseId: string;
  dashboardId: string;
  /** What is chosen of its filters (ADR 0309). */
  filters?: KeptChoices | undefined;
};
type Board = Awaited<ReturnType<typeof getDashboard>>;
type Widget = Board["widgets"][number];

/** Its author, holding what lets them take rows out and nothing else. */
async function authorTakingOut(db: Database, userId: string): Promise<Reader> {
  const { bindings } = await reachOf(db, { author: userId });
  return { userId, bindings: takingOut(bindings) };
}

/** The dashboard asked for, of that base and shown to `reader`. */
async function dashboardOf(
  db: Database,
  reader: Reader,
  { baseId, dashboardId }: Asked,
): Promise<Board> {
  const board = await getDashboard(db, dashboardId);
  if (board.dashboard.baseId !== baseId) {
    throw new AppError("unknown_dashboard");
  }
  if (!(await dashboardShownTo(db, reader.bindings, board.dashboard))) {
    throw new AppError("access_denied");
  }
  return board;
}

/** What a dashboard's figures and its filters are read from. */
type Ground = {
  tables: ReadonlyMap<
    string,
    { engine: EngineCatalog; fields: readonly FilteredField[] }
  >;
  canReadTable: (tableId: string) => boolean;
  /** Its filters, on the fields its reader is shown. */
  filters: DashboardFilter[];
  /** What is chosen of them. */
  chosen: ChoicesRead;
};

async function groundOf(
  db: Database,
  reader: Reader,
  { dashboard, widgets }: Board,
  kept: KeptChoices,
  { style, timeZone }: { style: MessageStyle; timeZone: string },
): Promise<Ground> {
  const stored = storedFilters(dashboard);
  const { engineOf, rows } = await readerEngines(
    db,
    [
      ...new Set([
        ...widgets.flatMap((widget) => tableOf(widget) ?? []),
        ...filterTables(stored),
      ]),
    ],
    reader,
  );
  const tables = new Map(
    rows.tables.map(({ id }) => {
      const engine = engineOf(id);
      return [id, { engine, fields: fieldsChosenIn(engine) }] as const;
    }),
  );
  const canReadTable = (tableId: string) =>
    roleGrants(
      effectiveTableRole(reader.bindings, tableId, dashboard.baseId),
      "rows.read",
    );
  const filters = dashboardFiltersFor(
    stored,
    (tableId, column) =>
      canReadTable(tableId) &&
      tables.get(tableId)?.engine.access?.hidden(tableId, column) !== true,
  );
  const asking = { db, reader, style, timeZone };
  return {
    tables,
    canReadTable,
    filters,
    chosen: await choicesRead(asking, filters, kept, tables),
  };
}

/** Refuses a dashboard its author could not have an automation read. */
export async function assertDashboardRead(
  db: Database,
  authorId: string,
  asked: Asked,
): Promise<void> {
  const reader = await authorTakingOut(db, authorId);
  const board = await dashboardOf(db, reader, asked);
  if (!asked.filters) return;
  await groundOf(db, reader, board, asked.filters, {
    style: messageStyle("en", "UTC"),
    timeZone: "UTC",
  });
}

/** What a widget that draws no figure says; undefined for one that does. */
function drawnElsewhere({
  kind,
  title,
  config,
}: Widget): WidgetToSay | undefined {
  if (kind === "text") {
    const text = typeof config.text === "string" ? config.text : "";
    return { is: "text", title, text };
  }
  return kind === "view_embed" || kind === "extension"
    ? { is: "elsewhere", title }
    : undefined;
}

/** The table a widget reads, if it still says one. */
function tableOf({ kind, config }: Widget): string | undefined {
  const read = dashboardWidgetConfigSchema.safeParse({ kind, config });
  return read.success && read.data.kind !== "text"
    ? read.data.config.tableId
    : undefined;
}

/**
 * The dashboard as a text. A figure that cannot be read is said so beside the
 * others; when none can, that is what fails.
 */
export async function dashboardInWords(
  deps: {
    db: Database;
    webOrigin: string;
    log: (error: unknown, message: string) => void;
  },
  authorId: string,
  asked: Asked,
  {
    style,
    timeZone,
    readingMs = READING_MS,
  }: { style: MessageStyle; timeZone: string; readingMs?: number },
): Promise<string> {
  const { db } = deps;
  const reader = await authorTakingOut(db, authorId);
  const board = await dashboardOf(db, reader, asked);
  const { dashboard, widgets } = board;
  const { tables, canReadTable, filters, chosen } = await groundOf(
    db,
    reader,
    board,
    asked.filters ?? {},
    { style, timeZone },
  );
  const figure = async (widget: Widget): Promise<WidgetToSay> => {
    const { title, config } = widget;
    const table = tables.get(tableOf(widget) ?? "");
    if (!table) throw new AppError("invalid_arguments");
    const { engine, fields } = table;
    const kept = dashboardFilterOn(filters, chosen.choices, {
      id: engine.table.id,
      fields,
      datedBy: figureDatedBy(widget),
    });
    const data = await widgetData(
      { db },
      {
        widget,
        userId: reader.userId,
        bindings: reader.bindings,
        timeZone,
        filter: kept.filter,
        chosen: kept.chosen,
        canReadTable,
      },
    );
    if (data.kind === "withheld") return { is: "withheld", title };
    if (data.kind === "view_embed" || data.kind === "extension") {
      return { is: "elsewhere", title };
    }
    const columns = fieldsWritten(engine);
    const measured = columns.find(({ name }) => name === config.column);
    const names = new Map<string, string>();
    if (data.kind === "metric") {
      if (data.fn === "last" && measured?.holds === "people") {
        await addNames(db, names, keysIn(data.value));
      }
    } else {
      for (const { id, displayName } of data.named) names.set(id, displayName);
    }
    const people = new Map(
      [...names].map(([id, displayName]) => [id, { displayName }]),
    );
    const states = data.kind === "metric" ? null : data.states;
    return {
      is: "figure",
      title,
      data,
      apart: kept.apart.map(({ label }) => label),
      config,
      columns,
      people,
      state: (key) => states?.find((state) => state.key === key)?.label ?? key,
      value: (value) =>
        measured ? valueSaid(value, measured, people, style) : "",
    };
  };

  const until = performance.now() + readingMs;
  const said: WidgetToSay[] = [];
  let read = 0;
  let missed: Error | undefined;
  for (const widget of widgets) {
    const { title } = widget;
    const elsewhere = drawnElsewhere(widget);
    if (elsewhere) {
      said.push(elsewhere);
      continue;
    }
    if (performance.now() >= until) {
      said.push({ is: "unread", title });
      continue;
    }
    try {
      const drawn = await figure(widget);
      if (drawn.is === "withheld") missed ??= new AppError("access_denied");
      else read += 1;
      said.push(drawn);
    } catch (error) {
      missed ??=
        error instanceof Error
          ? error
          : new Error("Figure not read", { cause: error });
      deps.log(error, "a figure of a dashboard was not read");
      said.push({ is: "unread", title });
    }
  }
  if (read === 0 && missed) throw missed;
  return dashboardText(
    {
      name: dashboard.name,
      address: `${deps.webOrigin}/b/${dashboard.baseId}/dashboards/${dashboard.id}`,
      search:
        chosen.said.length > 0
          ? `?filters=${encodeURIComponent(JSON.stringify(chosen.address))}`
          : "",
      chosen: chosen.said,
      widgets: said,
    },
    style.locale,
  );
}
