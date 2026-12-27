import { describe, expect, it } from "vitest";
import type { ColumnConfig } from "./field-config";
import { parseColumnConfig } from "./field-config";
import {
  givesLiveDefault,
  hasLiveDefault,
  liveDefaults,
  storedDefault,
} from "./field-default";
import type { FieldType } from "./field-types";

const ANNA = "0b0f8f0e-3a55-4c1e-9f0a-7f4c1a2b3c4d";
/** Half past eleven at night in Paris, already the next day in Tokyo. */
const now = new Date("2026-12-27T22:30:00.000Z");
const field = (name: string, fieldType: FieldType, config: ColumnConfig) => ({
  name,
  fieldType,
  config,
});
const maker = { me: ANNA, timeZone: "Europe/Paris", now };

describe("liveDefaults", () => {
  it("tells the day, the instant and the person as the row is made", () => {
    expect(
      liveDefaults(
        [
          field("due", "date", { defaultValue: "today" }),
          field("at", "datetime", { defaultValue: "now" }),
          field("owner", "user", { defaultValue: "me" }),
        ],
        maker,
      ),
    ).toEqual({
      due: "2026-12-27",
      at: "2026-12-27T22:30:00.000Z",
      owner: [ANNA],
    });
  });

  it("reads a plain date's day in the maker's zone, whatever the field keeps", () => {
    const day = (config: ColumnConfig, timeZone: string) =>
      liveDefaults(
        [field("due", "date", { defaultValue: "today", ...config })],
        { ...maker, timeZone },
      ).due;
    expect(day({}, "Asia/Tokyo")).toBe("2026-12-28");
    expect(day({}, "America/New_York")).toBe("2026-12-27");
    expect(day({ date: { timeZone: "Asia/Tokyo" } }, "UTC")).toBe("2026-12-27");
  });

  it("leaves out a day its field refuses, and a person nobody names", () => {
    expect(
      liveDefaults(
        [
          field("due", "date", { defaultValue: "today", max: "2026-01-31" }),
          field("owner", "user", { defaultValue: "me" }),
        ],
        { ...maker, me: null },
      ),
    ).toEqual({});
  });

  it("leaves to the column a value it gives by itself", () => {
    const list = {
      options: [{ name: "me", color: "gray" as const }],
      defaultValue: "me",
    };
    const fields = [
      field("note", "text", { defaultValue: "today" }),
      field("who", "single_select", list),
      field("plain", "date", {}),
    ];
    expect(liveDefaults(fields, maker)).toEqual({});
    expect(fields.map(hasLiveDefault)).toEqual([false, false, false]);
  });
});

describe("givesLiveDefault", () => {
  const gives = (fieldType: FieldType, config: ColumnConfig) =>
    givesLiveDefault(field("f", fieldType, config), now);

  it("gives a day, an instant and a person", () => {
    expect(gives("date", { defaultValue: "today" })).toBe(true);
    expect(gives("datetime", { defaultValue: "now" })).toBe(true);
    expect(gives("user", { defaultValue: "me" })).toBe(true);
    expect(gives("date", {})).toBe(false);
    expect(gives("text", { defaultValue: "today" })).toBe(false);
  });

  it("gives nothing its field refuses, wherever the row is made", () => {
    // It is the 27th in Honolulu, and the 28th in Auckland.
    const until = (max: string) =>
      gives("date", { defaultValue: "today", max });
    expect(until("2026-12-26")).toBe(false);
    expect(until("2026-12-27")).toBe(false);
    expect(until("2026-12-28")).toBe(true);
    expect(gives("date", { defaultValue: "today", min: "2026-12-28" })).toBe(
      false,
    );
    expect(
      gives("datetime", { defaultValue: "now", max: "2026-12-27T22:00:00Z" }),
    ).toBe(false);
  });
});

describe("storedDefault", () => {
  it("is the value a column gives, never a rule", () => {
    expect(storedDefault("text", { defaultValue: "today" })).toBe("today");
    expect(storedDefault("boolean", { defaultValue: false })).toBe(false);
    expect(storedDefault("text", {})).toBeUndefined();
    for (const [type, defaultValue] of [
      ["date", "today"],
      ["datetime", "now"],
      ["user", "me"],
    ] as const) {
      expect(storedDefault(type, { defaultValue })).toBeUndefined();
      expect(parseColumnConfig(type, { defaultValue })).toEqual({
        defaultValue,
      });
    }
  });

  it("takes no other word for a day, an instant or a person", () => {
    for (const [type, defaultValue] of [
      ["date", "now"],
      ["date", "2026-12-27"],
      ["datetime", "today"],
      ["user", ANNA],
      ["multi_select", "me"],
    ] as const) {
      expect(() =>
        parseColumnConfig(type, {
          defaultValue,
          ...(type === "multi_select"
            ? { options: [{ name: "me", color: "gray" }] }
            : {}),
        }),
      ).toThrow();
    }
  });
});
