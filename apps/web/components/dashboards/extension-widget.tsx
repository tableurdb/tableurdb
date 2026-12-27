import {
  EXTENSION_ROWS,
  extensionFilePath,
  type FilterGroup,
  type InstalledExtension,
} from "@tableurdb/core";
import { Button, Loading, Skeleton } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useErrorText } from "../../lib/errors";
import { cellDisplay, intlLocale } from "../../lib/format";
import { useLocale } from "../../lib/i18n";
import { useTableChanges } from "../../lib/realtime";
import { useCatalog } from "../../lib/session";
import { useTRPC } from "../../lib/trpc";
import type { Collaborator } from "../../lib/types";
import { orderColumns, visibleColumns } from "../table/column-layout";
import {
  contextMessage,
  readyListener,
  rowAsked,
  rowsMessage,
  shownTheme,
} from "./extension-frame";

const NO_PEOPLE: ReadonlyMap<string, Collaborator> = new Map();

/** Calls back whenever the page's root says another theme. */
function onThemeChange(changed: () => void): () => void {
  const watch = new MutationObserver(changed);
  watch.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });
  return () => watch.disconnect();
}

/**
 * The theme the page is drawn in, followed: a choice made in the account's
 * menu and the system's own change at dusk both end on the page's root.
 */
function useShownTheme(): "light" | "dark" {
  return useSyncExternalStore(onThemeChange, () =>
    shownTheme(document.documentElement),
  );
}

/**
 * An extension on a dashboard (ADR 0240): the page its operator installed,
 * in a frame that has no origin. The frame holds no session and reaches
 * nothing; this page reads the view's rows as its reader may, and tells
 * them once the frame's page says it is ready, and again when they change,
 * through the port that page gave: no other page is told.
 */
export function ExtensionWidget(props: {
  baseId: string;
  tableId: string;
  viewId: string;
  /** The widget's title, which names the frame. */
  title: string;
  /** The extension as the instance holds it; null when it is not installed. */
  extension: InstalledExtension | null;
  /** The name the widget keeps, shown when the extension is not there. */
  extensionId: string;
  options: Readonly<Record<string, string>>;
  /** What the reader chose for the whole dashboard, on this table. */
  filter: FilterGroup | undefined;
  /** The dashboard is being arranged: the frame is drawn, and left alone. */
  arranging: boolean;
}) {
  const { t } = useLingui();
  const { extension } = props;
  if (!extension) {
    const name = props.extensionId;
    return (
      <p className="flex h-full items-center text-sm text-muted-foreground">
        {t`The extension “${name}” is not installed on this instance.`}
      </p>
    );
  }
  return <ExtensionFrame {...props} extension={extension} />;
}

function ExtensionFrame(props: {
  baseId: string;
  tableId: string;
  viewId: string;
  title: string;
  extension: InstalledExtension;
  options: Readonly<Record<string, string>>;
  filter: FilterGroup | undefined;
  arranging: boolean;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const theme = useShownTheme();
  const errorText = useErrorText();
  const navigate = useNavigate();
  const api = useTRPC();
  const catalog = useCatalog();
  const { extension, tableId, viewId, baseId, title, options } = props;
  const { arranging } = props;
  const readsRows = extension.reads === "rows";
  const table = catalog.data
    ?.find((base) => base.id === baseId)
    ?.tables.find((item) => item.id === tableId);
  const views = useQuery({
    ...api.catalog.views.queryOptions({ tableId }),
    enabled: readsRows,
  });
  const collaborators = useQuery({
    ...api.catalog.collaborators.queryOptions({ baseId }),
    enabled: readsRows,
  });
  const read = useQuery({
    ...api.rows.read.queryOptions({
      tableId,
      viewId,
      limit: EXTENSION_ROWS,
      withGroups: "none",
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      ...(props.filter ? { filter: props.filter } : {}),
    }),
    enabled: readsRows,
    // Its page goes on with the rows it was told until others are read.
    placeholderData: keepPreviousData,
  });
  // Its table's rows changed: they are read again, and told again.
  useTableChanges(readsRows ? tableId : undefined, () => void read.refetch());

  const frame = useRef<HTMLIFrameElement>(null);
  // The port the frame's page gave when it said it is ready: nothing is
  // told to a page still loading, and one that loads again (it moved to
  // another of its pages) gives another port and is told again.
  const [port, setPort] = useState<MessagePort | null>(null);
  const rows = read.data?.rows;
  const total = read.data?.total;
  const view = views.data?.views.find((item) => item.id === viewId);
  const columns = table
    ? visibleColumns(
        orderColumns(table.columns, view?.config.fieldOrder),
        view?.config.hiddenFields,
      )
    : undefined;
  const people = collaborators.data
    ? new Map(collaborators.data.users.map((person) => [person.id, person]))
    : NO_PEOPLE;
  // The view says which fields are given: without it, none is.
  const given =
    readsRows && rows && columns && view
      ? rowsMessage({
          columns,
          rows,
          total,
          text: (value, column) => cellDisplay(value, column, locale, people),
        })
      : null;
  // Told again only when what is told changed: a render tells nothing.
  const context = JSON.stringify(
    contextMessage({
      extension,
      title,
      locale: intlLocale(locale),
      theme,
      options,
    }),
  );
  const told = given ? JSON.stringify(given) : null;

  useEffect(() => {
    const listen = readyListener(
      () => frame.current?.contentWindow ?? null,
      setPort,
    );
    window.addEventListener("message", listen);
    return () => window.removeEventListener("message", listen);
  }, []);
  // A port is closed once another took its place, or the widget is gone.
  useEffect(() => () => port?.close(), [port]);

  useEffect(() => {
    if (!port) return;
    const listen = (event: MessageEvent) => {
      const rowId = rowAsked(event.data);
      // A row is opened for someone at work in the frame: a page that asks
      // by itself, as it loads, takes no one away from the dashboard, nor
      // from arranging it.
      if (arranging || document.activeElement !== frame.current) return;
      // A row it was given, and no other, opens in its table.
      if (rowId === null || !rows?.some((row) => row.id === rowId)) return;
      void navigate({
        to: "/b/$baseId/t/$tableId/{-$viewId}",
        params: { baseId, tableId, viewId },
        search: { row: rowId },
      });
    };
    port.addEventListener("message", listen);
    port.start();
    return () => port.removeEventListener("message", listen);
  }, [port, rows, navigate, baseId, tableId, viewId, arranging]);

  useEffect(() => {
    port?.postMessage(JSON.parse(context));
  }, [port, context]);
  useEffect(() => {
    if (told !== null) port?.postMessage(JSON.parse(told));
  }, [port, told]);

  if (readsRows && catalog.data && !table) {
    return (
      <p className="flex h-full items-center text-sm text-muted-foreground">
        {t`This table is no longer in the base.`}
      </p>
    );
  }
  if (readsRows && views.data && !view) {
    return (
      <p className="flex h-full items-center text-sm text-muted-foreground">
        {t`This view is not among those you may open, or is no longer in the table.`}
      </p>
    );
  }
  const failed = [read, views].find((query) => query.isError && !query.data);
  if (readsRows && failed) {
    return (
      <div className="flex h-full flex-col items-start justify-center gap-2">
        <p className="text-sm text-danger">{errorText(failed.error)}</p>
        <Button
          size="xs"
          variant="outline"
          disabled={failed.isFetching}
          onClick={() => void failed.refetch()}
        >
          {t`Try again`}
        </Button>
      </div>
    );
  }
  return (
    <div className="relative h-full w-full">
      {readsRows && !given ? (
        <Loading className="absolute inset-0">
          <Skeleton className="h-full" />
        </Loading>
      ) : null}
      <iframe
        ref={frame}
        title={title}
        src={extensionFilePath(extension.id, extension.entry)}
        // No origin: no cookie, no storage, nothing of this page. The
        // extension's own answer says the same; both hold.
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        // Nothing of the device: no camera, place, clipboard or screen.
        allow=""
        // While the dashboard is arranged, a widget carried over the frame
        // is dropped on its card, not taken by the frame's page.
        className={
          arranging
            ? "pointer-events-none h-full w-full border-0 bg-transparent"
            : "h-full w-full border-0 bg-transparent"
        }
      />
    </div>
  );
}
