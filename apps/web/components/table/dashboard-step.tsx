import { type AutomationStep, DASHBOARD_KEY } from "@tableurdb/core";
import { Label, Select } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useTRPC } from "../../lib/trpc";
import { PartMissing, usePart } from "./automation-part";

type DashboardStep = Extract<AutomationStep, { type: "read_dashboard" }>;

/**
 * The step that reads a dashboard (ADR 0307): which one, and what the texts
 * after it call it.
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
            props.onChange({ ...action, dashboardId: event.target.value })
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
