import { describe, expect, it } from "vitest";
import {
  attachmentFrameHeaders,
  attachmentResponseMode,
  cleanFilename,
  contentDisposition,
  filenameOf,
} from "./attachments.js";

describe("attachment names", () => {
  it("keeps a printable base name and encodes it for the header", () => {
    expect(cleanFilename("../../etc/passwd")).toBe("passwd");
    expect(cleanFilename('C:\\photos\\vacances "été".jpg')).toBe(
      "vacances été.jpg",
    );
    expect(contentDisposition("été.png", true)).toBe(
      `inline; filename="_t_.png"; filename*=UTF-8''%C3%A9t%C3%A9.png`,
    );
  });

  it("takes out of a name the marks that turn round how it is read", () => {
    expect(cleanFilename("Annual\u202Efdp.txt")).toBe("Annualfdp.txt");
    expect(cleanFilename("\u2066Minutes\u2069.pdf")).toBe("Minutes.pdf");
    // What joins the parts of a sign, or marks a word, stays.
    expect(cleanFilename("\u{1F468}\u200D\u{1F33E}.png")).toBe(
      "\u{1F468}\u200D\u{1F33E}.png",
    );
  });

  it("keeps the extension of a name too long, and no half of a character", () => {
    const long = cleanFilename(`${"a".repeat(300)}.pdf`);
    expect(long).toHaveLength(200);
    expect(long).toMatch(/a\.pdf$/);
    expect(cleanFilename(`${"a".repeat(195)}\u{1F389}.docx`)).toBe(
      `${"a".repeat(195)}.docx`,
    );
    expect(cleanFilename("b".repeat(300))).toBe("b".repeat(200));
  });

  it("encodes what the header's grammar keeps for itself", () => {
    expect(contentDisposition("L'été (1).csv", false)).toBe(
      `attachment; filename="L'_t_ (1).csv"; filename*=UTF-8''L%27%C3%A9t%C3%A9%20%281%29.csv`,
    );
  });

  it("keeps the whole of a name someone gave, not what follows its slash", () => {
    expect(filenameOf("Sales 2025/2026")).toBe("Sales 2025-2026");
    expect(filenameOf("Visits 10:30 | north\\south")).toBe(
      "Visits 10-30 - north-south",
    );
    expect(filenameOf('Orders "new" <été>')).toBe("Orders new été");
    expect(filenameOf("../../etc/passwd")).toBe("..-..-etc-passwd");
    expect(filenameOf("?*")).toBe("file");
  });

  it("falls back to a neutral name and forces downloads for unsafe types", () => {
    expect(cleanFilename("\u0000\u0007")).toBe("file");
    expect(cleanFilename(undefined)).toBe("file");
    expect(contentDisposition("page.html", false)).toMatch(/^attachment; /);
  });
});

describe("attachment framing", () => {
  it("allows same-origin framing for an inline PDF only", () => {
    const frame = attachmentFrameHeaders("application/pdf", true);
    expect(frame?.frameOptions).toBe("SAMEORIGIN");
    expect(frame?.csp).toContain("frame-ancestors 'self'");
    expect(attachmentFrameHeaders("APPLICATION/PDF", true)?.frameOptions).toBe(
      "SAMEORIGIN",
    );
  });

  it("keeps clickjacking denial for images and forced downloads", () => {
    expect(attachmentFrameHeaders("image/png", true)).toBeNull();
    expect(attachmentFrameHeaders("application/pdf", false)).toBeNull();
  });
});

describe("attachment response mode", () => {
  it("serves accepted types inline and forces download when asked", () => {
    expect(attachmentResponseMode("text/plain", {})).toMatchObject({
      inline: true,
      contentType: "text/plain",
      frame: null,
    });
    expect(attachmentResponseMode("application/pdf", {})).toMatchObject({
      inline: true,
      contentType: "application/pdf",
    });
    expect(
      attachmentResponseMode("application/pdf", {}).frame?.frameOptions,
    ).toBe("SAMEORIGIN");
    expect(
      attachmentResponseMode("application/pdf", { forceDownload: true }),
    ).toMatchObject({
      inline: false,
      contentType: "application/pdf",
      frame: null,
    });
    expect(
      attachmentResponseMode("application/octet-stream", {}),
    ).toMatchObject({
      inline: false,
      contentType: "application/octet-stream",
      frame: null,
    });
  });
});
