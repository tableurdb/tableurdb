import { describe, expect, it } from "vitest";
import { dashboardWidgetConfigSchema } from "./dashboards";
import {
  EXTENSION_FILE,
  EXTENSION_ID,
  extensionFilePath,
  extensionFileType,
  extensionManifestSchema,
  extensionRequestSchema,
} from "./extensions";

const TABLE = "018f3a5e-0000-7000-8000-000000000001";
const VIEW = "018f3a5e-0000-7000-8000-000000000002";

describe("an extension's manifest", () => {
  it("needs a name and a version, and says the rest by default", () => {
    expect(
      extensionManifestSchema.parse({ name: "Gauge", version: "1.0.0" }),
    ).toEqual({
      name: "Gauge",
      version: "1.0.0",
      entry: "index.html",
      reads: "nothing",
      options: [],
    });
    expect(extensionManifestSchema.safeParse({ name: "Gauge" }).success).toBe(
      false,
    );
    expect(
      extensionManifestSchema.safeParse({ version: "1.0.0" }).success,
    ).toBe(false);
  });

  it("takes rows only when it says so, and no other word", () => {
    const manifest = { name: "Gauge", version: "1" };
    expect(
      extensionManifestSchema.parse({ ...manifest, reads: "rows" }).reads,
    ).toBe("rows");
    for (const reads of ["full", "write", "", null]) {
      expect(
        extensionManifestSchema.safeParse({ ...manifest, reads }).success,
      ).toBe(false);
    }
  });

  it("refuses a word it does not know, rather than leave it to mean nothing", () => {
    expect(
      extensionManifestSchema.safeParse({
        name: "Gauge",
        version: "1",
        writes: "rows",
      }).success,
    ).toBe(false);
    // In an option too.
    expect(
      extensionManifestSchema.safeParse({
        name: "Gauge",
        version: "1",
        options: [{ key: "unit", label: "Unit", field: "weight" }],
      }).success,
    ).toBe(false);
  });

  it("draws a page of its own folder", () => {
    const entry = (path: string) =>
      extensionManifestSchema.safeParse({
        name: "Gauge",
        version: "1",
        entry: path,
      }).success;
    expect(entry("page/gauge.html")).toBe(true);
    expect(entry("gauge.js")).toBe(false);
    expect(entry("../other/index.html")).toBe(false);
    expect(entry("/etc/index.html")).toBe(false);
    expect(entry("https://example.org/index.html")).toBe(false);
  });

  it("names each option once", () => {
    const options = (keys: string[]) =>
      extensionManifestSchema.safeParse({
        name: "Gauge",
        version: "1",
        options: keys.map((key) => ({ key, label: "Unit" })),
      }).success;
    expect(options(["unit", "target"])).toBe(true);
    expect(options(["unit", "unit"])).toBe(false);
    expect(options(["Unit"])).toBe(false);
    expect(options(["constructor"])).toBe(true);
    expect(options(Array.from({ length: 13 }, (_, n) => `o${String(n)}`))).toBe(
      false,
    );
  });
});

describe("an extension's files", () => {
  it("are named by a folder that reads as an address", () => {
    for (const id of ["gauge", "team-gauge", "a", "g2"]) {
      expect(EXTENSION_ID.test(id), id).toBe(true);
    }
    for (const id of [
      "",
      "Gauge",
      "-gauge",
      "gauge-",
      ".git",
      "a/b",
      "a.b",
      "a".repeat(41),
    ]) {
      expect(EXTENSION_ID.test(id), id).toBe(false);
    }
  });

  it("go out as the type their ending says, and no other", () => {
    expect(extensionFileType("index.html")).toBe("text/html; charset=utf-8");
    expect(extensionFileType("lib/chart.min.js")).toBe(
      "text/javascript; charset=utf-8",
    );
    expect(extensionFileType("fonts/plex.woff2")).toBe("font/woff2");
    expect(extensionFileType("run.php")).toBeUndefined();
    expect(extensionFileType("page.HTML")).toBeUndefined();
    expect(extensionFileType("constructor")).toBeUndefined();
    expect(extensionFileType("a.constructor")).toBeUndefined();
  });

  it("stay in their folder", () => {
    for (const path of [
      "../extension.json",
      "a/../../b.js",
      ".env",
      "a/.hidden.js",
      "/index.html",
      "a//b.js",
      "a\\b.js",
      "a%2fb.js",
      "a/b/c/d/e/f/g.js",
      "index.html/",
      "",
    ]) {
      expect(EXTENSION_FILE.test(path), path).toBe(false);
    }
    expect(EXTENSION_FILE.test("a/b/c/d/e/f.js")).toBe(true);
    expect(extensionFilePath("gauge", "index.html")).toBe(
      "/extensions/gauge/index.html",
    );
  });
});

describe("what a frame may say", () => {
  it("is ready, or asks for a row, in this version of the exchange", () => {
    expect(
      extensionRequestSchema.safeParse({ tableurdb: 1, type: "ready" }).success,
    ).toBe(true);
    expect(
      extensionRequestSchema.safeParse({
        tableurdb: 1,
        type: "open",
        rowId: "018f",
      }).success,
    ).toBe(true);
    // A client's key may be an empty text.
    expect(
      extensionRequestSchema.safeParse({
        tableurdb: 1,
        type: "open",
        rowId: "",
      }).success,
    ).toBe(true);
  });

  it("is nothing else", () => {
    for (const message of [
      { tableurdb: 2, type: "ready" },
      { type: "ready" },
      { tableurdb: 1, type: "write", rowId: "1" },
      { tableurdb: 1, type: "open" },
      { tableurdb: 1, type: "ready", token: "x" },
      { tableurdb: 1, type: "open", rowId: "1", tableId: "2" },
      { tableurdb: 1, type: "open", rowId: "r".repeat(1_001) },
      { tableurdb: 1, type: "open", rowId: "row\u0000" },
      "ready",
      null,
    ]) {
      expect(extensionRequestSchema.safeParse(message).success).toBe(false);
    }
  });
});

describe("a widget that draws an extension", () => {
  const widget = (config: Record<string, unknown>) =>
    dashboardWidgetConfigSchema.safeParse({ kind: "extension", config });

  it("names the extension, a view, and the options typed", () => {
    const parsed = widget({
      extensionId: "gauge",
      tableId: TABLE,
      viewId: VIEW,
      options: { unit: "kg" },
    });
    expect(parsed.success).toBe(true);
    expect(
      widget({ extensionId: "gauge", tableId: TABLE, viewId: VIEW }).data,
    ).toEqual({
      kind: "extension",
      config: {
        extensionId: "gauge",
        tableId: TABLE,
        viewId: VIEW,
        options: {},
      },
    });
  });

  it("names no address, no folder above its own, and no long text", () => {
    const base = { tableId: TABLE, viewId: VIEW };
    expect(widget({ ...base, extensionId: "../gauge" }).success).toBe(false);
    expect(
      widget({ ...base, extensionId: "https://example.org" }).success,
    ).toBe(false);
    expect(widget({ extensionId: "gauge", tableId: TABLE }).success).toBe(
      false,
    );
    expect(
      widget({
        ...base,
        extensionId: "gauge",
        options: { unit: "x".repeat(201) },
      }).success,
    ).toBe(false);
    expect(
      widget({ ...base, extensionId: "gauge", url: "https://example.org" })
        .success,
    ).toBe(false);
  });
});
