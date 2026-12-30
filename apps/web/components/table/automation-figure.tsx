/**
 * The figure an automation watches (ADR 0305): which one, of which rows, and
 * the value it is to pass, typed in the figure's own unit.
 */
import {
  type AutomationTrigger,
  FIGURE_COMPARISONS,
  FIGURE_MEASURES,
  type FigureTrigger,
  REMOVED_FIELD,
} from "@tableurdb/core";
import { cn, Input, Select } from "@tableurdb/ui";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { type ReactNode, useState } from "react";
import { AGGREGATE_LABELS } from "../../lib/aggregate-labels";
import { useRefusedText } from "../../lib/cell-reading";
import { useLocale, useWhen } from "../../lib/i18n";
import { raw } from "../../lib/known-text";
import type { CatalogColumn } from "../../lib/types";
import {
  goalRefusal,
  goalText,
  goalWritten,
  measuresDuration,
  typedGoal,
} from "../dashboards/figure-goal";
import { fieldShown, measurableFields } from "../dashboards/widget-view";
import { PartMissing, usePart } from "./automation-part";

/** How a figure passes its value, in words. */
export const FIGURE_PASSES: Record<FigureTrigger["is"], MessageDescriptor> = {
  lt: msg`falls below`,
  lte: msg`falls to or below`,
  gte: msg`rises to or above`,
  gt: msg`rises above`,
};

/** What the trigger starts as: the count of the rows, to a value still to give. */
export const FIRST_FIGURE: FigureTrigger = {
  type: "figure_passes",
  fn: "count_all",
  is: "gte",
  value: "",
};

/** The figures a table's fields give, and the one chosen when it is another. */
function measuresOf(
  columns: readonly CatalogColumn[],
  chosen: FigureTrigger["fn"],
): FigureTrigger["fn"][] {
  return FIGURE_MEASURES.filter(
    (fn) =>
      fn === "count_all" ||
      fn === chosen ||
      measurableFields(columns, fn).length > 0,
  );
}

export function FigureEditor(props: {
  trigger: FigureTrigger;
  columns: readonly CatalogColumn[];
  onChange: (trigger: AutomationTrigger) => void;
  /** The filter of the rows it is worked out of. */
  children: ReactNode;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const refusedText = useRefusedText();
  const { trigger, columns } = props;
  const part = usePart("t", "figureValue");
  const [typed, setTyped] = useState(() =>
    trigger.value === ""
      ? ""
      : goalText(
          trigger.value,
          measuresDuration(
            trigger.fn,
            columns.find(({ name }) => name === trigger.column),
          ),
          locale,
        ),
  );
  const fields = measurableFields(columns, trigger.fn);
  const column = columns.find(({ name }) => name === trigger.column);
  const durations = measuresDuration(trigger.fn, column);
  /** What was typed is read again: another figure may be a duration. */
  const change = (next: Partial<FigureTrigger>, text = typed) => {
    const { column: named, ...figure } = { ...trigger, ...next };
    const measured = columns.find(({ name }) => name === named);
    const value = typedGoal(
      text,
      measuresDuration(figure.fn, measured),
      locale,
    );
    props.onChange({
      ...figure,
      ...(named === undefined ? {} : { column: named }),
      value: value ?? "",
    });
  };
  const chooseMeasure = (fn: FigureTrigger["fn"]) => {
    change({
      fn,
      column:
        fn === "count_all"
          ? undefined
          : fieldShown(measurableFields(columns, fn), trigger.column ?? ""),
    });
  };
  const refused =
    trigger.value === "" && typed.trim() !== ""
      ? goalRefusal(typed, durations, locale)
      : undefined;
  const wrong =
    refused === undefined
      ? undefined
      : refused.code === "ambiguous_point" ||
          refused.code === "ambiguous_number"
        ? refusedText(t`Value`, refused)
        : durations
          ? t`Write a duration, such as 7:30.`
          : t`Write a number.`;
  const read =
    trigger.value === ""
      ? null
      : goalWritten(trigger.value, trigger.fn, column, locale);
  return (
    <div className="flex flex-col gap-3 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <Select
          aria-label={t`Figure`}
          className="h-8 w-40 text-xs"
          value={trigger.fn}
          onChange={(event) => {
            const fn = FIGURE_MEASURES.find(
              (known) => known === event.target.value,
            );
            if (fn) chooseMeasure(fn);
          }}
        >
          {measuresOf(columns, trigger.fn).map((fn) => (
            <option key={fn} value={fn}>
              {fn === "count_all"
                ? t`Row count`
                : t(AGGREGATE_LABELS[fn] ?? raw(fn))}
            </option>
          ))}
        </Select>
        {trigger.column === undefined ? null : (
          <Select
            aria-label={t`Field`}
            className="h-8 w-44 text-xs"
            value={trigger.column}
            onChange={(event) => {
              change({ column: event.target.value });
            }}
          >
            {fields.some(({ name }) => name === trigger.column) ? null : (
              <option value={trigger.column}>
                {trigger.column === REMOVED_FIELD
                  ? t`Deleted field`
                  : // It gives this figure no more: named as the table does.
                    (column?.label ?? trigger.column)}
              </option>
            )}
            {fields.map((field) => (
              <option key={field.name} value={field.name}>
                {field.label}
              </option>
            ))}
          </Select>
        )}
        <Select
          aria-label={t`How it passes the value`}
          className="h-8 w-40 text-xs"
          value={trigger.is}
          onChange={(event) => {
            const is = FIGURE_COMPARISONS.find(
              (known) => known === event.target.value,
            );
            if (is) change({ is });
          }}
        >
          {FIGURE_COMPARISONS.map((is) => (
            <option key={is} value={is}>
              {t(FIGURE_PASSES[is])}
            </option>
          ))}
        </Select>
        <Input
          {...part.props}
          aria-label={t`Value`}
          aria-describedby={cn(
            `${part.id}-hint`,
            part.missing && `${part.id}-problem`,
          )}
          aria-invalid={part.missing || wrong !== undefined}
          className="h-8 w-28 text-xs"
          inputMode={durations ? "text" : "decimal"}
          value={typed}
          onChange={(event) => {
            setTyped(event.target.value);
            change({}, event.target.value);
          }}
        />
      </div>
      <p
        id={`${part.id}-hint`}
        className={wrong ? "text-danger" : "text-muted-foreground"}
      >
        {wrong ??
          (read === null
            ? durations
              ? t`A duration is written 7:30.`
              : t`The value is written as the figure is.`
            : t`Read as ${read}.`)}
      </p>
      {wrong ? null : <PartMissing at="t" part="figureValue" />}
      {props.children}
      <p className="text-muted-foreground">
        {t`The figure is worked out from the rows you may read, within a minute of a change in the table and every 15 minutes otherwise. The automation starts once, as the figure passes the value, and again only after it has come back.`}
      </p>
    </div>
  );
}

/** When the figure an automation watches was last read, or since when it is not. */
export function useFigureRead(): (automation: {
  enabled: boolean;
  figureReadAt: string | null;
  figureMissedAt: string | null;
}) => { text: string; missed: boolean } | null {
  const { t } = useLingui();
  const when = useWhen();
  return ({ enabled, figureReadAt, figureMissedAt }) => {
    if (!enabled) return null;
    if (figureMissedAt) {
      const date = when.instant(figureMissedAt);
      return { text: t`Its figure cannot be read since ${date}`, missed: true };
    }
    if (!figureReadAt) return null;
    const date = when.instant(figureReadAt);
    return { text: t`Figure read ${date}`, missed: false };
  };
}
