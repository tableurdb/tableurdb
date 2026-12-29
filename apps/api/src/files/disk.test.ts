import { mkdir, mkdtemp, readdir, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { DiskStore } from "./disk.js";
import { readFile } from "./store.js";

const job = "6f7d1c2a-3b4e-4f5a-8b9c-0d1e2f3a4b5c";

/** Every file under a folder, by its path from there. */
async function below(root: string): Promise<string[]> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(root.length + 1))
    .sort();
}

async function store() {
  return new DiskStore(await mkdtemp(join(tmpdir(), "tableurdb-disk-")));
}

describe("disk file store", () => {
  it("writes, reads, lists, and deletes a file with its type", async () => {
    const files = await store();
    const key = `exports/${job}`;
    await files.put(key, Buffer.from("a,b\n1,2\n"), "text/csv");
    const read = await readFile(files, key, 1024);
    expect(read?.bytes.toString()).toBe("a,b\n1,2\n");
    expect(read?.contentType).toBe("text/csv");
    const entries = [];
    for await (const entry of files.list()) entries.push(entry);
    expect(entries).toEqual([
      { key, size: 8, modifiedAt: expect.any(Date) as Date },
    ]);
    await files.delete(key);
    expect(await files.open(key)).toBeUndefined();
    // Deleting twice is not an error.
    await files.delete(key);
  });

  it("leaves no temporary file behind and replaces a file whole", async () => {
    const files = await store();
    const key = "att" + "a".repeat(32);
    await files.put(key, Buffer.from("first"), "text/plain");
    await files.put(key, Buffer.from("second"), "text/plain");
    expect((await readFile(files, key, 1024))?.bytes.toString()).toBe("second");
    const names = await readdir(files.root);
    expect(names.sort()).toEqual([key, `${key}.type`]);
  });

  it("copies a file under another key, with its type, and says when there is none", async () => {
    const files = await store();
    const [from, to] = ["a", "b"].map(
      (letter) => "att" + letter.repeat(32),
    ) as [string, string];
    await files.put(from, Buffer.from("first"), "image/png");
    expect(await files.copy(from, to)).toBe(true);
    // Each is its own from then on.
    await files.put(from, Buffer.from("second"), "text/plain");
    expect(await readFile(files, to, 1024)).toEqual({
      bytes: Buffer.from("first"),
      contentType: "image/png",
    });
    await files.delete(from);
    expect(await files.copy(from, "att" + "c".repeat(32))).toBe(false);
    expect(await below(files.root)).toEqual([to, `${to}.type`]);
    await expect(files.copy("../etc/passwd", from)).rejects.toThrow(
      "Invalid file",
    );
    await expect(files.copy(to, "../x")).rejects.toThrow("Invalid file");
  });

  it("refuses a key that is not one of the application's", async () => {
    const files = await store();
    for (const key of ["../etc/passwd", "exports/../../x", "att", "/abs"]) {
      await expect(
        files.put(key, Buffer.from("x"), "text/plain"),
      ).rejects.toThrow("Invalid file");
    }
  });

  it("skips files it did not write when listing", async () => {
    const files = await store();
    await writeFile(join(files.root, "notes.txt"), "stray");
    const keys: string[] = [];
    for await (const entry of files.list()) keys.push(entry.key);
    expect(keys).toEqual([]);
  });

  it("writes a stream of the announced size, and nothing otherwise", async () => {
    const files = await store();
    const key = `exports/${job}`;
    const stream = (text: string) => Readable.from([Buffer.from(text)]);
    await files.putFile(key, {
      body: stream("a,b\n"),
      size: 4,
      contentType: "text/csv",
    });
    expect(await readFile(files, key, 1024)).toEqual({
      bytes: Buffer.from("a,b\n"),
      contentType: "text/csv",
    });
    const other = "att" + "b".repeat(32);
    for (const size of [3, 5]) {
      await expect(
        files.putFile(other, {
          body: stream("a,b\n"),
          size,
          contentType: "text/plain",
        }),
      ).rejects.toThrow("File size mismatch");
    }
    expect(await files.open(other)).toBeUndefined();
    // Nothing is left behind of the file refused: no temporary file, no type.
    expect(await below(files.root)).toEqual([
      `exports/${job}`,
      `exports/${job}.type`,
    ]);
  });

  it("says a volume with no room left, and leaves nothing of the file", async () => {
    const files = await store();
    const key = "att" + "c".repeat(32);
    const full = Object.assign(new Error("no space left on device, write"), {
      code: "ENOSPC",
    });
    const body = new Readable({
      read() {
        this.destroy(full);
      },
    });
    const failure: unknown = await files
      .putFile(key, { body, size: 4, contentType: "text/plain" })
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect(failure).toMatchObject({
      code: "instance_storage_full",
      status: 507,
      cause: full,
    });
    expect(await below(files.root)).toEqual([]);
    // Another failure keeps what it is.
    const broken = new Readable({
      read() {
        this.destroy(new Error("stream broke"));
      },
    });
    await expect(
      files.putFile(key, { body: broken, size: 4, contentType: "text/plain" }),
    ).rejects.toThrow("stream broke");
    expect(await below(files.root)).toEqual([]);
  });

  it("tidies old temporary files and lone type files only", async () => {
    const files = await store();
    const kept = "att" + "c".repeat(32);
    await files.put(kept, Buffer.from("x"), "text/plain");
    await mkdir(join(files.root, "exports"));
    const stale = [
      join(files.root, `exports/${job}.tmp-abc`),
      join(files.root, `att${"d".repeat(32)}.type`),
    ];
    const fresh = join(files.root, `att${"e".repeat(32)}.tmp-def`);
    for (const path of [...stale, fresh]) await writeFile(path, "x");
    const old = new Date(Date.now() - 3 * 86_400_000);
    for (const path of stale) await utimes(path, old, old);
    await utimes(join(files.root, `${kept}.type`), old, old);
    expect(await files.tidy(new Date(Date.now() - 86_400_000))).toBe(2);
    const names = (await readdir(files.root)).sort();
    expect(names).toEqual(
      [kept, `${kept}.type`, `att${"e".repeat(32)}.tmp-def`, "exports"].sort(),
    );
  });

  it("refuses to read a file over the limit", async () => {
    const files = await store();
    const key = `exports/${job}`;
    await files.put(key, Buffer.alloc(2048), "application/octet-stream");
    await expect(readFile(files, key, 1024)).rejects.toThrow("File too large");
  });

  it("checks that its folder can be written", async () => {
    const files = await store();
    await expect(files.check()).resolves.toBeUndefined();
    const closed = new DiskStore(join(files.root, "file", "below"));
    await writeFile(join(files.root, "file"), "x");
    await expect(closed.check()).rejects.toThrow();
  });

  it("never leaves its folder empty, and counts what keeps it so for nothing", async () => {
    const files = await store();
    await files.check();
    await files.check();
    expect(await readdir(files.root)).toEqual([".keep"]);
    const listed = [];
    for await (const entry of files.list()) listed.push(entry);
    expect(listed).toEqual([]);
    expect(await files.tidy(new Date(Date.now() + 86_400_000))).toBe(0);
    expect(await readdir(files.root)).toEqual([".keep"]);
  });
});
