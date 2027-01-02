import {
  ATTRIBUTE_OPERATORS,
  attributeOf,
  COMPARING_OPERATORS,
  filterOperatorsFor,
  MAX_FILTER_CONDITIONS,
  MAX_FILTER_DAYS,
  MAX_FILTER_DEPTH,
  periodsOf,
  REMOVED_FIELD,
  type FilterCondition,
  type FilterGroup,
  type FilterOperator,
  type FilterValue,
  type PeriodMode,
} from "@tableurdb/core";
import { Button, Checkbox, cn, Input, Select, Textarea } from "@tableurdb/ui";
import { Plus, Trash2 } from "lucide-react";
import type { CatalogColumn } from "../../lib/types";
import { optionsOf } from "../fields/cell-value";
import { rowStateWord, useRowStates } from "../fields/use-row-states";
import { useLingui } from "@lingui/react/macro";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useId, useState } from "react";
import { useRefusedText } from "../../lib/cell-reading";
import { formatNumber } from "../../lib/format";
import { useLocale } from "../../lib/i18n";
import { raw } from "../../lib/known-text";
import { useCatalog } from "../../lib/session";
import {
  carriedValue,
  countOf,
  filterNumberText,
  leastCount,
  lookedUpOptions,
  namesPeople,
  namesStates,
  takenCount,
  typedAs,
  typedFilterNumber,
  typedLines,
  withPeriod,
  type PeriodUnit,
} from "./filter-values";
import { offered, type People } from "../../lib/people";

export const OPERATOR_LABELS: Record<FilterOperator, MessageDescriptor> = {
  is: msg`is`,
  is_not: msg`is not`,
  contains: msg`contains`,
  not_contains: msg`does not contain`,
  starts_with: msg`starts with`,
  ends_with: msg`ends with`,
  is_empty: msg`is empty`,
  is_not_empty: msg`is not empty`,
  gt: msg`>`,
  gte: msg`≥`,
  lt: msg`<`,
  lte: msg`≤`,
  is_any_of: msg`is any of`,
  is_none_of: msg`is none of`,
  has_any_of: msg`has any of`,
  has_all_of: msg`has all of`,
  has_none_of: msg`has none of`,
  is_exactly: msg`is exactly`,
  is_before: msg`is before`,
  is_after: msg`is after`,
  is_on_or_before: msg`is on or before`,
  is_on_or_after: msg`is on or after`,
  is_within: msg`is within`,
  is_between: msg`is between`,
};

export const DATE_MODE_LABELS: Record<string, MessageDescriptor> = {
  today: msg`today`,
  yesterday: msg`yesterday`,
  tomorrow: msg`tomorrow`,
  days_ago: msg`N days ago`,
  days_from_now: msg`in N days`,
  this_week: msg`this week`,
  last_week: msg`last week`,
  next_week: msg`next week`,
  this_month: msg`this month`,
  last_month: msg`last month`,
  next_month: msg`next month`,
  this_year: msg`this year`,
  last_year: msg`last year`,
  next_year: msg`next year`,
  exact: msg`an exact date`,
  past_week: msg`the past 7 days`,
  past_month: msg`the past month`,
  past_year: msg`the past year`,
  past_days: msg`the past N days`,
  next_days: msg`the next N days`,
  now: msg`now`,
  hours_ago: msg`N hours ago`,
  hours_from_now: msg`in N hours`,
  past_hours: msg`the past N hours`,
  next_hours: msg`the next N hours`,
  minutes_ago: msg`N minutes ago`,
  minutes_from_now: msg`in N minutes`,
  past_minutes: msg`the past N minutes`,
  next_minutes: msg`the next N minutes`,
};

/**
 * The same names under "is within", where they count from today: "next
 * month" is there the month that begins today, and not the calendar's.
 */
const WITHIN_LABELS: Record<string, MessageDescriptor> = {
  next_week: msg`the next 7 days`,
  next_month: msg`a month from today`,
  next_year: msg`a year from today`,
};

/** A period of a condition, `N` standing for what it counts. */
export function periodLabel(
  mode: string,
  op: FilterOperator,
): MessageDescriptor {
  const within = op === "is_within" ? WITHIN_LABELS[mode] : undefined;
  return within ?? DATE_MODE_LABELS[mode] ?? raw(mode);
}

const SET_OPS = new Set<FilterOperator>([
  "is_any_of",
  "is_none_of",
  "has_any_of",
  "has_all_of",
  "has_none_of",
  "is_exactly",
]);

const STATE_OPERATORS: ReadonlySet<FilterOperator> = new Set([
  "is",
  "is_not",
  "is_any_of",
  "is_none_of",
]);

/**
 * The fields a rule or an automation's condition reads: a field kept in
 * TableurDB beside a client's rows filters a view and nothing else.
 */
export function conditionFields(
  columns: readonly CatalogColumn[],
): CatalogColumn[] {
  return columns.filter((column) => !column.controlPlane);
}

export function operatorsFor(column: CatalogColumn): FilterOperator[] {
  const ops = filterOperatorsFor(column.kind);
  if (column.kind === "links") return ops.filter((op) => !SET_OPS.has(op));
  // A person or a state a lookup brings is a key: a part of a text finds none
  // of them.
  if (column.kind === "array" && (namesPeople(column) || namesStates(column))) {
    return ops.filter((op) => op !== "contains" && op !== "not_contains");
  }
  // Long text its database holds apart: a pattern reads it, "is" cannot.
  if (column.noCompare) {
    return ops.filter((op) => !COMPARING_OPERATORS.has(op));
  }
  // A state is one of its circuit's: chosen, never typed. A row always has
  // one; what a rollup reads may have none.
  if (column.kind === "text" && namesStates(column)) {
    return ops.filter(
      (op) =>
        STATE_OPERATORS.has(op) ||
        (column.fieldType !== "row_state" &&
          (op === "is_empty" || op === "is_not_empty")),
    );
  }
  if (column.kind === "text" && column.fieldType !== "single_select") {
    return ops.filter((op) => op !== "is_any_of" && op !== "is_none_of");
  }
  return [...ops];
}

/** Those operators, and the one a condition kept from before holds. */
function operatorsWith(
  column: CatalogColumn,
  held: FilterOperator,
): FilterOperator[] {
  const ops = operatorsFor(column);
  return ops.includes(held) ? ops : [...ops, held];
}

function defaultValue(
  column: CatalogColumn,
  op: FilterOperator,
): FilterValue | undefined {
  if (op === "is_empty" || op === "is_not_empty") return undefined;
  if (op === "is_between") return ["", ""];
  if (column.kind === "boolean") return true;
  if (column.kind === "date" || column.kind === "datetime")
    return { mode: op === "is_within" ? "past_week" : "today" };
  if (SET_OPS.has(op)) return [];
  return "";
}

/** An attribute of a person a rule may compare with (ADR 0142). */
export type RuleAttribute = { key: string; label: string };

/**
 * Whether a condition may take the reader's attribute for its value: one
 * that keeps rows (`is`, `is any of` on a text or a single select, `has any
 * of` on a multiple select).
 */
export function takesAttribute(
  column: Pick<CatalogColumn, "kind">,
  op: FilterOperator,
): boolean {
  if (!ATTRIBUTE_OPERATORS.has(op)) return false;
  if (column.kind === "text") return op !== "has_any_of";
  return column.kind === "options" && op === "has_any_of";
}

/**
 * The attribute a condition names and the instance no longer knows, by its
 * key: its name went with it. None where `attributes` is not given, for a
 * filter that is no rule and while a rule's are being read.
 */
export function removedAttribute(
  value: FilterValue | undefined,
  attributes: readonly RuleAttribute[] | undefined,
): string | undefined {
  const key = attributeOf(value);
  return attributes?.every((attribute) => attribute.key !== key)
    ? key
    : undefined;
}

export function newCondition(column: CatalogColumn): FilterCondition {
  const op = operatorsFor(column)[0] ?? "is";
  return { column: column.name, op, value: defaultValue(column, op) };
}

/**
 * A number a condition compares with, typed as a cell's is: with the
 * decimal mark of the reader's language, or as hours and minutes. What
 * does not read stays as typed, and says what to write.
 */
function NumberInput(props: {
  column: CatalogColumn;
  label: string;
  className: string;
  value: string | number;
  onChange: (value: string) => void;
}) {
  const { column, value } = props;
  const { locale } = useLocale();
  const refusedText = useRefusedText();
  const noteId = useId();
  // The text typed last, while the value is still the one it gave: "1," is
  // on its way to "1,5", and is not written again as "1".
  const [typed, setTyped] = useState({ text: "", value: "" });
  const text =
    value === ""
      ? ""
      : typed.value === value
        ? typed.text
        : filterNumberText(value, column, locale);
  const unread =
    text.trim() !== "" && typedFilterNumber(text, column, locale) === undefined;
  return (
    <span className="inline-flex flex-col gap-1">
      <Input
        aria-label={props.label}
        aria-invalid={unread || undefined}
        aria-describedby={unread ? noteId : undefined}
        className={props.className}
        inputMode={typedAs(column) === "number" ? "decimal" : undefined}
        value={text}
        onChange={(event) => {
          const next = event.target.value;
          const read = typedFilterNumber(next, column, locale) ?? next;
          setTyped({ text: next, value: read });
          props.onChange(read);
        }}
      />
      {unread ? (
        <span id={noteId} className="max-w-60 text-xs text-danger">
          {refusedText(column.label, undefined, typedAs(column))}
        </span>
      ) : null}
    </span>
  );
}

/** How many a period counts from now, and why not when it cannot. */
function CountInput(props: {
  unit: PeriodUnit;
  count: number;
  onChange: (count: number) => void;
}) {
  const { unit, count } = props;
  const { t } = useLingui();
  const { locale } = useLocale();
  const noteId = useId();
  const refused = !takenCount(unit, count);
  const max = formatNumber(MAX_FILTER_DAYS, locale);
  const words = {
    days: {
      name: t`Days`,
      wanted: t`Write a whole number of days, ${{ max }} at most.`,
    },
    hours: {
      name: t`Hours`,
      wanted: t`Write a whole number of hours, from 1 to ${{ max }}.`,
    },
    minutes: {
      name: t`Minutes`,
      wanted: t`Write a whole number of minutes, from 1 to ${{ max }}.`,
    },
  }[unit];
  return (
    <span className="inline-flex flex-col gap-1">
      <Input
        type="number"
        min={leastCount(unit)}
        max={MAX_FILTER_DAYS}
        aria-label={words.name}
        aria-invalid={refused || undefined}
        aria-describedby={refused ? noteId : undefined}
        className="h-8 w-24"
        value={count}
        onChange={(event) =>
          props.onChange(Math.max(0, Number(event.target.value) || 0))
        }
      />
      {refused ? (
        <span id={noteId} className="max-w-60 text-xs text-danger">
          {words.wanted}
        </span>
      ) : null}
    </span>
  );
}

/** Values that no list offers, typed one a line. */
function ValueLines(props: {
  values: readonly string[];
  onChange: (values: string[]) => void;
}) {
  const { t } = useLingui();
  // What was typed last, while it still says the values: a line just begun
  // is not taken away.
  const [typed, setTyped] = useState("");
  const said = props.values.join("\n");
  const text = typedLines(typed).join("\n") === said ? typed : said;
  return (
    <Textarea
      aria-label={t`Values, one per line`}
      placeholder={t`One value per line`}
      rows={2}
      className="min-h-16 w-48 text-sm"
      value={text}
      onChange={(event) => {
        setTyped(event.target.value);
        props.onChange(typedLines(event.target.value));
      }}
    />
  );
}

/**
 * What a rule's condition compares with: a value, or an attribute of the
 * reader (ADR 0142). One the instance no longer knows stays chosen, and
 * says what its condition does until it is changed.
 */
function ComparedWith(props: {
  attributes: readonly RuleAttribute[];
  value: FilterValue | undefined;
  /** An attribute's key, or "" for a value. */
  onChange: (key: string) => void;
}) {
  const { t } = useLingui();
  const noteId = useId();
  const removed = removedAttribute(props.value, props.attributes);
  if (props.attributes.length === 0 && removed === undefined) return null;
  return (
    <span className="inline-flex flex-col gap-1">
      <Select
        aria-label={t`Compared with`}
        aria-invalid={removed !== undefined || undefined}
        aria-describedby={removed === undefined ? undefined : noteId}
        className={cn("h-8", removed === undefined ? "w-48" : "w-60")}
        value={attributeOf(props.value) ?? ""}
        onChange={(event) => props.onChange(event.target.value)}
      >
        <option value="">{t`A value`}</option>
        {removed === undefined ? null : (
          <option value={removed}>
            {t`Removed attribute (${{ key: removed }})`}
          </option>
        )}
        {props.attributes.map((attribute) => (
          <option key={attribute.key} value={attribute.key}>
            {t`The reader's ${{ attribute: attribute.label }}`}
          </option>
        ))}
      </Select>
      {removed === undefined ? null : (
        <span id={noteId} className="max-w-60 text-xs text-danger">
          {t`This attribute was removed from the instance: the condition keeps no row. Compare with something else, or remove the condition.`}
        </span>
      )}
    </span>
  );
}

function ValueInput({
  column,
  condition,
  people,
  onChange,
}: {
  column: CatalogColumn;
  condition: FilterCondition;
  people: People;
  onChange: (value: FilterValue | undefined) => void;
}) {
  const { t, i18n } = useLingui();
  const inView = useRowStates();
  const states = (column.states ?? inView).map(({ key }) => ({
    value: key,
    label: rowStateWord(column.states ?? inView, key, i18n),
  }));
  const catalog = useCatalog(column.computed !== null);
  const { op, value } = condition;
  if (op === "is_empty" || op === "is_not_empty") return null;
  // The reader's attribute stands for the value (ADR 0142).
  if (attributeOf(value) !== undefined) return null;
  if (column.kind === "boolean") {
    return (
      <label className="flex items-center gap-1 text-sm">
        <Checkbox
          checked={value === true}
          onChange={(event) => onChange(event.target.checked)}
        />
        {value === true ? t`checked` : t`unchecked`}
      </label>
    );
  }
  if (op === "is_between") {
    const ends = Array.isArray(value) && value.length === 2 ? value : ["", ""];
    const dates = column.kind === "date" || column.kind === "datetime";
    const end = (index: 0 | 1, label: string) => {
      const change = (text: string) => {
        const next = [...ends];
        next[index] = text;
        onChange(next);
      };
      return dates ? (
        <Input
          type="date"
          aria-label={label}
          className="h-8 w-40"
          value={ends[index] ?? ""}
          onChange={(event) => change(event.target.value)}
        />
      ) : (
        <NumberInput
          column={column}
          label={label}
          className="h-8 w-28"
          value={ends[index] ?? ""}
          onChange={change}
        />
      );
    };
    return (
      <div className="flex flex-wrap items-start gap-1 text-sm">
        {end(0, t`From`)}
        <span className="pt-1.5 text-muted-foreground">{t`and`}</span>
        {end(1, t`To`)}
      </div>
    );
  }
  if (column.kind === "date" || column.kind === "datetime") {
    const spec =
      value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      "mode" in value
        ? value
        : { mode: "today" as const };
    const counted = countOf(spec);
    return (
      <div className="flex flex-wrap items-start gap-1">
        <Select
          aria-label={t`Period`}
          className="h-8 w-44"
          value={spec.mode}
          onChange={(event) =>
            onChange(withPeriod(spec, event.target.value as PeriodMode))
          }
        >
          {periodsOf(column.kind, op).map((mode) => (
            <option key={mode} value={mode}>
              {t(periodLabel(mode, op))}
            </option>
          ))}
        </Select>
        {spec.mode === "exact" ? (
          <Input
            type="date"
            aria-label={t`Date`}
            className="h-8 w-40"
            value={spec.date ?? ""}
            onChange={(event) =>
              onChange({ ...spec, date: event.target.value })
            }
          />
        ) : null}
        {counted ? (
          <CountInput
            {...counted}
            onChange={(count) => onChange({ ...spec, [counted.unit]: count })}
          />
        ) : null}
      </div>
    );
  }
  if (
    SET_OPS.has(op) ||
    ((op === "is" || op === "is_not") && column.kind === "user")
  ) {
    const items = Array.isArray(value)
      ? value
      : typeof value === "string" && value
        ? [value]
        : [];
    const brought =
      column.kind === "array" && !namesPeople(column) && !namesStates(column)
        ? lookedUpOptions(
            column,
            (catalog.data ?? []).flatMap((base) => base.tables),
          )
        : undefined;
    // A lookup of texts or numbers has no list: its values are typed.
    if (brought?.length === 0) {
      return <ValueLines values={items} onChange={onChange} />;
    }
    const choices = namesPeople(column)
      ? [
          { value: "me", label: t`Me` },
          ...offered(people, items).map((person) => ({
            value: person.id,
            label: person.displayName,
          })),
        ]
      : namesStates(column)
        ? states
        : (brought ?? optionsOf(column).map((option) => option.name)).map(
            (name) => ({ value: name, label: name }),
          );
    return (
      <div className="flex max-h-28 min-w-40 flex-col gap-0.5 overflow-y-auto rounded-md border border-border p-1">
        {choices.map((choice) => (
          <label
            key={choice.value}
            className="flex min-h-6 items-center gap-1.5 text-xs"
          >
            <Checkbox
              checked={items.includes(choice.value)}
              onChange={(event) =>
                onChange(
                  event.target.checked
                    ? [...items, choice.value]
                    : items.filter((item) => item !== choice.value),
                )
              }
            />
            {choice.label}
          </label>
        ))}
      </div>
    );
  }
  if (namesStates(column) && (op === "is" || op === "is_not")) {
    return (
      <Select
        aria-label={t`Value`}
        className="h-8 w-40"
        value={typeof value === "string" ? value : ""}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">—</option>
        {states.map((state) => (
          <option key={state.value} value={state.value}>
            {state.label}
          </option>
        ))}
      </Select>
    );
  }
  if (
    column.fieldType === "single_select" &&
    (op === "is" || op === "is_not")
  ) {
    return (
      <Select
        aria-label={t`Value`}
        className="h-8 w-40"
        value={typeof value === "string" ? value : ""}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">—</option>
        {optionsOf(column).map((option) => (
          <option key={option.name} value={option.name}>
            {option.name}
          </option>
        ))}
      </Select>
    );
  }
  const written =
    typeof value === "string" || typeof value === "number" ? value : "";
  if (column.kind === "number") {
    return (
      <NumberInput
        column={column}
        label={t`Value`}
        className="h-8 w-40"
        value={written}
        onChange={onChange}
      />
    );
  }
  return (
    <Input
      aria-label={t`Value`}
      className="h-8 w-40"
      value={String(written)}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

/** Recursive and/or editor for a view filter, up to MAX_FILTER_DEPTH. */
export function FilterBuilder({
  group,
  columns,
  people,
  attributes,
  depth = 1,
  /** Leaf conditions already used in the whole filter tree (root count). */
  leafTotal,
  onChange,
}: {
  group: FilterGroup;
  columns: readonly CatalogColumn[];
  people: People;
  /** A rule's: the reader's attributes a condition may compare with. */
  attributes?: readonly RuleAttribute[];
  depth?: number;
  leafTotal?: number;
  onChange: (group: FilterGroup) => void;
}) {
  const { t } = useLingui();
  const first = columns[0];
  const total = leafTotal ?? countConditions(group);
  const atCap = total >= MAX_FILTER_CONDITIONS;
  const update = (
    index: number,
    node: FilterCondition | FilterGroup | null,
  ) => {
    const conditions = [...group.conditions];
    if (node === null) conditions.splice(index, 1);
    else conditions[index] = node;
    onChange({ ...group, conditions });
  };
  return (
    <div
      className={
        depth > 1
          ? "flex flex-col gap-2 rounded-md border border-border bg-muted/40 p-2"
          : "flex flex-col gap-2"
      }
    >
      {group.conditions.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t`No conditions`}</p>
      ) : null}
      {group.conditions.map((node, index) => (
        <div key={index} className="flex items-start gap-2">
          <div className="w-16 pt-1.5 text-xs text-muted-foreground">
            {index === 0 ? (
              t`Where`
            ) : index === 1 ? (
              <Select
                aria-label={t`Conjunction`}
                className="h-7 px-1 text-xs"
                value={group.conjunction}
                onChange={(event) =>
                  onChange({
                    ...group,
                    conjunction: event.target.value === "or" ? "or" : "and",
                  })
                }
              >
                <option value="and">{t`and`}</option>
                <option value="or">{t`or`}</option>
              </Select>
            ) : group.conjunction === "and" ? (
              t`and`
            ) : (
              t`or`
            )}
          </div>
          {"conjunction" in node ? (
            <div className="flex-1">
              <FilterBuilder
                group={node}
                columns={columns}
                people={people}
                {...(attributes ? { attributes } : {})}
                depth={depth + 1}
                leafTotal={total}
                onChange={(next) => update(index, next)}
              />
            </div>
          ) : (
            (() => {
              const column =
                columns.find((item) => item.name === node.column) ?? first;
              if (!column) return null;
              return (
                <div className="flex flex-1 flex-wrap items-start gap-1">
                  <Select
                    aria-label={t`Field`}
                    className="h-8 w-40"
                    value={node.column}
                    onChange={(event) => {
                      const next = columns.find(
                        (item) => item.name === event.target.value,
                      );
                      if (next) update(index, newCondition(next));
                    }}
                  >
                    {columns.some(
                      (item) => item.name === node.column,
                    ) ? null : (
                      <option value={node.column}>
                        {node.column === REMOVED_FIELD
                          ? t`Deleted field`
                          : node.column}
                      </option>
                    )}
                    {columns.map((item) => (
                      <option key={item.name} value={item.name}>
                        {item.label}
                      </option>
                    ))}
                  </Select>
                  <Select
                    aria-label={t`Operator`}
                    className="h-8 w-40"
                    value={node.op}
                    onChange={(event) => {
                      const op = event.target.value as FilterOperator;
                      const fresh = defaultValue(column, op);
                      update(index, {
                        column: node.column,
                        op,
                        value: carriedValue(column, node, op, fresh) ?? fresh,
                      });
                    }}
                  >
                    {operatorsWith(column, node.op).map((op) => (
                      <option key={op} value={op}>
                        {t(OPERATOR_LABELS[op])}
                      </option>
                    ))}
                  </Select>
                  {attributes && takesAttribute(column, node.op) ? (
                    <ComparedWith
                      attributes={attributes}
                      value={node.value}
                      onChange={(key) =>
                        update(index, {
                          ...node,
                          value: key
                            ? { attribute: key }
                            : defaultValue(column, node.op),
                        })
                      }
                    />
                  ) : null}
                  <ValueInput
                    column={column}
                    condition={node}
                    people={people}
                    onChange={(value) => update(index, { ...node, value })}
                  />
                </div>
              );
            })()
          )}
          <Button
            size="icon"
            variant="ghost"
            className="h-8 w-8"
            aria-label={t`Remove condition`}
            onClick={() => update(index, null)}
          >
            <Trash2 className="h-4 w-4" aria-hidden />
          </Button>
        </div>
      ))}
      <div className="flex gap-2">
        <Button
          size="xs"
          variant="ghost"
          disabled={!first || atCap}
          onClick={() =>
            first &&
            !atCap &&
            onChange({
              ...group,
              conditions: [...group.conditions, newCondition(first)],
            })
          }
        >
          <Plus className="h-3.5 w-3.5" aria-hidden />
          {t`Add a condition`}
        </Button>
        {depth < MAX_FILTER_DEPTH ? (
          <Button
            size="xs"
            variant="ghost"
            disabled={!first || atCap}
            onClick={() =>
              first &&
              !atCap &&
              onChange({
                ...group,
                conditions: [
                  ...group.conditions,
                  { conjunction: "and", conditions: [newCondition(first)] },
                ],
              })
            }
          >
            <Plus className="h-3.5 w-3.5" aria-hidden />
            {t`Add a group`}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export function countConditions(group: FilterGroup | undefined): number {
  if (!group) return 0;
  return group.conditions.reduce(
    (total, node) =>
      total + ("conjunction" in node ? countConditions(node) : 1),
    0,
  );
}
