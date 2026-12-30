import type { PageSettings, RowsKept, ViewExport } from "@tableurdb/core";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { useErrorText } from "../../lib/errors";
import { downloadJobFile, filesMissing, useTrackJob } from "../../lib/jobs";
import { trpc, useTRPC } from "../../lib/trpc";
import { sayAndReport } from "../../lib/act";

/**
 * Downloads a view's rows as a file, as the page shows them: its fields,
 * and its own filter and order when it holds them, as a print does; or the
 * files these rows hold, in one archive (`zip`), always built by a job. Where
 * the instance builds files in jobs, a large view does not hold the page:
 * the job is followed, then its file downloads. Elsewhere the API answers
 * with the file itself.
 */
export function useViewExport(input: {
  tableId: string;
  tableName: string;
  viewId: string | undefined;
  search: string;
  /** What the page holds of the view's settings (`withPageSettings`). */
  settings: PageSettings;
  /** What the page keeps its rows to beside its view. */
  kept: RowsKept;
}) {
  const { tableId, tableName, viewId, search, settings, kept } = input;
  const { t } = useLingui();
  const errorText = useErrorText();
  const api = useTRPC();
  const jobList = useQuery(api.jobs.list.queryOptions({ limit: 20 }));
  const trackJob = useTrackJob();

  return async function exportView(format: ViewExport) {
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    // The first export can come before the jobs list has answered: wait,
    // or a file the instance builds in a job would download at once.
    const read = jobList.data ? jobList : await jobList.refetch();
    const jobs = read.data;
    if (!jobs) {
      toast.error(
        read.error ? errorText(read.error) : t`The export could not start.`,
      );
      return;
    }
    if (jobs.exportFiles) {
      // Large views take a while: the file is built by a job, then downloaded.
      const asked = {
        tableId,
        viewId,
        format,
        search: search || undefined,
        timeZone,
        settings,
        ...kept,
      };
      let jobId: string;
      try {
        ({ jobId } = await trpc.jobs.startExport.mutate(asked));
      } catch (cause) {
        sayAndReport(cause, errorText);
        return;
      }
      const job = await trackJob(jobId, {
        label: t`Exporting ${{ table: tableName }}…`,
        onDone: (done) => ({
          message: [t`Export ready`, filesMissing(done)]
            .filter(Boolean)
            .join(". "),
        }),
      });
      if (job?.status === "done" && job.download) downloadJobFile(job.id);
      return;
    }
    const query = new URLSearchParams({ format });
    if (viewId) query.set("viewId", viewId);
    if (search) query.set("search", search);
    query.set("timeZone", timeZone);
    query.set("settings", JSON.stringify(settings));
    const { linkedFrom, behind } = kept;
    if (linkedFrom) query.set("linkedFrom", JSON.stringify(linkedFrom));
    if (behind) query.set("behind", JSON.stringify(behind));
    // The API answers with an attachment, so the page stays where it is.
    const link = document.createElement("a");
    link.href = `/api/export/${tableId}?${query.toString()}`;
    link.rel = "noopener";
    link.click();
  };
}
