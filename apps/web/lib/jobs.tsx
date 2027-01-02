import { useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import { useChannel, useConnectionDown } from "./realtime";
import { useSession } from "./session";
import { trpc, useTRPC, type RouterOutputs } from "./trpc";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { unreached, useErrorText } from "./errors";
import { sayAndReport } from "./act";

export type Job = RouterOutputs["jobs"]["get"];
export type JobStatus = Job["status"];
export type JobUpdate = {
  status: JobStatus;
  done: number;
  total: number | null;
};

const FINISHED = new Set<JobStatus>(["done", "failed", "cancelled"]);
/** Backup poll while the realtime link is down. */
const POLL_DOWN_MS = 5_000;
/** Sparse poll while the socket is up, in case one last report was missed. */
const POLL_UP_MS = 30_000;

export function isFinished(status: JobStatus): boolean {
  return FINISHED.has(status);
}

/** The tasks the menu lists: all of them, or only those still running. */
export function shownJobs<T extends { status: JobStatus }>(
  jobs: readonly T[],
  hideFinished: boolean,
): T[] {
  if (!hideFinished) return [...jobs];
  return jobs.filter((job) => !isFinished(job.status));
}

/** Whole percent done, or null while the total is unknown. */
export function jobPercent(update: {
  done: number;
  total: number | null;
}): number | null {
  if (update.total === null || update.total <= 0) return null;
  return Math.min(100, Math.floor((update.done / update.total) * 100));
}

/** A count a finished job tells, or 0. */
export function resultNumber(job: Job, key: string): number {
  const value = job.result?.[key];
  return typeof value === "number" ? value : 0;
}

/**
 * What an export could not keep, in words: the files an archive of a view
 * lacks, the texts longer than a workbook's cell. Nothing when it is whole.
 */
export function exportLacks(job: Job): string | undefined {
  const missing = resultNumber(job, "missing");
  if (missing > 0) {
    return plural(missing, {
      one: "# file is no longer in storage",
      other: "# files are no longer in storage",
    });
  }
  const cut = resultNumber(job, "cut");
  if (cut === 0) return undefined;
  return plural(cut, {
    one: "# text was cut at 32,767 characters, the most a workbook's cell holds",
    other:
      "# texts were cut at 32,767 characters, the most a workbook's cell holds",
  });
}

export function jobFileUrl(jobId: string): string {
  return `/api/jobs/${jobId}/file`;
}

/** Starts the download of an export: the API answers with an attachment. */
export function downloadJobFile(jobId: string): void {
  const link = document.createElement("a");
  link.href = jobFileUrl(jobId);
  link.rel = "noopener";
  link.click();
}

type Watcher = {
  onUpdate?: (update: JobUpdate) => void;
  resolve: (job: Job) => void;
  reject: (cause: unknown) => void;
};

/** Refused reads of a followed job, in a row, before the page stops waiting. */
const REFUSED_READS = 3;

/**
 * How many reads of a followed job were refused in a row, this failure
 * counted. A server that did not answer is not counted: it restarts, and
 * the job goes on with it.
 */
export function refusedReads(before: number, cause: unknown): number {
  return unreached(cause) ? before : before + 1;
}

type JobsApi = {
  /** Latest progress of each job reported since the page loaded. */
  live: ReadonlyMap<string, JobUpdate>;
  /** Resolves once the job finished; `onUpdate` sees each report before. */
  watch: (
    jobId: string,
    onUpdate?: (update: JobUpdate) => void,
  ) => Promise<Job>;
};

const JobsContext = createContext<JobsApi | null>(null);

export function JobsProvider({ children }: { children: ReactNode }) {
  const session = useSession();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const watchers = useRef(new Map<string, Set<Watcher>>());
  const statuses = useRef(new Map<string, JobStatus>());
  const refusals = useRef(new Map<string, number>());
  const [live, setLive] = useState<ReadonlyMap<string, JobUpdate>>(new Map());

  const report = useCallback(
    (jobId: string, update: JobUpdate) => {
      setLive((current) => new Map(current).set(jobId, update));
      for (const watcher of watchers.current.get(jobId) ?? []) {
        watcher.onUpdate?.(update);
      }
      // The list is re-read when a job changes state, not on every report.
      if (statuses.current.get(jobId) !== update.status) {
        statuses.current.set(jobId, update.status);
        void queryClient.invalidateQueries({
          queryKey: api.jobs.list.queryKey(),
        });
      }
    },
    [api, queryClient],
  );

  const settle = useCallback(
    async (jobId: string) => {
      const set = watchers.current.get(jobId);
      if (!set || set.size === 0) return;
      let job: Job;
      try {
        job = await trpc.jobs.get.query({ jobId });
        refusals.current.delete(jobId);
      } catch (cause) {
        // A failed read is retried by the next poll. Refused a few times,
        // the page stops waiting: the job may still finish in Tasks.
        const refused = refusedReads(refusals.current.get(jobId) ?? 0, cause);
        if (refused < REFUSED_READS) {
          refusals.current.set(jobId, refused);
          return;
        }
        refusals.current.delete(jobId);
        watchers.current.delete(jobId);
        for (const watcher of set) watcher.reject(cause);
        return;
      }
      report(jobId, { status: job.status, done: job.done, total: job.total });
      if (!isFinished(job.status)) return;
      watchers.current.delete(jobId);
      for (const watcher of set) watcher.resolve(job);
    },
    [report],
  );

  useChannel(session.data?.id, {
    message: (message) => {
      if (message.type !== "job") return;
      report(message.jobId, {
        status: message.status,
        done: message.done,
        total: message.total,
      });
      if (isFinished(message.status)) void settle(message.jobId);
    },
    resync: () => {
      for (const jobId of watchers.current.keys()) void settle(jobId);
      void queryClient.invalidateQueries({
        queryKey: api.jobs.list.queryKey(),
      });
    },
  });

  const down = useConnectionDown();
  useEffect(() => {
    const timer = setInterval(
      () => {
        for (const jobId of watchers.current.keys()) void settle(jobId);
      },
      down ? POLL_DOWN_MS : POLL_UP_MS,
    );
    return () => clearInterval(timer);
  }, [settle, down]);

  const watch = useCallback(
    (jobId: string, onUpdate?: (update: JobUpdate) => void) =>
      new Promise<Job>((resolve, reject) => {
        const set = watchers.current.get(jobId) ?? new Set<Watcher>();
        set.add({ onUpdate, resolve, reject });
        watchers.current.set(jobId, set);
        // The job may have finished before anyone watched it.
        void settle(jobId);
      }),
    [settle],
  );

  const value = useMemo(() => ({ live, watch }), [live, watch]);
  return <JobsContext.Provider value={value}>{children}</JobsContext.Provider>;
}

export function useJobs(): JobsApi {
  const value = useContext(JobsContext);
  if (!value) throw new Error("JobsProvider missing");
  return value;
}

/** Why a job failed, in the person's language: its code, or its text. */
export function useJobErrorText(): (job: {
  error: string | null;
  reason: unknown;
}) => string {
  const { t } = useLingui();
  const errorText = useErrorText();
  return useCallback(
    (job) =>
      job.reason
        ? errorText(job)
        : job.error
          ? errorText(job.error)
          : t`The job failed`,
    [t, errorText],
  );
}

type Done = {
  message: string;
  action?: { label: string; onClick: () => void };
};

/**
 * Follows a job in a toast with its progress and a cancel button, and
 * resolves with the finished job, or with nothing once the server refused
 * to say how it goes: the toast says why.
 */
export function useTrackJob() {
  const { t } = useLingui();
  const jobError = useJobErrorText();
  const errorText = useErrorText();
  const { watch } = useJobs();
  return useCallback(
    async (
      jobId: string,
      options: {
        label: string;
        onDone?: (job: Job) => Done | undefined;
        /** What a failed job still did, said after its error. */
        onFailed?: (job: Job) => string | undefined;
      },
    ): Promise<Job | undefined> => {
      const cancel = {
        label: t`Cancel`,
        onClick: () => {
          trpc.jobs.cancel.mutate({ jobId }).catch((cause: unknown) => {
            sayAndReport(cause, errorText);
          });
        },
      };
      toast.loading(options.label, { id: jobId, action: cancel });
      let job: Job;
      try {
        job = await watch(jobId, (update) => {
          if (isFinished(update.status)) return;
          const percent = jobPercent(update);
          toast.loading(
            percent === null
              ? options.label
              : t`${{ label: options.label }} (${percent}%)`,
            { id: jobId, action: cancel },
          );
        });
      } catch (cause) {
        sayAndReport(cause, errorText, (said) =>
          toast.error(said, { id: jobId }),
        );
        return undefined;
      }
      if (job.status === "done") {
        const done = options.onDone?.(job);
        toast.success(done?.message ?? t`Job finished`, {
          id: jobId,
          action: done?.action,
        });
      } else if (job.status === "cancelled") {
        toast.message(t`Job cancelled`, { id: jobId, action: undefined });
      } else {
        const kept = options.onFailed?.(job);
        toast.error(kept ? `${jobError(job)} ${kept}` : jobError(job), {
          id: jobId,
          action: undefined,
        });
      }
      return job;
    },
    [t, watch, jobError, errorText],
  );
}
