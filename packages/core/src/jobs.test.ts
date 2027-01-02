import { describe, expect, it } from "vitest";
import {
  JOB_HEARTBEAT_MS,
  JOB_KINDS,
  JOB_LEASE_MS,
  JOB_PROGRESS_INTERVAL_MS,
  accountExportJobInputSchema,
  airtableBaseId,
  convertColumnJobInputSchema,
  duplicateJobInputSchema,
  exportJobInputSchema,
  importAirtableJobInputSchema,
  importJobInputSchema,
  isActiveJob,
  jobFraction,
  jobIdInputSchema,
  listJobsInputSchema,
  progressDue,
  startAirtableImportInputSchema,
} from "./jobs";
import {
  exportSnapshotJobInputSchema,
  importSnapshotJobInputSchema,
} from "./snapshot";

const id = "0b5c4f3e-8a5e-4c43-9f61-2d4b8d1c7a10";

describe("job progress", () => {
  it("reports a fraction once the total is known", () => {
    expect(jobFraction(25, 100)).toBe(0.25);
    expect(jobFraction(120, 100)).toBe(1);
    expect(jobFraction(3, null)).toBeNull();
    expect(jobFraction(0, 0)).toBeNull();
  });

  it("writes the first and last report, and throttles the rest", () => {
    expect(progressDue(undefined, 0, 0, 10)).toBe(true);
    expect(progressDue(1_000, 1_100, 5, 10)).toBe(false);
    expect(progressDue(1_000, 1_100, 10, 10)).toBe(true);
    expect(progressDue(1_000, 1_000 + JOB_PROGRESS_INTERVAL_MS, 6, null)).toBe(
      true,
    );
  });

  it("keeps throttling while the total is unknown, and knows none of a total of nothing", () => {
    expect(progressDue(1_000, 1_100, 6, null)).toBe(false);
    expect(jobFraction(0, -1)).toBeNull();
    expect(jobFraction(-5, 10)).toBe(0);
  });

  it("holds a running job's lease for four heartbeats", () => {
    expect(JOB_LEASE_MS).toBe(4 * JOB_HEARTBEAT_MS);
  });

  it("tells active jobs from finished ones", () => {
    expect(isActiveJob("queued")).toBe(true);
    expect(isActiveJob("running")).toBe(true);
    expect(isActiveJob("done")).toBe(false);
    expect(isActiveJob("cancelled")).toBe(false);
  });
});

describe("job inputs", () => {
  it("accepts an export of a view and defaults to CSV", () => {
    const parsed = exportJobInputSchema.parse({ tableId: id, viewId: id });
    expect(parsed.format).toBe("csv");
  });

  it("refuses unknown keys and bad formats", () => {
    expect(
      exportJobInputSchema.safeParse({ tableId: id, format: "pdf" }).success,
    ).toBe(false);
    expect(
      exportJobInputSchema.safeParse({ tableId: id, extra: true }).success,
    ).toBe(false);
  });

  it("checks an import's mapping and staged id", () => {
    const input = {
      importId: "a".repeat(32),
      tableId: id,
      mapping: [{ source: 0, column: "name" }],
      addOptions: true,
    };
    expect(importJobInputSchema.safeParse(input).success).toBe(true);
    expect(
      importJobInputSchema.safeParse({ ...input, importId: "short" }).success,
    ).toBe(false);
    expect(
      importJobInputSchema.safeParse({ ...input, mapping: [] }).success,
    ).toBe(false);
  });

  it("accepts snapshot export and import inputs", () => {
    expect(JOB_KINDS).toContain("export_snapshot");
    expect(JOB_KINDS).toContain("import_snapshot");
    expect(JOB_KINDS).toContain("account_export");
    expect(
      exportSnapshotJobInputSchema.parse({ baseId: id, withData: false })
        .withData,
    ).toBe(false);
    expect(
      importSnapshotJobInputSchema.safeParse({
        snapshotId: "a".repeat(32),
      }).success,
    ).toBe(true);
  });
});

describe("the bounds of a job's input", () => {
  const ok =
    (schema: { safeParse: (v: unknown) => { success: boolean } }) =>
    (input: unknown) =>
      expect(schema.safeParse(input).success).toBe(true);
  const refused =
    (schema: { safeParse: (v: unknown) => { success: boolean } }) =>
    (input: unknown) =>
      expect(schema.safeParse(input).success).toBe(false);

  it("searches an export by a text of one to 200 characters, trimmed", () => {
    expect(
      exportJobInputSchema.parse({ tableId: id, search: "  Ada  " }).search,
    ).toBe("Ada");
    ok(exportJobInputSchema)({
      tableId: id,
      search: "s".repeat(200),
      timeZone: "Europe/Paris",
    });
    refused(exportJobInputSchema)({ tableId: id, search: "   " });
    refused(exportJobInputSchema)({ tableId: id, search: "s".repeat(201) });
    refused(exportJobInputSchema)({ tableId: id, timeZone: "z".repeat(65) });
  });

  it("reads an import's marks, orders and keys within their bounds", () => {
    const input = {
      importId: "a".repeat(32),
      tableId: id,
      mapping: [{ source: 0, column: "name" }],
      addOptions: false,
    };
    for (const extra of [
      { upsertSource: 0 },
      { upsertSource: 199 },
      { decimalMark: "." },
      { decimalMark: "," },
      { dayOrder: "day-first" },
      { dayOrder: "month-first" },
      { created: Array.from({ length: 200 }, (_, n) => `c${String(n)}`) },
      { timeZone: "Europe/Paris" },
      { asOf: "41" },
      { asOf: null },
    ]) {
      ok(importJobInputSchema)({ ...input, ...extra });
    }
    for (const extra of [
      { upsertSource: -1 },
      { upsertSource: 200 },
      { decimalMark: ";" },
      { dayOrder: "year-first" },
      { created: Array.from({ length: 201 }, (_, n) => `c${String(n)}`) },
      { timeZone: "z".repeat(65) },
      { asOf: "" },
      { asOf: "-1" },
      { asOf: 41 },
    ]) {
      refused(importJobInputSchema)({ ...input, ...extra });
    }
  });

  it("names whose archive, which table to copy, and which job", () => {
    ok(accountExportJobInputSchema)({ userId: id });
    refused(accountExportJobInputSchema)({ userId: "ada" });
    expect(
      duplicateJobInputSchema.parse({
        tableId: id,
        name: " Copy ",
        withData: true,
      }),
    ).toEqual({ tableId: id, name: "Copy", withData: true });
    refused(duplicateJobInputSchema)({ tableId: id, name: "Copy" });
    // No name: the copy's own, in the language of whoever asked.
    ok(duplicateJobInputSchema)({ tableId: id, locale: "fr", withData: false });
    refused(duplicateJobInputSchema)({
      tableId: id,
      locale: "xx",
      withData: false,
    });
    ok(jobIdInputSchema)({ jobId: id });
    refused(jobIdInputSchema)({ jobId: "1" });
  });

  it("lists 20 jobs unless asked, from 1 to 50", () => {
    expect(listJobsInputSchema.parse({}).limit).toBe(20);
    for (const limit of [1, 50]) ok(listJobsInputSchema)({ limit });
    for (const limit of [0, 51]) refused(listJobsInputSchema)({ limit });
  });

  it("renames a conversion's options, 200 at most, each named", () => {
    const input = { tableId: id, name: "status" };
    const renames = (count: number, from = "a", to = "b") =>
      Array.from({ length: count }, () => ({ from, to }));
    for (const optionRenames of [
      renames(200),
      renames(1, "x".repeat(80), "y".repeat(80)),
    ]) {
      ok(convertColumnJobInputSchema)({ ...input, optionRenames });
    }
    for (const optionRenames of [
      renames(201),
      renames(1, ""),
      renames(1, "a", ""),
      renames(1, "x".repeat(81)),
      renames(1, "a", "y".repeat(81)),
      [{ from: "a" }],
    ]) {
      refused(convertColumnJobInputSchema)({ ...input, optionRenames });
    }
  });
});

describe("an Airtable base and its token", () => {
  const base = "app" + "A".repeat(14);
  const token = "pat" + "x".repeat(20);

  it("finds the base in its address, or alone", () => {
    expect(airtableBaseId(`https://airtable.com/${base}/tblA/viwB`)).toBe(base);
    expect(airtableBaseId(` ${base} `)).toBe(base);
    expect(airtableBaseId("app" + "A".repeat(13))).toBeUndefined();
    expect(airtableBaseId("app" + "A".repeat(15))).toBeUndefined();
    expect(airtableBaseId("https://airtable.com/")).toBeUndefined();
  });

  it("starts an import from a base it finds and a personal token", () => {
    expect(
      startAirtableImportInputSchema.parse({
        base: ` https://airtable.com/${base}/tblA `,
        token: ` ${token} `,
        name: " Clients ",
      }),
    ).toEqual({
      files: true,
      base: `https://airtable.com/${base}/tblA`,
      token,
      name: "Clients",
    });
    for (const fields of [
      { base: "https://airtable.com/" },
      { base: "   " },
      { base: `${base}${" ".repeat(500)}x` },
      { token: "pat" + "x".repeat(19) },
      { token: "pat" + "x".repeat(201) },
      { token: `key${"x".repeat(20)}` },
      { token: `${token} x` },
      { token: `Bearer ${token}` },
      { token: `pat${"x".repeat(19)}/` },
    ]) {
      expect(
        startAirtableImportInputSchema.safeParse({ base, token, ...fields })
          .success,
      ).toBe(false);
    }
  });

  it("runs on a base's id alone, and a token sealed within its bounds", () => {
    const sealed = { ciphertext: "c".repeat(2_000), nonce: "n".repeat(64) };
    expect(
      importAirtableJobInputSchema.parse({
        airtableBaseId: base,
        token: sealed,
      }),
      // Queued by a version that did not ask, its files come.
    ).toEqual({ airtableBaseId: base, files: true, token: sealed });
    for (const fields of [
      { airtableBaseId: `https://airtable.com/${base}` },
      { airtableBaseId: `${base}/tblA` },
      { airtableBaseId: "app" + "A".repeat(13) },
      { airtableBaseId: "app" + "-".repeat(14) },
      { token: { ...sealed, ciphertext: "" } },
      { token: { ...sealed, ciphertext: "c".repeat(2_001) } },
      { token: { ...sealed, nonce: "" } },
      { token: { ...sealed, nonce: "n".repeat(65) } },
    ]) {
      expect(
        importAirtableJobInputSchema.safeParse({
          airtableBaseId: base,
          ...fields,
        }).success,
      ).toBe(false);
    }
  });
});
