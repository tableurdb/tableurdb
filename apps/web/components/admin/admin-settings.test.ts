import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ADMIN_SETTINGS } from "./admin-settings";

const folder = fileURLToPath(new URL(".", import.meta.url));

/** The ids the pages of Administration give to what an administrator sets. */
const SET_HERE =
  /(?<![\w-])id=(?:"|\{`)((?:policy|setting|identity|alert|backups|connection|health|notifications|support)-[\w-]+)"/g;

/** Drawn with the settings, and not one: a title, or part of another. */
const NOT_SETTINGS = new Set([
  "identity-screens",
  "identity-mail",
  "identity-mail-language",
  "identity-logo-label",
  "backups-weekday",
  "backups-at",
  "support-job-status",
  "support-delivery-origin",
]);

const drawn = readdirSync(folder)
  .filter((name) => name.endsWith(".tsx"))
  .flatMap((name) => {
    const source = readFileSync(`${folder}/${name}`, "utf8");
    return [...source.matchAll(SET_HERE)].map((match) => match[1] ?? "");
  })
  .filter((id) => !id.endsWith("-hint"));
const listed = Object.values(ADMIN_SETTINGS).flatMap((settings) =>
  settings.map((setting) => setting.id),
);

describe("the settings Administration finds by name", () => {
  it("names every setting its pages draw", () => {
    expect(drawn.length).toBeGreaterThan(40);
    expect(
      drawn.filter((id) => !listed.includes(id) && !NOT_SETTINGS.has(id)),
    ).toEqual([]);
  });

  it("leads to settings that are drawn, each once", () => {
    // Four alerts share the line that draws them.
    const made = /^alert-/;
    expect(
      listed.filter((id) => !made.test(id) && !drawn.includes(id)),
    ).toEqual([]);
    expect(new Set(listed).size).toBe(listed.length);
  });
});
