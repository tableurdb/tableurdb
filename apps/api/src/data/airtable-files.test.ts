import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AirtableFile, AppError } from "@tableurdb/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { downloadOutbound } from "../outbound/index.js";
import { airtableFiles } from "./airtable-files.js";

const file = (id: string, more: Partial<AirtableFile> = {}): AirtableFile => ({
  id,
  name: `${id}.png`,
  url: `https://files.example.org/${id}`,
  tableId: "tblA",
  recordId: "recA",
  heldBy: new Map([["t1", [{ table: "Places", field: "Photos" }]]]),
  ...more,
});

const unreadable = (code: string) =>
  new AppError("download_unreadable", {
    cause: Object.assign(new Error("lost"), { code }),
  });

/**
 * Files served by address, a code for how one fails there, `HALF` for one
 * that stops on its way. No answer comes from any other address.
 */
const HALF = "HALF";
async function reading(
  files: AirtableFile[],
  served: Record<string, string>,
  addresses: () => Promise<Map<string, string>> = () =>
    Promise.resolve(new Map()),
) {
  const folder = await mkdtemp(join(tmpdir(), "airtable-files-"));
  const asked: string[] = [];
  const times: number[] = [];
  const left: string[] = [];
  const causes: unknown[] = [];
  const pauses: number[] = [];
  const download = (async ({ url, path, maxBytes, timeoutMs }) => {
    asked.push(url);
    times.push(timeoutMs);
    const body = served[url] ?? "ECONNRESET";
    if (/^(E|HTTP_)/.test(body)) throw unreadable(body);
    await writeFile(path, body);
    if (body === HALF) throw unreadable("ETIMEDOUT");
    if (body.length > maxBytes) throw new AppError("download_too_large");
    return {
      url,
      size: body.length,
      contentType: undefined,
      filename: undefined,
    };
  }) as typeof downloadOutbound;
  const { read, refused } = airtableFiles({
    files: new Map(files.map((item) => [item.id, item])),
    addresses,
    folder,
    onLeft: ({ table, field }, note, name) =>
      left.push(`${table}.${field} ${name}:${note}`),
    onUnread: (error) => causes.push(error),
    pause: (ms) => {
      pauses.push(ms);
      vi.setSystemTime(Date.now() + ms);
      return Promise.resolve();
    },
    download,
  });
  return {
    read: (id: string, maxBytes: number, table = "t1") =>
      read(id, maxBytes, table),
    refused: (id: string, why: "refused" | "no_room", table = "t1") =>
      refused(id, why, table),
    folder,
    asked,
    times,
    left,
    causes,
    pauses,
  };
}

describe("the files of an Airtable base", () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ["Date"] }));
  afterEach(() => vi.useRealTimers());

  it("come to the folder, and go from it once stored", async () => {
    const { read, folder, left } = await reading([file("att1")], {
      "https://files.example.org/att1": "one",
    });
    const got = await read("att1", 100);
    if (!got || Buffer.isBuffer(got)) throw new Error("no local file");
    expect(await readFile(got.path, "utf8")).toBe("one");
    expect(got.size).toBe(3);
    await got.remove();
    expect(await readdir(folder)).toEqual([]);
    expect(left).toEqual([]);
    expect(await read("attUnknown", 100)).toBeUndefined();
  });

  it("are read at a new address once the first has ended, asked once for a record", async () => {
    let renewals = 0;
    const { read, asked, left } = await reading(
      [file("att1"), file("att2"), file("att3")],
      {
        "https://files.example.org/new1": "one",
        "https://files.example.org/new2": "two",
        "https://files.example.org/new3": "six",
      },
      () => {
        renewals += 1;
        return Promise.resolve(
          new Map([
            ["att1", "https://files.example.org/new1"],
            ["att2", "https://files.example.org/new2"],
            ["att3", "https://files.example.org/new3"],
          ]),
        );
      },
    );
    // Two read at the same time, as the import does, then one after them.
    const both = await Promise.all([read("att1", 100), read("att2", 100)]);
    expect(both).toMatchObject([{ size: 3 }, { size: 3 }]);
    expect(await read("att3", 100)).toMatchObject({ size: 3 });
    expect(renewals).toBe(1);
    expect(asked).not.toContain("https://files.example.org/att3");
    expect(left).toEqual([]);
  });

  it("are given the time their weight asks for, over what a file read from a link has", async () => {
    const { read, times } = await reading(
      [file("att1", { size: 3 * 1024 * 1024 }), file("att2")],
      {
        "https://files.example.org/att1": "one",
        "https://files.example.org/att2": "two",
      },
    );
    await read("att1", 10 * 1024 * 1024);
    // Of an unknown weight, the time of the heaviest it may be.
    await read("att2", 10 * 1024 * 1024);
    expect(times).toEqual([123_000, 130_000]);
  });

  it("are left, and named, when they do not come", async () => {
    const { read, folder, asked, left } = await reading(
      [file("gone"), file("heavy", { size: 200 }), file("liar", { size: 1 })],
      { "https://files.example.org/liar": "x".repeat(200) },
      () => Promise.reject(new AppError("airtable_base_not_found")),
    );
    expect(await read("gone", 100)).toBeUndefined();
    expect(await read("gone", 100)).toBeUndefined();
    expect(await read("heavy", 100)).toBeUndefined();
    expect(await read("liar", 100)).toBeUndefined();
    // Said too heavy, a file is not asked for.
    expect(asked).not.toContain("https://files.example.org/heavy");
    expect(left).toEqual([
      "Places.Photos gone.png:files_unread",
      "Places.Photos gone.png:files_unread",
      "Places.Photos heavy.png:files_too_large",
      "Places.Photos liar.png:files_too_large",
    ]);
    expect(await readdir(folder)).toEqual([]);
  });

  it("say why one was not read, once for each cause", async () => {
    const { read, causes } = await reading(
      [file("att1"), file("att2"), file("att3"), file("att4")],
      {
        "https://files.example.org/att3": "HTTP_403",
        "https://files.example.org/att4": "HTTP_503",
      },
    );
    for (const id of ["att1", "att2", "att3", "att4"]) await read(id, 100);
    expect(causes).toMatchObject([
      { code: "download_unreadable", cause: { code: "ECONNRESET" } },
      { cause: { code: "HTTP_403" } },
      { cause: { code: "HTTP_503" } },
    ]);
  });

  it("are left for each field of the table that loses them, and for no other", async () => {
    const shared = file("att1", {
      heldBy: new Map([
        [
          "t1",
          [
            { table: "Places", field: "Photos" },
            { table: "Places", field: "Cover" },
          ],
        ],
        ["t2", [{ table: "Visits", field: "Seen" }]],
      ]),
    });
    const { read, refused, left } = await reading([shared], {
      "https://files.example.org/att1": "one",
    });
    expect(await read("att1", 100, "t1")).toBeDefined();
    expect(await read("att1", 100, "t2")).toBeDefined();
    refused("att1", "no_room", "t2");
    expect(left).toEqual(["Visits.Seen att1.png:files_no_room"]);
    refused("att1", "refused", "t1");
    expect(left.slice(1)).toEqual([
      "Places.Photos att1.png:files_refused",
      "Places.Cover att1.png:files_refused",
    ]);
  });

  it("are no longer asked for once none has come for five minutes", async () => {
    const all = Array.from({ length: 1_000 }, (_, n) =>
      file(`att${String(n)}`),
    );
    let renewals = 0;
    const { read, asked, left, pauses } = await reading(all, {}, () => {
      renewals += 1;
      return Promise.reject(new AppError("airtable_failed"));
    });
    for (const { id } of all) expect(await read(id, 100)).toBeUndefined();
    expect(left).toHaveLength(1_000);
    // Twenty files, then the last of them every fifteen seconds.
    expect(pauses).toEqual(Array.from({ length: 20 }, () => 15_000));
    expect(asked).toHaveLength(2 * (19 + 21));
    expect(renewals).toBe(19 + 21);
  });

  it.each([
    ["are gone", "HTTP_404", 30, 0],
    ["stop on their way", HALF, 30, 0],
    // No answer comes for these, but one comes between them.
    ["do not answer, here and there", "ECONNRESET", 90, 3],
  ])(
    "are lost alone when they %s, and the others are read without a wait",
    async (_, fails, among, every) => {
      const all = Array.from({ length: 120 }, (_item, n) =>
        file(`att${String(n)}`),
      );
      const dead = (n: number) => n < among && (every === 0 || n % every > 0);
      const { read, left, pauses } = await reading(
        all,
        Object.fromEntries(
          all.map(({ url }, n) => [url, dead(n) ? fails : "one"]),
        ),
      );
      // Each takes a while, as a heavy one does.
      for (const { id } of all) {
        vi.setSystemTime(Date.now() + 120_000);
        await read(id, 100);
      }
      expect(left).toHaveLength(all.filter((_item, n) => dead(n)).length);
      expect(pauses).toEqual([]);
    },
  );

  it.each(["ECONNRESET", "HTTP_429", "HTTP_503"])(
    "are waited for when where they are does not serve: %s",
    async (fails) => {
      const all = Array.from({ length: 30 }, (_, n) => file(`att${String(n)}`));
      const { read, left, pauses } = await reading(
        all,
        Object.fromEntries(all.map(({ url }) => [url, fails])),
      );
      for (const { id } of all) await read(id, 100);
      expect(pauses).toHaveLength(20);
      expect(left).toHaveLength(30);
    },
  );

  it("are all read after a cut of a minute, but those met as it began", async () => {
    const all = Array.from({ length: 100 }, (_, n) => file(`att${String(n)}`));
    const served: Record<string, string> = {};
    const { read, left, pauses } = await reading(all, served);
    for (const { id, url } of all) {
      if (id === "att19") {
        // The network is back while the twentieth waits.
        const back = Date.now() + 60_000;
        Object.defineProperty(served, url, {
          get: () => (Date.now() >= back ? "one" : undefined),
        });
      } else if (Number(id.slice(3)) > 19) served[url] = "one";
      await read(id, 100);
    }
    expect(pauses).toHaveLength(4);
    expect(left).toHaveLength(19);
  });

  it("stop being waited for when the import stops", async () => {
    const files = Array.from({ length: 20 }, (_, n) => file(`att${String(n)}`));
    const { read } = airtableFiles({
      files: new Map(files.map((item) => [item.id, item])),
      addresses: () => Promise.resolve(new Map()),
      folder: tmpdir(),
      onLeft: () => undefined,
      onUnread: () => undefined,
      pause: () => Promise.reject(new Error("stopped")),
      download: () => Promise.reject(new AppError("download_unreadable")),
    });
    for (const { id } of files.slice(1)) await read(id, 100, "t1");
    await expect(read("att0", 100, "t1")).rejects.toThrow("stopped");
  });

  it("are asked for by the outbound service's rules, never at a private address", async () => {
    const causes: unknown[] = [];
    const left: string[] = [];
    const { read } = airtableFiles({
      files: new Map([["att1", file("att1", { url: "https://10.0.0.7/a" })]]),
      addresses: () => Promise.resolve(new Map()),
      folder: await mkdtemp(join(tmpdir(), "airtable-files-")),
      onLeft: (_place, note) => left.push(note),
      onUnread: (error) => causes.push(error),
      pause: () => Promise.resolve(),
    });
    expect(await read("att1", 100, "t1")).toBeUndefined();
    expect(left).toEqual(["files_unread"]);
    expect(causes).toMatchObject([{ code: "invalid_outbound_target" }]);
  });

  it("are not read once a quota had no room for one as large", async () => {
    const { read, refused, asked, left } = await reading(
      [
        file("full", { size: 50 }),
        file("larger", { size: 60 }),
        file("small", { size: 3 }),
        file("script", { size: 3 }),
      ],
      {
        "https://files.example.org/full": "x".repeat(50),
        "https://files.example.org/small": "abc",
        "https://files.example.org/script": "abc",
      },
    );
    await read("full", 100);
    refused("full", "no_room");
    expect(await read("larger", 100)).toBeUndefined();
    expect(asked).toEqual(["https://files.example.org/full"]);
    expect(await read("small", 100)).toMatchObject({ size: 3 });
    refused("script", "refused");
    expect(left).toEqual([
      "Places.Photos full.png:files_no_room",
      "Places.Photos larger.png:files_no_room",
      "Places.Photos script.png:files_refused",
    ]);
  });
});
