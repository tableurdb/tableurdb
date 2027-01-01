import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { sources } from "./source-files.test-helpers";

// An instant is written the same way on every screen: in the tag
// `intlLocale` gives for the app's language (`lib/format.ts`). A call
// that names no tag, or hands Intl the app's language as it is, follows
// the browser or `en-US`: month first, a clock of 12 hours. Nothing but
// reading the sources tells them apart. The same holds of a number, a
// list and a delay: "pt" alone writes 12.345 as Brazil does, beside the
// 12 345 of Portugal in the next cell.

const WEB = fileURLToPath(new URL("..", import.meta.url));
const FOLDERS = ["app", "components", "lib"];
/** Where the tag is decided, and a cell's own format (ISO, US) chosen. */
const SPARED = new Set(["lib/format.ts"]);

/** The calls of a source that leave a format to someone else. */
function leftToTheBrowser(source: string): string[] {
  const calls =
    source.match(
      /(?:toLocale(?:Date|Time)?String|new Intl\.(?:DateTime|Number|List|RelativeTime)Format)\(\s*[^\s,)]*/g,
    ) ?? [];
  return calls.filter(
    (call) => !/\(\s*(?:intlLocale\(|intl$|tag$|"sv-SE"$)/.test(call),
  );
}

/**
 * The dates a source hands a message as the first ten characters of an
 * instant: "2026-11-20", the year first, in the day of UTC, where every
 * other screen writes the day first in the reader's own.
 */
function cutFromAnInstant(source: string): string[] {
  return source.match(/\{\{\s*\w+:\s*[^{}]*\.slice\(0,\s*10\)\s*\}\}/g) ?? [];
}

describe("cutFromAnInstant", () => {
  it("finds a date cut out of an instant for a message", () => {
    expect(
      cutFromAnInstant(
        [
          "t`expires on ${{ date: token.expiresAt.slice(0, 10) }}`",
          "t`Created by ${{ name }} on ${{ date: share.createdAt.slice(0,10) }}`",
        ].join("\n"),
      ),
    ).toHaveLength(2);
  });

  it("lets through a date the app writes, and a cut that is no message's", () => {
    expect(
      cutFromAnInstant(
        [
          "t`expires on ${{ date: when.day(token.expiresAt) }}`",
          "for (const file of [...list].slice(0, 10)) {",
          "return withTime ? isoDay(new Date(value)) : value.slice(0, 10);",
        ].join("\n"),
      ),
    ).toEqual([]);
  });
});

describe("leftToTheBrowser", () => {
  it("finds a date written as the browser pleases, or in the app's bare language", () => {
    expect(
      leftToTheBrowser(
        [
          "new Date(value).toLocaleString()",
          "new Date(value).toLocaleTimeString([], { hour: '2-digit' })",
          "new Date(value).toLocaleDateString(i18n.locale)",
          "new Intl.DateTimeFormat(locale, { dateStyle: 'medium' })",
          "new Intl.NumberFormat(i18n.locale)",
          "new Intl.ListFormat(locale, { type: 'conjunction' })",
        ].join("\n"),
      ),
    ).toHaveLength(6);
  });

  it("lets through the app's tag, and a day written for a file's name", () => {
    expect(
      leftToTheBrowser(
        [
          "new Date(value).toLocaleString(intlLocale(locale), { dateStyle: 'long' })",
          "new Intl.DateTimeFormat(\n  intlLocale(i18n.locale),\n  options,\n)",
          "new Intl.DateTimeFormat(intl, { month: 'long' })",
          "new Intl.NumberFormat(tag, options)",
          'new Date().toLocaleDateString("sv-SE")',
          "Intl.DateTimeFormat().resolvedOptions().timeZone",
        ].join("\n"),
      ),
    ).toEqual([]);
  });
});

it("no screen leaves the format of a date or a number to the browser", () => {
  const found = FOLDERS.flatMap((folder) =>
    sources(join(WEB, folder))
      .filter((file) => !SPARED.has(relative(WEB, file)))
      .flatMap((file) =>
        leftToTheBrowser(readFileSync(file, "utf8")).map(
          (call) => `${relative(WEB, file)}: ${call}`,
        ),
      ),
  );
  expect(found).toEqual([]);
});

/**
 * A date said in full: the name of a calendar's day, and what a form or its
 * draft tells a visitor, whose own habits are not known.
 */
const IN_FULL = new Set([
  "components/public/draft-note.tsx",
  "components/public/public-calendar.tsx",
  "components/public/public-form.tsx",
  "components/views/calendar-hours.ts",
  "components/views/calendar-view.tsx",
]);

it("no other screen chooses a style of its own for a date", () => {
  const found = FOLDERS.flatMap((folder) =>
    sources(join(WEB, folder))
      .map((file) => [relative(WEB, file), file] as const)
      .filter(
        ([name, file]) =>
          !IN_FULL.has(name) &&
          readFileSync(file, "utf8").includes("dateStyle:"),
      )
      .map(([name]) => name),
  );
  expect(found).toEqual([]);
});

it("no message is handed a date cut out of an instant", () => {
  const found = FOLDERS.flatMap((folder) =>
    sources(join(WEB, folder)).flatMap((file) =>
      cutFromAnInstant(readFileSync(file, "utf8")).map(
        (cut) => `${relative(WEB, file)}: ${cut}`,
      ),
    ),
  );
  expect(found).toEqual([]);
});
