import {
  OPTION_COLORS,
  sameDocument,
  type FilterGroup,
  type OptionColor,
} from "@tableurdb/core";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDraft,
  DialogFooter,
} from "@tableurdb/ui";
import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { useLingui } from "@lingui/react/macro";
import type { CatalogColumn } from "../../lib/types";
import { OptionColorSwatches } from "../fields/option-color";
import { FilterBuilder, newCondition } from "./filter-builder";
import type { People } from "../../lib/people";

type ColorRule = { filter: FilterGroup; color: OptionColor };

export function ColorRulesEditor(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  columns: readonly CatalogColumn[];
  people: People;
  rules: readonly ColorRule[];
  onSave: (rules: ColorRule[]) => void;
}) {
  const { t } = useLingui();
  const [opened, setOpened] = useState(props.rules);
  const [draft, setDraft] = useState<ColorRule[]>(() => [...props.rules]);
  // The dialog is opened from a menu, which tells it by `open` alone: each
  // opening starts from the rules as they are now, never from the draft a
  // cancel left or from rules changed since (an undo, a field in the
  // trash, someone else's save), which saving would have written back.
  const [shown, setShown] = useState(props.open);
  if (shown !== props.open) {
    setShown(props.open);
    if (props.open) {
      setOpened(props.rules);
      setDraft([...props.rules]);
    }
  }
  const first = props.columns[0];

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent title={t`Colour rules`} wide>
        <DialogDraft changed={!sameDocument(draft, opened)} />
        <p className="mb-3 text-sm text-muted-foreground">
          {t`The first matching rule colours the row.`}
        </p>
        <ul className="flex flex-col gap-3 sm:max-h-[60vh] sm:overflow-y-auto">
          {draft.map((rule, index) => (
            <li key={index} className="rounded-md border border-border p-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <OptionColorSwatches
                  label={t`Colour of rule ${{ number: index + 1 }}`}
                  value={rule.color}
                  onChange={(color) =>
                    setDraft((current) =>
                      current.map((item, at) =>
                        at === index ? { ...item, color } : item,
                      ),
                    )
                  }
                />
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
              <FilterBuilder
                group={rule.filter}
                columns={props.columns}
                people={props.people}
                onChange={(filter) =>
                  setDraft((current) =>
                    current.map((item, at) =>
                      at === index ? { ...item, filter } : item,
                    ),
                  )
                }
              />
            </li>
          ))}
        </ul>
        <Button
          size="sm"
          variant="outline"
          className="mt-3"
          disabled={!first || draft.length >= 20}
          onClick={() =>
            first &&
            setDraft((current) => [
              ...current,
              {
                color:
                  OPTION_COLORS[current.length % OPTION_COLORS.length] ??
                  "gray",
                filter: {
                  conjunction: "and",
                  conditions: [newCondition(first)],
                },
              },
            ])
          }
        >
          <Plus className="h-4 w-4" aria-hidden />
          {t`Add a colour rule`}
        </Button>
        <DialogFooter>
          <Button variant="ghost" onClick={() => props.onOpenChange(false)}>
            {t`Cancel`}
          </Button>
          <Button
            onClick={() => {
              props.onSave(draft);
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
