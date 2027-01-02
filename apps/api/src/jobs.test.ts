import { AppError, JOB_RUNS } from "@tableurdb/core";
import { DatabaseUnreachable } from "@tableurdb/db";
import { describe, expect, it, vi } from "vitest";
import { recordingBus } from "./realtime/recording-bus.test-helpers.js";
import {
  JobCancelled,
  goesOnByItself,
  jobCanRetry,
  jobError,
  jobMakesBase,
  jobPause,
  publicJob,
  publishJob,
  type JobRow,
} from "./jobs.js";

const job: JobRow = {
  id: "6f7d1c2a-3b4e-4f5a-8b9c-0d1e2f3a4b5c",
  kind: "export",
  status: "running",
  userId: "0b5c4f3e-8a5e-4c43-9f61-2d4b8d1c7a10",
  baseId: null,
  tableId: null,
  tokenId: null,
  input: {},
  result: null,
  checkpoint: null,
  error: null,
  errorCode: null,
  errorDetail: null,
  progressDone: 0,
  progressTotal: null,
  attempts: 1,
  cancelRequested: false,
  leaseUntil: new Date(),
  fileKey: null,
  fileExpiresAt: null,
  createdAt: new Date("2026-11-07T10:00:00Z"),
  startedAt: new Date("2026-11-07T10:00:01Z"),
  finishedAt: null,
};

describe("job helpers", () => {
  it("publishes nothing for a job without an author", async () => {
    const { bus, published } = recordingBus();
    await publishJob(bus, { ...job, userId: null }, vi.fn());
    expect(published).toHaveLength(0);
  });

  it("offers a download only for a finished export still in date and still readable", () => {
    const later = new Date(Date.now() + 60_000);
    const earlier = new Date(Date.now() - 60_000);
    const done = { ...job, status: "done" as const, fileKey: "exports/x" };
    expect(
      publicJob({ ...done, fileExpiresAt: later }, { fileReadable: true })
        .download,
    ).toBe(true);
    // Still in date, but the author's rights no longer match the file.
    expect(
      publicJob({ ...done, fileExpiresAt: later }, { fileReadable: false })
        .download,
    ).toBe(false);
    expect(publicJob({ ...done, fileExpiresAt: later }).download).toBe(false);
    // And says until when, with the file alone.
    expect(
      publicJob({ ...done, fileExpiresAt: later }, { fileReadable: true })
        .fileUntil,
    ).toBe(later.toISOString());
    expect(publicJob({ ...done, fileExpiresAt: later }).fileUntil).toBeNull();
    expect(publicJob({ ...done, fileExpiresAt: earlier }).download).toBe(false);
    expect(
      publicJob(
        { ...done, status: "running", fileExpiresAt: later },
        { fileReadable: true },
      ).download,
    ).toBe(false);
  });

  it("lets a job go on by itself where its author could start it again, a few times", () => {
    const cut = {
      kind: "export" as const,
      attempts: 1,
      cancelRequested: false,
      checkpoint: null,
    };
    expect(goesOnByItself(cut)).toBe(true);
    expect(goesOnByItself({ ...cut, attempts: JOB_RUNS - 1 })).toBe(true);
    expect(goesOnByItself({ ...cut, attempts: JOB_RUNS })).toBe(false);
    expect(goesOnByItself({ ...cut, cancelRequested: true })).toBe(false);
    // What may have written rows it cannot tell, and a conversion, whose
    // author agreed to what it would lose, wait for them.
    expect(goesOnByItself({ ...cut, kind: "import" })).toBe(false);
    expect(
      goesOnByItself({
        ...cut,
        kind: "import",
        checkpoint: { resumable: true },
      }),
    ).toBe(true);
    for (const kind of ["convert_column", "import_airtable"] as const) {
      expect(goesOnByItself({ ...cut, kind })).toBe(false);
    }
  });

  it("offers a retry for a failed export or copy, and an import that says it can", () => {
    for (const kind of [
      "export",
      "export_snapshot",
      "duplicate_table",
      "duplicate_base",
    ] as const) {
      expect(jobCanRetry({ kind, status: "failed" })).toBe(true);
    }
    // An import may have written rows before it failed: it is taken up
    // again only once its runner noted that it can be (ADR 0149).
    for (const kind of [
      "import",
      "import_snapshot",
      "import_airtable",
      "trash_purge",
    ] as const) {
      expect(jobCanRetry({ kind, status: "failed" })).toBe(false);
    }
    const noted = { kind: "import" as const, status: "failed" as const };
    expect(jobCanRetry({ ...noted, checkpoint: { resumable: true } })).toBe(
      true,
    );
    expect(jobCanRetry({ ...noted, checkpoint: { resumable: false } })).toBe(
      false,
    );
    expect(jobCanRetry({ ...noted, checkpoint: null })).toBe(false);
    for (const status of ["queued", "running", "done", "cancelled"] as const) {
      expect(jobCanRetry({ kind: "export", status })).toBe(false);
    }
    expect(publicJob({ ...job, status: "failed" }).retryable).toBe(true);
    expect(publicJob(job).retryable).toBe(false);
  });

  it("names the kinds that make a base among those started again", () => {
    expect(jobMakesBase({ kind: "duplicate_base" })).toBe(true);
    expect(jobMakesBase({ kind: "restore_base" })).toBe(true);
    expect(jobMakesBase({ kind: "export" })).toBe(false);
    expect(jobMakesBase({ kind: "duplicate_table" })).toBe(false);
  });

  it("keeps the print of its author's rules out of what a job shows", () => {
    const result = { rows: 2, format: "csv", rulesPrint: "abc" };
    expect(publicJob({ ...job, result }).result).toEqual({
      rows: 2,
      format: "csv",
    });
    expect(publicJob({ ...job, result: { rows: 1 } }).result).toEqual({
      rows: 1,
    });
    expect(publicJob(job).result).toBeNull();
  });

  it("keeps public errors and hides the rest", () => {
    expect(jobError(new JobCancelled())).toEqual({
      code: "job_cancelled",
      message: "Job cancelled",
    });
    expect(jobError(new AppError("unknown_column", "prix"))).toEqual({
      code: "unknown_column",
      detail: "prix",
      message: "Unknown column: prix",
    });
    expect(jobError(new Error("relation t_x does not exist"))).toEqual({
      code: "internal_error",
      message: "Internal error",
    });
    expect(jobError("text")).toMatchObject({ code: "internal_error" });
  });

  it("says what TableurDB's database did to the run", () => {
    const ended = Object.assign(new Error("terminating connection"), {
      code: "57P01",
    });
    expect(jobError(new DatabaseUnreachable(ended))).toMatchObject({
      code: "database_unreachable",
    });
    // The same code from beside the pool (a client's database) is not it.
    expect(jobError(ended)).toMatchObject({ code: "internal_error" });
  });
});

describe("a wait in a job", () => {
  const wait = () => Promise.resolve();

  it("ends with the job, when it is cancelled or stops", async () => {
    const stopped = new JobCancelled();
    const logged = vi.fn();
    const pause = jobPause(() => Promise.reject(stopped), logged, wait);
    await expect(pause(15_000)).rejects.toBe(stopped);
    expect(logged).not.toHaveBeenCalled();
  });

  it("goes on when its progress could not be kept, and says so", async () => {
    const lost = new Error("connect ECONNREFUSED");
    const logged = vi.fn();
    await jobPause(() => Promise.reject(lost), logged, wait)(15_000);
    expect(logged).toHaveBeenCalledWith(lost, "job progress not kept");
  });
});
