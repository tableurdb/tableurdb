/**
 * A dashboard as an automation reads it (ADR 0307): with what its author may
 * take out as they are now, each figure worked out then, and written as a text
 * for the messages after it.
 */
import {
  AppError,
  dashboardText,
  dashboardWidgetConfigSchema,
  effectiveTableRole,
  keysIn,
  roleGrants,
  takingOut,
  type WidgetToSay,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { reachOf } from "./auth/access.js";
import { type Reader, readerEngines } from "./data/acl.js";
import {
  dashboardShownTo,
  getDashboard,
  widgetData,
} from "./data/dashboards.js";
import { addNames } from "./data/people-named.js";
import {
  fieldsWritten,
  type MessageStyle,
  valueSaid,
} from "./message-values.js";

/**
 * How long its figures are read for: those not reached by then are said not
 * read, and the message leaves with the others.
 */
const READING_MS = 60_000;

type Asked = { baseId: string; dashboardId: string };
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

/** Refuses a dashboard its author could not have an automation read. */
export async function assertDashboardRead(
  db: Database,
  authorId: string,
  asked: Asked,
): Promise<void> {
  await dashboardOf(db, await authorTakingOut(db, authorId), asked);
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
  const { dashboard, widgets } = await dashboardOf(db, reader, asked);
  const { engineOf } = await readerEngines(
    db,
    [...new Set(widgets.flatMap((widget) => tableOf(widget) ?? []))],
    reader,
  );
  const canReadTable = (tableId: string) =>
    roleGrants(
      effectiveTableRole(reader.bindings, tableId, asked.baseId),
      "rows.read",
    );
  const figure = async (widget: Widget): Promise<WidgetToSay> => {
    const { title, config } = widget;
    const tableId = tableOf(widget);
    if (tableId === undefined) throw new AppError("invalid_arguments");
    const data = await widgetData(
      { db },
      {
        widget,
        userId: reader.userId,
        bindings: reader.bindings,
        timeZone,
        canReadTable,
      },
    );
    if (data.kind === "withheld") return { is: "withheld", title };
    if (data.kind === "view_embed" || data.kind === "extension") {
      return { is: "elsewhere", title };
    }
    const columns = fieldsWritten(engineOf(tableId));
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
      widgets: said,
    },
    style.locale,
  );
}
