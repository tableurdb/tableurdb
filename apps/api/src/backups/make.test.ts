import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  Decrypter,
  generateHybridIdentity,
  generateX25519Identity,
  identityToRecipient,
} from "age-encryption";
import { isAgeRecipient } from "@tableurdb/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  clearPartial,
  holdsStore,
  makeBackup,
  type BackupStopped,
  type Command,
} from "./make.js";

const run = promisify(execFile);
const startedAt = new Date("2026-12-12T02:00:00Z");
const name = "grid-20261212T020000Z";

/** A command of the shell in pg_dump's place. */
const shell = (script: string): Command => ({
  command: "sh",
  args: ["-c", script],
});

describe("a backup", () => {
  let root: string;
  let folder: string;
  let sources: string;
  let stop: AbortController;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "tableurdb-backup-"));
    folder = join(root, "backups");
    sources = join(root, "source");
    stop = new AbortController();
    await mkdir(folder);
    for (const volume of ["files_data", "tls_data", "something_else"]) {
      await mkdir(join(sources, volume), { recursive: true });
      await writeFile(join(sources, volume, "one"), `${volume}, one`);
    }
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const make = (
    dump: Command,
    options: { recipient?: string; folder?: string; sources?: string } = {},
  ) =>
    makeBackup({
      folder,
      stack: "grid",
      startedAt,
      dump,
      sources,
      recipient: null,
      signal: stop.signal,
      ...options,
    });

  /** Why it stopped, and what it left: never anything. */
  const stopped = async (making: Promise<unknown>) => {
    const error = await making.then(
      () => undefined,
      (cause: unknown) => cause as BackupStopped,
    );
    expect(error?.name).toBe("BackupStopped");
    return error;
  };

  it("holds the dump, each volume, and their sums, for its owner alone", async () => {
    const made = await make(shell("printf 'the dump'"));
    expect(await readdir(folder)).toEqual([name]);
    const path = join(folder, name);
    expect((await readdir(path)).sort()).toEqual([
      "SHA256SUMS",
      "database.dump",
      "files_data.tar.gz",
      "tls_data.tar.gz",
    ]);
    expect((await stat(path)).mode & 0o777).toBe(0o700);
    let bytes = 0;
    const sums: string[] = [];
    for (const part of [
      "database.dump",
      "files_data.tar.gz",
      "tls_data.tar.gz",
    ]) {
      const kept = await readFile(join(path, part));
      bytes += kept.length;
      sums.push(
        `${createHash("sha256").update(kept).digest("hex")}  ${part}\n`,
      );
      expect((await stat(join(path, part))).mode & 0o777).toBe(0o600);
    }
    expect(await readFile(join(path, "SHA256SUMS"), "utf8")).toBe(
      sums.join(""),
    );
    expect(made).toEqual({ name, bytes });
    expect(await readFile(join(path, "database.dump"), "utf8")).toBe(
      "the dump",
    );
    const { stdout } = await run("tar", [
      "-xzOf",
      join(path, "files_data.tar.gz"),
      "./one",
    ]);
    expect(stdout).toBe("files_data, one");
  });

  it("leaves out what a restore set aside, and takes a store's volume", async () => {
    expect(await holdsStore(sources)).toBe(false);
    await mkdir(join(sources, "files_data", ".tableurdb-restore-old"));
    await mkdir(join(sources, "rustfs_data"));
    expect(await holdsStore(sources)).toBe(true);
    await make(shell("true"));
    const { stdout } = await run("tar", [
      "-tzf",
      join(folder, name, "files_data.tar.gz"),
    ]);
    expect(stdout.trim().split("\n").sort()).toEqual(["./", "./one"]);
    expect(await readdir(join(folder, name))).toContain("rustfs_data.tar.gz");
  });

  it("leaves out the room a store keeps for itself, which it alone reads", async () => {
    const own = join(sources, "rustfs_data", ".rustfs.sys");
    await mkdir(own, { recursive: true });
    await writeFile(join(own, "format.json"), "{}");
    await writeFile(join(own, "delete-reserve"), "room", { mode: 0o000 });
    await make(shell("true"));
    const { stdout } = await run("tar", [
      "-tzf",
      join(folder, name, "rustfs_data.tar.gz"),
    ]);
    expect(stdout.trim().split("\n").sort()).toEqual([
      "./",
      "./.rustfs.sys/",
      "./.rustfs.sys/format.json",
    ]);
  });

  it("stops on any other file it may not read", async () => {
    await writeFile(join(sources, "files_data", "closed"), "a file", {
      mode: 0o000,
    });
    const error = await stopped(make(shell("true")));
    expect(error?.failure).toBe("files");
    expect(await readdir(folder)).toEqual([]);
  });

  it.each([
    ["the kind age makes today", generateHybridIdentity],
    // eslint-disable-next-line @typescript-eslint/no-deprecated -- the keys operators hold already
    ["the kind it made before", generateX25519Identity],
  ])(
    "is encrypted to a key of %s, each file under its .age name",
    async (_, generate) => {
      const identity = await generate();
      const recipient = await identityToRecipient(identity);
      expect(isAgeRecipient(recipient)).toBe(true);
      await make(shell("printf 'the dump'"), { recipient });
      const path = join(folder, name);
      expect((await readdir(path)).sort()).toEqual([
        "SHA256SUMS",
        "database.dump.age",
        "files_data.tar.gz.age",
        "tls_data.tar.gz.age",
      ]);
      const kept = await readFile(join(path, "database.dump.age"));
      expect(kept.includes("the dump")).toBe(false);
      const age = new Decrypter();
      age.addIdentity(identity);
      expect(await age.decrypt(kept, "text")).toBe("the dump");
      expect(await readFile(join(path, "SHA256SUMS"), "utf8")).toContain(
        `${createHash("sha256").update(kept).digest("hex")}  database.dump.age\n`,
      );
    },
  );

  it("leaves nothing when the database is not read to its end, and says what was said", async () => {
    const error = await stopped(
      make(shell("printf 'half'; echo 'the server went away' >&2; exit 1")),
    );
    expect(error?.failure).toBe("database");
    expect(error?.message).toBe("database: the server went away");
    expect(await readdir(folder)).toEqual([]);
    const absent = await stopped(
      make({ command: join(root, "no-such-command"), args: [] }),
    );
    expect(absent?.failure).toBe("database");
    expect(await readdir(folder)).toEqual([]);
  });

  it("leaves nothing when a volume is not there, or its folder cannot be written", async () => {
    const files = await stopped(
      make(shell("true"), { sources: join(root, "nowhere") }),
    );
    expect(files?.failure).toBe("files");
    const away = await stopped(
      make(shell("true"), { folder: join(root, "nowhere") }),
    );
    expect(away?.failure).toBe("folder");
    expect(await readdir(folder)).toEqual([]);
  });

  it("stops with the service, whatever the dump is doing", async () => {
    const making = make(shell("printf 'half'; sleep 60"));
    setTimeout(() => {
      stop.abort();
    }, 50);
    expect((await stopped(making))?.failure).toBe("interrupted");
    expect(await readdir(folder)).toEqual([]);
  });

  it("tells of what a killed run left, then removes it, and nothing else", async () => {
    const left = [`.${name}.partial`, ".other-20261212T020000Z.partial", name];
    for (const each of left) await mkdir(join(folder, each));
    const told: Date[] = [];
    await clearPartial(folder, "grid", (at) => {
      told.push(at);
      return Promise.resolve();
    });
    expect(told).toEqual([startedAt]);
    expect((await readdir(folder)).sort()).toEqual(left.slice(1).sort());
    // Not told, it stays for the next start to tell.
    await expect(
      clearPartial(folder, "other", () => Promise.reject(new Error("away"))),
    ).rejects.toThrow("away");
    expect(await readdir(folder)).toContain(left[1]);
  });
});
