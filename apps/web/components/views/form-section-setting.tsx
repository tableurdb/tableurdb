import {
  type FormItem,
  formItemKey,
  type FormSectionConfig,
  isFormSection,
  mustBeAnswered,
} from "@tableurdb/core";
import { Button, Checkbox, Input, Textarea } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { ChevronDown, ChevronUp, X } from "lucide-react";
import type { People } from "../../lib/people";
import type { CatalogColumn } from "../../lib/types";
import { isOwnLink } from "../table/new-row-fields";
import { DisplayCondition } from "./display-condition";

/** A name no section of the form has, which nobody reads. */
export const newSectionName = () =>
  crypto.randomUUID().replaceAll("-", "").slice(0, 12);

export const sectionTitleId = (section: string) => `form-section-${section}`;

/** The fields an item's condition may read: those asked before it. */
export function fieldsBefore(
  items: readonly FormItem[],
  itemKey: string,
  columns: readonly CatalogColumn[],
): CatalogColumn[] {
  const place = items.findIndex((item) => formItemKey(item) === itemKey);
  return items
    .slice(0, place < 0 ? items.length : place)
    .flatMap((item) =>
      isFormSection(item) || item.hidden
        ? []
        : columns.filter(
            (column) => column.name === item.column && !isOwnLink(column),
          ),
    );
}

/** The fields a section heads: those that follow it, until the next one. */
export function fieldsOfSection(
  items: readonly FormItem[],
  section: string,
): string[] {
  const start = items.findIndex(
    (item) => isFormSection(item) && item.section === section,
  );
  if (start < 0) return [];
  const after = items.slice(start + 1);
  const end = after.findIndex((item) => isFormSection(item));
  return (end < 0 ? after : after.slice(0, end)).flatMap((item) =>
    isFormSection(item) || item.hidden ? [] : [item.column],
  );
}

/** Moves an item of the form one place up or down. */
export function MoveItem({
  name,
  itemKey,
  items,
  onItems,
}: {
  /** What its buttons call it. */
  name: string;
  itemKey: string;
  items: readonly FormItem[];
  onItems: (items: FormItem[]) => void;
}) {
  const { t } = useLingui();
  const place = items.findIndex((item) => formItemKey(item) === itemKey);
  const move = (delta: number) => {
    const item = items[place];
    if (!item) return;
    onItems(items.toSpliced(place, 1).toSpliced(place + delta, 0, item));
  };
  return (
    <span className="flex items-center">
      <Button
        size="icon"
        variant="ghost"
        className="h-6 w-6"
        disabled={place <= 0}
        aria-label={t`Move ${{ field: name }} up`}
        onClick={() => move(-1)}
      >
        <ChevronUp className="h-3.5 w-3.5" aria-hidden />
      </Button>
      <Button
        size="icon"
        variant="ghost"
        className="h-6 w-6"
        disabled={place >= items.length - 1}
        aria-label={t`Move ${{ field: name }} down`}
        onClick={() => move(1)}
      >
        <ChevronDown className="h-3.5 w-3.5" aria-hidden />
      </Button>
    </span>
  );
}

/**
 * A section of a form as its author sets it (ADR 0292): its title, its text,
 * whether it begins a step, and when it shows with the fields under it.
 */
export function FormSectionSetting({
  section,
  items,
  columns,
  people,
  misplaced,
  held,
  onItems,
}: {
  section: FormSectionConfig;
  items: readonly FormItem[];
  /** The fields the form may ask. */
  columns: readonly CatalogColumn[];
  people: People;
  /** Its condition reads a field that is not asked before it. */
  misplaced: boolean;
  /** Its condition reads a field deleted for good. */
  held: boolean;
  onItems: (items: FormItem[]) => void;
}) {
  const { t } = useLingui();
  const itemKey = formItemKey(section);
  const name = section.title || t`Section`;
  const update = (next: Partial<FormSectionConfig>) =>
    onItems(
      items.map((item) =>
        formItemKey(item) === itemKey ? { ...section, ...next } : item,
      ),
    );
  const earlier = fieldsBefore(items, itemKey, columns);
  const under = fieldsOfSection(items, section.section);
  // A field the table requires is asked whatever was answered before it.
  const always = columns.some(
    (column) => under.includes(column.name) && mustBeAnswered(column),
  );
  return (
    <li className="flex flex-col gap-1 border-t border-strong-border px-0.5 pt-2 pb-0.5 text-sm">
      <div className="flex items-center gap-2">
        <Input
          id={sectionTitleId(section.section)}
          aria-label={t`Title of the section`}
          className="h-7 min-w-0 flex-1 font-semibold"
          maxLength={200}
          defaultValue={section.title ?? ""}
          placeholder={t`Title of the section`}
          onBlur={(event) => {
            const value = event.target.value.trim();
            if (value === (section.title ?? "")) return;
            update({ title: value || undefined });
          }}
        />
        <MoveItem
          name={name}
          itemKey={itemKey}
          items={items}
          onItems={onItems}
        />
        <Button
          size="icon"
          variant="ghost"
          className="h-6 w-6"
          aria-label={t`Remove the section ${{ section: name }}`}
          onClick={() =>
            onItems(items.filter((item) => formItemKey(item) !== itemKey))
          }
        >
          <X className="h-3.5 w-3.5" aria-hidden />
        </Button>
      </div>
      <Textarea
        aria-label={t`Text of the section ${{ section: name }}`}
        className="min-h-12 text-xs"
        maxLength={4_000}
        defaultValue={section.text ?? ""}
        placeholder={t`Text (optional)`}
        onBlur={(event) => {
          const value = event.target.value.trim();
          if (value === (section.text ?? "")) return;
          update({ text: value || undefined });
        }}
      />
      <div className="flex min-h-6 items-center justify-between gap-2">
        <label className="flex items-center gap-1 text-xs text-muted-foreground">
          <Checkbox
            checked={section.page === true}
            onChange={(event) =>
              update({ page: event.target.checked || undefined })
            }
          />
          {t`Begins a step: the one before is answered first`}
        </label>
        {!always && (earlier.length > 0 || held) ? (
          <DisplayCondition
            label={name}
            showIf={section.showIf}
            columns={earlier}
            people={people}
            onChange={(showIf) => update({ showIf })}
          />
        ) : null}
      </div>
      {misplaced ? (
        <p className="text-xs text-danger">
          {t`Its condition reads a field placed after it, or left out of the form: that part is ignored.`}
        </p>
      ) : null}
      {held ? (
        <p className="text-xs text-danger">
          {t`Its condition reads a field that was deleted: it is hidden until its condition is set again.`}
        </p>
      ) : null}
      {always && earlier.length > 0 ? (
        <p className="text-xs text-muted-foreground">
          {t`It always shows: its table requires a field under it.`}
        </p>
      ) : null}
    </li>
  );
}
