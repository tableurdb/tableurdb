import {
  Button,
  cn,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Spinner,
  textLink,
} from "@tableurdb/ui";
import { plural } from "@lingui/core/macro";
import { useQuery } from "@tanstack/react-query";
import {
  ArchiveArrowDown,
  ArchiveArrowUp,
  CheckCircle2,
  CircleSlash,
  Copy,
  Download,
  FileDown,
  FileSpreadsheet,
  FileUp,
  ListChecks,
  Replace,
  Trash2,
  XCircle,
} from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import {
  downloadJobFile,
  exportLacks,
  isFinished,
  resultNumber,
  shownJobs,
  useJobErrorText,
  jobPercent,
  useJobs,
  type Job,
} from "../../lib/jobs";
import { mayRead, useSession } from "../../lib/session";
import { trpc, useTRPC } from "../../lib/trpc";
import { useLingui } from "@lingui/react/macro";
import { useErrorText } from "../../lib/errors";
import { LoadFailed } from "./load-failed";
import { useSnapshotGaps } from "../../lib/snapshot-report";
import { AirtableReport } from "./airtable-report";
import { useWhen } from "../../lib/i18n";
import { tableAddress } from "../../lib/table-address";
import {
  ImportRefusals,
  importReport,
  importSentence,
  keptSentence,
  leftAsTheyWere,
  RefusedLines,
} from "../table/import-report";
import { sayAndReport } from "../../lib/act";

const ICONS = {
  import: FileUp,
  export: FileDown,
  duplicate_table: Copy,
  trash_purge: Trash2,
  export_snapshot: Download,
  import_snapshot: FileUp,
  import_airtable: FileUp,
  duplicate_base: Copy,
  restore_point: ArchiveArrowDown,
  restore_base: ArchiveArrowUp,
  import_workbook: FileSpreadsheet,
  account_export: FileDown,
  convert_column: Replace,
} as const;

/** A finished workbook import's sheets: their rows written and left out. */
function workbookSheets(job: Job): Array<{ rows: number; failed: number }> {
  const report = job.result?.report;
  if (!report || typeof report !== "object" || !("sheets" in report)) {
    return [];
  }
  const { sheets } = report;
  return Array.isArray(sheets)
    ? sheets.map((sheet: unknown) => {
        const values =
          sheet && typeof sheet === "object"
            ? (sheet as { rows?: unknown; failed?: unknown })
            : {};
        return {
          rows: typeof values.rows === "number" ? values.rows : 0,
          failed: typeof values.failed === "number" ? values.failed : 0,
        };
      })
    : [];
}

function resultText(job: Job, key: string): string | undefined {
  const value = job.result?.[key];
  return typeof value === "string" ? value : undefined;
}

/** Gaps from a finished snapshot import or base copy. */
function SnapshotGapsReport({ gaps }: { gaps: string[] }) {
  const { t } = useLingui();
  if (gaps.length === 0) return null;
  return (
    <details className="mt-1 text-xs">
      <summary className="cursor-pointer text-muted-foreground">
        {t`${plural(gaps.length, {
          one: "# point to check",
          other: "# points to check",
        })}`}
      </summary>
      <ul className="mt-1 max-h-48 list-disc overflow-y-auto pl-4">
        {gaps.map((gap) => (
          <li key={gap}>{gap}</li>
        ))}
      </ul>
    </details>
  );
}

/** What an import refused, and the way to have its lines back. */
function ImportOutcome({ job }: { job: Job }) {
  const report = importReport(job.result);
  return (
    <>
      <ImportRefusals result={report} />
      {job.download && report.refused ? (
        <RefusedLines
          jobId={job.id}
          refused={report.refused}
          className="mt-1 text-xs"
        />
      ) : null}
    </>
  );
}

/** The author's recent jobs: progress, cancel, download, and open. */
export function JobsMenu() {
  const { t } = useLingui();
  const when = useWhen();
  const jobError = useJobErrorText();
  const errorText = useErrorText();
  const snapshotGaps = useSnapshotGaps();
  const api = useTRPC();
  const navigate = useNavigate();
  const session = useSession();
  const { live } = useJobs();
  const [open, setOpen] = useState(false);
  const [hideFinished, setHideFinished] = useState(false);
  const list = useQuery({
    ...api.jobs.list.queryOptions({ limit: 20 }),
    enabled: mayRead(session.data),
  });
  const jobs = (list.data?.jobs ?? []).map((job) => {
    const update = live.get(job.id);
    // A finished job's list entry carries its result: keep it over a stale report.
    return update && !isFinished(job.status) ? { ...job, ...update } : job;
  });
  const active = jobs.filter((job) => !isFinished(job.status)).length;
  const finished = jobs.length - active;
  const shown = shownJobs(jobs, hideFinished);
  const unread = list.isError && !list.data;
  if (jobs.length === 0 && !unread) return null;

  function title(job: Job): string {
    const table = job.tableName ?? "—";
    switch (job.kind) {
      case "import":
        return t`Import into ${table}`;
      case "export":
        return job.result?.format === "zip"
          ? t`Files of ${table}`
          : t`Export of ${table}`;
      case "duplicate_table":
        return t`Copy of ${table}`;
      case "trash_purge":
        return t`Permanent deletion`;
      case "export_snapshot":
        return t`Base export`;
      case "import_snapshot":
        return t`Base import`;
      case "import_airtable":
        return t`Import from Airtable`;
      case "duplicate_base":
        return t`Base copy`;
      case "restore_point":
        return t`Restore point`;
      case "restore_base":
        return t`Base restore`;
      case "import_workbook":
        return t`Spreadsheet import`;
      case "account_export":
        return t`Account data export`;
      case "convert_column":
        return t`Field conversion in ${table}`;
    }
  }

  function summary(job: Job): string {
    if (job.status === "queued") return t`Queued`;
    if (job.status === "cancelled") {
      const kept = job.kind === "import" ? keptSentence(job) : undefined;
      return kept ? t`Cancelled. ${kept}` : t`Cancelled`;
    }
    if (job.status === "failed") {
      // An import that stopped says what it kept, and whether trying
      // again takes it up without writing a row twice (ADR 0149).
      const kept =
        job.kind === "import"
          ? resultNumber(job, "inserted") + resultNumber(job, "updated")
          : 0;
      if (kept === 0) return jobError(job);
      const said = plural(kept, {
        one: "# row was kept before it stopped.",
        other: "# rows were kept before it stopped.",
      });
      const error = jobError(job);
      return job.retryable
        ? t`${error} ${said} Trying again writes no row twice.`
        : t`${error} ${said}`;
    }
    if (job.status === "running") {
      const percent = jobPercent(job);
      return percent === null ? t`In progress` : t`In progress (${percent}%)`;
    }
    const until = when.instant(job.fileUntil);
    switch (job.kind) {
      case "import": {
        const report = importReport(job.result);
        return [importSentence(report), leftAsTheyWere(report)]
          .filter(Boolean)
          .join(" ");
      }
      case "export": {
        if (!job.download) return t`File expired`;
        const held =
          job.result?.format === "zip"
            ? plural(resultNumber(job, "files"), {
                one: `# file, available until ${until}`,
                other: `# files, available until ${until}`,
              })
            : plural(resultNumber(job, "rows"), {
                one: `# row, file available until ${until}`,
                other: `# rows, file available until ${until}`,
              });
        return [held, exportLacks(job)].filter(Boolean).join(". ");
      }
      case "duplicate_table":
        return snapshotGaps(job.result).length > 0
          ? t`Table created, with gaps`
          : t`Table created`;
      case "trash_purge":
        return plural(resultNumber(job, "purged"), {
          one: "# item deleted",
          other: "# items deleted",
        });
      case "account_export":
      case "export_snapshot":
        return job.download
          ? t`File available until ${until}`
          : t`File expired`;
      case "import_snapshot":
        return snapshotGaps(job.result).length > 0
          ? t`Base created, with gaps`
          : t`Base created`;
      case "import_airtable": {
        const tables = resultNumber(job, "tables");
        const rows = resultNumber(job, "rows");
        const files = resultNumber(job, "files");
        return files > 0
          ? t`Base created: ${plural(tables, { one: "# table", other: "# tables" })}, ${plural(rows, { one: "# row", other: "# rows" })}, ${plural(files, { one: "# file", other: "# files" })}.`
          : t`Base created: ${plural(tables, { one: "# table", other: "# tables" })}, ${plural(rows, { one: "# row", other: "# rows" })}.`;
      }
      case "duplicate_base":
      case "restore_base":
        return snapshotGaps(job.result).length > 0
          ? t`Base created, with gaps`
          : t`Base created`;
      case "import_workbook": {
        const sheets = workbookSheets(job);
        const tables = sheets.length;
        const rows = sheets.reduce((sum, sheet) => sum + sheet.rows, 0);
        const failed = sheets.reduce((sum, sheet) => sum + sheet.failed, 0);
        return failed > 0
          ? t`Base created: ${plural(tables, { one: "# table", other: "# tables" })}, ${plural(rows, { one: "# row", other: "# rows" })}, ${plural(failed, { one: "# left out", other: "# left out" })}.`
          : t`Base created: ${plural(tables, { one: "# table", other: "# tables" })}, ${plural(rows, { one: "# row", other: "# rows" })}.`;
      }
      case "restore_point":
        return plural(resultNumber(job, "rows"), {
          one: "Restore point made: # row",
          other: "Restore point made: # rows",
        });
      case "convert_column": {
        const lost = resultNumber(job, "lost");
        return plural(resultNumber(job, "converted"), {
          one: `# value converted, ${lost} left empty.`,
          other: `# values converted, ${lost} left empty.`,
        });
      }
    }
  }

  async function cancel(job: Job) {
    try {
      await trpc.jobs.cancel.mutate({ jobId: job.id });
    } catch (cause) {
      sayAndReport(cause, errorText);
    }
  }

  async function retry(job: Job) {
    try {
      await trpc.jobs.retry.mutate({ jobId: job.id });
      await list.refetch();
    } catch (cause) {
      sayAndReport(cause, errorText);
    }
  }

  function openResult(job: Job) {
    if (
      job.kind === "import_snapshot" ||
      job.kind === "import_airtable" ||
      job.kind === "duplicate_base" ||
      job.kind === "restore_base" ||
      job.kind === "import_workbook"
    ) {
      const baseId = resultText(job, "baseId");
      if (!baseId) {
        toast.error(t`This result cannot be opened.`);
        return;
      }
      setOpen(false);
      void navigate({ to: "/b/$baseId", params: { baseId: baseId } });
      return;
    }
    const tableId =
      job.kind === "duplicate_table"
        ? resultText(job, "tableId")
        : (job.tableId ?? undefined);
    // A table copied into another base is opened there.
    const baseId = resultText(job, "baseId") ?? job.baseId;
    if (!baseId || !tableId) {
      toast.error(t`This result cannot be opened.`);
      return;
    }
    setOpen(false);
    void navigate({
      to: "/b/$baseId/t/$tableId/{-$viewId}",
      params: tableAddress(baseId, tableId),
    });
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger>
        <Button
          size="icon"
          variant="ghost"
          className="relative shrink-0"
          aria-label={
            active > 0 ? t`Jobs (${{ count: active }} running)` : t`Tasks`
          }
        >
          {active > 0 ? (
            <Spinner className="h-4 w-4" />
          ) : (
            <ListChecks className="h-4 w-4" aria-hidden />
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 p-0">
        <div className="flex items-center gap-2 border-b border-border px-3 py-2">
          <div className="min-w-0 flex-1 text-sm font-semibold">{t`Tasks`}</div>
          {finished > 0 ? (
            <Button
              size="xs"
              variant="ghost"
              className={cn(
                "shrink-0",
                hideFinished
                  ? "bg-marked text-foreground"
                  : "text-muted-foreground",
              )}
              aria-pressed={hideFinished}
              onClick={() => setHideFinished((current) => !current)}
            >
              {t`Hide finished`}
            </Button>
          ) : null}
        </div>
        <ul className="max-h-96 overflow-y-auto">
          {unread ? (
            <li className="px-3 py-3">
              <LoadFailed error={list.error} part />
            </li>
          ) : shown.length === 0 ? (
            <li className="px-3 py-4 text-center text-sm text-muted-foreground">
              {t`No running tasks`}
            </li>
          ) : null}
          {shown.map((job) => {
            const Icon = ICONS[job.kind];
            const percent = jobPercent(job);
            return (
              <li
                key={job.id}
                className="flex gap-2 border-b border-border px-3 py-2 text-sm last:border-b-0"
              >
                <Icon
                  className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground"
                  aria-hidden
                />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{title(job)}</div>
                  <div className="flex items-center gap-1 text-xs text-muted-foreground">
                    {job.status === "done" ? (
                      <CheckCircle2
                        className="h-3 w-3 text-primary"
                        aria-hidden
                      />
                    ) : job.status === "failed" ? (
                      <XCircle
                        className="h-3.5 w-3.5 text-danger"
                        aria-hidden
                      />
                    ) : job.status === "cancelled" ? (
                      <CircleSlash className="h-3.5 w-3.5" aria-hidden />
                    ) : null}
                    <span className="min-w-0 flex-1">{summary(job)}</span>
                  </div>
                  {job.status === "running" ? (
                    <div
                      className="mt-1 h-1 contrast-edge overflow-hidden rounded bg-muted"
                      role="progressbar"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={percent ?? undefined}
                      aria-label={title(job)}
                    >
                      <div
                        className={
                          percent === null
                            ? "h-full w-1/3 animate-pulse bg-primary"
                            : "h-full bg-primary transition-[width]"
                        }
                        style={
                          percent === null
                            ? undefined
                            : { width: `${percent}%` }
                        }
                      />
                    </div>
                  ) : null}
                  <div className="mt-1 flex gap-2 text-xs">
                    {!isFinished(job.status) ? (
                      <button
                        type="button"
                        className={textLink()}
                        onClick={() => void cancel(job)}
                      >
                        {t`Cancel`}
                      </button>
                    ) : null}
                    {job.retryable ? (
                      <button
                        type="button"
                        className={textLink()}
                        onClick={() => void retry(job)}
                      >
                        {t`Retry`}
                      </button>
                    ) : null}
                    {(job.kind === "export" ||
                      job.kind === "export_snapshot" ||
                      job.kind === "account_export") &&
                    job.download ? (
                      <button
                        type="button"
                        className={textLink("inline-flex items-center gap-1")}
                        onClick={() => downloadJobFile(job.id)}
                      >
                        <Download className="h-3.5 w-3.5" aria-hidden />
                        {t`Download`}
                      </button>
                    ) : null}
                    {(job.status === "done" &&
                      (job.kind === "import" ||
                        job.kind === "duplicate_table")) ||
                    (job.kind === "import" && keptSentence(job)) ? (
                      <button
                        type="button"
                        className={textLink()}
                        onClick={() => openResult(job)}
                      >
                        {t`Open the table`}
                      </button>
                    ) : null}
                    {job.status === "done" &&
                    (job.kind === "import_snapshot" ||
                      job.kind === "import_airtable" ||
                      job.kind === "duplicate_base" ||
                      job.kind === "restore_base" ||
                      job.kind === "import_workbook") ? (
                      <button
                        type="button"
                        className={textLink()}
                        onClick={() => openResult(job)}
                      >
                        {t`Open base`}
                      </button>
                    ) : null}
                    <span className="ml-auto text-muted-foreground">
                      {when.clock(job.createdAt)}
                    </span>
                  </div>
                  {isFinished(job.status) && job.kind === "import" ? (
                    <ImportOutcome job={job} />
                  ) : null}
                  {job.status === "done" && job.kind === "import_airtable" ? (
                    <AirtableReport report={job.result?.report} />
                  ) : null}
                  {job.status === "done" &&
                  (job.kind === "import_snapshot" ||
                    job.kind === "duplicate_table" ||
                    job.kind === "duplicate_base" ||
                    job.kind === "restore_base") ? (
                    <SnapshotGapsReport gaps={snapshotGaps(job.result)} />
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
