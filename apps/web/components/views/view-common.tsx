import { cellText, type FieldType } from "@tableurdb/core";

import {
  Button,
  Checkbox,
  cn,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Select,
} from "@tableurdb/ui";
import { LayoutList, Plus } from "lucide-react";
import { type ReactNode, useId } from "react";
import { shownText } from "../../lib/formatted-text";
import type { PlaceOf } from "../../lib/kept-places";
import type { RowPlace } from "../../lib/row-place";
import type { CatalogColumn, RowItem, ViewConfig } from "../../lib/types";
import type { Keep } from "../../lib/undo-stack";
import { CellValueView } from "../fields/cell-value";
import { editingOf } from "../fields/field-editing";
import type { CardChanges } from "./card-changes";
import { drawnFields } from "./card-fields";
import { EmptyState } from "../shell/notebook-page";
import { formatClass } from "../table/cell-format";
import type { DrawnOrder } from "../table/drawn-order";
import type { HowAdded, SayRefusal } from "../table/row-writes";
import { useTable } from "../table/table-context";
import type { Figures } from "../table/use-aggregates";
import type { ViewPatch } from "../table/view-toolbar";
import type { Groups, RowsQuery, RowsState } from "../grid/use-rows";
import { useLingui } from "@lingui/react/macro";

/**
 * What holds a view's rows: the room its bars leave. In a window both narrow
 * and low (a page read at 400 % is 320 by 256) they leave next to none, so it
 * takes the window's height, under the app's bar, and the page scrolls to it.
 */
export const VIEW_BODY =
  "min-h-0 flex-1 max-md:low:h-[calc(100dvh-2.75rem)] max-md:low:flex-none";

export type ViewProps = {
  /** The view and what it reads, where the tab keeps its place. */
  placeOf?: PlaceOf;
  /** The rows read so far, in the view's order. */
  rows: readonly RowItem[];
  total: number;
  /** A row by its place in the view, once its page is read. */
  rowAt: (index: number) => RowItem | undefined;
  /** The place of a row, once its page is read. */
  indexOfRow?: (rowId: string) => number | undefined;
  /** The same, asked of the server where no page holds the row. */
  findPlace?: RowsState["placeOf"];
  /** Reads the pages that hold these places, if not read yet. */
  ensure: (start: number, end: number) => void;
  /** The same, and says when they are there. */
  waitFor?: (start: number, end: number) => Promise<boolean>;
  /** Reads every page again: what was just done changed the rows. */
  readAgain?: () => Promise<unknown>;
  /** Resolves once the pages read again have answered. */
  readsEnd?: () => Promise<void>;
  /** Told the order the rows are drawn in, by a view that draws them in another. */
  onOrder?: (order: DrawnOrder | null) => void;
  columns: readonly CatalogColumn[];
  allColumns: readonly CatalogColumn[];
  config: ViewConfig;
  canEdit: boolean;
  /** Whether the person may add a row: a card, a line, a day. */
  canAdd: boolean;
  /** A form's fields, title and submit copy: only who may change the view. */
  canDesign?: boolean;
  onPatch: (patch: ViewPatch) => void;
  /** Adds a row, and opens it. */
  onCreate: (
    values: Record<string, unknown>,
    /** It was drawn over its days: it waits for those before it. */
    drawn?: boolean,
  ) => Promise<string | undefined>;
  /** Adds the row a form was answered with, its fields filled there. */
  onAnswer: (
    values: Record<string, unknown>,
    refused: SayRefusal,
  ) => Promise<string | undefined>;
  /** What the rows on their way hold, until the view has read them. */
  coming?: readonly Readonly<Record<string, unknown>>[];
  /**
   * Adds a row at once, with no dialog that has it filled first: for a view
   * that has asked for what the row needs (`needed`). Unset where a new row
   * is checked as a whole.
   */
  onAddFilled?: (
    values: Record<string, unknown>,
    how: Pick<HowAdded, "keep" | "additions">,
  ) => Promise<string | undefined>;
  /** The fields a new row has to hold something in. */
  needed?: readonly string[];
  /**
   * Rows per value of the field a view groups by, counted by the database:
   * a view shows at most a page of rows, the counts are of them all.
   */
  counts?: ReadonlyMap<string, number>;
  /**
   * What reads the rows of one day, for a calendar: a day draws a few of
   * them, and the calendar's page holds a thousand at most.
   */
  dayQuery?: (day: string) => RowsQuery;
  /** Where each group starts, for a view that reads its rows grouped. */
  groups?: Groups;
  /** The figures of its rows: of a kanban's stacks, of a grid's groups. */
  figures?: Figures;
  /** Optional row tint from the view colour settings. */
  tintOf?: (row: RowItem) => string | undefined;
  /**
   * Puts rows beside another by hand; unset where rows keep no order of their
   * own, or the view sorts.
   */
  onMoveRows?: (
    rowIds: string[],
    place: RowPlace,
    keep?: Keep,
  ) => Promise<boolean>;
  /**
   * Opens the field editor to add a field this view needs, on the type it
   * needs. Unset when the person cannot change the table's schema.
   */
  onOpenFieldEditor?: (fieldType: FieldType) => void;
};

/**
 * What a view says when it still needs a field: the reason, and a way to
 * add one when the person may.
 */
export function ViewSetupPrompt({
  title,
  description,
  onAddField,
}: {
  title: ReactNode;
  description?: ReactNode;
  onAddField?: () => void;
}) {
  const { t } = useLingui();
  return (
    <EmptyState
      className="m-6 border-b-0 py-6"
      title={title}
      description={description}
      action={
        onAddField ? (
          <Button onClick={onAddField}>
            <Plus className="h-4 w-4" aria-hidden />
            {t`Add a field`}
          </Button>
        ) : undefined
      }
    />
  );
}

/** The field a card or a row is named by: `titleColumn`, else the primary. */
export function titleField(
  columns: readonly CatalogColumn[],
  titleColumn: string | undefined,
): CatalogColumn | undefined {
  return (
    columns.find((column) => column.name === titleColumn) ??
    columns.find((column) => column.isPrimary)
  );
}

/** Title text for a card/row: `titleColumn` when set, else the primary field. */
export function useRowTitle(titleColumn?: string) {
  const table = useTable();
  const chosen = titleField(table.table.columns, titleColumn);
  return (row: RowItem) => {
    if (!chosen) return `#${cellText(row.tableurdb_seq)}`;
    return (
      shownText(
        row[chosen.name as keyof RowItem],
        chosen,
        table.locale,
        table.people,
      ) || `#${cellText(row.tableurdb_seq)}`
    );
  };
}

/** The style of the field a card or a list uses as its title. */
export function useTitleFormat(titleColumn?: string) {
  const table = useTable();
  const chosen = titleField(table.table.columns, titleColumn);
  return (row: RowItem) =>
    chosen ? formatClass(table.formatOf?.(row, chosen.name)) : "";
}

/**
 * What a view of its own kind asks: the field it stacks by, its dates, its
 * scale. On a phone these took four lines above the rows, so they wait with
 * the view's settings, behind the bar's button. A choice the view cannot do
 * without (`needed`) is asked for whatever is folded.
 */
export function ViewChoices({
  needed,
  children,
}: {
  needed?: boolean;
  children: ReactNode;
}) {
  const { choicesFolded } = useTable();
  return choicesFolded && !needed ? null : children;
}

export function ColumnPicker({
  label,
  value,
  columns,
  onChange,
  allowNone,
  noneLabel,
}: {
  label: string;
  value: string | undefined;
  columns: readonly CatalogColumn[];
  onChange: (value: string | null) => void;
  allowNone?: boolean;
  /** What leaving it unset means, when that is not "None". */
  noneLabel?: string;
}) {
  const { t } = useLingui();
  const { table } = useTable();
  // One the view still names and cannot take: shown as the first choice, it
  // could not be changed for that one.
  const kept =
    value && !columns.some((column) => column.name === value)
      ? (table.columns.find((column) => column.name === value)?.label ??
        t`Deleted field`)
      : null;
  return (
    <label className="flex items-center gap-2 text-xs text-muted-foreground">
      {label}
      <Select
        className="h-7 w-40 text-xs"
        value={value ?? ""}
        onChange={(event) => onChange(event.target.value || null)}
      >
        {allowNone || !value ? (
          <option value="">
            {noneLabel ?? t({ message: "None", context: "field" })}
          </option>
        ) : null}
        {kept === null ? null : <option value={value}>{kept}</option>}
        {columns.map((column) => (
          <option key={column.name} value={column.name}>
            {column.label}
          </option>
        ))}
      </Select>
    </label>
  );
}

/** The field a view's rows go by: left unset, the primary one. */
export function TitlePicker({
  label,
  value,
  columns,
  onPatch,
}: {
  label: string;
  value: string | undefined;
  columns: readonly CatalogColumn[];
  onPatch: (patch: { titleColumn: string | null }) => void;
}) {
  const { t } = useLingui();
  return (
    <ColumnPicker
      label={label}
      value={value}
      columns={columns.filter((column) => column.fieldType !== "attachment")}
      allowNone
      noneLabel={t`Primary field`}
      onChange={(titleColumn) => onPatch({ titleColumn })}
    />
  );
}

export function CardFields({
  row,
  columns,
  changes,
}: {
  row: RowItem;
  columns: readonly CatalogColumn[];
  /** Those changed where they are shown; none where they are only read. */
  changes?: CardChanges;
}) {
  const table = useTable();
  const id = useId();
  return (
    // A link among the fields stands above the button that covers the
    // card, tall enough to be pointed at.
    <dl className="mt-1 flex flex-col gap-1 [&_a]:relative [&_a]:py-1">
      {drawnFields(row, columns, changes?.held).map((drawn) => {
        const { column, value, error } = drawn;
        const nameId = `${id}${column.name}`;
        const told = (
          <CellValueView
            value={value}
            column={column}
            locale={table.locale}
            people={table.people}
            inColumn={false}
            unticked
            error={error}
          />
        );
        return (
          <div key={column.name} className="min-w-0">
            <dt id={nameId} className="text-micro text-muted-foreground">
              {column.label}
            </dt>
            <dd
              className={cn(
                "flex min-w-0 text-xs",
                formatClass(table.formatOf?.(row, column.name)),
              )}
            >
              {error === null && changes?.columns.includes(column) ? (
                <ChangedHere
                  column={column}
                  ticked={value === true}
                  nameId={nameId}
                  changes={changes}
                >
                  {told}
                </ChangedHere>
              ) : (
                told
              )}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

/**
 * A value on a card, which a press changes there. It stands above the button
 * that covers the card, and is told by its field's name and what it shows.
 */
export function ChangedHere({
  column,
  ticked,
  nameId,
  changes,
  className,
  children,
}: {
  column: CatalogColumn;
  ticked: boolean;
  nameId: string;
  changes: Pick<CardChanges, "onValue">;
  className?: string;
  children: ReactNode;
}) {
  const id = `${nameId}-value`;
  return (
    <button
      type="button"
      id={id}
      data-value=""
      {...(editingOf(column.fieldType).by === "checkbox"
        ? {
            role: "checkbox",
            "aria-checked": ticked,
            "aria-labelledby": nameId,
          }
        : {
            "aria-haspopup": "dialog" as const,
            "aria-labelledby": `${nameId} ${id}`,
          })}
      // The card's menu offers the same to the keyboard, in one stop.
      tabIndex={-1}
      onClick={(event) => {
        // Nor is it a press on what holds it, which opens the row.
        event.stopPropagation();
        changes.onValue(column, event.currentTarget);
      }}
      className={cn(
        "relative -mx-1 -my-0.5 inline-flex min-h-6 max-w-full min-w-6 items-center rounded-sm px-1 text-left hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring",
        className,
      )}
    >
      {children}
    </button>
  );
}

/**
 * Pick which fields a view tells of a row: on its cards or, in a view that
 * draws none, where a row is pointed at.
 */
export function CardFieldsPicker({
  columns,
  exclude,
  value,
  onChange,
  pointedAt,
}: {
  columns: readonly CatalogColumn[];
  exclude: readonly string[];
  value: readonly string[] | undefined;
  onChange: (fields: string[] | null) => void;
  pointedAt?: boolean;
}) {
  const { t } = useLingui();
  const choices = columns.filter((column) => !exclude.includes(column.name));
  const selected = new Set(
    value ??
      choices
        .filter((column) => !column.isPrimary)
        .slice(0, 4)
        .map((column) => column.name),
  );
  const custom = value !== undefined;
  return (
    <Popover>
      <PopoverTrigger>
        <Button
          size="xs"
          variant={custom ? "outline" : "ghost"}
          className="gap-1"
        >
          <LayoutList className="h-3.5 w-3.5" aria-hidden />
          {pointedAt ? t`Details` : t`Card fields`}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-64">
        <p className="mb-2 text-xs font-medium">
          {pointedAt ? t`Told of a row that is pointed at` : t`Shown on cards`}
        </p>
        <ul className="flex max-h-64 flex-col gap-0.5 overflow-y-auto">
          {choices.map((column) => (
            <li key={column.name}>
              <label className="flex items-center gap-2 rounded px-1 py-1 text-sm hover:bg-muted">
                <Checkbox
                  checked={selected.has(column.name)}
                  onChange={(event) => {
                    const next = new Set(selected);
                    if (event.target.checked) next.add(column.name);
                    else next.delete(column.name);
                    onChange([...next]);
                  }}
                />
                <span className="truncate">{column.label}</span>
              </label>
            </li>
          ))}
        </ul>
        <Button
          size="xs"
          variant="outline"
          className="mt-2"
          onClick={() => onChange(null)}
        >
          {t`Use default fields`}
        </Button>
      </PopoverContent>
    </Popover>
  );
}
