import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (path: string) =>
  readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

/** What packages/ui exports that draws nothing of its own. */
const NOT_DRAWN = new Set([
  "AriaLocaleProvider",
  "CalendarDate",
  "CalendarDateTime",
  "DialogDraft",
  "UiTextProvider",
  "buttonVariants",
  "cn",
  "dialogOpen",
  "entityHeading",
  "getLocalTimeZone",
  "holdDialog",
  "isTextDropItem",
  "keepKeyboard",
  "listHeading",
  "notice",
  "now",
  "onDialogsClosed",
  "parseAbsolute",
  "parseDate",
  "parseDateTime",
  "partHeading",
  "sectionHeading",
  "toCalendarDate",
  "toZoned",
  "textLink",
  "typeIn",
  "useCommandSearch",
  "useDrag",
  "useDrop",
  "useReadOnly",
]);

/** The components an index exports: capitalised names, types left out. */
function exportedComponents(index: string): string[] {
  const names = [...index.matchAll(/export\s*\{([^}]*)\}/g)].flatMap((match) =>
    (match[1] ?? "")
      .split(",")
      .map((name) => name.trim())
      .filter((name) => name !== "" && !name.startsWith("type ")),
  );
  return names.filter((name) => !NOT_DRAWN.has(name));
}

/** The components the gallery does not draw. */
function missingFrom(gallery: string, components: readonly string[]) {
  return components.filter(
    (name) => !new RegExp(`<${name}[\\s>/]`).test(gallery),
  );
}

describe("the controls' gallery", () => {
  const index = read("../../../../packages/ui/src/index.ts");
  const gallery = read("./ui-gallery.tsx");

  it("draws every component packages/ui exports", () => {
    const components = exportedComponents(index);
    expect(components).toContain("Button");
    expect(missingFrom(gallery, components)).toEqual([]);
  });

  it("names a component it does not draw", () => {
    expect(
      missingFrom('<Button variant="ghost">Save</Button>', [
        "Button",
        "Skeleton",
      ]),
    ).toEqual(["Skeleton"]);
  });

  it("reads a type or a helper as nothing to draw", () => {
    expect(
      exportedComponents(
        'export { Button, buttonVariants } from "./button";\nexport { ListPicker, type PickerOption } from "./list-picker";',
      ),
    ).toEqual(["Button", "ListPicker"]);
  });
});
