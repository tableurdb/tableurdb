/**
 * One backup (ADR 0197): the database as pg_dump writes it, each volume's
 * archive, and their SHA-256 sums, in a folder `scripts/restore.sh` puts
 * back. The folder takes its name once it is whole: what stops before its
 * end leaves nothing that passes for a backup.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import {
  access,
  constants,
  mkdir,
  open,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { backupName, type BackupFailure } from "@tableurdb/core";
import { Encrypter } from "age-encryption";

/** The volume of the object store that runs beside the instance. */
const STORE_VOLUME = "rustfs_data";
/** The volumes a backup holds, when the stack has them. */
const BACKUP_VOLUMES = ["files_data", "tls_data", STORE_VOLUME];

/** A command whose output a backup keeps, and the statuses that end it well. */
export type Command = {
  command: string;
  args: readonly string[];
  env?: NodeJS.ProcessEnv;
  endsWell?: readonly number[];
};

export class BackupStopped extends Error {
  constructor(
    readonly failure: BackupFailure,
    options: { cause?: unknown; said?: string } = {},
  ) {
    super(options.said ? `${failure}: ${options.said}` : failure, {
      cause: options.cause,
    });
    this.name = "BackupStopped";
  }
}

type BackupRequest = {
  /** Where backups are kept, one folder each. */
  folder: string;
  /** The stack's name, which each folder starts with. */
  stack: string;
  startedAt: Date;
  dump: Command;
  /** Where the volumes are mounted, each under its name. */
  sources: string;
  /** The age public key each file is encrypted to; null encrypts none. */
  recipient: string | null;
  signal: AbortSignal;
};

const PARTIAL = /^\.(.+)-(\d{8}T\d{6}Z)\.partial$/;

/**
 * Removes what earlier runs left half made, once `tell` has taken when
 * each began: a service that was killed told nobody.
 */
export async function clearPartial(
  folder: string,
  stack: string,
  tell: (startedAt: Date) => Promise<void>,
): Promise<void> {
  for (const name of await readdir(folder)) {
    const [, of, stamp = ""] = PARTIAL.exec(name) ?? [];
    if (of !== stack) continue;
    await tell(
      new Date(
        stamp.replace(
          /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/,
          "$1-$2-$3T$4:$5:$6Z",
        ),
      ),
    );
    await rm(join(folder, name), { recursive: true, force: true });
  }
}

/** Its last lines, where a command says why it stopped. */
const SAID_CHARS = 2_000;

/**
 * Runs a command and hands what it writes to `take`. Both must end well: a
 * dump cut short is a file like any other until someone restores it.
 */
async function run(
  command: Command,
  failure: BackupFailure,
  signal: AbortSignal,
  take: (output: Readable) => Promise<void>,
): Promise<void> {
  const child = spawn(command.command, command.args, {
    env: command.env ?? process.env,
    stdio: ["ignore", "pipe", "pipe"],
    signal,
  });
  let said = "";
  child.stderr.setEncoding("utf8").on("data", (text: string) => {
    said = (said + text).slice(-SAID_CHARS);
  });
  // Killed, it may leave a process of its own that holds these open.
  const letGo = () => {
    child.stdout.destroy();
    child.stderr.destroy();
  };
  signal.addEventListener("abort", letGo);
  const ended = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  const [written, code] = await Promise.allSettled([
    take(child.stdout).catch((error: unknown) => {
      // Nobody reads it any more: left alone, it would wait for ever.
      child.kill();
      throw error;
    }),
    ended,
  ]);
  signal.removeEventListener("abort", letGo);
  if (signal.aborted) throw new BackupStopped("interrupted");
  if (code.status === "rejected") {
    throw new BackupStopped(failure, { cause: code.reason });
  }
  // What could not be written comes first: it is why the command ended.
  if (written.status === "rejected") {
    throw new BackupStopped(roomIsOut(written.reason) ? "room" : "folder", {
      cause: written.reason,
    });
  }
  if (!(command.endsWell ?? [0]).includes(code.value ?? -1)) {
    throw new BackupStopped(failure, { said: said.trim() });
  }
}

function roomIsOut(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "ENOSPC" || code === "EDQUOT";
}

/** What comes in, encrypted to `recipient` as it passes. */
async function encrypted(
  source: Readable,
  recipient: string,
): Promise<Readable> {
  const age = new Encrypter();
  age.addRecipient(recipient);
  const sealed = await age.encrypt(
    Readable.toWeb(source) as unknown as ReadableStream<Uint8Array>,
  );
  return Readable.fromWeb(sealed);
}

/** Writes a stream to a file, on disk before it answers, with its sum. */
async function keep(source: Readable, path: string): Promise<string> {
  const sum = createHash("sha256");
  await pipeline(
    source,
    new Transform({
      transform(chunk: Uint8Array, _encoding, done) {
        sum.update(chunk);
        done(null, chunk);
      },
    }),
    createWriteStream(path, { mode: 0o600, flush: true }),
  );
  return sum.digest("hex");
}

/** A volume's archive, as `scripts/backup.sh` makes it. */
function archive(path: string): Command {
  return {
    command: "tar",
    args: [
      "-C",
      path,
      // What an interrupted restore set aside is no part of the instance.
      "--exclude=./.tableurdb-restore-*",
      // Root's own, at the top of a disk mounted there.
      "--exclude=./lost+found",
      // Room the store keeps for itself, for it alone to read, and makes
      // again as it starts.
      "--exclude=./.rustfs.sys/delete-reserve",
      "--warning=no-file-changed",
      "-czf",
      "-",
      ".",
    ],
    // 1: a file changed as it was read, one sent meanwhile, which the dump
    // made before does not name yet. The next backup keeps it whole.
    endsWell: [0, 1],
  };
}

/** A folder's own entry, on disk: a rename is not, until then. */
async function flushFolder(path: string): Promise<void> {
  const handle = await open(path, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function volumesIn(sources: string): Promise<string[]> {
  const present = new Set(await readdir(sources));
  return BACKUP_VOLUMES.filter((name) => present.has(name));
}

/**
 * Whether the object store is the stack's own. One elsewhere is not in the
 * backup: its service's own means keep its bucket.
 */
export async function holdsStore(sources: string): Promise<boolean> {
  const volumes = await volumesIn(sources).catch((): string[] => []);
  return volumes.includes(STORE_VOLUME);
}

/**
 * Makes a backup. The database goes first: a file sent while the volumes
 * are copied is then one the dump does not name, never one it names and
 * the backup lacks.
 */
export async function makeBackup(
  request: BackupRequest,
): Promise<{ name: string; bytes: number }> {
  const { folder, recipient, signal } = request;
  const name = backupName(request.stack, request.startedAt);
  const partial = join(folder, `.${name}.partial`);
  try {
    await access(folder, constants.W_OK);
    await mkdir(partial, { mode: 0o700 });
  } catch (cause) {
    throw new BackupStopped(roomIsOut(cause) ? "room" : "folder", { cause });
  }
  try {
    const volumes = await volumesIn(request.sources).catch((cause: unknown) => {
      throw new BackupStopped("files", { cause });
    });
    const parts: Array<[string, Command, BackupFailure]> = [
      ["database.dump", request.dump, "database"],
      ...volumes.map((volume): [string, Command, BackupFailure] => [
        `${volume}.tar.gz`,
        archive(join(request.sources, volume)),
        "files",
      ]),
    ];
    const sums: string[] = [];
    let bytes = 0;
    for (const [part, command, failure] of parts) {
      const file = join(partial, recipient ? `${part}.age` : part);
      await run(command, failure, signal, async (output) => {
        const source = recipient ? await encrypted(output, recipient) : output;
        sums.push(`${await keep(source, file)}  ${basename(file)}\n`);
      });
      bytes += (await stat(file)).size;
    }
    await writeFile(join(partial, "SHA256SUMS"), sums.join(""), {
      mode: 0o600,
      flush: true,
    });
    await flushFolder(partial);
    await rename(partial, join(folder, name));
    await flushFolder(folder);
    return { name, bytes };
  } catch (error) {
    await rm(partial, { recursive: true, force: true }).catch(() => undefined);
    if (error instanceof BackupStopped) throw error;
    throw new BackupStopped(roomIsOut(error) ? "room" : "folder", {
      cause: error,
    });
  }
}
