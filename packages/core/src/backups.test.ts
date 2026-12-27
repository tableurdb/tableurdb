import { describe, expect, it } from "vitest";
import {
  backupName,
  backupScheduleSchema,
  backupServiceIsUp,
  expiredBackups,
  hasRoom,
  isAgeRecipient,
  nextBackup,
} from "./backups";

/** A recipient of the age project's own examples, which nobody's backup uses. */
const EXAMPLE =
  "age1ql3z7hjy54pw3hyww5ayyfg7zqgvc7w3j2elw8zmrj2kg5sfn9aqmcac8p";
/** One of the kind age makes since 1.4, of nothing but zeros. */
const LONG = `age1pq1${"q".repeat(1946)}tn9x8d`;

describe("backupScheduleSchema", () => {
  it("takes a time of the day in a place's clock", () => {
    expect(
      backupScheduleSchema.parse({
        every: "day",
        at: "02:15",
        timeZone: "Europe/Paris",
      }),
    ).toEqual({
      every: "day",
      at: "02:15",
      weekday: 0,
      timeZone: "Europe/Paris",
    });
  });

  it.each([
    { every: "hour", at: "02:15", timeZone: "UTC" },
    { every: "day", at: "24:00", timeZone: "UTC" },
    { every: "day", at: "2:15", timeZone: "UTC" },
    { every: "day", at: "02:15", timeZone: "Nowhere/Town" },
    { every: "week", at: "02:15", weekday: 7, timeZone: "UTC" },
    { every: "day", at: "02:15", timeZone: "UTC", more: true },
  ])("refuses %o", (input) => {
    expect(backupScheduleSchema.safeParse(input).success).toBe(false);
  });
});

describe("isAgeRecipient", () => {
  it("takes an age public key, of either kind", () => {
    expect(isAgeRecipient(EXAMPLE)).toBe(true);
    expect(isAgeRecipient(LONG)).toBe(true);
  });

  it("refuses one whose letters were changed or swapped", () => {
    for (let at = 4; at < EXAMPLE.length; at += 1) {
      const other = EXAMPLE[at] === "q" ? "p" : "q";
      const typed = EXAMPLE.slice(0, at) + other + EXAMPLE.slice(at + 1);
      expect(isAgeRecipient(typed), typed).toBe(false);
    }
    expect(isAgeRecipient(EXAMPLE.replace("z7", "7z"))).toBe(false);
    for (const at of [7, 1000, LONG.length - 1]) {
      const typed = `${LONG.slice(0, at)}p${LONG.slice(at + 1)}`;
      expect(isAgeRecipient(typed), `letter ${at}`).toBe(false);
    }
  });

  it.each([
    "",
    "age1",
    EXAMPLE.toUpperCase(),
    ` ${EXAMPLE}`,
    `${EXAMPLE}q`,
    EXAMPLE.replace("age1", "bge1"),
    EXAMPLE.replace("age1", "age1pq1"),
    LONG.replace("age1pq1", "age1"),
    LONG.slice(0, -1),
    `${LONG}q`,
    "ssh-ed25519 AAAA",
  ])("refuses %j", (value) => {
    expect(isAgeRecipient(value)).toBe(false);
  });
});

describe("nextBackup", () => {
  const daily = {
    every: "day",
    at: "02:15",
    weekday: 0,
    timeZone: "Europe/Paris",
  } as const;
  const setAt = new Date("2026-12-12T10:00:00Z");

  it("waits for the first hour after the schedule was set", () => {
    expect(nextBackup(daily, { setAt, lastStartedAt: null })).toEqual(
      new Date("2026-12-13T01:15:00Z"),
    );
  });

  it("counts from the last one started, and not from one before it was set", () => {
    expect(
      nextBackup(daily, {
        setAt,
        lastStartedAt: new Date("2026-12-14T01:15:04Z"),
      }),
    ).toEqual(new Date("2026-12-15T01:15:00Z"));
    expect(
      nextBackup(daily, {
        setAt,
        lastStartedAt: new Date("2026-12-01T01:15:04Z"),
      }),
    ).toEqual(new Date("2026-12-13T01:15:00Z"));
  });

  it("owes one backup, not three, after three nights off", () => {
    const lastStartedAt = new Date("2026-12-13T01:15:04Z");
    const back = new Date("2026-12-16T08:00:00Z");
    const due = nextBackup(daily, { setAt, lastStartedAt });
    expect(due.getTime()).toBeLessThan(back.getTime());
    expect(nextBackup(daily, { setAt, lastStartedAt: back })).toEqual(
      new Date("2026-12-17T01:15:00Z"),
    );
  });

  it("keeps the place's hour when its clocks change", () => {
    expect(
      nextBackup(daily, {
        setAt,
        lastStartedAt: new Date("2027-03-28T10:00:00Z"),
      }),
    ).toEqual(new Date("2027-03-29T00:15:00Z"));
  });

  it("makes a weekly one on its day", () => {
    // A Saturday: the next Wednesday is the 16th.
    expect(
      nextBackup(
        { ...daily, every: "week", weekday: 3 },
        { setAt, lastStartedAt: null },
      ),
    ).toEqual(new Date("2026-12-16T01:15:00Z"));
  });
});

describe("expiredBackups", () => {
  const now = new Date("2026-12-12T02:15:00Z");
  const made = backupName("tableurdb", now);
  const options = { stack: "tableurdb", keepDays: 7, made, now };

  it("names a backup by its stack and its instant", () => {
    expect(made).toBe("tableurdb-20261212T021500Z");
  });

  it("takes the folders older than the days kept", () => {
    expect(
      expiredBackups(
        [
          "tableurdb-20261204T021500Z",
          "tableurdb-20261205T021459Z",
          "tableurdb-20261205T021500Z",
          "tableurdb-20261211T021500Z",
          made,
        ],
        options,
      ),
    ).toEqual(["tableurdb-20261204T021500Z", "tableurdb-20261205T021459Z"]);
  });

  it("leaves another stack's, and what is no backup", () => {
    expect(
      expiredBackups(
        [
          "other-20200101T000000Z",
          "tableurdb-test-20200101T000000Z",
          "tableurdb-20200101",
          "tableurdb-before-the-move",
          ".tableurdb-20200101T000000Z.partial",
          "lost+found",
        ],
        options,
      ),
    ).toEqual([]);
  });

  it("never takes the one just made, and keeps all of them at 0", () => {
    const later = new Date("2027-12-12T02:15:00Z");
    expect(expiredBackups([made], { ...options, now: later })).toEqual([]);
    expect(
      expiredBackups(["tableurdb-20200101T000000Z"], {
        ...options,
        keepDays: 0,
      }),
    ).toEqual([]);
  });
});

describe("hasRoom", () => {
  it("asks for a fifth more than the last one took", () => {
    expect(hasRoom(1_201, 1_000)).toBe(true);
    expect(hasRoom(1_200, 1_000)).toBe(false);
  });

  it("tries when either is unknown", () => {
    expect(hasRoom(null, 1_000)).toBe(true);
    expect(hasRoom(1, null)).toBe(true);
  });
});

describe("backupServiceIsUp", () => {
  const now = new Date("2026-12-12T02:15:00Z");
  const before = (ms: number) => new Date(now.getTime() - ms);

  it("holds for a minute and a half after its last word", () => {
    expect(backupServiceIsUp(before(89_999), now)).toBe(true);
    expect(backupServiceIsUp(before(90_000), now)).toBe(false);
    expect(backupServiceIsUp(null, now)).toBe(false);
  });
});
