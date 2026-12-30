import {
  type AutomationStep,
  DASHBOARD_KEY,
  type KeptChoices,
  REMOVED_FIELD,
} from "@tableurdb/core";
import { Label, Select } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useCatalog } from "../../lib/session";
import { useTRPC } from "../../lib/trpc";
import { DashboardFilterBar } from "../dashboards/dashboard-filter-bar";
import { choiceLost, placesOf } from "../dashboards/dashboard-filter-model";
import { LoadFailed } from "../shell/load-failed";
import { PartMissing, usePart } from "./automation-part";

type DashboardStep = Extract<AutomationStep, { type: "read_dashboard" }>;

/** The step with these choices, or with none said where none is made. */
function withFilters(
  { filters: _before, ...step }: DashboardStep,
  filters: KeptChoices,
): DashboardStep {
  return {
    ...step,
    ...(Object.keys(filters).length > 0 ? { filters } : {}),
  };
}

/** What is chosen of the dashboard's filters, where it has some. */
function ChosenFilters(props: {
  baseId: string;
  dashboardId: string;
  kept: KeptChoices;
  onChange: (kept: KeptChoices) => void;
}) {
  const { t } = useLingui();
  const api = useTRPC();
  const catalog = useCatalog();
  const { baseId, dashboardId, kept } = props;
  const board = useQuery(api.dashboards.get.queryOptions({ dashboardId }));
  const tables = catalog.data?.find(({ id }) => id === baseId)?.tables;
  const made = Object.entries(kept);
  if (board.isError) return <LoadFailed part error={board.error} />;
  if (!board.data || !tables) {
    // What is chosen is not left out of sight while it loads.
    return made.length > 0 ? <p role="status">…</p> : null;
  }
  const { filters } = board.data.dashboard;
  if (filters.length === 0 && made.length === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      <p className="text-muted-foreground">
        {t`Send only what these filters keep. The text says what is chosen, and its address opens the dashboard so.`}
      </p>
      <DashboardFilterBar
        baseId={baseId}
        filters={filters}
        choices={Object.fromEntries(
          made.flatMap(([id, { choice }]) =>
            // Closed as its options changed, it names nothing to show.
            "values" in choice && choice.values.includes(REMOVED_FIELD)
              ? []
              : [[id, choice]],
          ),
        )}
        kept={{
          lost: made.some(([id, choice]) =>
            choiceLost(
              filters.find((item) => item.id === id),
              choice,
              tables,
            ),
          ),
        }}
        tables={tables}
        onChoose={(id, choice) => {
          const filter = filters.find((item) => item.id === id);
          const fields = placesOf(filter ?? { fields: [] }, tables).map(
            ({ table, column }) => ({ tableId: table.id, column: column.name }),
          );
          props.onChange(
            Object.fromEntries([
              ...made.filter(([other]) => other !== id),
              // With what it reads: the automation stops once that is lost.
              ...(choice ? [[id, { choice, fields }] as const] : []),
            ]),
          );
        }}
        onClear={() => props.onChange({})}
      />
    </div>
  );
}

/**
 * The step that reads a dashboard (ADR 0307): which one, by which of its
 * filters (ADR 0309), and what the texts after it call it.
 */
export function DashboardStepEditor(props: {
  at: string;
  action: DashboardStep;
  baseId: string;
  onChange: (action: DashboardStep) => void;
}) {
  const { t } = useLingui();
  const api = useTRPC();
  const { action, at } = props;
  const part = usePart(at, "dashboard");
  const list = useQuery(
    api.dashboards.list.queryOptions({ baseId: props.baseId }),
  );
  const dashboards = list.data?.dashboards ?? [];
  const chosen = dashboards.some(({ id }) => id === action.dashboardId);
  return (
    <div className="flex flex-col gap-2 text-xs">
      <p className="text-muted-foreground">
        {t`Its figures are read as the automation runs, with what you may see and export. ${{ key: `{{${DASHBOARD_KEY}}}` }} puts them in the texts of the actions after this one, with the dashboard's address.`}
      </p>
      <div className="flex flex-col gap-1">
        <Label htmlFor={part.id}>{t`Dashboard`}</Label>
        <Select
          {...part.props}
          className="h-8 w-56 text-xs"
          value={action.dashboardId}
          onChange={(event) =>
            // The filters chosen were the other's.
            props.onChange({
              ...withFilters(action, {}),
              dashboardId: event.target.value,
            })
          }
        >
          {action.dashboardId === "" ? (
            <option value="">{t`Choose a dashboard`}</option>
          ) : chosen ? null : (
            <option value={action.dashboardId}>
              {list.isSuccess ? t`No longer there` : "…"}
            </option>
          )}
          {dashboards.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </Select>
      </div>
      {chosen ? (
        <ChosenFilters
          // What is typed in a filter is typed for its dashboard.
          key={action.dashboardId}
          baseId={props.baseId}
          dashboardId={action.dashboardId}
          kept={action.filters ?? {}}
          onChange={(kept) => props.onChange(withFilters(action, kept))}
        />
      ) : null}
      <PartMissing
        at={at}
        part="dashboard"
        {...(list.data && dashboards.length === 0
          ? { wrong: t`This base has no dashboard yet: make one first.` }
          : {})}
      />
    </div>
  );
}
