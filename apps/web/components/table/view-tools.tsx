import type { FilterGroup, RowSort } from "@tableurdb/core";
import {
  Button,
  Checkbox,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSection,
  DropdownMenuTrigger,
  Input,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Select,
  Tooltip,
} from "@tableurdb/ui";
import { msg, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { EyeOff, Filter, Palette, Pencil, Plus, Rows3, X } from "lucide-react";
import {
  type ReactNode,
  type RefObject,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { CatalogColumn, ViewConfig } from "../../lib/types";
import { FieldIcon } from "../fields/field-meta";
import { useConditionWords } from "./condition-words";
import { FilterBuilder } from "./filter-builder";
import { filterChips, withoutChip } from "./filter-chips";
import {
  appliedFilter,
  countApplied,
  draftAfter,
  unreadValue,
} from "./filter-values";
import { fieldsFound, FIELDS_READ_AT_ONCE, hiddenAfter } from "./view-fields";
import { levelOf, type LevelOrder, orderOf, ordersOf } from "./view-levels";
import type { People } from "../../lib/people";

/** A button of the view's bar, marked while what it sets is in use. */
export function ToolButton({
  active,
  children,
  ...props
}: React.ComponentProps<typeof Button> & { active?: boolean }) {
  return (
    <Button
      size="xs"
      variant="ghost"
      className={cn(active && "bg-accent text-accent-foreground")}
      {...props}
    >
      {children}
    </Button>
  );
}

/** A tool's menu or popover opened by the bar, when the palette asks. */
export type Opened = { open: boolean; onOpenChange: (open: boolean) => void };

type FieldsProps = {
  columns: readonly CatalogColumn[];
  hidden: ReadonlySet<string>;
  /** The fields to hide; null shows them all. */
  onHidden: (names: string[] | null) => void;
  /** Where a phone, which draws no header to the grid, adds a field. */
  onAddField?: (() => void) | undefined;
  /**
   * Where a field's settings open in a view with no header to its
   * columns: a board, cards, a calendar, and the grid on a phone.
   */
  onEditField?: ((column: CatalogColumn) => void) | undefined;
  /** Whom the setting is for (`ViewAudience`). */
  audience?: ReactNode;
};

/** The fields a view hides, each shown or hidden by its box. */
export function FieldsControl({
  opened,
  ...props
}: FieldsProps & { opened?: Opened }) {
  const { t } = useLingui();
  const { hidden } = props;
  return (
    <Popover open={opened?.open} onOpenChange={opened?.onOpenChange}>
      <PopoverTrigger>
        <ToolButton active={hidden.size > 0}>
          <EyeOff className="h-3.5 w-3.5" aria-hidden />
          {hidden.size > 0
            ? plural(hidden.size, {
                one: `# hidden field`,
                other: `# hidden fields`,
              })
            : t`Fields`}
        </ToolButton>
      </PopoverTrigger>
      <PopoverContent className="w-72">
        <FieldsList {...props} />
      </PopoverContent>
    </Popover>
  );
}

/**
 * The list itself, searched past what is read at once: "Show" and "Hide" then
 * act on the fields found. What was typed goes with the list, closed.
 */
function FieldsList(props: FieldsProps) {
  const { t } = useLingui();
  const { columns, hidden } = props;
  const [typed, setTyped] = useState("");
  const searching = typed.trim() !== "";
  const found = fieldsFound(columns, typed);
  return (
    <>
      {columns.length > FIELDS_READ_AT_ONCE ? (
        <Input
          reads
          type="search"
          className="mb-2"
          aria-label={t`Find a field`}
          placeholder={t`Find a field`}
          maxLength={100}
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
        />
      ) : null}
      <p role="status" className="text-sm text-muted-foreground">
        {found.length === 0 ? t`No field has that in its name.` : null}
      </p>
      <ul className="flex flex-col gap-0.5">
        {found.map((column) => (
          <li key={column.name} className="flex items-center gap-1">
            <label
              className={cn(
                "flex min-w-0 flex-1 items-center gap-2 rounded px-1 py-1 text-sm hover:bg-muted",
                column.isPrimary && "opacity-70",
              )}
            >
              {/* The primary field names the row: it always shows. */}
              <Checkbox
                checked={column.isPrimary || !hidden.has(column.name)}
                disabled={column.isPrimary}
                onChange={(event) =>
                  props.onHidden(
                    hiddenAfter(hidden, [column], event.target.checked),
                  )
                }
              />
              <FieldIcon fieldType={column.fieldType} />
              <span className="truncate">{column.label}</span>
            </label>
            {props.onEditField ? (
              <Tooltip content={t`Edit field`}>
                <Button
                  size="icon"
                  variant="ghost"
                  className="h-6 w-6 shrink-0"
                  aria-label={t`Edit the field ${{ name: column.label }}`}
                  onClick={() => props.onEditField?.(column)}
                >
                  <Pencil className="h-3.5 w-3.5" aria-hidden />
                </Button>
              </Tooltip>
            ) : null}
          </li>
        ))}
      </ul>
      {found.length > 0 ? (
        <div className="mt-2 flex gap-2">
          <Button
            size="xs"
            variant="outline"
            onClick={() =>
              props.onHidden(
                searching ? hiddenAfter(hidden, found, true) : null,
              )
            }
          >
            {searching ? t`Show those found` : t`Show all`}
          </Button>
          <Button
            size="xs"
            variant="outline"
            onClick={() => props.onHidden(hiddenAfter(hidden, found, false))}
          >
            {searching ? t`Hide those found` : t`Hide all`}
          </Button>
        </div>
      ) : null}
      {props.onAddField ? (
        <Button
          size="xs"
          variant="ghost"
          className="mt-2 w-full justify-start text-left"
          onClick={props.onAddField}
        >
          <Plus className="h-3.5 w-3.5" aria-hidden />
          {t`Add a field`}
        </Button>
      ) : null}
      {props.audience}
    </>
  );
}

const NO_FILTER: FilterGroup = { conjunction: "and", conditions: [] };

/**
 * The filter being written, before it is applied. It follows the saved
 * one when that says something else (another tab, an undo), and goes back
 * to it when the filter closes without Apply (`FilterControl`). The filter
 * just applied, given back by its view once stored, leaves what is being
 * written as it is.
 */
export function useFilterDraft(
  saved: FilterGroup | undefined,
): [FilterGroup, (group: FilterGroup) => void] {
  const [draft, setDraft] = useState<FilterGroup>(saved ?? NO_FILTER);
  const [draftOf, setDraftOf] = useState(saved);
  if (draftOf !== saved) {
    setDraftOf(saved);
    setDraft(draftAfter(draft, draftOf, saved));
  }
  return [draft, setDraft];
}

/** The view's filter, written in a draft and applied at once. */
export function FilterControl(props: {
  filter: FilterGroup | undefined;
  disabled: boolean;
  columns: readonly CatalogColumn[];
  people: People;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  draft: FilterGroup;
  onDraft: (group: FilterGroup) => void;
  onFilter: (filter: FilterGroup | null) => void;
  onDisabled: (disabled: true | null) => void;
  /** Whom the setting is for (`ViewAudience`). */
  audience?: ReactNode;
}) {
  const { t } = useLingui();
  const { draft } = props;
  const filterCount = countApplied(props.filter);
  // What was typed for a number and is none keeps the filter open, where
  // the condition says so: applied, it would show every row. So do more
  // days than a condition counts, which the server refuses.
  const apply = () => {
    if (unreadValue(draft, props.columns) !== undefined) return;
    props.onFilter(appliedFilter(draft));
    props.onOpenChange(false);
  };
  const filterLabel =
    filterCount > 0
      ? plural(filterCount, { one: "# filter", other: "# filters" })
      : t`Filter`;
  return (
    <Popover
      open={props.open}
      onOpenChange={(open) => {
        // Closed without Apply (Escape, a click beside it): what was
        // written goes. The next opening shows the filter the view
        // applies, which Apply would otherwise have saved with it.
        if (!open) props.onDraft(props.filter ?? NO_FILTER);
        props.onOpenChange(open);
      }}
    >
      <PopoverTrigger>
        {/* On a phone the bar keeps the funnel and the count alone: with
            the word it ran past the screen's edge, in French and with
            filters on. */}
        <ToolButton
          active={filterCount > 0 && !props.disabled}
          aria-label={filterLabel}
        >
          <Filter className="h-3.5 w-3.5" aria-hidden />
          {filterCount > 0 ? (
            <span className="md:hidden">{filterCount}</span>
          ) : null}
          <span className="max-md:hidden">{filterLabel}</span>
        </ToolButton>
      </PopoverTrigger>
      <PopoverContent className="w-[40rem] max-w-[95vw]">
        {/* Enter in a value applies, as the button does. */}
        <form
          onSubmit={(event) => {
            event.preventDefault();
            apply();
          }}
        >
          <FilterBuilder
            group={draft}
            columns={props.columns}
            people={props.people}
            onChange={props.onDraft}
          />
          <div className="mt-3 flex items-center justify-between gap-2 border-t border-border pt-2">
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <Checkbox
                checked={props.disabled}
                onChange={(event) =>
                  props.onDisabled(event.target.checked ? true : null)
                }
              />
              {t`Disable filters`}
            </label>
            <div className="flex gap-2">
              <Button
                size="xs"
                variant="ghost"
                onClick={() => props.onFilter(null)}
              >
                {t`Clear`}
              </Button>
              <Button size="xs" type="submit">
                {t`Apply`}
              </Button>
            </div>
          </div>
        </form>
        {props.audience}
      </PopoverContent>
    </Popover>
  );
}

/** How many of the `parts` of a box that wraps them stand on its first line. */
function useFirstLine(line: RefObject<HTMLElement | null>, parts: number) {
  const [fit, setFit] = useState(parts);
  useLayoutEffect(() => {
    const box = line.current;
    if (!box) return;
    const tops = () =>
      [...box.children].map((part) => part.getBoundingClientRect().top);
    const observer = new ResizeObserver(() => {
      const [first, ...others] = tops();
      setFit(1 + others.filter((top) => top === first).length);
    });
    for (const sized of [box, ...box.children]) observer.observe(sized);
    return () => observer.disconnect();
  }, [line, parts]);
  return fit;
}

/**
 * The filter's conditions, one chip each under the bar: a chip opens the
 * filter, its cross takes the condition away. They keep to one line, which
 * says how many more there are and opens on all of them: a hundred would
 * leave the rows no height.
 */
export function ActiveFilters(props: {
  filter: FilterGroup | undefined;
  columns: readonly CatalogColumn[];
  people: People;
  onOpen: () => void;
  onFilter: (filter: FilterGroup | null) => void;
}) {
  const { t } = useLingui();
  const words = useConditionWords(props.columns, props.people);
  const { conjunction: joined, chips } = filterChips(props.filter);
  const line = useRef<HTMLDivElement>(null);
  const shown = useFirstLine(line, chips.length);
  const more = chips.length - shown;
  if (chips.length === 0) return null;
  return (
    <div
      className="flex items-center gap-1.5 px-2 pb-1.5"
      role="group"
      aria-label={t`Active filters`}
    >
      {/* The margin is for what shows where the keyboard is. */}
      <div
        ref={line}
        className="-m-1 flex h-8.5 min-w-0 flex-wrap content-start items-center gap-1.5 overflow-hidden p-1"
      >
        {chips.map((chip, position) => (
          <span
            key={position}
            className={cn(
              "inline-flex h-6.5 max-w-full items-center gap-1.5",
              position >= shown && "invisible",
            )}
          >
            {position > 0 ? (
              <span className="text-micro text-muted-foreground">
                {joined === "or" ? t`or` : t`and`}
              </span>
            ) : null}
            <span className="inline-flex min-w-0 items-center gap-0.5 rounded-sm border border-rule bg-head text-micro text-foreground">
              <button
                type="button"
                className="truncate px-1.5 py-0.5 hover:bg-muted"
                onClick={props.onOpen}
              >
                {chip.kind === "group"
                  ? words.grouped(chip.count)
                  : words.one(chip.condition)}
              </button>
              <button
                type="button"
                className="inline-flex min-h-6 min-w-6 items-center justify-center text-muted-foreground hover:bg-muted hover:text-foreground"
                aria-label={t`Remove filter`}
                onClick={() =>
                  props.onFilter(withoutChip(props.filter, chip.index))
                }
              >
                <X className="h-3 w-3" aria-hidden />
              </button>
            </span>
          </span>
        ))}
      </div>
      {more > 0 ? (
        <button
          type="button"
          className="min-h-6 shrink-0 text-micro text-muted-foreground hover:text-foreground hover:underline"
          onClick={props.onOpen}
        >
          {plural(more, { one: "# more", other: "# more" })}
        </button>
      ) : null}
      <button
        type="button"
        className="min-h-6 shrink-0 text-micro text-muted-foreground hover:text-foreground hover:underline"
        onClick={() => props.onFilter(null)}
      >
        {t`Clear filters`}
      </button>
    </div>
  );
}

/**
 * Fields in an order, one level after another: the view's sort, or its
 * groups. A field is offered once; a new level takes the first left.
 */
export function LevelsControl(props: {
  opened?: Opened;
  icon: ReactNode;
  /** What the button says: the levels in use, or the tool's name. */
  label: string;
  levels: readonly RowSort[];
  /** The fields a level may take. */
  fields: readonly CatalogColumn[];
  max: number;
  addLabel: string;
  onLevels: (levels: RowSort[]) => void;
  /** Whom the setting is for (`ViewAudience`). */
  audience?: ReactNode;
}) {
  const { t } = useLingui();
  const { levels, fields } = props;
  const orderWords: Record<LevelOrder, string> = {
    asc: t`A → Z`,
    desc: t`Z → A`,
    "asc-empty-first": t`A → Z, empty first`,
    "desc-empty-first": t`Z → A, empty first`,
  };
  const ordersOn = (column: string) =>
    ordersOf(fields.find((field) => field.name === column));
  const change = (index: number, level: RowSort) =>
    props.onLevels(levels.map((item, at) => (at === index ? level : item)));
  return (
    <Popover
      open={props.opened?.open}
      onOpenChange={props.opened?.onOpenChange}
    >
      <PopoverTrigger>
        <ToolButton active={levels.length > 0}>
          {props.icon}
          {props.label}
        </ToolButton>
      </PopoverTrigger>
      <PopoverContent className="w-96">
        <ul className="flex flex-col gap-1.5">
          {levels.map((level, index) => (
            <li key={index} className="flex items-center gap-1.5">
              <Select
                aria-label={t`Field`}
                className="h-8"
                value={level.column}
                onChange={(event) => {
                  const column = event.target.value;
                  const order = orderOf(level);
                  change(
                    index,
                    levelOf(
                      column,
                      ordersOn(column).includes(order)
                        ? order
                        : level.direction,
                    ),
                  );
                }}
              >
                {fields.map((column) => (
                  <option key={column.name} value={column.name}>
                    {column.label}
                  </option>
                ))}
              </Select>
              <Select
                aria-label={t`Order`}
                className="h-8 w-40"
                value={orderOf(level)}
                onChange={(event) => {
                  const chosen = ordersOn(level.column).find(
                    (order) => order === event.target.value,
                  );
                  if (chosen) change(index, levelOf(level.column, chosen));
                }}
              >
                {ordersOn(level.column).map((order) => (
                  <option key={order} value={order}>
                    {orderWords[order]}
                  </option>
                ))}
              </Select>
              <Button
                size="icon"
                variant="ghost"
                aria-label={t`Remove ${{
                  name:
                    fields.find((column) => column.name === level.column)
                      ?.label ?? level.column,
                }}`}
                onClick={() =>
                  props.onLevels(levels.filter((_, at) => at !== index))
                }
              >
                <X className="h-4 w-4" aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
        {levels.length < props.max &&
        fields.some(
          (item) => !levels.some((level) => level.column === item.name),
        ) ? (
          <Button
            size="xs"
            variant="ghost"
            className="mt-2"
            onClick={() => {
              const column = fields.find(
                (item) => !levels.some((level) => level.column === item.name),
              );
              if (column)
                props.onLevels([
                  ...levels,
                  { column: column.name, direction: "asc" },
                ]);
            }}
          >
            <Plus className="h-3.5 w-3.5" aria-hidden />
            {props.addLabel}
          </Button>
        ) : null}
        {props.audience}
      </PopoverContent>
    </Popover>
  );
}

type RowHeight = NonNullable<ViewConfig["rowHeight"]>;

const ROW_HEIGHT_LABELS = {
  short: msg`Short`,
  medium: msg({ message: "Medium", context: "a row's height" }),
  tall: msg`Tall`,
  extra: msg`Extra tall`,
};

/** How tall a grid draws its rows; short is the default, and saves nothing. */
export function HeightControl(props: {
  opened?: Opened;
  height: RowHeight | undefined;
  onHeight: (height: RowHeight | null) => void;
}) {
  const { t } = useLingui();
  return (
    <DropdownMenu
      open={props.opened?.open}
      onOpenChange={props.opened?.onOpenChange}
    >
      <DropdownMenuTrigger asChild>
        <ToolButton>
          <Rows3 className="h-3.5 w-3.5" aria-hidden />
          {t`Row height`}
        </ToolButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        {(["short", "medium", "tall", "extra"] as const).map((height) => (
          <DropdownMenuItem
            key={height}
            onSelect={() => props.onHeight(height === "short" ? null : height)}
          >
            {t(ROW_HEIGHT_LABELS[height])}
            {(props.height ?? "short") === height ? " ✓" : ""}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

type ViewColor = NonNullable<ViewConfig["color"]>;

/** The colour of a row: none, the option of a list field, or rules. */
export function ColorControl(props: {
  opened?: Opened;
  color: ViewColor | undefined;
  /** The fields of options a row may take its colour from. */
  selectable: readonly CatalogColumn[];
  onColor: (color: ViewColor | null) => void;
  onEditRules: () => void;
  formatOn: boolean;
  onEditFormat: () => void;
}) {
  const { t } = useLingui();
  const { color, selectable } = props;
  return (
    <DropdownMenu
      open={props.opened?.open}
      onOpenChange={props.opened?.onOpenChange}
    >
      <DropdownMenuTrigger asChild>
        <ToolButton
          active={
            color?.mode === "select" ||
            color?.mode === "rules" ||
            props.formatOn
          }
        >
          <Palette className="h-3.5 w-3.5" aria-hidden />
          {t`Colour`}
        </ToolButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuItem onSelect={() => props.onColor(null)}>
          {t({ message: "None", context: "colour" })}
        </DropdownMenuItem>
        {selectable.length > 0 ? (
          <DropdownMenuSection title={t`By field`}>
            {selectable.map((column) => (
              <DropdownMenuItem
                key={column.name}
                textValue={column.label}
                onSelect={() =>
                  props.onColor({ mode: "select", column: column.name })
                }
              >
                {column.label}
                {color?.column === column.name ? " ✓" : ""}
              </DropdownMenuItem>
            ))}
          </DropdownMenuSection>
        ) : null}
        <DropdownMenuSection title={t`By rules`}>
          <DropdownMenuItem
            // The colour by field stays until rules are saved in its place.
            onSelect={() => props.onEditRules()}
          >
            {t`Edit colour rules`}
            {color?.mode === "rules" ? " ✓" : ""}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => props.onEditFormat()}>
            {t`Format rules`}
            {props.formatOn ? " ✓" : ""}
          </DropdownMenuItem>
        </DropdownMenuSection>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
