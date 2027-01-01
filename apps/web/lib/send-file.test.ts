import { afterEach, describe, expect, it, vi } from "vitest";
import {
  commentFileUrl,
  fileBody,
  FileRefused,
  formFileUrl,
  filesThatFit,
  refusalOf,
  sendEach,
  sendFile,
  tableFileUrl,
} from "./send-file";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("refusalOf", () => {
  it("names each refusal a form says differently", () => {
    expect(refusalOf(413)).toBe("too_large");
    expect(refusalOf(503)).toBe("busy");
    expect(refusalOf(429)).toBe("too_many");
  });

  it("tells storage that is full, a quota or the volume, by its code", () => {
    expect(refusalOf(413, "base_storage_full")).toBe("full");
    expect(refusalOf(507, "instance_storage_full")).toBe("full");
    expect(refusalOf(507)).toBe("refused");
  });

  it("tells a store that did not answer from uploads that are too many", () => {
    expect(refusalOf(503, "storage_unavailable")).toBe("unavailable");
    expect(refusalOf(503, "uploads_busy")).toBe("busy");
  });

  it("calls anything else a refusal", () => {
    expect(refusalOf(404)).toBe("refused");
    expect(refusalOf(500)).toBe("refused");
  });
});

describe("file addresses", () => {
  it("encodes a form's field and a table's id", () => {
    expect(formFileUrl("tok_en-1", "Pièces jointes")).toBe(
      "/api/shares/tok_en-1/attachments?field=Pi%C3%A8ces%20jointes",
    );
    // One for an answer being corrected names it (ADR 0308).
    expect(formFileUrl("tok_en-1", "papers", "a&b")).toBe(
      "/api/shares/tok_en-1/attachments?field=papers&answer=a%26b",
    );
    expect(tableFileUrl("a/b", "Pièces jointes")).toBe(
      "/api/attachments?tableId=a%2Fb&field=Pi%C3%A8ces%20jointes",
    );
    expect(commentFileUrl("a/b")).toBe(
      "/api/attachments?tableId=a%2Fb&for=comment",
    );
  });
});

describe("sendFile", () => {
  it("sends the file as multipart and keeps the key, name, and size", async () => {
    const fetch = vi.fn(async (_url: string, init: RequestInit) => {
      const body = init.body as FormData;
      const sent = body.get("file") as File;
      return Response.json({
        key: "attAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        filename: sent.name,
        size: sent.size,
        mime: "text/plain",
      });
    });
    vi.stubGlobal("fetch", fetch);
    const sent = await sendFile(
      "/api/shares/t/attachments?field=f",
      new File(["hello"], "note.txt"),
      { "x-share-access": "proof" },
    );
    expect(sent).toEqual({
      key: "attAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      filename: "note.txt",
      size: 5,
    });
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({
      method: "POST",
      headers: { "x-share-access": "proof" },
    });
  });

  it("says the file's name apart, before the file, as it is written", () => {
    const body = fileBody(new File(["made up"], 'Plan "B" %22.txt'));
    expect([...body.keys()]).toEqual(["filename", "file"]);
    expect(body.get("filename")).toBe('Plan "B" %22.txt');
  });

  it("throws the refusal when the server says no", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 413 })),
    );
    await expect(
      sendFile("/api/attachments?tableId=x", new File(["x"], "big.bin")),
    ).rejects.toEqual(new FileRefused("too_large"));
  });

  it("tells a quota of storage from a file too large, by the server's code", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          { error: "full", code: "base_storage_full" },
          { status: 413 },
        ),
      ),
    );
    await expect(
      sendFile("/api/attachments?tableId=x", new File(["x"], "small.bin")),
    ).rejects.toMatchObject({ reason: "full", code: "base_storage_full" });
    expect(refusalOf(413, "account_storage_full")).toBe("full");
    expect(refusalOf(413, "invalid_input")).toBe("too_large");
  });
});

describe("files sent one after the other", () => {
  it("tells of each, and goes on after one that is refused", async () => {
    const told: string[] = [];
    const file = (name: string) => new File(["made up"], name);
    await sendEach(
      [file("a.png"), file("b.exe"), file("c.png")],
      (sent) =>
        sent.name === "b.exe"
          ? Promise.reject(new FileRefused("refused"))
          : Promise.resolve({ key: sent.name, filename: sent.name, size: 7 }),
      {
        sent: (sent) => told.push(sent.key),
        refused: (cause, name) =>
          told.push(`${name}: ${(cause as FileRefused).reason}`),
      },
    );
    expect(told).toEqual(["a.png", "b.exe: refused", "c.png"]);
  });

  it("sends none heavier than the instance takes, and one that weighs as much", async () => {
    const left: string[] = [];
    const told: unknown[] = [];
    await sendEach(
      [new File(["12345"], "five"), new File(["123456"], "six")],
      (file) => {
        left.push(file.name);
        return Promise.resolve({
          key: file.name,
          filename: file.name,
          size: 5,
        });
      },
      {
        sent: (file) => told.push(file.key),
        refused: (cause) => told.push(cause),
      },
      5,
    );
    expect(left).toEqual(["five"]);
    expect(told).toEqual(["five", new FileRefused("too_large", undefined, 5)]);
    expect(told[1]).toMatchObject({ reason: "too_large", most: 5 });
  });
});

describe("filesThatFit", () => {
  const chosen = (count: number) =>
    Array.from({ length: count }, (_, index) => `f${index}`);

  it("takes eleven files on an empty cell", () => {
    expect(filesThatFit(chosen(11), 0, 20)).toEqual({
      fit: chosen(11),
      left: 0,
    });
  });

  it("takes what is left of the room, and counts the rest", () => {
    expect(filesThatFit(chosen(10), 15, 20)).toEqual({
      fit: chosen(5),
      left: 5,
    });
  });

  it("takes none on a full cell", () => {
    expect(filesThatFit(chosen(3), 20, 20)).toEqual({ fit: [], left: 3 });
  });
});
