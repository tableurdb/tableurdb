import {
  type AggregateFn,
  aggregateOfNothing,
  aggregatesByGroup,
  MAX_SUMMARY_FIGURES,
} from "@tableurdb/core";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import {
  Button,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Select,
} from "@tableurdb/ui";
import { Sigma } from "lucide-react";
import { AGGREGATE_LABELS } from "../../lib/aggregate-labels";
import { formatAggregate } from "../../lib/format";
import { useLocale } from "../../lib/i18n";
import { raw } from "../../lib/known-text";
import type { CatalogColumn } from "../../lib/types";

/** The figure each field shows, by its name. */
type Asked = ReadonlyMap<string, AggregateFn>;

/** Chooses, field by field, the figure at the head of each stack. */
export function FiguresPicker({
  columns,
  asked,
  onChange,
}: {
  columns: readonly CatalogColumn[];
  asked: Asked;
  onChange: (column: string, fn: AggregateFn | null) => void;
}) {
  const { t } = useLingui();
  const full = asked.size >= MAX_SUMMARY_FIGURES;
  return (
    <Popover>
      <PopoverTrigger>
        <Button
          size="xs"
          variant={asked.size > 0 ? "outline" : "ghost"}
          className="gap-1"
        >
          <Sigma className="h-3.5 w-3.5" aria-hidden />
          {t`Figures`}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-72">
        <p className="mb-2 text-xs font-medium">
          {t`Shown at the head of each column`}
        </p>
        <ul className="flex max-h-64 flex-col gap-1 overflow-y-auto">
          {columns.map((column) => (
            <li key={column.name}>
              <label className="flex items-center gap-2 text-sm">
                <span className="min-w-0 flex-1 truncate">{column.label}</span>
                <Select
                  className="h-7 w-32 shrink-0 text-xs"
                  value={asked.get(column.name) ?? ""}
                  disabled={full && !asked.has(column.name)}
                  onChange={(event) =>
                    onChange(
                      column.name,
                      aggregatesByGroup(column).find(
                        (fn) => fn === event.target.value,
                      ) ?? null,
                    )
                  }
                >
                  <option value="">
                    {t({ message: "None", context: "figure" })}
                  </option>
                  {aggregatesByGroup(column).map((fn) => (
                    <option key={fn} value={fn}>
                      {t(AGGREGATE_LABELS[fn] ?? raw(fn))}
                    </option>
                  ))}
                </Select>
              </label>
            </li>
          ))}
        </ul>
        {full ? (
          <p className="mt-2 text-xs text-muted-foreground">
            {plural(MAX_SUMMARY_FIGURES, {
              one: `# figure at most.`,
              other: `# figures at most.`,
            })}
          </p>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

/** The figures of one stack, or of one group, over all its rows, read or not. */
export function StackFigures({
  columns,
  asked,
  values,
  read,
  failed,
}: {
  columns: readonly CatalogColumn[];
  asked: Asked;
  /** The stack's own; none for one that holds no row. */
  values: ReadonlyMap<string, unknown> | undefined;
  /** Whether the figures of the stacks have come. */
  read: boolean;
  failed: boolean;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  if (asked.size === 0) return null;
  if (failed) {
    return (
      <p className="mb-2 px-1 text-xs text-danger">
        {t`The figures could not be read.`}
      </p>
    );
  }
  return (
    <dl className="mb-2 flex flex-col gap-0.5 px-1 text-xs">
      {columns.flatMap((column) => {
        const fn = asked.get(column.name);
        if (!fn) return [];
        const value = values ? values.get(column.name) : aggregateOfNothing(fn);
        return [
          <div key={column.name} className="flex items-baseline gap-2">
            <dt className="min-w-0 flex-1 truncate text-muted-foreground">
              {column.label} · {t(AGGREGATE_LABELS[fn] ?? raw(fn))}
            </dt>
            <dd className="font-medium tabular-nums">
              {read ? formatAggregate(value, fn, column, locale) : "…"}
            </dd>
          </div>,
        ];
      })}
    </dl>
  );
}
