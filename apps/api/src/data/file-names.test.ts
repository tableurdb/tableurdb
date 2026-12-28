import { describe, expect, it } from "vitest";
import { fileNamer } from "./file-names.js";

describe("the names of an archive's files", () => {
  it("says the row, then the file, in the field's folder when there is one", () => {
    const name = fileNamer();
    expect(name({ title: "Invoice 12", filename: "scan.pdf" })).toBe(
      "Invoice 12 - scan.pdf",
    );
    expect(name({ title: "", filename: "scan.pdf" })).toBe("scan.pdf");
    expect(
      name({ title: "Invoice 12", filename: "scan.pdf" }, "Proof of payment"),
    ).toBe("Proof of payment/Invoice 12 - scan.pdf");
  });

  it("numbers a name already given, whatever its case", () => {
    const name = fileNamer();
    expect(
      ["scan.pdf", "Scan.PDF", "scan.pdf", "notes"].map((filename) =>
        name({ title: "A", filename }),
      ),
    ).toEqual([
      "A - scan.pdf",
      "A - Scan (2).PDF",
      "A - scan (3).pdf",
      "A - notes",
    ]);
  });

  it("is no path, whatever a row, a field or a file is called", () => {
    const name = fileNamer();
    const given = [
      name({ title: "../../etc", filename: "../passwd" }, ".."),
      name({ title: "a/b\\c:d", filename: "x|y?.txt" }, "in/out"),
      name({ title: "...", filename: ".." }),
      name({ title: " . ", filename: ".profile" }, "Name. "),
      name({ title: "line\nbreak\u202E", filename: "a\u0000b.txt" }),
    ];
    for (const entry of given) {
      const parts = entry.split("/");
      expect(parts.length, entry).toBeLessThanOrEqual(2);
      for (const part of parts) {
        expect(part, entry).toMatch(
          /^[^.\s\\/:*?"<>|\p{Cc}\p{Cf}][^\\/:*?"<>|\p{Cc}\u202E]*$/u,
        );
        expect(part, entry).not.toMatch(/[.\s]$/);
      }
    }
  });

  it("keeps a long name short, and never half a character", () => {
    const entry = fileNamer()({
      title: "😀".repeat(100),
      filename: `${"b".repeat(400)}.jpeg`,
    });
    expect(entry.length).toBeLessThanOrEqual(80 + 3 + 200);
    expect(entry.endsWith(".jpeg")).toBe(true);
    expect(() => encodeURIComponent(entry)).not.toThrow();
  });
});
