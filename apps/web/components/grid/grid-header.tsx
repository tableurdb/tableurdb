import {
  Checkbox,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Tooltip,
} from "@tableurdb/ui";
import { FieldMarks } from "./field-marks";
import { ADD_FIELD_WIDTH, marginColumn } from "./margin-column";
import {
  ArrowDownAZ,
  ArrowLeft,
  ArrowLeftToLine,
  ArrowRight,
  ArrowRightToLine,
  ArrowUpZA,
  Check,
  ChevronDown,
  Copy,
  EyeOff,
  Filter,
  FoldHorizontal,
  UnfoldHorizontal,
  Group,
  MoveHorizontal,
  Pencil,
  Pin,
  Plus,
  Star,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { canGroupBy, canSortBy, isPrimaryType } from "@tableurdb/core";
import { useRef, useState } from "react";
import type { CatalogColumn } from "../../lib/types";
import { FieldIcon } from "../fields/field-meta";
import { fieldBeside, sideOfMove } from "../table/column-layout";
import { canDuplicate } from "../table/field-roles";
import { COLUMN_WIDTH } from "./column-width";
import { ResizeHandle } from "../shell/resize-handle";
import { distinctLimits, useLimitText } from "../../lib/limits";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";

/**
 * A field the client's engine computes differently: the sentence shows on
 * hover, and a screen reader reads it with the header.
 */
function LimitMark(props: { text: string }) {
  return (
    <span role="img" aria-label={props.text} title={props.text}>
      <TriangleAlert
        className="h-3.5 w-3.5 shrink-0 text-warning"
        aria-hidden
      />
    </span>
  );
}

export function GridHeader(props: {
  columns: readonly CatalogColumn[];
  widths: readonly number[];
  offsets: readonly number[];
  /** The row gutter's width (`gutterWidth`). */
  gutter: number;
  frozenCount: number;
  virtualColumns: readonly number[];
  padStart: number;
  width: number;
  canManage: boolean;
  /** The table can keep the values of a field of TableurDB's own. */
  tableKeepsValues: boolean;
  allChecked: boolean;
  /** How many loaded rows the header checkbox selects (not the whole view). */
  loadedCount: number;
  onToggleAll: (value: boolean) => void;
  onResize: (widths: Readonly<Record<string, number>>) => void;
  onReorder: (from: string, to: string) => void;
  /** The width that shows what a column holds on screen. */
  fitOf: (column: CatalogColumn) => number;
  /** Gives every column the width of what it holds. */
  onFitAll: () => void;
  /** Asks for a width in figures: the handle is the pointer's. */
  onAskWidth: (column: CatalogColumn) => void;
  /** A field's menu has closed. */
  onMenuClosed: () => void;
  onAddField: () => void;
  onEditField: (column: CatalogColumn) => void;
  onAction: (action: string, column: CatalogColumn, index: number) => void;
}) {
  const { t } = useLingui();
  const limitText = useLimitText();
  const limitsText = (column: CatalogColumn) =>
    distinctLimits(column.limits).map(limitText).join(" ");
  const [resizing, setResizing] = useState<{
    name: string;
    width: number;
  } | null>(null);
  const dragged = useRef<string | null>(null);
  /** Where the field dragged would fall: on which side of which field. */
  const [over, setOver] = useState<{
    name: string;
    side: "before" | "after";
  } | null>(null);

  /** Keeps a column's new width, when it is one. */
  function resizeTo(column: CatalogColumn, index: number, width: number) {
    if (width !== (props.widths[index] ?? 180)) {
      props.onResize({ [column.name]: width });
    }
  }

  function header(index: number) {
    const column = props.columns[index];
    if (!column) return null;
    const frozen = index < props.frozenCount;
    const width =
      resizing?.name === column.name
        ? resizing.width
        : (props.widths[index] ?? 180);
    const before = fieldBeside(props.columns, index, -1);
    const after = fieldBeside(props.columns, index, 1);
    return (
      <div // NOSONAR: the grid holds the focus and names the active cell (aria-activedescendant)
        key={column.name}
        role="columnheader"
        aria-colindex={index + 2}
        // The field's own menu, where the row's would act on a row far from
        // the pointer.
        onContextMenu={(event) => {
          event.preventDefault();
          event.currentTarget
            .querySelector<HTMLElement>("button[aria-haspopup]")
            ?.click();
        }}
        draggable
        onDragStart={(event) => {
          dragged.current = column.name;
          event.dataTransfer.effectAllowed = "move";
        }}
        onDragOver={(event) => {
          if (!dragged.current) return;
          const { name } = column;
          const side = sideOfMove(props.columns, dragged.current, name);
          if (!side) return;
          event.preventDefault();
          if (over?.name !== name || over.side !== side)
            setOver({ name, side });
        }}
        onDragLeave={() => setOver(null)}
        onDrop={(event) => {
          event.preventDefault();
          if (dragged.current && dragged.current !== column.name)
            props.onReorder(dragged.current, column.name);
          dragged.current = null;
          setOver(null);
        }}
        className={cn(
          "group/header relative flex shrink-0 items-center gap-1.5 border-r border-b border-r-rule border-b-strong-border bg-head px-2 text-sm font-medium text-muted-foreground",
          frozen && "sticky z-frozen",
          index === marginColumn(props.frozenCount) &&
            "border-r-2 border-r-margin",
          over?.name === column.name &&
            (over.side === "before"
              ? "border-l-2 border-l-primary"
              : "border-r-2 border-r-primary"),
        )}
        style={{
          width,
          height: "100%",
          left: frozen ? props.offsets[index] : undefined,
        }}
      >
        <FieldIcon fieldType={column.fieldType} />
        {/* The full label and the description, for a truncated header. */}
        <span
          className={cn(
            "min-w-0 flex-1 truncate",
            // The primary field is the one written in full ink.
            column.isPrimary && "text-foreground",
          )}
          title={column.description || column.label}
        >
          {column.label}
          {column.isPrimary ? (
            <span className="sr-only">, {t`Primary field`}</span>
          ) : null}
        </span>
        <FieldMarks
          required={column.required}
          requireReason={column.requireReason}
        />
        {column.limits.length > 0 ? (
          <LimitMark text={limitsText(column)} />
        ) : null}
        <DropdownMenu
          onOpenChange={(open) => {
            if (!open) props.onMenuClosed();
          }}
        >
          <DropdownMenuTrigger
            aria-label={t`${{ name: column.label }} field menu`}
            className="rounded-md p-0.5 opacity-100 hover:bg-card [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/header:opacity-100 focus-visible:opacity-100"
          >
            <ChevronDown className="h-3.5 w-3.5" />
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            {props.canManage ? (
              <>
                <DropdownMenuItem onSelect={() => props.onEditField(column)}>
                  <Pencil className="h-4 w-4" aria-hidden />
                  {t`Edit field`}
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => props.onAction("insert-left", column, index)}
                >
                  <ArrowLeftToLine className="h-4 w-4" aria-hidden />
                  {t`Insert left`}
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => props.onAction("insert-right", column, index)}
                >
                  <ArrowRightToLine className="h-4 w-4" aria-hidden />
                  {t`Insert right`}
                </DropdownMenuItem>
                {canDuplicate(column, props.tableKeepsValues) ? (
                  <DropdownMenuItem
                    onSelect={() => props.onAction("duplicate", column, index)}
                  >
                    <Copy className="h-4 w-4" aria-hidden />
                    {t`Duplicate field`}
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuSeparator />
              </>
            ) : null}
            {/* Only what the field can do (`field-roles.ts`). */}
            {canSortBy(column) ? (
              <>
                <DropdownMenuItem
                  onSelect={() => props.onAction("sort-asc", column, index)}
                >
                  <ArrowDownAZ className="h-4 w-4" aria-hidden />
                  {t`Sort A → Z`}
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => props.onAction("sort-desc", column, index)}
                >
                  <ArrowUpZA className="h-4 w-4" aria-hidden />
                  {t`Sort Z → A`}
                </DropdownMenuItem>
              </>
            ) : null}
            <DropdownMenuItem
              onSelect={() => props.onAction("filter", column, index)}
            >
              <Filter className="h-4 w-4" aria-hidden />
              {t`Filter by this field`}
            </DropdownMenuItem>
            {canGroupBy(column) ? (
              <DropdownMenuItem
                onSelect={() => props.onAction("group", column, index)}
              >
                <Group className="h-4 w-4" aria-hidden />
                {t`Group by this field`}
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuSeparator />
            {column.isPrimary ? null : (
              <>
                <DropdownMenuItem
                  disabled={!before}
                  onSelect={() => {
                    if (before) props.onReorder(column.name, before.name);
                  }}
                >
                  <ArrowLeft className="h-4 w-4" aria-hidden />
                  {t`Move left`}
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={!after}
                  onSelect={() => {
                    if (after) props.onReorder(column.name, after.name);
                  }}
                >
                  <ArrowRight className="h-4 w-4" aria-hidden />
                  {t`Move right`}
                </DropdownMenuItem>
              </>
            )}
            <DropdownMenuItem
              onSelect={() => resizeTo(column, index, props.fitOf(column))}
            >
              <FoldHorizontal className="h-4 w-4" aria-hidden />
              {t`Fit the width to the content`}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={props.onFitAll}>
              <UnfoldHorizontal className="h-4 w-4" aria-hidden />
              {t`Fit every column to its content`}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => props.onAskWidth(column)}>
              <MoveHorizontal className="h-4 w-4" aria-hidden />
              {t`Set the width…`}
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() =>
                props.onAction(
                  index === marginColumn(props.frozenCount)
                    ? "unfreeze"
                    : "freeze",
                  column,
                  index,
                )
              }
            >
              <Pin className="h-4 w-4" aria-hidden />
              {index === marginColumn(props.frozenCount) ? (
                t`Unfreeze columns`
              ) : (
                <>
                  {t`Freeze up to here`}
                  {index < props.frozenCount ? (
                    <Check className="ml-auto h-4 w-4" aria-hidden />
                  ) : null}
                </>
              )}
            </DropdownMenuItem>
            {column.isPrimary ? null : (
              <DropdownMenuItem
                onSelect={() => props.onAction("hide", column, index)}
              >
                <EyeOff className="h-4 w-4" aria-hidden />
                {t`Hide`}
              </DropdownMenuItem>
            )}
            {props.canManage ? (
              <>
                {!column.isPrimary && isPrimaryType(column.fieldType) ? (
                  <DropdownMenuItem
                    onSelect={() => props.onAction("primary", column, index)}
                  >
                    <Star className="h-4 w-4" aria-hidden />
                    {t`Set as primary field`}
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  danger
                  onSelect={() => props.onAction("delete", column, index)}
                >
                  <Trash2 className="h-4 w-4" aria-hidden />
                  {t`Delete field`}
                </DropdownMenuItem>
              </>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
        <ResizeHandle
          width={width}
          bounds={COLUMN_WIDTH}
          label={t`Resize`}
          fit={() => props.fitOf(column)}
          onResize={(next, phase) => {
            if (phase === "move") {
              setResizing({ name: column.name, width: next });
              return;
            }
            setResizing(null);
            resizeTo(column, index, next);
          }}
        />
      </div>
    );
  }

  return (
    <div
      role="row"
      aria-rowindex={1}
      className="sticky top-0 z-header flex"
      style={{ width: props.width, height: 32 }}
    >
      <div
        role="columnheader"
        aria-colindex={1}
        className={cn(
          "sticky left-0 z-corner flex shrink-0 items-center border-r border-b border-r-rule border-b-strong-border bg-head px-1.5",
          marginColumn(props.frozenCount) === -1 &&
            "border-r-2 border-r-margin",
        )}
        style={{ width: props.gutter }}
      >
        <Tooltip
          content={
            props.loadedCount > 0
              ? t`Selects ${plural(props.loadedCount, { one: "the row already loaded", other: "the # rows already loaded" })}`
              : t`Select loaded rows`
          }
        >
          <Checkbox
            aria-label={
              props.loadedCount > 0
                ? t`Select ${plural(props.loadedCount, { one: "# loaded row", other: "# loaded rows" })}`
                : t`Select loaded rows`
            }
            className="h-3.5 w-3.5"
            checked={props.allChecked}
            onChange={(event) => props.onToggleAll(event.target.checked)}
          />
        </Tooltip>
      </div>
      {Array.from({ length: props.frozenCount }, (_, index) => header(index))}
      <div aria-hidden className="shrink-0" style={{ width: props.padStart }} />
      {props.virtualColumns.map((index) => header(index))}
      {props.canManage ? (
        <div
          role="columnheader"
          aria-colindex={props.columns.length + 2}
          className="flex shrink-0 border-b border-strong-border bg-head"
          style={{ width: ADD_FIELD_WIDTH }}
        >
          <Tooltip content={t`Add a field`} side="bottom">
            <button
              type="button"
              aria-label={t`Add a field`}
              className="flex h-full w-full items-center justify-center hover:bg-card"
              onClick={props.onAddField}
            >
              <Plus className="h-4 w-4" aria-hidden />
            </button>
          </Tooltip>
        </div>
      ) : null}
    </div>
  );
}
