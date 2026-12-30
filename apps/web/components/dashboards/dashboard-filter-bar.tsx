/**
 * A dashboard's filters (ADR 0253), above its widgets: each is chosen in
 * once, and every widget whose table it reads follows. What is chosen is the
 * reader's, and stands in the page's address; or an automation's, which keeps
 * it (ADR 0309).
 */
import {
  type ChartPeriod,
  chartPeriodSchema,
  type DashboardChoice,
  type DashboardChoices,
  type DashboardFilter,
  DASHBOARD_PERIODS,
  type DashboardPeriod,
  dayInZone,
  filteredField,
  ownValue,
  periodDays,
} from "@tableurdb/core";
import {
  Avatar,
  Button,
  Input,
  ListPicker,
  Loading,
  OptionBadge,
  type PickerOption,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Select,
  SkeletonText,
} from "@tableurdb/ui";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ChevronDown, FilterX } from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";
import { useErrorText } from "../../lib/errors";
import { cellDisplay } from "../../lib/format";
import { useLocale } from "../../lib/i18n";
import { useCatalog } from "../../lib/session";
import { useTRPC } from "../../lib/trpc";
import type { RowItem } from "../../lib/types";
import { useWeekStart } from "../../lib/week";
import { periodLabel } from "../table/filter-builder";
import {
  familyOfPlaces,
  type FilterPlace,
  type ReadTable,
  optionsOffered,
  placesOf,
  toggled,
} from "./dashboard-filter-model";
import { NO_PEOPLE } from "../../lib/people";
import { TIME_ZONE } from "../public/link-rows";
import { PeriodOptions } from "./period-options";

type Choose = (choice: DashboardChoice | undefined) => void;

/** What one filter's control is given. */
type ChoiceProps = {
  /** The field's own id, that its label names. */
  id: string;
  label: string;
  baseId: string | null;
  places: readonly FilterPlace[];
  choice: DashboardChoice | undefined;
  /** Chosen by an automation, for others: it has no "Me". */
  kept: boolean;
  onChoose: Choose;
};

export function DashboardFilterBar(props: {
  /** Null on a public link, whose filters name nobody and no linked row. */
  baseId: string | null;
  filters: readonly DashboardFilter[];
  choices: DashboardChoices;
  /**
   * An automation keeps them (ADR 0309), and stops once one of them is `lost`:
   * its filter reads its fields no more, or is not on the dashboard.
   */
  kept?: { lost: boolean };
  tables: readonly ReadTable[];
  /**
   * What its dates are grouped by: none where it groups no date, nor on a
   * public link, which shows no more detail than its dashboard is set to.
   */
  dates?: DatesProps | undefined;
  onChoose: (id: string, choice: DashboardChoice | undefined) => void;
  onClear: () => void;
}) {
  const { t } = useLingui();
  const { kept } = props;
  // A control holds what is typed in it: cleared, each is drawn anew.
  const [cleared, setCleared] = useState(0);
  const drawn = props.filters.flatMap((filter) => {
    const places = placesOf(filter, props.tables);
    const family = familyOfPlaces(places);
    // Its fields are gone, or no longer one kind: nothing to choose in.
    return family ? [{ filter, places, family }] : [];
  });
  // An address made before a filter was taken off, or by somebody shown more.
  const unused =
    kept?.lost ??
    Object.keys(props.choices).some(
      (id) => !props.filters.some((filter) => filter.id === id),
    );
  if (drawn.length === 0 && !unused && !props.dates) return null;
  const chosen =
    unused || drawn.some(({ filter }) => ownValue(props.choices, filter.id));
  return (
    <div
      role="group"
      aria-label={t`Filters of the dashboard`}
      className="flex flex-wrap items-end gap-x-4 gap-y-2"
    >
      {drawn.map(({ filter, places, family }) => {
        const Control = CONTROLS[family];
        return (
          <Labelled key={`${filter.id} ${cleared}`} label={filter.label}>
            {(id) => (
              <Control
                id={id}
                label={filter.label}
                baseId={props.baseId}
                places={places}
                choice={ownValue(props.choices, filter.id)}
                kept={kept !== undefined}
                onChoose={(choice) => props.onChoose(filter.id, choice)}
              />
            )}
          </Labelled>
        );
      })}
      {props.dates ? <DatesChoice {...props.dates} /> : null}
      {chosen ? (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setCleared((count) => count + 1);
            props.onClear();
          }}
        >
          <FilterX className="h-4 w-4" aria-hidden />
          {t`Clear the filters`}
        </Button>
      ) : null}
      {unused ? (
        <p
          role="status"
          className="flex w-full items-center gap-1.5 text-sm text-warning"
        >
          <FilterX className="h-4 w-4 shrink-0" aria-hidden />
          {kept
            ? t`A filter chosen here is gone from this dashboard, has lost a field, or reads one that you are not shown: the automation stops there until you clear the filters and choose again.`
            : t`This address chooses in a filter that this dashboard does not have, or that you are not shown: the figures do not follow it.`}
        </p>
      ) : null}
    </div>
  );
}

type DatesProps = {
  value: ChartPeriod | undefined;
  onChange: (dates: ChartPeriod | undefined) => void;
};

/** The detail of the dates, for every chart that groups some (ADR 0300). */
function DatesChoice({ value, onChange }: DatesProps) {
  const { t } = useLingui();
  return (
    <Labelled label={t`Dates grouped by`}>
      {(id) => (
        <Select
          id={id}
          className="h-8 w-auto max-w-56"
          value={value ?? ""}
          onChange={(event) => {
            const chosen = chartPeriodSchema.safeParse(event.target.value);
            onChange(chosen.data);
          }}
        >
          <option value="">{t`As set in each chart`}</option>
          <PeriodOptions />
        </Select>
      )}
    </Labelled>
  );
}

function Labelled(props: {
  label: string;
  children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="flex max-w-full min-w-0 flex-col gap-1">
      <label
        htmlFor={id}
        className="max-w-56 truncate text-xs text-muted-foreground"
      >
        {props.label}
      </label>
      {props.children(id)}
    </div>
  );
}

/**
 * What is typed, sent once its writer has stopped, or left the field. A value
 * that comes from elsewhere (the address, back in the history) takes the
 * field's place; the one just sent coming back does not, or it would undo the
 * keys typed since.
 */
function useSettled(
  value: string,
  send: (text: string) => void,
): [string, (text: string) => void, () => void] {
  const [typed, setTyped] = useState(value);
  const [seen, setSeen] = useState(value);
  const [sent, setSent] = useState(value);
  if (seen !== value) {
    setSeen(value);
    if (value !== sent) {
      setTyped(value);
      setSent(value);
    }
  }
  useEffect(() => {
    const text = typed.trim();
    if (text === sent) return;
    const timer = setTimeout(() => {
      setSent(text);
      send(text);
    }, 400);
    return () => clearTimeout(timer);
  }, [typed, sent, send]);
  const settle = () => {
    const text = typed.trim();
    if (text === sent) return;
    setSent(text);
    send(text);
  };
  return [typed, setTyped, settle];
}

function PeriodChoice({ id, label, places, choice, onChoose }: ChoiceProps) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const weekStart = useWeekStart();
  // Two days were asked for, and neither is given yet.
  const [between, setBetween] = useState(false);
  const period = choice && "period" in choice ? choice.period : undefined;
  const days = choice && ("from" in choice || "until" in choice) ? choice : {};
  const from = "from" in days ? days.from : undefined;
  const until = "until" in days ? days.until : undefined;
  const open =
    !period && (between || from !== undefined || until !== undefined);
  const give = (next: { from?: string; until?: string }) =>
    onChoose(next.from || next.until ? next : undefined);
  const daysOf = (named: DashboardPeriod) => {
    const [place] = places;
    const today = dayInZone(new Date(), TIME_ZONE);
    return (
      (place &&
        periodDays(
          filteredField(place.column),
          { period: named },
          today,
          weekStart,
        )) ??
      {}
    );
  };
  return (
    <div className="flex flex-wrap items-center gap-1">
      <Select
        id={id}
        className="h-8 w-auto max-w-56"
        value={period ?? (open ? "between" : "")}
        onChange={(event) => {
          const { value } = event.target;
          setBetween(value === "between");
          const named = DASHBOARD_PERIODS.find((item) => item === value);
          if (named) onChoose({ period: named });
          // From the period there was: its days are changed, not all lost.
          else if (value === "between" && period) give(daysOf(period));
          else onChoose(undefined);
        }}
      >
        <option value="">{t`All dates`}</option>
        {DASHBOARD_PERIODS.map((item) => (
          <option key={item} value={item}>
            {capitalised(t(periodLabel(item, "is")), locale)}
          </option>
        ))}
        <option value="between">{t`Between two days…`}</option>
      </Select>
      {open ? (
        <>
          <DayInput
            name={t`${label}: from`}
            value={from ?? ""}
            max={until}
            onDay={(day) =>
              give({
                ...(day ? { from: day } : {}),
                ...(until ? { until } : {}),
              })
            }
          />
          <span className="text-xs text-muted-foreground" aria-hidden>
            –
          </span>
          <DayInput
            name={t`${label}: until`}
            value={until ?? ""}
            min={from}
            onDay={(day) =>
              give({
                ...(from ? { from } : {}),
                ...(day ? { until: day } : {}),
              })
            }
          />
        </>
      ) : null}
    </div>
  );
}

/** The words of a condition, each an entry of a list here. */
function capitalised(text: string, locale: string): string {
  return text.charAt(0).toLocaleUpperCase(locale) + text.slice(1);
}

/** A day: sent once typed whole, since each figure of a year is one too. */
function DayInput(props: {
  name: string;
  value: string;
  min?: string | undefined;
  max?: string | undefined;
  onDay: (day: string) => void;
}) {
  const [typed, setTyped, settle] = useSettled(props.value, props.onDay);
  return (
    <Input
      type="date"
      aria-label={props.name}
      className="h-8 w-36"
      value={typed}
      min={props.min}
      max={props.max}
      onChange={(event) => setTyped(event.target.value)}
      onBlur={settle}
    />
  );
}

function TextChoice({ id, choice, onChoose }: ChoiceProps) {
  const { t } = useLingui();
  const value = choice && "text" in choice ? choice.text : "";
  const [typed, setTyped, settle] = useSettled(value, (text) =>
    onChoose(text ? { text } : undefined),
  );
  // A group pressed is chosen whole (ADR 0301): typed over, it is a part again.
  const whole = choice !== undefined && "text" in choice && choice.whole;
  const said = useId();
  return (
    <div className="flex items-center gap-1.5">
      <Input
        id={id}
        className="h-8 w-44"
        placeholder={t`Contains…`}
        maxLength={200}
        value={typed}
        aria-describedby={whole ? said : undefined}
        onChange={(event) => setTyped(event.target.value)}
        onBlur={settle}
      />
      {whole ? (
        <span id={said} className="text-xs text-muted-foreground">
          {t`Whole text`}
        </span>
      ) : null}
    </div>
  );
}

function CheckboxChoice({ id, choice, onChoose }: ChoiceProps) {
  const { t } = useLingui();
  const checked = choice && "checked" in choice ? choice.checked : undefined;
  return (
    <Select
      id={id}
      className="h-8 w-auto"
      value={checked === undefined ? "" : String(checked)}
      onChange={(event) =>
        onChoose(
          event.target.value === ""
            ? undefined
            : { checked: event.target.value === "true" },
        )
      }
    >
      <option value="">{t({ message: "All", context: "a dashboard" })}</option>
      <option value="true">
        {t({ message: "Checked", context: "a box" })}
      </option>
      <option value="false">
        {t({ message: "Not checked", context: "a box" })}
      </option>
    </Select>
  );
}

const valuesOf = (choice: DashboardChoice | undefined): readonly string[] =>
  choice && "values" in choice ? choice.values : [];

/** The values chosen, on the button that opens their list. */
function ValuesChoice(props: {
  id: string;
  label: string;
  choice: DashboardChoice | undefined;
  onChoose: Choose;
  /** What each value is called, those not known yet left out. */
  nameOf: (value: string) => string | undefined;
  searchLabel: string;
  options: readonly PickerOption[];
  /** The list is asked of the server as it is typed. */
  search?: { typed: string; onType: (text: string) => void };
  empty: ReactNode;
}) {
  const { t } = useLingui();
  const [typed, setTyped] = useState("");
  const values = valuesOf(props.choice);
  const first = values[0] === undefined ? undefined : props.nameOf(values[0]);
  const more = values.length - 1;
  const said =
    values.length === 0
      ? t({ message: "All", context: "a dashboard" })
      : first === undefined
        ? plural(values.length, { one: "# chosen", other: "# chosen" })
        : more > 0
          ? t`${first} and ${{ count: more }} more`
          : first;
  return (
    <Popover>
      <PopoverTrigger>
        <Button
          id={props.id}
          size="sm"
          variant="outline"
          aria-label={`${props.label}: ${said}`}
          className="max-w-56 justify-between font-normal"
        >
          <span className="truncate">{said}</span>
          <ChevronDown className="h-3.5 w-3.5 opacity-60" aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-64 p-0" aria-label={props.label}>
        <ListPicker
          label={props.searchLabel}
          listLabel={props.label}
          inputValue={props.search?.typed ?? typed}
          onInputChange={props.search?.onType ?? setTyped}
          filter={!props.search}
          options={props.options}
          selectionMode="multiple"
          selected={values}
          onToggle={(value) => {
            const next = toggled(values, value);
            props.onChoose(next.length > 0 ? { values: next } : undefined);
          }}
          empty={props.empty}
          className="max-h-72"
        />
      </PopoverContent>
    </Popover>
  );
}

function OptionsChoice(props: ChoiceProps) {
  const { t } = useLingui();
  const options = optionsOffered(props.places);
  return (
    <ValuesChoice
      {...props}
      nameOf={(value) => value}
      searchLabel={t`Search an option`}
      options={options.map(({ name, color }) => ({
        id: name,
        textValue: name,
        children: <OptionBadge color={color}>{name}</OptionBadge>,
      }))}
      empty={t`No options`}
    />
  );
}

/** The reader, whoever they are: "Mine" sent to someone shows them theirs. */
const ME = "me";

function PeopleChoice(props: ChoiceProps) {
  const { t } = useLingui();
  const api = useTRPC();
  const collaborators = useQuery({
    ...api.catalog.collaborators.queryOptions({ baseId: props.baseId ?? "" }),
    enabled: props.baseId !== null,
  });
  const people = collaborators.data?.users ?? [];
  const names = new Map(
    people.map((person) => [person.id, person.displayName] as const),
  );
  return (
    <ValuesChoice
      {...props}
      nameOf={(value) => (value === ME ? t`Me` : names.get(value))}
      searchLabel={t`Search a person`}
      options={[
        // An automation tells others: who "Me" is would not be said there.
        ...(props.kept ? [] : [{ id: ME, textValue: t`Me`, children: t`Me` }]),
        ...people.map((person) => ({
          id: person.id,
          textValue: person.displayName,
          children: (
            <>
              <Avatar name={person.displayName} />
              <span className="truncate">{person.displayName}</span>
            </>
          ),
        })),
      ]}
      empty={
        collaborators.isError
          ? t`The people of this base could not be read.`
          : t`No one found`
      }
    />
  );
}

function LinksChoice(props: ChoiceProps) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const api = useTRPC();
  const catalog = useCatalog();
  const errorText = useErrorText();
  const [typed, setTyped] = useState("");
  const [asked, setAsked] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setAsked(typed.trim()), 200);
    return () => clearTimeout(timer);
  }, [typed]);
  const [place] = props.places;
  const candidates = useQuery({
    ...api.rows.linkCandidates.queryOptions({
      tableId: place?.table.id ?? "",
      column: place?.column.name ?? "",
      search: asked || undefined,
      limit: 30,
    }),
    enabled: place !== undefined,
    placeholderData: keepPreviousData,
  });
  // The rows an address names, found in their table: the list holds the
  // first it finds, and they may be none of those.
  const values = valuesOf(props.choice);
  const target = catalog.data
    ?.flatMap((base) => base.tables)
    .find((table) => table.id === place?.column.relation?.targetTableId);
  const primary = target?.columns.find((column) => column.isPrimary);
  const named = useQuery({
    ...api.rows.get.queryOptions({
      tableId: target?.id ?? "",
      rowIds: [...values],
    }),
    enabled: target !== undefined && primary !== undefined && values.length > 0,
    placeholderData: keepPreviousData,
  });
  const found = candidates.data?.rows ?? [];
  const names = new Map(found.map((row) => [row.id, row.label] as const));
  for (const row of named.data?.rows ?? []) {
    if (!primary) continue;
    const value = row[primary.name as keyof RowItem];
    const text = cellDisplay(value, primary, locale, NO_PEOPLE);
    if (text) names.set(row.id, text);
  }
  return (
    <ValuesChoice
      {...props}
      nameOf={(value) => names.get(value)}
      searchLabel={t`Search a linked row`}
      search={{ typed, onType: setTyped }}
      options={found.map((row) => ({
        id: row.id,
        textValue: row.label,
        children: <span className="truncate">{row.label}</span>,
      }))}
      empty={
        candidates.isError ? (
          errorText(candidates.error)
        ) : candidates.isSuccess ? (
          t`No matching row`
        ) : (
          <Loading>
            <SkeletonText lines={2} />
          </Loading>
        )
      }
    />
  );
}

const CONTROLS = {
  period: PeriodChoice,
  options: OptionsChoice,
  people: PeopleChoice,
  links: LinksChoice,
  checkbox: CheckboxChoice,
  text: TextChoice,
} as const;
