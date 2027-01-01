import { cellText, ownValue, rowFormat } from "@tableurdb/core";
import { cn, Dialog, DialogContent, Input } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { useEffect } from "react";
import type { ErrorCode } from "@tableurdb/core";
import { refusedAs } from "../../lib/errors";
import { shownText } from "../../lib/formatted-text";
import { useLocale } from "../../lib/i18n";
import { useTRPC } from "../../lib/trpc";
import type { CatalogColumn } from "../../lib/types";
import { CellValueView } from "../fields/cell-value";
import { formatClass } from "../table/cell-format";
import { drawnFields } from "../views/card-fields";
import { NO_PEOPLE } from "../../lib/people";

/**
 * What the pages of a public link share, whatever they draw its rows as:
 * a list, cards, a calendar.
 */

/** A link names no one: whoever opens it is told of no account. */
/** Where the visitor is: a moment's day is counted there. */
export const TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

/** A row as a link gives it: the fields it shows, under their names. */
export type LinkRow = Readonly<Record<string, unknown>>;

/**
 * The field a link's row is named by: the one its view names, else the
 * table's primary field, else the first the link shows.
 */
export function titleFieldOf(
  columns: readonly CatalogColumn[],
  titleColumn: string | undefined,
): CatalogColumn | undefined {
  return (
    (titleColumn
      ? columns.find((column) => column.name === titleColumn)
      : undefined) ??
    columns.find((column) => column.isPrimary) ??
    columns[0]
  );
}

/**
 * How a link's page names a row where it draws it by its name alone, a
 * day's chip or a card: by its title field as the link shows it, else by
 * its number, in that field's own format.
 */
export function useRowNames(
  columns: readonly CatalogColumn[],
  titleColumn: string | undefined,
) {
  const { locale } = useLocale();
  const titleField = titleFieldOf(columns, titleColumn);
  return {
    titleField,
    title: (row: LinkRow): string =>
      (titleField
        ? shownText(
            ownValue(row, titleField.name),
            titleField,
            locale,
            NO_PEOPLE,
          )
        : "") || `#${cellText(row.tableurdb_seq)}`,
    titleFormat: (row: LinkRow): string =>
      titleField ? formatClass(rowFormat(row, titleField.name)) : "",
  };
}

/**
 * A row's name at the head of its card: its title field's value, drawn as it
 * is anywhere else, or its number while that field holds nothing.
 */
export function CardName({
  row,
  columns,
  titleColumn,
  twoLines,
}: {
  row: LinkRow;
  columns: readonly CatalogColumn[];
  titleColumn: string | undefined;
  /** The name goes on to a second line before it is cut: a phone's card. */
  twoLines: boolean;
}) {
  const { locale } = useLocale();
  const { titleField, title, titleFormat } = useRowNames(columns, titleColumn);
  const [held] = drawnFields(row, titleField ? [titleField] : []);
  return (
    <p
      className={cn(
        "font-medium",
        twoLines ? "line-clamp-2 break-words" : "truncate",
        titleFormat(row),
      )}
    >
      {held ? (
        <CellValueView
          {...held}
          locale={locale}
          people={NO_PEOPLE}
          wrap={twoLines}
        />
      ) : (
        title(row)
      )}
    </p>
  );
}

/** The fields a view names, in its order, among those a link shows. */
export function namedFields(
  columns: readonly CatalogColumn[],
  names: readonly string[],
): CatalogColumn[] {
  return names
    .map((name) => columns.find((column) => column.name === name))
    .filter((column): column is CatalogColumn => Boolean(column));
}

/**
 * A page drawn as its view (a calendar, a board) asks the server what only
 * such a link answers. Refused as `code`, the link is no longer one: its
 * maker hid the field it is drawn by since this page opened. What the
 * link is now is asked again, and its page drawn from the answer.
 */
export function useLinkAskedAgain(
  token: string,
  error: unknown,
  code: ErrorCode,
): void {
  const api = useTRPC();
  const client = useQueryClient();
  const refused = Boolean(error) && refusedAs(error, code);
  useEffect(() => {
    if (!refused) return;
    void client.invalidateQueries(api.share.open.queryFilter({ token }));
  }, [refused, client, api, token]);
}

/** The field a visitor searches the link's rows with. */
export function SearchField({
  value,
  onChange,
}: {
  value: string;
  onChange: (text: string) => void;
}) {
  const { t } = useLingui();
  return (
    <div className="relative max-md:min-w-0 max-md:flex-1">
      <Search
        className="pointer-events-none absolute top-1/2 left-2 h-3.5 w-3.5 -translate-y-1/2 opacity-50"
        aria-hidden
      />
      <Input
        aria-label={t`Search`}
        placeholder={t`Search`}
        className="h-8 w-56 pl-7 max-md:w-full"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}

/**
 * What keeps a link's rows from being copied when its maker asked so: the
 * text is not selected, and a copy takes nothing.
 */
export function copyGuard(allowCopy: boolean) {
  return {
    className: allowCopy ? "" : "select-none",
    onCopy: (event: { preventDefault: () => void }) => {
      if (!allowCopy) event.preventDefault();
    },
  };
}

/** A row's fields, each under its name: those that hold something. */
export function RowFields({
  row,
  columns,
  whole,
}: {
  row: LinkRow;
  columns: readonly CatalogColumn[];
  /** Each value to its end, a formatted text drawn: a row opened by itself. */
  whole?: boolean;
}) {
  const { locale } = useLocale();
  const drawn = drawnFields(row, columns);
  // A row that holds nothing in them draws no list, and no room for one.
  if (drawn.length === 0) return null;
  return (
    <dl className="mt-2 flex flex-col gap-1">
      {drawn.map(({ column, value, error }) => (
        <div key={column.name}>
          <dt className="text-micro text-muted-foreground">{column.label}</dt>
          <dd
            className={cn(
              "flex min-w-0 text-xs",
              formatClass(rowFormat(row, column.name)),
            )}
          >
            <CellValueView
              value={value}
              error={error}
              column={column}
              locale={locale}
              people={NO_PEOPLE}
              inColumn={false}
              wrap={whole === true}
              formatted={whole === true}
              unticked
            />
          </dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * A row opened from a page that draws it by its name: every field the
 * link shows of it, under that name.
 */
export function OpenedRow({
  row,
  title,
  columns,
  allowCopy,
  onClose,
}: {
  row: LinkRow;
  title: string;
  columns: readonly CatalogColumn[];
  allowCopy: boolean;
  onClose: () => void;
}) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent title={title}>
        {/* Drawn outside the page's box, whose rule on selecting it
            takes again; a copy from here still passes by the page. */}
        <div className={copyGuard(allowCopy).className}>
          <RowFields row={row} columns={columns} whole />
        </div>
      </DialogContent>
    </Dialog>
  );
}
