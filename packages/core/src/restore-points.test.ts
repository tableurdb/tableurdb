import { describe, expect, it } from "vitest";
import {
  listRestorePointsInputSchema,
  MAX_AUTOMATIC_POINTS,
  restoreBaseJobInputSchema,
  restorePointIdInputSchema,
  restorePointInputSchema,
  restorePointJobInputSchema,
  setRestoreScheduleInputSchema,
} from "./restore-points";

const id = "0b5c4f3e-8a5e-4c43-9f61-2d4b8d1c7a10";

describe("restore point inputs", () => {
  it("takes a base and an optional note, and a point to restore with an optional name", () => {
    expect(
      restorePointJobInputSchema.parse({
        baseId: id,
        note: "  before the import ",
      }).note,
    ).toBe("before the import");
    expect(
      restorePointJobInputSchema.parse({ baseId: id }).note,
    ).toBeUndefined();
    expect(
      restoreBaseJobInputSchema.parse({ restorePointId: id, name: "Ventes" })
        .name,
    ).toBe("Ventes");
  });

  it("refuses a missing base, an empty or long note, and unknown keys", () => {
    expect(restorePointJobInputSchema.safeParse({ note: "x" }).success).toBe(
      false,
    );
    expect(
      restorePointJobInputSchema.safeParse({ baseId: id, note: "  " }).success,
    ).toBe(false);
    expect(
      restorePointJobInputSchema.safeParse({
        baseId: id,
        note: "x".repeat(201),
      }).success,
    ).toBe(false);
    expect(
      restoreBaseJobInputSchema.safeParse({ restorePointId: id, extra: 1 })
        .success,
    ).toBe(false);
  });
});

describe("the restore points a base makes by itself", () => {
  const night = { every: "day", at: "02:00", timeZone: "Europe/Paris" };
  const taken = (schedule: unknown) =>
    setRestoreScheduleInputSchema.safeParse({ baseId: id, schedule });

  it("takes a day or a week, an hour in a place's clock, and how many to keep", () => {
    expect(taken(night).data?.schedule).toEqual({
      ...night,
      weekday: 0,
      keep: 7,
    });
    expect(
      taken({ ...night, every: "week", weekday: 1, keep: MAX_AUTOMATIC_POINTS })
        .success,
    ).toBe(true);
    expect(taken(null).data).toEqual({ baseId: id, schedule: null });
  });

  it("refuses another rhythm, an hour or a place that is not one, and too many", () => {
    for (const wrong of [
      { ...night, every: "hour" },
      { ...night, at: "24:00" },
      { ...night, timeZone: "Europe/Atlantis" },
      { ...night, weekday: 7 },
      { ...night, keep: 0 },
      { ...night, keep: MAX_AUTOMATIC_POINTS + 1 },
      { ...night, note: "x" },
      undefined,
    ]) {
      expect(taken(wrong).success, JSON.stringify(wrong)).toBe(false);
    }
  });

  it("is asked of its job by the schedule alone, never by a person", () => {
    const asked = { baseId: id, scheduled: true };
    expect(restorePointJobInputSchema.safeParse(asked).success).toBe(true);
    expect(restorePointInputSchema.safeParse(asked).success).toBe(false);
  });
});

describe("restore points, listed and named", () => {
  it("lists a base's points by its id, and names one by its own", () => {
    expect(listRestorePointsInputSchema.parse({ baseId: id })).toEqual({
      baseId: id,
    });
    expect(restorePointIdInputSchema.parse({ restorePointId: id })).toEqual({
      restorePointId: id,
    });
    expect(
      listRestorePointsInputSchema.safeParse({ baseId: "b" }).success,
    ).toBe(false);
    expect(
      restorePointIdInputSchema.safeParse({ restorePointId: "p" }).success,
    ).toBe(false);
  });
});
