import { AppError } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import { ImportReport, type Refusal } from "./import-report.js";

const bad = (column: string, value = "x"): Refusal => ({
  column,
  value,
  message: "Invalid value",
});
const row = (line: number, emptyFormulas?: number) => ({
  line,
  cells: [],
  ...(emptyFormulas === undefined ? {} : { emptyFormulas }),
});

describe("what an import reports", () => {
  it("names each cell at fault, and counts their line once", () => {
    const report = new ImportReport();
    report.startBatch([row(2), row(3)]);
    report.refuse(2, bad("Amount"));
    report.refuse(2, bad("Day"));
    report.startBatch([row(4)]);
    report.refuseWrite(4, new AppError("value_duplicate", "Code"));
    const { failed, errors } = report.counts();
    expect(failed).toBe(2);
    expect(
      errors.map(({ line, column, code }) => [line, column, code]),
    ).toEqual([
      [2, "Amount", undefined],
      [2, "Day", undefined],
      [4, "Code", "value_duplicate"],
    ]);
  });

  it("says where it stands at a line, without what comes after it", () => {
    const report = new ImportReport();
    report.startBatch([row(2, 1), row(3), row(4, 2)]);
    report.refuse(2, bad("Amount"));
    report.refuse(4, bad("Amount"));
    expect(report.stateAt(3, 1)).toMatchObject({
      line: 3,
      inserted: 1,
      failed: 1,
      emptyFormulas: 1,
      errors: [{ line: 2 }],
    });
    expect(report.stateAt(4, 1)).toMatchObject({ failed: 2, emptyFormulas: 3 });
  });

  it("goes on from where an import stopped", () => {
    const first = new ImportReport();
    first.startBatch([row(2, 1), row(3)]);
    first.refuse(2, bad("Amount"));
    const second = new ImportReport(first.stateAt(3, 1));
    second.startBatch([row(4, 1)]);
    second.refuse(4, bad("Day"));
    expect(second.counts()).toMatchObject({
      inserted: 1,
      updated: 0,
      failed: 2,
      emptyFormulas: 2,
      errors: [{ line: 2 }, { line: 4 }],
    });
  });

  it("names the lines a later one replaced, unless that one is refused", () => {
    const report = new ImportReport();
    report.startBatch([row(2), row(3), row(4)]);
    report.refuse(4, bad("Code"));
    report.settleKeys([
      { key: "a", said: "a", line: 3, earlier: [2] },
      { key: "b", said: "b", line: 4, earlier: [] },
    ]);
    report.startBatch([row(5), row(6)]);
    report.settleKeys([
      { key: "a", said: "a", line: 5, earlier: [] },
      { key: "b", said: "b", line: 6, earlier: [] },
    ]);
    expect(report.counts()).toMatchObject({
      replaced: 2,
      replacedLines: [
        { line: 2, by: 3, key: "a" },
        { line: 3, by: 5, key: "a" },
      ],
    });
  });

  it("quotes a value the report can be kept with", () => {
    const report = new ImportReport();
    report.startBatch([row(2)]);
    report.refuse(2, bad("Text", "a\0b\ud83d"));
    expect(report.counts().errors[0]?.value).toBe("a\u2400b\ufffd");
  });

  it("gives a batch's refused lines as the file holds them, in its order", () => {
    const report = new ImportReport();
    const cells = (line: number) => ({ line, cells: [`k${String(line)}`] });
    report.startBatch([cells(2), cells(3), cells(4)]);
    // The cells at fault are found first, then what the write refuses.
    report.refuse(4, bad("Qty"));
    report.refuse(4, bad("Day"));
    report.refuse(2, bad("Qty"));
    expect(report.refusedLines()).toEqual([
      { ...cells(2), refusals: [bad("Qty")] },
      { ...cells(4), refusals: [bad("Qty"), bad("Day")] },
    ]);
    expect(report.counts().errors.map(({ line }) => line)).toEqual([2, 4, 4]);
    expect(report.stateAt(4, 1).errors.map(({ line }) => line)).toEqual([
      2, 4, 4,
    ]);
    report.startBatch([cells(5)]);
    expect(report.refusedLines()).toEqual([]);
  });

  it("shows the value another row holds, and none of a refusal about something else", () => {
    const report = new ImportReport(undefined, ({ cells }, label) =>
      label === "Code" ? (cells[0] ?? "") : "",
    );
    report.startBatch([
      { line: 2, cells: ["k".repeat(100)] },
      { line: 3, cells: ["k3"] },
    ]);
    report.refuseWrite(2, new AppError("value_duplicate", "Code"));
    report.refuseWrite(3, new AppError("row_locked", "Code"));
    expect(report.counts().errors).toMatchObject([
      { line: 2, column: "Code", value: "k".repeat(80) },
      { line: 3, column: "Code", value: "" },
    ]);
  });
});
