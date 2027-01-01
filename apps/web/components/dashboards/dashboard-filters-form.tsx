/**
 * The form that sets a dashboard's filters (ADR 0253): the name of each, and
 * the field it reads in each table the widgets read.
 */
import {
  type DashboardFilter,
  MAX_DASHBOARD_FILTERS,
  NAME_CHARS,
  sameDocument,
} from "@tableurdb/core";
import {
  Button,
  DialogDraft,
  DialogFooter,
  Input,
  Label,
  Select,
  Spinner,
} from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { Plus, Trash2 } from "lucide-react";
import { useId, useState } from "react";
import type { CatalogTable } from "../../lib/types";
import { SavedMeanwhile, useAsking } from "../shell/dialogs";
import {
  columnsAlong,
  draftOf,
  type FilterDraft,
  filterOf,
  freshFilterId,
  withField,
} from "./dashboard-filter-model";

/** What the form starts on: a dashboard's filters, or a first one to fill. */
function startOn(filters: readonly DashboardFilter[]) {
  const drafts: readonly FilterDraft[] =
    filters.length > 0
      ? filters.map((filter) => draftOf(filter))
      : [{ id: freshFilterId([]), label: "", fields: {} }];
  return { filters, drafts };
}

export function DashboardFiltersForm(props: {
  filters: readonly DashboardFilter[];
  /** The base's tables, as their reader sees them. */
  tables: readonly CatalogTable[];
  /** Those the dashboard's widgets read, in the order they are drawn. */
  read: readonly string[];
  /** Saves them in place of those the form was opened on. */
  onSubmit: (
    filters: DashboardFilter[],
    opened: readonly DashboardFilter[],
  ) => Promise<void>;
  /** The filters as they are now, whoever saved them. */
  onRead: () => Promise<readonly DashboardFilter[]>;
  onCancel: () => void;
}) {
  const { t } = useLingui();
  const { refusal, busy, ask } = useAsking();
  const [opened, setOpened] = useState(() => startOn(props.filters));
  const [drafts, setDrafts] = useState(opened.drafts);
  const named = new Set([
    ...props.read,
    ...opened.filters.flatMap(({ fields }) =>
      fields.map((item) => item.tableId),
    ),
  ]);
  const tables = [...named].flatMap(
    (id) => props.tables.find((table) => table.id === id) ?? [],
  );

  function change(id: string, next: FilterDraft | null) {
    refusal.clear();
    setDrafts((current) =>
      current.flatMap((draft) =>
        draft.id === id ? (next ? [next] : []) : [draft],
      ),
    );
  }

  /** The first field chosen names a filter left without a name. */
  const suggested = (draft: FilterDraft) => {
    for (const table of tables) {
      const name = draft.fields[table.id];
      const column = table.columns.find((item) => item.name === name);
      if (column) return column.label;
    }
    return "";
  };

  /** Once someone else saved others, over theirs when `over` says so. */
  function submit(over = false) {
    refusal.clear();
    const filters = drafts.flatMap(
      (draft) => filterOf(draft, suggested(draft)) ?? [],
    );
    // One left blank, as it was added, is no filter. One that was given a
    // name lacks a field to read.
    if (drafts.some((d) => d.label.trim() && !filterOf(d, d.label))) {
      refusal.show(t`Choose a field for each filter.`);
      return;
    }
    void ask(async () =>
      props.onSubmit(filters, over ? await props.onRead() : opened.filters),
    );
  }

  const readTheirs = () =>
    void ask(async () => {
      const theirs = startOn(await props.onRead());
      refusal.clear();
      setOpened(theirs);
      setDrafts(theirs.drafts);
    });

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <DialogDraft changed={!sameDocument(drafts, opened.drafts)} />
      <p className="mb-4 text-sm text-muted-foreground">
        {t`A filter stands above the widgets. What someone chooses in it applies to every widget whose table it reads, for them alone, and is kept in the page's address.`}
      </p>
      {tables.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {t`Add a widget first: a filter reads the tables of the widgets.`}
        </p>
      ) : (
        <div className="flex flex-col gap-4">
          {tables.length > 1 ? (
            <p className="text-sm text-muted-foreground">
              {t`The fields of one filter are chosen alike: dates with dates, people with people.`}
            </p>
          ) : null}
          {drafts.map((draft, index) => (
            <FilterFields
              key={draft.id}
              place={index + 1}
              draft={draft}
              tables={tables}
              suggested={suggested(draft)}
              onChange={(next) => change(draft.id, next)}
            />
          ))}
          {drafts.length < MAX_DASHBOARD_FILTERS ? (
            <Button
              size="sm"
              variant="outline"
              className="self-start"
              onClick={() =>
                setDrafts((current) => [
                  ...current,
                  {
                    id: freshFilterId(current.map((draft) => draft.id)),
                    label: "",
                    fields: {},
                  },
                ])
              }
            >
              <Plus className="h-4 w-4" aria-hidden />
              {t`Add a filter`}
            </Button>
          ) : null}
        </div>
      )}
      <SavedMeanwhile
        refusal={refusal}
        busy={busy}
        onMine={() => submit(true)}
        onTheirs={readTheirs}
      />
      <DialogFooter>
        <Button variant="outline" onClick={props.onCancel}>
          {t`Cancel`}
        </Button>
        {tables.length > 0 ? (
          <Button type="submit" disabled={busy}>
            {busy ? <Spinner /> : null}
            {t`Save`}
          </Button>
        ) : null}
      </DialogFooter>
    </form>
  );
}

function FilterFields(props: {
  place: number;
  draft: FilterDraft;
  tables: readonly CatalogTable[];
  suggested: string;
  onChange: (next: FilterDraft | null) => void;
}) {
  const { t } = useLingui();
  const id = useId();
  const { draft, tables, place } = props;
  return (
    <fieldset className="grid min-w-0 gap-3 rounded-sm border border-border p-3 sm:grid-cols-2">
      <legend className="px-1 text-xs font-medium text-muted-foreground">
        {t`Filter ${place}`}
      </legend>
      <div className="flex items-end gap-2 sm:col-span-2">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <Label htmlFor={`${id}-label`}>{t`Name`}</Label>
          <Input
            id={`${id}-label`}
            value={draft.label}
            // Left blank, the name is the one shown here.
            placeholder={props.suggested}
            maxLength={NAME_CHARS}
            onChange={(event) =>
              props.onChange({ ...draft, label: event.target.value })
            }
          />
        </div>
        <Button
          size="icon"
          variant="ghost"
          aria-label={t`Remove filter ${place}`}
          onClick={() => props.onChange(null)}
        >
          <Trash2 className="h-4 w-4" aria-hidden />
        </Button>
      </div>
      {tables.map((table) => {
        const chosen = draft.fields[table.id] ?? "";
        const others = tables.flatMap((other) => {
          if (other.id === table.id) return [];
          const name = draft.fields[other.id];
          return other.columns.find((column) => column.name === name) ?? [];
        });
        const offered = columnsAlong(table, others);
        return (
          <div key={table.id} className="flex min-w-0 flex-col gap-1">
            <Label htmlFor={`${id}-${table.id}`}>
              {t`Field of ${{ table: table.name }}`}
            </Label>
            <Select
              id={`${id}-${table.id}`}
              value={chosen}
              onChange={(event) =>
                props.onChange(
                  withField(draft, tables, table.id, event.target.value),
                )
              }
            >
              <option value="">{t`Not filtered`}</option>
              {chosen && !offered.some(({ name }) => name === chosen) ? (
                <option value={chosen}>
                  {table.columns.find(({ name }) => name === chosen)?.label ??
                    t`Deleted field`}
                </option>
              ) : null}
              {offered.map((column) => (
                <option key={column.name} value={column.name}>
                  {column.label}
                </option>
              ))}
            </Select>
          </div>
        );
      })}
    </fieldset>
  );
}
