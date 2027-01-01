import { describe, expect, it } from "vitest";
import {
  buildICalendar,
  type CalendarEvent,
  endLikeStart,
  escapeICalText,
  foldICalLine,
} from "./ical";

describe("iCalendar", () => {
  it("escapes text and folds long lines on character boundaries", () => {
    expect(escapeICalText("a;b,c\\d\ne")).toBe("a\\;b\\,c\\\\d\\ne");
    const folded = foldICalLine(`SUMMARY:${"é".repeat(60)}`);
    const lines = folded.split("\r\n");
    expect(lines.length).toBe(2);
    for (const line of lines) {
      expect(Buffer.byteLength(line, "utf8")).toBeLessThanOrEqual(75);
    }
    expect(lines[1]?.startsWith(" ")).toBe(true);
    expect(
      lines.map((line, index) => (index ? line.slice(1) : line)).join(""),
    ).toBe(`SUMMARY:${"é".repeat(60)}`);
  });

  it("writes no date past the year 9999, which many databases keep for no end", () => {
    const dates = (start: CalendarEvent["start"], end: CalendarEvent["end"]) =>
      buildICalendar({
        name: "Contracts",
        now: new Date("2026-11-08T12:00:00Z"),
        events: [{ uid: "1", summary: "x", start, ...(end ? { end } : {}) }],
      }).match(/^DT(?:START|END).*$/gmu);
    const last = { date: "9999-12-31" };
    expect(dates({ date: "2026-02-28" }, last)).toEqual([
      "DTSTART;VALUE=DATE:20260228",
      "DTEND;VALUE=DATE:99991231",
    ]);
    const zones = { start: "America/New_York", end: "America/New_York" };
    const start = { instant: "2026-02-28T09:00:00Z" };
    expect(dates(start, endLikeStart(start, last, zones))).toEqual([
      "DTSTART:20260228T090000Z",
      "DTEND:99991231T235959Z",
    ]);
    // Of that day alone, an event says when it starts and nothing more.
    expect(dates(last, undefined)).toEqual(["DTSTART;VALUE=DATE:99991231"]);
  });

  it("writes days with an exclusive end, and times in UTC", () => {
    const text = buildICalendar({
      name: "Réunions, équipe",
      now: new Date("2026-11-08T12:00:00Z"),
      events: [
        {
          uid: "1@grid.example",
          summary: "Inventaire; dépôt",
          start: { date: "2026-02-28" },
          end: { date: "2026-03-01" },
          url: "https://grid.example/b/x/t/y?row=1",
        },
        {
          uid: "2@grid.example",
          summary: "Appel",
          start: { instant: "2026-01-10T09:30:00.25+00:00" },
        },
        {
          uid: "3@grid.example",
          summary: "Sans date",
          start: { instant: "x" },
        },
      ],
    });
    expect(text.endsWith("END:VCALENDAR\r\n")).toBe(true);
    expect(text).not.toMatch(/[^\r]\n/);
    expect(text).toContain("X-WR-CALNAME:Réunions\\, équipe");
    expect(text).toContain(
      "DTSTART;VALUE=DATE:20260228\r\nDTEND;VALUE=DATE:20260302",
    );
    expect(text).toContain("SUMMARY:Inventaire\\; dépôt");
    expect(text).toContain(
      "DTSTART:20260110T093000Z\r\nDTEND:20260110T103000Z",
    );
    expect(text).toContain("DTSTAMP:20261108T120000Z");
    expect(text).not.toContain("Sans date");
    expect(text.match(/BEGIN:VEVENT/g)).toHaveLength(2);
  });
});

describe("a calendar feed, line by line", () => {
  const now = new Date("2026-11-08T12:00:00Z");
  const feed = (...events: CalendarEvent[]) =>
    buildICalendar({ name: "Team", now, events });
  const ends = (event: Omit<CalendarEvent, "uid" | "summary">) =>
    /DTEND[^\r]*/.exec(feed({ uid: "1", summary: "x", ...event }))?.[0];

  it("writes the document a calendar application subscribes to, and nothing else", () => {
    expect(
      feed({
        uid: "1@grid.example",
        summary: "Stock",
        start: { date: "2026-02-28" },
      }),
    ).toBe(
      [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//TableurDB//Calendar feed//EN",
        "CALSCALE:GREGORIAN",
        "METHOD:PUBLISH",
        "X-WR-CALNAME:Team",
        "REFRESH-INTERVAL;VALUE=DURATION:PT1H",
        "X-PUBLISHED-TTL:PT1H",
        "BEGIN:VEVENT",
        "UID:1@grid.example",
        "DTSTAMP:20261108T120000Z",
        "DTSTART;VALUE=DATE:20260228",
        "DTEND;VALUE=DATE:20260301",
        "SUMMARY:Stock",
        "END:VEVENT",
        "END:VCALENDAR",
        "",
      ].join("\r\n"),
    );
    expect(
      feed({
        uid: "2",
        summary: "Call",
        start: { date: "2026-02-28" },
        url: "https://grid.example/r",
      }),
    ).toContain("SUMMARY:Call\r\nURL:https://grid.example/r\r\nEND:VEVENT");
  });

  it("says where an event is and what it is about, and neither where it has none", () => {
    const start = { date: "2026-02-28" };
    const said = feed(
      {
        uid: "1",
        summary: "Visit",
        start,
        location: "12, High Street",
        place: { latitude: 48.8566, longitude: -2.3522 },
        description: "Client: Ada; Sons\nRoom: 3",
      },
      { uid: "2", summary: "Call", start, location: "", description: "" },
    );
    expect(said).toContain(
      [
        "SUMMARY:Visit",
        "LOCATION:12\\, High Street",
        "GEO:48.8566;-2.3522",
        "DESCRIPTION:Client: Ada\\; Sons\\nRoom: 3",
        "END:VEVENT",
      ].join("\r\n"),
    );
    expect(said).toContain("SUMMARY:Call\r\nEND:VEVENT");
  });

  it("counts the octets of a character of each length, and cuts none in two", () => {
    for (const char of ["x", "é", "€", "🚲"]) {
      const lines = foldICalLine(char.repeat(80)).split("\r\n");
      for (const line of lines.slice(0, -1)) {
        const room = 75 - Buffer.byteLength(line, "utf8");
        expect(room).toBeGreaterThanOrEqual(0);
        expect(room).toBeLessThan(Buffer.byteLength(char, "utf8"));
      }
      expect(lines.join("").replaceAll(" ", "")).toBe(char.repeat(80));
    }
  });

  it("folds a line past 75 octets, then each next one past 74 after its space", () => {
    expect(foldICalLine("x".repeat(75))).toBe("x".repeat(75));
    expect(foldICalLine("x".repeat(76))).toBe(`${"x".repeat(75)}\r\n x`);
    expect(foldICalLine("x".repeat(149))).toBe(
      `${"x".repeat(75)}\r\n ${"x".repeat(74)}`,
    );
    expect(foldICalLine("x".repeat(150))).toBe(
      `${"x".repeat(75)}\r\n ${"x".repeat(74)}\r\n x`,
    );
  });

  it("ends a day's event the day after its last, never before its first", () => {
    expect(ends({ start: { date: "2026-02-28" } })).toBe(
      "DTEND;VALUE=DATE:20260301",
    );
    // An end before the start, or of another kind (`endLikeStart`), is not
    // its end.
    expect(
      ends({ start: { date: "2026-02-28" }, end: { date: "2026-02-20" } }),
    ).toBe("DTEND;VALUE=DATE:20260301");
    expect(
      ends({
        start: { date: "2026-02-28" },
        end: { instant: "2026-03-05T10:00:00Z" },
      }),
    ).toBe("DTEND;VALUE=DATE:20260301");
    // A day read from an instant's text keeps its day.
    expect(
      feed({ uid: "1", summary: "x", start: { date: "2026-02-28T22:00:00Z" } }),
    ).toContain("DTSTART;VALUE=DATE:20260228\r\nDTEND;VALUE=DATE:20260301");
  });

  it("says an end the way its start is, by the zone of each", () => {
    const zones = { start: "Europe/Paris", end: "Asia/Tokyo" };
    const day = { date: "2026-03-01" };
    const time = { instant: "2026-03-01T08:00:00Z" };
    expect(endLikeStart(day, { date: "2026-03-03" }, zones)).toEqual({
      date: "2026-03-03",
    });
    expect(
      endLikeStart(time, { instant: "2026-03-01T09:00:00Z" }, zones),
    ).toEqual({ instant: "2026-03-01T09:00:00Z" });
    // Eight in the evening in UTC is the next day in Tokyo.
    expect(
      endLikeStart(day, { instant: "2026-03-03T20:00:00Z" }, zones),
    ).toEqual({ date: "2026-03-04" });
    // The end of the 28th in Paris, the night the clocks change.
    expect(endLikeStart(time, { date: "2026-03-28" }, zones)).toEqual({
      instant: "2026-03-28T23:00:00.000Z",
    });
    expect(endLikeStart(day, { instant: "soon" }, zones)).toBeUndefined();
    expect(endLikeStart(time, { date: "soon" }, zones)).toBeUndefined();
  });

  it("ends whole days kept at midnight with the last of them, as a calendar draws it", () => {
    const paris = { start: "Europe/Paris", end: "Europe/Paris" };
    const until = (from: string, to: string, zones = paris) =>
      endLikeStart({ instant: from }, { instant: to }, zones);
    // From the 5th to the 7th: until the 8th begins.
    expect(until("2027-10-04T22:00:00Z", "2027-10-06T22:00:00Z")).toEqual({
      instant: "2027-10-07T22:00:00.000Z",
    });
    // The Sunday of 23 hours, then the one of 25.
    expect(until("2027-03-27T23:00:00Z", "2027-03-28T22:00:00Z")).toEqual({
      instant: "2027-03-29T22:00:00.000Z",
    });
    expect(until("2027-10-30T22:00:00Z", "2027-10-31T23:00:00Z")).toEqual({
      instant: "2027-11-01T23:00:00.000Z",
    });
    // Each by the clock its own cell shows.
    expect(
      until("2027-10-04T22:00:00Z", "2027-10-06T15:00:00Z", {
        start: "Europe/Paris",
        end: "Asia/Tokyo",
      }),
    ).toEqual({ instant: "2027-10-07T15:00:00.000Z" });
    // An evening until midnight ends with its day, and a day with no end of
    // its own, or none that reads, is left as it is.
    for (const [from, to] of [
      ["2027-10-05T18:00:00Z", "2027-10-05T22:00:00Z"],
      ["2027-10-04T22:00:00Z", "2027-10-05T16:00:00Z"],
      ["2027-10-04T22:00:00Z", "2027-10-04T22:00:00Z"],
      ["2027-10-04T22:00:00Z", "soon"],
      ["soon", "2027-10-06T22:00:00Z"],
    ] as const) {
      expect(until(from, to)).toEqual({ instant: to });
    }
  });

  it("ends a time's event at its own end when it comes after, an hour later otherwise", () => {
    const start = { instant: "2026-01-10T09:30:00Z" };
    expect(ends({ start, end: { instant: "2026-01-10T11:00:00+01:00" } })).toBe(
      "DTEND:20260110T100000Z",
    );
    expect(ends({ start, end: { instant: "2026-01-10T09:30:00Z" } })).toBe(
      "DTEND:20260110T103000Z",
    );
    expect(ends({ start, end: { instant: "2026-01-10T08:00:00Z" } })).toBe(
      "DTEND:20260110T103000Z",
    );
    expect(ends({ start, end: { date: "2026-01-12" } })).toBe(
      "DTEND:20260110T103000Z",
    );
  });
});
