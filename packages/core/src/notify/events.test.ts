import { describe, expect, it } from "vitest";
import {
  DEFAULT_CHANNEL_EVENTS,
  failureEndedBy,
  failureEndOf,
  failureSubject,
  INSTANCE_EVENT_TYPES,
  instanceEventPage,
  instanceEventText,
  jobEventType,
} from "./events";

describe("notification events", () => {
  it("describes a failed job without a row or an address", () => {
    const text = instanceEventText({
      type: "job.failed",
      subject: "job-1",
      fields: { kind: "export", code: "internal_error" },
    });
    expect(text.title).toBe("A background job failed");
    expect(text.body).toContain("job-1");
    expect(text.body).not.toMatch(/@/);
  });

  it("names the migration that failed, and the start when none is named", () => {
    expect(
      instanceEventText({
        type: "migration.failed",
        subject: "startup",
        fields: { code: "migration_failed", migration: "0178_feeds" },
      }).body,
    ).toBe(
      "Migration 0178_feeds failed: correct the cause, which PostgreSQL's log names, then start again.",
    );
    expect(
      instanceEventText({
        type: "migration.failed",
        subject: "startup",
        fields: { code: "migration_failed" },
      }).body,
    ).toBe(
      "The database's migrations failed at startup: the start's log says why.",
    );
  });

  it("uses one event for an import, and another for any other job", () => {
    expect(jobEventType("import", "failed")).toBe("import.failed");
    expect(jobEventType("export", "failed")).toBe("job.failed");
    expect(jobEventType("export", "done")).toBe("job.succeeded");
  });
});

describe("the page an event leads to", () => {
  const ID = "6f1c1c3e-7b2a-4c1a-9d2e-1a2b3c4d5e6f";
  it.each([
    ["job.failed", "/admin/instance/logs"],
    ["job.succeeded", null],
    ["backup.failed", "/admin/instance/health"],
    ["backup.succeeded", "/admin/instance/health"],
    ["import.failed", "/admin/instance/logs"],
    ["datasource.unreachable", `/admin/sources/${ID}`],
    ["datasource.recovered", `/admin/sources/${ID}`],
    ["migration.failed", null],
    ["disk.low", "/admin/instance/health"],
    ["auth.login_failed_burst", `/admin/people/accounts/${ID}`],
    ["user.created", `/admin/people/accounts/${ID}`],
    ["user.deleted", "/admin/trails/sign-ins"],
    ["integration.failing", "/admin/connections/notifications"],
    ["test", "/admin/connections/notifications"],
  ])("opens %s at %s", (type, page) => {
    expect(instanceEventPage({ type, subject: ID })).toBe(page);
  });

  it("opens the list for a subject that is not an id, and nothing for an event it does not know", () => {
    const at = (type: string, subject: string) =>
      instanceEventPage({ type, subject });
    expect(at("datasource.unreachable", "source")).toBe("/admin/sources");
    expect(at("user.created", "../login")).toBe("/admin/people/accounts");
    expect(at("constructor", ID)).toBeNull();
  });

  it("is written under the message, and left out when there is none", () => {
    const event = { type: "disk.low", subject: "disk", fields: {} };
    const page = "https://grid.example.org/admin/instance/health";
    expect(instanceEventText({ ...event, page }).body).toBe(
      `The file volume is low on space.\n${page}`,
    );
    expect(instanceEventText(event).body).toBe(
      "The file volume is low on space.",
    );
  });
});

describe("the failures another event ends", () => {
  it("pairs each with its end, and no other event with one", () => {
    const ends = INSTANCE_EVENT_TYPES.filter((type) => failureEndedBy(type));
    expect(ends).toEqual(["backup.succeeded", "datasource.recovered"]);
    expect(ends.map(failureEndedBy)).toEqual([
      "backup.failed",
      "datasource.unreachable",
    ]);
    const failures = INSTANCE_EVENT_TYPES.filter((type) => failureEndOf(type));
    expect(failures).toEqual(["backup.failed", "datasource.unreachable"]);
    expect(failures.map(failureEndOf)).toEqual(ends);
    expect(failureEndedBy("constructor")).toBeUndefined();
    expect(failureEndOf("constructor")).toBeUndefined();
  });

  it("tells one source from another, and takes every backup for the same thing", () => {
    expect(failureSubject({ type: "datasource.recovered", subject: "a" })).toBe(
      "a",
    );
    expect(
      failureSubject({ type: "backup.succeeded", subject: "a" }),
    ).toBeNull();
    expect(failureSubject({ type: "backup.failed", subject: "b" })).toBeNull();
  });
});

describe("the events a channel is told", () => {
  it("checks failures by default, and leaves successes and accounts off", () => {
    expect([...DEFAULT_CHANNEL_EVENTS].sort()).toEqual([
      "auth.login_failed_burst",
      "backup.failed",
      "datasource.unreachable",
      "disk.low",
      "integration.failing",
      "job.failed",
      "migration.failed",
    ]);
    for (const type of DEFAULT_CHANNEL_EVENTS) {
      expect(INSTANCE_EVENT_TYPES).toContain(type);
    }
  });

  it.each(["import", "import_snapshot", "import_airtable", "import_workbook"])(
    "tells a failed %s as an import's, a finished one as a job's",
    (kind) => {
      expect(jobEventType(kind, "failed")).toBe("import.failed");
      expect(jobEventType(kind, "done")).toBe("job.succeeded");
    },
  );

  it.each([
    [
      "test",
      {},
      "TableurDB test",
      "This is a test from Administration. No action is needed.",
    ],
    [
      "job.failed",
      { kind: "export", code: "internal_error" },
      "A background job failed",
      "Job S (export) failed: internal_error.",
    ],
    [
      "job.failed",
      { kind: 3, code: 5 },
      "A background job failed",
      "Job S (job) failed.",
    ],
    [
      "job.succeeded",
      { kind: "export" },
      "A background job finished",
      "Job S (export) finished.",
    ],
    ["job.succeeded", {}, "A background job finished", "Job S (job) finished."],
    [
      "backup.failed",
      { code: "disk_full" },
      "A backup failed",
      "Backup S failed: disk_full.",
    ],
    ["backup.failed", {}, "A backup failed", "Backup S failed."],
    ["backup.succeeded", {}, "A backup finished", "Backup S finished."],
    [
      "import.failed",
      { kind: "import_workbook", code: "invalid_import" },
      "An import failed",
      "Import S (import_workbook) failed: invalid_import.",
    ],
    ["import.failed", {}, "An import failed", "Import S (import) failed."],
    [
      "datasource.unreachable",
      { code: "source_auth_failed" },
      "A source cannot be read",
      "The watched tables of source S could not be read: source_auth_failed.",
    ],
    [
      "datasource.recovered",
      {},
      "A source is read again",
      "The watched tables of source S are read again.",
    ],
    [
      "migration.failed",
      { migration: 178 },
      "A database migration failed",
      "The database's migrations failed at startup: the start's log says why.",
    ],
    [
      "disk.low",
      { percent: 93 },
      "Disk space is low",
      "The file volume is low on space (93% full).",
    ],
    [
      "disk.low",
      { percent: "93" },
      "Disk space is low",
      "The file volume is low on space.",
    ],
    [
      "auth.login_failed_burst",
      {},
      "An account was locked",
      "Account S was locked after repeated sign-in failures.",
    ],
    ["user.created", {}, "An account was created", "Account S was created."],
    ["user.deleted", {}, "An account was deleted", "Account S was deleted."],
    [
      "integration.failing",
      {},
      "An integration is failing",
      "Integration S has failed repeatedly and was paused.",
    ],
    ["something.else", {}, "TableurDB", "An event was recorded."],
  ])("tells %s with %j", (type, fields, title, body) => {
    expect(instanceEventText({ type, subject: "S", fields })).toEqual({
      title,
      body,
    });
  });
});
