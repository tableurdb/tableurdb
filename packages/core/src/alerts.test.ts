import { describe, expect, it } from "vitest";
import {
  alertMailDue,
  dueAlerts,
  sourceTrouble,
  unreadCode,
  type AlertFacts,
} from "./alerts";
import { INSTANCE_DEFAULTS } from "./instance";

const now = new Date("2026-11-13T12:00:00Z");
const hoursAgo = (hours: number) => new Date(now.getTime() - hours * 3_600_000);
const quiet: AlertFacts = {
  lastBackup: null,
  lastGoodBackup: null,
  backupsScheduled: null,
  storagePercent: 40,
  certificateExpires: new Date("2027-11-13T12:00:00Z"),
  unreadSources: [],
  failures: 0,
  indexesWaiting: 0,
};
const kinds = (facts: Partial<AlertFacts>, settings = INSTANCE_DEFAULTS) =>
  dueAlerts(settings, { ...quiet, ...facts }, now).map((alert) => alert.kind);

describe("the alerts that are due", () => {
  it("raises none while all is well, or before a first backup is reported", () => {
    expect(kinds({})).toEqual([]);
    const good = { finishedAt: hoursAgo(20), succeeded: true };
    expect(kinds({ lastBackup: good, lastGoodBackup: good })).toEqual([]);
  });

  it("tells a late backup from a failed one", () => {
    const good = { finishedAt: hoursAgo(37), succeeded: true };
    expect(kinds({ lastBackup: good, lastGoodBackup: good })).toEqual([
      "backup_late",
    ]);
    // Failed an hour ago, but one succeeded yesterday: not late yet.
    const failed = { finishedAt: hoursAgo(1), succeeded: false };
    expect(
      dueAlerts(
        INSTANCE_DEFAULTS,
        {
          ...quiet,
          lastBackup: failed,
          lastGoodBackup: { finishedAt: hoursAgo(25) },
        },
        now,
      ),
    ).toEqual([
      {
        kind: "backup_failed",
        subject: "",
        detail: {
          failedAt: "2026-11-13T11:00:00.000Z",
          lastGoodAt: "2026-11-12T11:00:00.000Z",
        },
      },
    ]);
    // Only failures so far: failed, and late.
    expect(kinds({ lastBackup: failed })).toEqual([
      "backup_failed",
      "backup_late",
    ]);
  });

  it("raises each other kind at its threshold, one alert per source", () => {
    expect(kinds({ storagePercent: 89 })).toEqual([]);
    expect(kinds({ storagePercent: 90 })).toEqual(["storage_full"]);
    // A store that is not a disk has no figure.
    expect(kinds({ storagePercent: null })).toEqual([]);
    expect(
      kinds({ certificateExpires: new Date("2026-11-28T12:00:00Z") }),
    ).toEqual([]);
    expect(
      dueAlerts(
        INSTANCE_DEFAULTS,
        { ...quiet, certificateExpires: new Date("2026-11-20T18:00:00Z") },
        now,
      ),
    ).toEqual([
      {
        kind: "certificate_expiring",
        subject: "",
        detail: { expiresAt: "2026-11-20T18:00:00.000Z", days: 7 },
      },
    ]);
    expect(
      dueAlerts(
        INSTANCE_DEFAULTS,
        {
          ...quiet,
          unreadSources: [
            { id: "a", name: "ERP", code: "source_timeout" },
            { id: "b", name: "CRM", code: "source_auth_failed" },
          ],
        },
        now,
      ).map((alert) => `${alert.kind}:${alert.subject}`),
    ).toEqual(["source_unreachable:a", "source_unreachable:b"]);
    expect(kinds({ failures: 49 })).toEqual([]);
    expect(kinds({ failures: 50 })).toEqual(["failures"]);
  });

  it("tells of indexes waiting for the tables' owner, however few", () => {
    expect(kinds({ indexesWaiting: 0 })).toEqual([]);
    expect(
      dueAlerts(INSTANCE_DEFAULTS, { ...quiet, indexesWaiting: 1 }, now),
    ).toEqual([{ kind: "indexes_waiting", subject: "", detail: { count: 1 } }]);
  });

  it("raises nothing of a kind that is turned off", () => {
    const failed = { finishedAt: hoursAgo(100), succeeded: false };
    expect(
      kinds(
        {
          lastBackup: failed,
          storagePercent: 99,
          certificateExpires: hoursAgo(1),
          unreadSources: [{ id: "a", name: "ERP", code: "source_timeout" }],
          failures: 9_999,
        },
        {
          ...INSTANCE_DEFAULTS,
          alertBackupHours: 0,
          alertStoragePercent: 0,
          alertCertificateDays: 0,
          alertSources: false,
          alertFailures: 0,
        },
      ),
    ).toEqual([]);
  });

  it("mails when an alert opens, then once a day at most", () => {
    expect(alertMailDue(null, now)).toBe(true);
    expect(alertMailDue(hoursAgo(23), now)).toBe(false);
    expect(alertMailDue(hoursAgo(24), now)).toBe(true);
  });
});

describe("each alert, whole, at its threshold", () => {
  const due = (facts: Partial<AlertFacts>) =>
    dueAlerts(INSTANCE_DEFAULTS, { ...quiet, ...facts }, now);

  it("finds a backup late once its hours have passed, not at them", () => {
    const at = (hours: number) => {
      const good = { finishedAt: hoursAgo(hours), succeeded: true };
      return due({ lastBackup: good, lastGoodBackup: good });
    };
    expect(at(36)).toEqual([]);
    expect(at(36.001)).toEqual([
      {
        kind: "backup_late",
        subject: "",
        detail: { hours: 36, lastGoodAt: hoursAgo(36.001).toISOString() },
      },
    ]);
  });

  it("awaits the first backup from when one was scheduled", () => {
    const daily = (hours: number) =>
      due({ backupsScheduled: { since: hoursAgo(hours), every: "day" } });
    expect(daily(36)).toEqual([]);
    expect(daily(37)).toEqual([
      {
        kind: "backup_late",
        subject: "",
        detail: { hours: 36, lastGoodAt: null },
      },
    ]);
  });

  it("gives a backup made every week its week", () => {
    const weekly = (hours: number) => {
      const good = { finishedAt: hoursAgo(hours), succeeded: true };
      return due({
        lastBackup: good,
        lastGoodBackup: good,
        backupsScheduled: { since: hoursAgo(1_000), every: "week" },
      });
    };
    expect(weekly(180)).toEqual([]);
    expect(weekly(181)).toEqual([
      expect.objectContaining({
        kind: "backup_late",
        detail: { hours: 180, lastGoodAt: hoursAgo(181).toISOString() },
      }),
    ]);
  });

  it("finds a certificate expiring on its last day of warning", () => {
    const expires = new Date(now.getTime() + 14 * 86_400_000);
    expect(due({ certificateExpires: expires })).toEqual([
      {
        kind: "certificate_expiring",
        subject: "",
        detail: { expiresAt: expires.toISOString(), days: 14 },
      },
    ]);
    expect(
      due({ certificateExpires: new Date(expires.getTime() + 1) }),
    ).toEqual([]);
  });

  it("says what each other alert is about", () => {
    expect(due({ storagePercent: 95 })).toEqual([
      {
        kind: "storage_full",
        subject: "",
        detail: { percent: 95, threshold: 90 },
      },
    ]);
    expect(
      due({
        unreadSources: [
          { id: "a", name: "ERP", code: "source_unknown_database" },
        ],
      }),
    ).toEqual([
      {
        kind: "source_unreachable",
        subject: "a",
        detail: { name: "ERP", code: "source_unknown_database" },
      },
    ]);
    expect(due({ failures: 60 })).toEqual([
      { kind: "failures", subject: "", detail: { count: 60, threshold: 50 } },
    ]);
  });
});

describe("why a source cannot be read", () => {
  it.each([
    [undefined, "silent"],
    ["source_unreachable", "silent"],
    ["source_timeout", "silent"],
    ["source_host_not_allowed", "host"],
    ["source_tls_failed", "encryption"],
    ["source_tls_unavailable", "encryption"],
    ["source_tls_too_old", "encryption"],
    ["source_tls_required", "encryption"],
    ["source_auth_failed", "sign_in"],
    ["source_auth_failed_in_clear", "sign_in"],
    ["source_address_refused", "sign_in"],
    ["source_unknown_database", "database"],
    ["source_table_missing", "tables"],
    ["source_query_failed", "tables"],
    ["internal_error", "tables"],
  ])("takes %s for %s", (code, trouble) => {
    expect(sourceTrouble(code)).toBe(trouble);
  });

  it("finds nothing in what a check notes of a table it read", () => {
    expect(unreadCode([])).toBeNull();
    expect(
      unreadCode(["source_changes_expired", "source_watch_future"]),
    ).toBeNull();
  });

  it("names the widest of several", () => {
    expect(
      unreadCode([
        "source_changes_expired",
        "source_table_missing",
        "source_auth_failed",
      ]),
    ).toBe("source_auth_failed");
    expect(unreadCode(["source_auth_failed", "source_timeout"])).toBe(
      "source_timeout",
    );
    expect(unreadCode(["internal_error", "source_tls_failed"])).toBe(
      "source_tls_failed",
    );
  });
});
