import { Loading, SkeletonRows, TableScroll } from "@tableurdb/ui";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useErrorText } from "../../lib/errors";
import { useWhen } from "../../lib/i18n";
import { sortRows } from "../../lib/sort-rows";
import { useTRPC } from "../../lib/trpc";
import { LoadFailed } from "../shell/load-failed";
import { useColumnSort } from "../sort-header";
import { useLabels } from "./automation-labels";
import {
  ImportRefusals,
  importNotes,
  importReport,
  importSentence,
} from "./import-report";
import { RowLink } from "./row-link";
import { loopSizes, readRunSteps, stepPlaceAndKind } from "./run-steps";
import { useTableFrame } from "./table-page";

export function RunsList({ automationId }: { automationId: string }) {
  const { t } = useLingui();
  const when = useWhen();
  const labels = useLabels();
  const errorText = useErrorText();
  const table = useTableFrame();
  const api = useTRPC();
  const runs = useQuery(
    api.automations.runs.queryOptions({ automationId, limit: 50 }),
  );
  const columns = useColumnSort<"date" | "row" | "trigger" | "result" | "by">();
  const rows = sortRows(
    runs.data?.runs ?? [],
    columns.sort,
    (run, key) => {
      if (key === "date") return run.startedAt;
      if (key === "row") return run.row?.title;
      if (key === "trigger") return labels.started(run.trigger);
      if (key === "result") return run.status;
      return run.triggeredBy;
    },
    (run) => run.id,
  );
  const status = (value: string) =>
    value === "success"
      ? t`Succeeded`
      : value === "failed"
        ? t`Failed`
        : t`Skipped`;
  return (
    <TableScroll label={t`Runs`} both>
      {runs.isLoading ? (
        <Loading>
          <SkeletonRows />
        </Loading>
      ) : null}
      {runs.isError && !runs.data ? (
        <LoadFailed error={runs.error} part />
      ) : null}
      {runs.data && runs.data.runs.length > 0 ? (
        <table className="w-full text-xs">
          <thead className="sticky top-0 bg-muted text-left">
            <tr>
              {columns.header("date", t`Date`, "px-2 py-1")}
              {columns.header("row", t`Row`, "px-2 py-1")}
              {columns.header("trigger", t`Trigger`, "px-2 py-1")}
              {columns.header("result", t`Result`, "px-2 py-1")}
              {columns.header("by", t`By`, "px-2 py-1")}
            </tr>
          </thead>
          <tbody>
            {rows.map((run) => (
              <tr key={run.id} className="border-t border-border align-top">
                <td className="px-2 py-1 whitespace-nowrap">
                  {when.instant(run.startedAt)}
                </td>
                <td className="max-w-48 px-2 py-1">
                  {run.row ? (
                    <RowLink
                      baseId={table.baseId}
                      tableId={table.table.id}
                      row={run.row}
                    />
                  ) : (
                    "—"
                  )}
                </td>
                <td className="px-2 py-1">{labels.started(run.trigger)}</td>
                <td className="px-2 py-1">
                  {status(run.status)}
                  {run.error ? ` · ${errorText(run.error)}` : ""}
                  <RunSteps steps={run.steps} />
                  <ScriptLog steps={run.steps ?? []} />
                </td>
                <td className="px-2 py-1">{run.triggeredBy ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {runs.data?.runs.length === 0 ? (
        <p className="p-3 text-sm text-muted-foreground">{t`No runs yet.`}</p>
      ) : null}
    </TableScroll>
  );
}

/**
 * A step by its place and its action, with what it says of itself: the
 * side a branch took, how many rows a loop has or people were told, and
 * which of a loop's rows it was at (`sizes`, from `loopSizes`).
 */
export function useStepName(): (
  type: string,
  sizes: ReadonlyMap<string, number>,
) => string {
  const { t } = useLingui();
  const labels = useLabels();
  const detailOf = (kind: string, detail: string | undefined) => {
    if (detail === undefined) return undefined;
    if (kind === "branch") return detail === "then" ? t`then` : t`otherwise`;
    if (kind === "for_each") {
      return plural(Number(detail), { one: "# row", other: "# rows" });
    }
    if (kind === "answer") return detail;
    if (kind !== "notify") return undefined;
    if (detail === "unnamed") return t`nobody: the row names no one`;
    return detail === "0"
      ? t`nobody`
      : plural(Number(detail), { one: "# person", other: "# people" });
  };
  return (type, sizes) => {
    const { place, kind, detail, at } = stepPlaceAndKind(type);
    const total = at && sizes.get(at.loop);
    const name = [
      labels.step(kind),
      at &&
        (total === undefined
          ? t`row ${{ row: at.row }}`
          : t`row ${{ row: at.row }} of ${{ total }}`),
      detailOf(kind, detail),
    ]
      .filter(Boolean)
      .join(" · ");
    return place ? `${place}. ${name}` : name;
  };
}

/** Each action of a run: its name, whether it held, and why it failed. */
function RunSteps({ steps }: { steps: unknown }) {
  const { t } = useLingui();
  const errorText = useErrorText();
  const stepName = useStepName();
  const table = useTableFrame();
  const shown = readRunSteps(steps);
  if (shown.length === 0) return null;
  const sizes = loopSizes(shown);
  return (
    <ol
      aria-label={t`Steps of this run`}
      className="mt-1 space-y-0.5 text-muted-foreground"
    >
      {shown.map((step, index) => (
        <li key={`${step.type}:${String(index)}`}>
          {stepName(step.type, sizes)}
          {" · "}
          {step.ok ? t`Succeeded` : t`Failed`}
          {step.error ? ` · ${errorText(step.error)}` : ""}
          {step.row ? (
            <p>
              {t`The run stopped at this row:`}{" "}
              <RowLink
                baseId={table.baseId}
                tableId={step.row.tableId}
                row={step.row}
              />
            </p>
          ) : null}
          {step.report ? <ImportedLines report={step.report} /> : null}
        </li>
      ))}
    </ol>
  );
}

/** What an import of a run did, as an import made by hand says it. */
function ImportedLines(props: { report: Record<string, unknown> }) {
  const done = importReport(props.report);
  return (
    <>
      <p>{[importSentence(done), ...importNotes(done)].join(" ")}</p>
      <ImportRefusals result={done} />
    </>
  );
}

/** What a run's scripts wrote with `console.log`, folded under its result. */
export function ScriptLog({
  steps,
}: {
  steps: ReadonlyArray<{ type: string; log?: readonly string[] | undefined }>;
}) {
  const { t } = useLingui();
  const lines = steps.flatMap((step) => step.log ?? []);
  if (lines.length === 0) return null;
  return (
    <details className="mt-1">
      <summary className="cursor-pointer text-muted-foreground">
        {t`What its scripts logged`}
      </summary>
      <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap font-mono text-xs">
        {lines.join("\n")}
      </pre>
    </details>
  );
}
