import { describe, expect, it } from "vitest";
import { EN, FR } from "../mail.test-helpers.js";
import {
  DIGEST_LINES,
  digestLeaves,
  digestLine,
  digestText,
} from "./digest.js";

const AT = new Date("2026-03-05T14:30:00Z");

describe("the hour a digest leaves at", () => {
  const HOUR = 3_600_000;
  /** The ticks of one week on which it leaves, among one an hour. */
  const leaves = (
    period: "daily" | "weekly",
    timeZone: string,
    from = "2026-03-01T00:10:00Z",
  ) =>
    Array.from(
      { length: 7 * 24 },
      (_, hour) => new Date(Date.parse(from) + hour * HOUR),
    )
      .filter((tick) => digestLeaves(period, tick, timeZone))
      .map((tick) => tick.toISOString().slice(0, 16));

  it("is eight in the morning where the instance is, once a day", () => {
    expect(leaves("daily", "UTC").slice(0, 2)).toEqual([
      "2026-03-01T08:10",
      "2026-03-02T08:10",
    ]);
    // Half an hour off the others: the first tick past eight.
    for (const [zone, first] of [
      ["Asia/Tokyo", "2026-03-01T23:10"],
      ["Asia/Kolkata", "2026-03-01T03:10"],
      ["America/Los_Angeles", "2026-03-01T16:10"],
    ] as const) {
      expect(leaves("daily", zone)).toHaveLength(7);
      expect(leaves("daily", zone)[0]).toBe(first);
    }
  });

  it("follows the clocks that change, and neither skips a day nor doubles one", () => {
    const week = leaves("daily", "Europe/Paris", "2026-03-26T00:10:00Z");
    expect(week).toHaveLength(7);
    expect(week.slice(2, 4)).toEqual(["2026-03-28T07:10", "2026-03-29T06:10"]);
  });

  it("is Monday's for a week, which begins on Sunday east of UTC", () => {
    expect(leaves("weekly", "UTC")).toEqual(["2026-03-02T08:10"]);
    expect(leaves("weekly", "Pacific/Kiritimati")).toEqual([
      "2026-03-01T18:10",
    ]);
    expect(leaves("weekly", "Pacific/Pago_Pago")).toEqual(["2026-03-02T19:10"]);
  });
});

describe("a digest's lines", () => {
  it("say what happened in the instance's language, with the table", () => {
    const line = digestLine(FR, {
      event: "mention",
      payload: { table: "Factures" },
      createdAt: AT,
    });
    expect(line).toContain("5 mars 2026");
    expect(line).toContain("mentionné");
    expect(line).toContain("Factures");
    expect(line).not.toContain("mention ");
  });

  it("name who did it, while they have an account", () => {
    const line = (actor?: string) =>
      digestLine(EN, {
        event: "mention",
        payload: { table: "Sales", actorId: "someone" },
        createdAt: AT,
        actor,
      });
    expect(line("Ada")).toContain('— Ada mentioned you in "Sales"');
    expect(line()).toContain('— You were mentioned in "Sales"');
  });

  it("say an answered proposal as an answer, not as a proposal to answer", () => {
    const line = (state?: string) =>
      digestLine(EN, {
        event: "proposal",
        payload: { table: "Sales", ...(state ? { state } : {}) },
        createdAt: AT,
      });
    expect(line("declined")).toContain(
      'The change you proposed in "Sales" was declined',
    );
    expect(line("accepted")).toContain("was accepted");
    expect(line()).toContain('A change is proposed in "Sales"');
  });

  it("say what an automation wrote, on one line, and lead where its notice does", () => {
    const link = "https://grid.example.org/b/1/t/2?row=3";
    const told = {
      event: "automation",
      payload: {
        table: "Orders",
        name: "Tell the desk",
        message: "Laptop\n- for\t1,200",
        link,
      },
      createdAt: AT,
    };
    expect(digestLine(EN, told)).toBe(
      `- 5 March 2026 at 14:30 UTC — Tell the desk: Laptop - for 1,200\n  ${link}`,
    );
    expect(digestLine(EN, { ...told, event: "automation_failed" })).toContain(
      'Automation "Tell the desk" failed in "Orders"\n',
    );
  });

  it("lead nowhere when the notice did not", () => {
    expect(
      digestLine(EN, {
        event: "acting_as",
        payload: { subject: "An administrator is acting as you" },
        createdAt: AT,
      }),
    ).toBe("- 5 March 2026 at 14:30 UTC — An administrator is acting as you");
  });

  it("keep a security notice's own subject", () => {
    expect(
      digestLine(EN, {
        event: "password_changed",
        payload: { subject: "Your password was changed" },
        createdAt: AT,
      }),
    ).toContain("Your password was changed");
  });

  it("say every notice written for a table as its mail does", () => {
    for (const event of ["acting_as", "admin_access", "owner_named"]) {
      const line = digestLine(EN, {
        event,
        payload: { table: "Orders" },
        createdAt: AT,
      });
      expect(line).not.toContain(event);
    }
    expect(
      digestLine(EN, { event: "constructor", payload: null, createdAt: AT }),
    ).toContain("constructor");
  });

  it("do not invent words for an event they have none for", () => {
    expect(
      digestLine(EN, { event: "inactive_soon", payload: null, createdAt: AT }),
    ).toContain("inactive_soon");
  });
});

describe("a digest's text", () => {
  const item = { event: "reply", payload: { table: "Orders" }, createdAt: AT };
  const settings = "https://grid.example.org/settings#notifications";
  const stop = "https://grid.example.org/notify/unsubscribe/x.y";

  it("lists everything that waited when it fits, and the way to stop", () => {
    const text = digestText(EN, "daily", [item, item], settings, stop);
    expect(text.match(/^- /gm)).toHaveLength(2);
    expect(text).not.toContain("more.");
    expect(text).toContain(`Stop this daily digest: ${stop}`);
    expect(text).toContain(settings);
  });

  it("counts what it does not list", () => {
    const many = Array.from({ length: DIGEST_LINES + 7 }, () => item);
    const text = digestText(FR, "weekly", many, settings, stop);
    expect(text.match(/^- /gm)).toHaveLength(DIGEST_LINES);
    expect(text).toContain("… et 7 de plus.");
    expect(text).toContain("résumé hebdomadaire");
  });
});
