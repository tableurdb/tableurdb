import { type AutomationTrigger, triggerRow } from "@tableurdb/core";
import {
  Button,
  Label,
  Loading,
  Select,
  SkeletonRows,
  TableScroll,
} from "@tableurdb/ui";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import {
  keepPreviousData,
  useInfiniteQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useId, useState } from "react";
import { toast } from "sonner";
import { useErrorText } from "../../lib/errors";
import { formatElapsed } from "../../lib/format";
import { useLocale, useWhen } from "../../lib/i18n";
import { sortRows } from "../../lib/sort-rows";
import { type RouterOutputs, trpc, useTRPC } from "../../lib/trpc";
import { ConfirmDialog, Refusal, useRefusal } from "../shell/dialogs";
import { LoadFailed } from "../shell/load-failed";
import { useColumnSort } from "../sort-header";
import { LEFT_OUT, TAKEN_UP, useLabels, useRan } from "./automation-labels";
import {
  ImportRefusals,
  importNotes,
  importReport,
  importSentence,
} from "./import-report";
import { RowLink } from "./row-link";
import { canRunAgain } from "./run-again";
import {
  failedSteps,
  loopSizes,
  mayGoOnBefore,
  readRunSteps,
  stepPlaceAndKind,
} from "./run-steps";
import { useTableFrame } from "./table-page";

type LoggedRun = RouterOutputs["automations"]["runs"]["runs"][number];

/** The runs a history may show alone, `all` standing for every one. */
type Shown = "all" | "failed" | "in_part" | "waiting" | "left";

/** How long a run took, from its start to its end, its waits included. */
function tookMs(run: LoggedRun): number | null {
  return run.finishedAt === null || run.status === "skipped"
    ? null
    : Date.parse(run.finishedAt) - Date.parse(run.startedAt);
}

export function RunsList(props: {
  automationId: string;
  /** What starts it now. */
  trigger: AutomationTrigger["type"];
}) {
  const { automationId, trigger } = props;
  const { t } = useLingui();
  const { locale } = useLocale();
  const when = useWhen();
  const chooser = useId();
  const labels = useLabels();
  const errorText = useErrorText();
  const table = useTableFrame();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const refusal = useRefusal();
  const ran = useRan();
  // The run about to be started again, once that is confirmed.
  const [again, setAgain] = useState<LoggedRun | null>(null);
  // What is about to be stopped: a run that waits, or all of them.
  const [stopping, setStopping] = useState<LoggedRun | "all" | null>(null);
  // What is about to go on from where it failed: a run, or all that may.
  const [goingOn, setGoingOn] = useState<LoggedRun | "all" | null>(null);
  const [shown, setShown] = useState<Shown>("all");
  const runs = useInfiniteQuery(
    api.automations.runs.infiniteQueryOptions(
      { automationId, ...(shown === "all" ? {} : { only: shown }) },
      {
        getNextPageParam: (page) => page.next ?? undefined,
        placeholderData: keepPreviousData,
      },
    ),
  );
  const { waiting, left, leftOut } = runs.data?.pages[0] ?? {
    waiting: 0,
    left: 0,
    leftOut: 0,
  };
  const listed = runs.data?.pages.flatMap((page) => page.runs) ?? [];
  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: api.automations.runs.infiniteQueryKey({ automationId }),
    });
  async function stop(which: LoggedRun | "all") {
    const { stopped } = await trpc.automations.stopWaiting.mutate({
      automationId,
      ...(which === "all" ? {} : { runId: which.id }),
    });
    if (stopped === 0) toast.info(t`It had just gone on: nothing was stopped`);
    else {
      toast.success(
        plural(stopped, { one: "# run stopped", other: "# runs stopped" }),
      );
    }
    await refresh();
  }
  async function goOn(which: LoggedRun | "all") {
    const { takenUp } = await trpc.automations.takeUp.mutate({
      automationId,
      ...(which === "all" ? {} : { runId: which.id }),
    });
    if (takenUp === 0) {
      toast.info(
        t`Nothing goes on: it did already, or the automation has changed`,
      );
    } else {
      toast.success(
        plural(takenUp, { one: "# run goes on", other: "# runs go on" }),
      );
    }
    await refresh();
  }
  async function runAgain(run: LoggedRun) {
    refusal.clear();
    const result = await trpc.automations.runNow.mutate({
      automationId,
      ...(run.row && triggerRow(trigger) === "row"
        ? { rowId: run.row.id }
        : {}),
    });
    if (!ran(result)) {
      refusal.show(
        t`Failed: ${{ error: result.error ? errorText(result.error) : "—" }}`,
      );
    }
    await Promise.all([
      refresh(),
      // The list beside it says how the automation fares.
      queryClient.invalidateQueries({
        queryKey: api.automations.list.queryKey({ tableId: table.table.id }),
      }),
    ]);
  }
  const columns = useColumnSort<
    "date" | "took" | "row" | "trigger" | "result" | "by"
  >();
  const rows = sortRows(
    listed,
    columns.sort,
    (run, key) => {
      if (key === "date") return run.startedAt;
      if (key === "took") return tookMs(run);
      if (key === "row") return run.row?.title;
      if (key === "trigger") return labels.started(run.trigger);
      if (key === "result") return run.status;
      return run.triggeredBy;
    },
    (run) => run.id,
  );
  const took = (run: LoggedRun) => {
    const ms = tookMs(run);
    return ms === null ? "—" : formatElapsed(ms, locale);
  };
  const none: Record<Shown, string> = {
    all: t`No runs yet.`,
    failed: t`No run failed.`,
    in_part: t`No run went on after an action that failed.`,
    waiting: t`No run is waiting.`,
    left: t`No run that failed may go on.`,
  };
  const choices: Record<Shown, string> = {
    all: t`All the runs`,
    failed: t`Those that failed`,
    in_part: t`Those that went on after an action that failed`,
    waiting: t`Those that wait: ${{ count: waiting }}`,
    left: t`Those that failed and may go on: ${{ count: left + leftOut }}`,
  };
  /** A choice that would show nothing is not offered, once it is known. */
  const offered = (Object.keys(choices) as Shown[]).filter(
    (choice) =>
      choice === shown ||
      (choice === "waiting"
        ? waiting > 0
        : choice === "left"
          ? left + leftOut > 0
          : true),
  );
  const waitText = useWaitText();
  const passedText = (failed: number) =>
    failed === 0
      ? ""
      : ` · ${plural(failed, {
          one: "# action failed, and it went on",
          other: "# actions failed, and it went on",
        })}`;
  const leftOutText = (count: number) =>
    plural(count, {
      one: "# run is left out when they all go on: the automation has run on its row since, and may have done what it had left. Look, then have it go on by itself.",
      other:
        "# runs are left out when they all go on: the automation has run on their row since, and may have done what they had left. Look, then have each go on by itself.",
    });
  const status = (value: string) =>
    value === "success"
      ? t`Succeeded`
      : value === "failed"
        ? t`Failed`
        : value === "waiting"
          ? t({ message: "Waiting", context: "a run of an automation" })
          : t`Skipped`;
  return (
    <>
      <Refusal text={refusal.text} />
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Label htmlFor={chooser}>{t`Show`}</Label>
        <Select
          id={chooser}
          className="h-8 w-auto max-w-full"
          value={shown}
          onChange={(event) => setShown(event.target.value as Shown)}
        >
          {offered.map((choice) => (
            <option key={choice} value={choice}>
              {choices[choice]}
            </option>
          ))}
        </Select>
        {waiting > 1 ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => setStopping("all")}
          >
            {plural(waiting, {
              one: "Stop the # run that waits",
              other: "Stop the # runs that wait",
            })}
          </Button>
        ) : null}
        {left > 1 ? (
          <Button size="sm" variant="outline" onClick={() => setGoingOn("all")}>
            {plural(left, {
              one: "Go on with the # run that failed",
              other: "Go on with the # runs that failed",
            })}
          </Button>
        ) : null}
        {leftOut > 0 ? (
          <p className="basis-full text-muted-foreground">
            {leftOutText(leftOut)}
          </p>
        ) : null}
      </div>
      <TableScroll label={t`Runs`} both>
        {runs.isLoading ? (
          <Loading>
            <SkeletonRows />
          </Loading>
        ) : null}
        {runs.isError && !runs.data ? (
          <LoadFailed error={runs.error} part />
        ) : null}
        {listed.length > 0 ? (
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-muted text-left">
              <tr>
                {columns.header("date", t`Date`, "px-2 py-1")}
                {columns.header("took", t`Duration`, "px-2 py-1")}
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
                  <td className="px-2 py-1 whitespace-nowrap tabular-nums">
                    {took(run)}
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
                    {run.status === "failed" || run.itsTurn
                      ? ""
                      : passedText(failedSteps(run.steps))}
                    {run.itsTurn
                      ? ` · ${t`it goes on from where it failed, in its turn`}`
                      : run.resumesAt
                        ? ` · ${waitText(run.resumesAt, mayGoOnBefore(run.steps))}`
                        : ""}
                    {run.error ? ` · ${errorText(run.error)}` : ""}
                    <RunSteps steps={run.steps} />
                    <ScriptLog steps={run.steps ?? []} />
                    {run.resumesAt ? (
                      <Button
                        size="xs"
                        variant="outline"
                        className="mt-1 block whitespace-nowrap"
                        aria-label={t`Stop the run started on ${{ date: when.instant(run.startedAt) }}`}
                        onClick={() => setStopping(run)}
                      >
                        {t`Stop`}
                      </Button>
                    ) : null}
                    {run.goesOnAt ? (
                      <Button
                        size="xs"
                        variant="outline"
                        className="mt-1 block whitespace-nowrap"
                        aria-label={t`Go on from action ${{ place: run.goesOnAt }} with what started on ${{ date: when.instant(run.startedAt) }}`}
                        onClick={() => setGoingOn(run)}
                      >
                        {t`Go on from action ${{ place: run.goesOnAt }}`}
                      </Button>
                    ) : null}
                    {canRunAgain(run, trigger) ? (
                      <Button
                        size="xs"
                        variant="outline"
                        className="mt-1 block whitespace-nowrap"
                        aria-label={t`Run again what started on ${{ date: when.instant(run.startedAt) }}`}
                        onClick={() => setAgain(run)}
                      >
                        {t`Run again`}
                      </Button>
                    ) : null}
                  </td>
                  <td className="px-2 py-1">
                    {run.triggeredBy ?? "—"}
                    {run.takenUpBy && (run.itsTurn || goneOn(run.steps)) ? (
                      <span className="block text-muted-foreground">
                        {t`Taken up again by ${{ name: run.takenUpBy }}`}
                      </span>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
        {runs.data && listed.length === 0 ? (
          <p className="p-3 text-sm text-muted-foreground">{none[shown]}</p>
        ) : null}
        {runs.hasNextPage ? (
          <Button
            size="sm"
            variant="ghost"
            className="m-1"
            disabled={runs.isFetchingNextPage}
            onClick={() => void runs.fetchNextPage()}
          >
            {runs.isFetchingNextPage ? t`Loading` : t`Show more`}
          </Button>
        ) : null}
      </TableScroll>
      {again ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => !open && setAgain(null)}
          title={t`Run it again?`}
          description={t`It starts at its first step, as the automation is now, with your own access.`}
          confirmLabel={t`Run again`}
          onConfirm={() => runAgain(again)}
        >
          <DoneAlready steps={again.steps} />
        </ConfirmDialog>
      ) : null}
      {goingOn ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => !open && setGoingOn(null)}
          title={
            goingOn === "all"
              ? plural(left, {
                  one: "Go on with the # run that failed?",
                  other: "Go on with the # runs that failed?",
                })
              : t`Go on from action ${{ place: goingOn.goesOnAt }}?`
          }
          description={t`What was done before the action that failed is not done again. That action is done once more, whole, as the automation is now: if it may have got through all the same, in part or not, look there first.`}
          confirmLabel={t`Go on`}
          onConfirm={() => goOn(goingOn)}
        >
          {goingOn === "all" ? (
            leftOut > 0 ? (
              <p className="mb-3 text-sm">{leftOutText(leftOut)}</p>
            ) : null
          ) : goingOn.ranSince ? (
            <p className="mb-3 text-sm">
              {t`The automation has run on this row since, and may have done what this run had left: it would be done twice. Look there first.`}
            </p>
          ) : null}
        </ConfirmDialog>
      ) : null}
      {stopping ? (
        <ConfirmDialog
          open
          danger
          onOpenChange={(open) => !open && setStopping(null)}
          title={
            stopping === "all"
              ? plural(waiting, {
                  one: "Stop the # run that waits?",
                  other: "Stop the # runs that wait?",
                })
              : t`Stop this run?`
          }
          description={
            stopping === "all"
              ? t`What comes after their waits will not be done, and what was done before stays. A run that was to go on from where it failed may still be asked to.`
              : stopping.itsTurn
                ? t`It stays as it was when it failed, and may still be asked to go on.`
                : t`What comes after its wait will not be done. What was done before it stays.`
          }
          confirmLabel={t`Stop`}
          onConfirm={() => stop(stopping)}
        />
      ) : null}
    </>
  );
}

/** Whether a run that had failed did go on, once at least. */
function goneOn(steps: unknown): boolean {
  return readRunSteps(steps).some(
    ({ type }) => stepPlaceAndKind(type).kind === TAKEN_UP,
  );
}

/** What the run had done before it stopped, which another does once more. */
function DoneAlready({ steps }: { steps: unknown }) {
  const { t } = useLingui();
  const stepName = useStepName();
  const shown = readRunSteps(steps);
  const sizes = loopSizes(shown);
  const done = shown.filter(
    ({ ok, type }) =>
      ok && ![TAKEN_UP, LEFT_OUT].includes(stepPlaceAndKind(type).kind),
  );
  if (done.length === 0) return null;
  return (
    <div className="mb-3 text-sm">
      <p>{t`These steps had succeeded. They will be done once more:`}</p>
      <ul className="mt-1 max-h-40 overflow-y-auto text-muted-foreground">
        {done.map((step, index) => (
          <li key={`${step.type}:${String(index)}`}>
            {stepName(step.type, sizes)}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * A step by its place and its action, with what it says of itself: the
 * side a branch took, how many rows a loop has, people were told or
 * addresses the mail relay refused, and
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
    if (kind === "for_each" || kind === LEFT_OUT) {
      return plural(Number(detail), { one: "# row", other: "# rows" });
    }
    if (kind === "wait") {
      if (detail === "met") return t`the row matched`;
      return detail === "late" ? t`the time was up` : undefined;
    }
    if (kind === "answer") return detail;
    if (kind === "send_email") {
      return plural(Number(detail), {
        one: "# address refused by the mail relay",
        other: "# addresses refused by the mail relay",
      });
    }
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

/** When a wait is over, or that moment at the latest where its row may end it. */
function useWaitText(): (instant: string, atMost: boolean) => string {
  const { t } = useLingui();
  const when = useWhen();
  return (instant, atMost) => {
    const date = when.instant(instant);
    return atMost ? t`until ${{ date }} at the latest` : t`until ${{ date }}`;
  };
}

/** Each action of a run: its name, whether it held, and why it failed. */
function RunSteps({ steps }: { steps: unknown }) {
  const { t } = useLingui();
  const when = useWhen();
  const errorText = useErrorText();
  const stepName = useStepName();
  const waitText = useWaitText();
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
          {step.since
            ? when.instant(step.since)
            : step.ok
              ? step.until
                ? waitText(step.until, mayGoOnBefore([step]))
                : t`Succeeded`
              : t`Failed`}
          {step.error ? ` · ${errorText(step.error)}` : ""}
          {step.tries ? ` · ${t`tried ${{ count: step.tries }} times`}` : ""}
          {step.row ? (
            <p>
              {t`On this row:`}{" "}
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
