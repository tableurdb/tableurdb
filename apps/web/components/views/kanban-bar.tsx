import { type AggregateFn, canLaneBy, canStackBy } from "@tableurdb/core";
import { Checkbox } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { ChevronsDownUp, ChevronsUpDown } from "lucide-react";
import type { CatalogColumn } from "../../lib/types";
import { aggregatePatch } from "../table/field-menu";
import { CoverChoice } from "./card-cover";
import { FiguresPicker } from "./stack-figures";
import type { BoardFields } from "./use-card-moves";
import {
  CardFieldsPicker,
  ColumnPicker,
  TitlePicker,
  ViewChoices,
  type ViewProps,
} from "./view-common";

/** What arranges a board, and what its cards show, over its stacks. */
export function KanbanBar({
  props,
  board: { stack, lane },
  measured,
  asked,
  folding,
}: {
  props: ViewProps;
  board: BoardFields;
  /** The fields a stack may tell a figure of, and the figures asked. */
  measured: readonly CatalogColumn[];
  asked: ReadonlyMap<string, AggregateFn>;
  /** Folds the lanes, or the stacks of a board without; one alone is not. */
  folding: { all: boolean; set: (fold: boolean) => void } | undefined;
}) {
  const { t } = useLingui();
  const { config, allColumns, columns, onPatch } = props;
  const Folds = folding?.all ? ChevronsUpDown : ChevronsDownUp;
  return (
    <div className="flex flex-wrap items-center gap-4 border-b border-border px-4 py-1.5 empty:hidden">
      <ViewChoices>
        <ColumnPicker
          label={t`Columns by`}
          value={stack.name}
          columns={allColumns.filter((column) => canStackBy(column))}
          onChange={(value) =>
            onPatch({
              stackColumn: value,
              // The columns folded were the other field's.
              collapsedStacks: null,
              // One field does not go both ways.
              ...(value === config.laneColumn ? { laneColumn: null } : {}),
            })
          }
        />
        <ColumnPicker
          label={t`Lanes by`}
          value={lane?.name}
          columns={allColumns.filter(
            (column) => canLaneBy(column) && column !== stack,
          )}
          allowNone
          onChange={(value) => onPatch({ laneColumn: value })}
        />
        <TitlePicker
          label={t`Card title`}
          value={config.titleColumn}
          columns={columns}
          onPatch={onPatch}
        />
        <CoverChoice config={config} columns={allColumns} onPatch={onPatch} />
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Checkbox
            checked={config.hideEmptyStacks === true}
            onChange={(event) =>
              onPatch({ hideEmptyStacks: event.target.checked ? true : null })
            }
          />
          {lane ? t`Hide empty columns and lanes` : t`Hide empty columns`}
        </label>
        <CardFieldsPicker
          columns={columns}
          exclude={lane ? [stack.name, lane.name] : [stack.name]}
          value={config.cardFields}
          onChange={(next) => onPatch({ cardFields: next })}
        />
        <FiguresPicker
          columns={measured}
          asked={asked}
          laned={lane !== undefined}
          onChange={(column, fn) => onPatch(aggregatePatch(config, column, fn))}
        />
      </ViewChoices>
      {folding ? (
        // Every one folded to its name and count, or opened again: what a
        // grid's groups offer.
        <button
          type="button"
          className="ml-auto inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
          onClick={() => folding.set(!folding.all)}
        >
          <Folds className="h-3.5 w-3.5" aria-hidden />
          {folding.all ? t`Expand all` : t`Collapse all`}
        </button>
      ) : null}
    </div>
  );
}
