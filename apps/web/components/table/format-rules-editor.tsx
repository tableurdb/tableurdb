import {
  MAX_FORMAT_RULES,
  sameDocument,
  type FormatRule,
  type FormatStyle,
  type OptionColor,
} from "@tableurdb/core";
import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogDraft,
  DialogFooter,
  Select,
} from "@tableurdb/ui";
import { ChevronDown, ChevronUp, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { useLingui } from "@lingui/react/macro";
import type { CatalogColumn } from "../../lib/types";
import { OptionColorSwatches } from "../fields/option-color";
import { FilterBuilder, newCondition } from "./filter-builder";
import type { People } from "../../lib/people";

function blankRule(column: CatalogColumn): FormatRule {
  return {
    filter: {
      conjunction: "and",
      conditions: [newCondition(column)],
    },
    fields: [column.name],
    style: { fill: "gray" },
  };
}

export function FormatRulesEditor(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  columns: readonly CatalogColumn[];
  people: People;
  rules: readonly FormatRule[];
  onSave: (rules: FormatRule[]) => void;
}) {
  const { t } = useLingui();
  const [opened, setOpened] = useState(props.rules);
  const [draft, setDraft] = useState<FormatRule[]>(() => [...props.rules]);
  // Opened from a menu, as the colour rules are: each opening starts from
  // the rules as they are, never from a draft a cancel left.
  const [shown, setShown] = useState(props.open);
  if (shown !== props.open) {
    setShown(props.open);
    if (props.open) {
      setOpened(props.rules);
      setDraft([...props.rules]);
    }
  }
  const first = props.columns[0];

  const change = (index: number, rule: FormatRule) =>
    setDraft((current) =>
      current.map((item, at) => (at === index ? rule : item)),
    );

  const move = (index: number, by: -1 | 1) =>
    setDraft((current) => {
      const next = index + by;
      if (next < 0 || next >= current.length) return current;
      const copy = [...current];
      const held = copy[index];
      const other = copy[next];
      if (!held || !other) return current;
      copy[index] = other;
      copy[next] = held;
      return copy;
    });

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent title={t`Format rules`} wide>
        <DialogDraft changed={!sameDocument(draft, opened)} />
        <p className="mb-3 text-sm text-muted-foreground">
          {t`The first rule that matches sets each part of the style.`}
        </p>
        <ul className="flex flex-col gap-3 sm:max-h-[60vh] sm:overflow-y-auto">
          {draft.map((rule, index) => {
            const painted = rule.fields === "row" ? [] : rule.fields;
            return (
              <li key={index} className="rounded-md border border-border p-3">
                <div className="mb-2 flex flex-wrap items-center gap-2">
                  <label className="flex items-center gap-2 text-sm">
                    {t`Paint`}
                    <Select
                      aria-label={t`Fields of rule ${{ number: index + 1 }}`}
                      value={rule.fields === "row" ? "row" : "fields"}
                      onChange={(event) =>
                        change(index, {
                          ...rule,
                          fields:
                            event.target.value === "fields" && first
                              ? [first.name]
                              : "row",
                        })
                      }
                    >
                      <option value="row">{t`The whole row`}</option>
                      <option value="fields">{t`Chosen fields`}</option>
                    </Select>
                  </label>
                  <div className="ml-auto flex items-center">
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={t`Move rule up`}
                      disabled={index === 0}
                      onClick={() => move(index, -1)}
                    >
                      <ChevronUp className="h-4 w-4" aria-hidden />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={t`Move rule down`}
                      disabled={index === draft.length - 1}
                      onClick={() => move(index, 1)}
                    >
                      <ChevronDown className="h-4 w-4" aria-hidden />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={t`Delete rule`}
                      onClick={() =>
                        setDraft((current) =>
                          current.filter((_, at) => at !== index),
                        )
                      }
                    >
                      <Trash2 className="h-4 w-4" aria-hidden />
                    </Button>
                  </div>
                </div>
                {rule.fields === "row" ? null : (
                  <fieldset className="mb-2 flex flex-wrap gap-x-3 gap-y-1">
                    <legend className="sr-only">
                      {t`Fields of rule ${{ number: index + 1 }}`}
                    </legend>
                    {props.columns.map((column) => {
                      const on = painted.includes(column.name);
                      return (
                        <label
                          key={column.name}
                          className="flex items-center gap-1.5 text-sm"
                        >
                          <Checkbox
                            checked={on}
                            onChange={(event) => {
                              const next = event.target.checked
                                ? [...painted, column.name]
                                : painted.filter(
                                    (name) => name !== column.name,
                                  );
                              if (next.length === 0) return;
                              change(index, { ...rule, fields: next });
                            }}
                          />
                          {column.label}
                        </label>
                      );
                    })}
                  </fieldset>
                )}
                <FilterBuilder
                  group={rule.filter}
                  columns={props.columns}
                  people={props.people}
                  onChange={(filter) => change(index, { ...rule, filter })}
                />
                <div className="mt-2 flex flex-wrap items-center gap-3">
                  {rule.style.fill ? (
                    <OptionColorSwatches
                      label={t`Fill of rule ${{ number: index + 1 }}`}
                      value={rule.style.fill}
                      onChange={(fill: OptionColor) =>
                        change(index, {
                          ...rule,
                          style: { ...rule.style, fill },
                        })
                      }
                    />
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        change(index, {
                          ...rule,
                          style: { ...rule.style, fill: "gray" },
                        })
                      }
                    >
                      {t`Add a fill`}
                    </Button>
                  )}
                  {rule.style.fill &&
                  (rule.style.bold === true ||
                    rule.style.italic === true ||
                    rule.style.size !== undefined) ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        const style = { ...rule.style };
                        delete style.fill;
                        change(index, { ...rule, style });
                      }}
                    >
                      {t`No fill`}
                    </Button>
                  ) : null}
                  <label className="flex items-center gap-1.5 text-sm">
                    <Checkbox
                      checked={rule.style.bold === true}
                      onChange={(event) =>
                        change(index, {
                          ...rule,
                          style: styleWith(
                            rule.style,
                            "bold",
                            event.target.checked,
                          ),
                        })
                      }
                    />
                    {t`Bold`}
                  </label>
                  <label className="flex items-center gap-1.5 text-sm">
                    <Checkbox
                      checked={rule.style.italic === true}
                      onChange={(event) =>
                        change(index, {
                          ...rule,
                          style: styleWith(
                            rule.style,
                            "italic",
                            event.target.checked,
                          ),
                        })
                      }
                    />
                    {t`Italic`}
                  </label>
                  <label className="flex items-center gap-2 text-sm">
                    {t`Size`}
                    <Select
                      aria-label={t`Size of rule ${{ number: index + 1 }}`}
                      value={rule.style.size ?? ""}
                      onChange={(event) => {
                        const size = event.target.value;
                        const style = { ...rule.style };
                        if (
                          size === "small" ||
                          size === "normal" ||
                          size === "large"
                        ) {
                          style.size = size;
                        } else {
                          delete style.size;
                        }
                        change(index, { ...rule, style });
                      }}
                    >
                      <option value="">{t`As the view`}</option>
                      <option value="small">{t`Small`}</option>
                      <option value="normal">{t`Normal`}</option>
                      <option value="large">{t`Large`}</option>
                    </Select>
                  </label>
                  <label className="flex items-center gap-1.5 text-sm">
                    <Checkbox
                      checked={rule.stop === true}
                      onChange={(event) => {
                        const next = { ...rule };
                        if (event.target.checked) next.stop = true;
                        else delete next.stop;
                        change(index, next);
                      }}
                    />
                    {t`Stop after this rule`}
                  </label>
                </div>
              </li>
            );
          })}
        </ul>
        <Button
          size="sm"
          variant="outline"
          className="mt-3"
          disabled={!first || draft.length >= MAX_FORMAT_RULES}
          onClick={() =>
            first && setDraft((current) => [...current, blankRule(first)])
          }
        >
          <Plus className="h-4 w-4" aria-hidden />
          {t`Add a format rule`}
        </Button>
        <DialogFooter>
          <Button variant="ghost" onClick={() => props.onOpenChange(false)}>
            {t`Cancel`}
          </Button>
          <Button
            onClick={() => {
              props.onSave(draft.filter((rule) => hasStyle(rule.style)));
              props.onOpenChange(false);
            }}
          >
            {t`Save`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function styleWith(
  style: FormatStyle,
  key: "bold" | "italic",
  on: boolean,
): FormatStyle {
  if (on) return { ...style, [key]: true };
  const { [key]: _, ...rest } = style;
  return rest;
}

function hasStyle(style: FormatStyle): boolean {
  return (
    style.fill !== undefined ||
    style.bold === true ||
    style.italic === true ||
    style.size !== undefined
  );
}
