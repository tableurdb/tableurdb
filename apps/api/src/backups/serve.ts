/**
 * `tableurdb backups serve`: the backup service, as the stack starts it
 * (docker/compose.yml) and as an install without a container does
 * (systemd/tableurdb-backup.service). What it needs comes from its
 * environment: the instance's database, for what they say to each other,
 * and, away from a local socket, the password of the role that reads
 * everything, which the application is not given.
 */
import { writeFileSync } from "node:fs";
import { isAgeRecipient } from "@tableurdb/core";
import { createDb } from "@tableurdb/db";
import {
  assertDatabaseFiles,
  databaseAddress,
  secretFromEnv,
  SettingRefused,
} from "../env.js";
import type { Command } from "./make.js";
import { BackupService, type ServiceOptions } from "./service.js";

/** Reads every table and changes none (`scripts/database-dump.sh`). */
const BACKUP_ROLE = "tableurdb_backup";

/**
 * A postgres URL the parser takes: `user@/database` is what the guide
 * writes for a socket, and the URL parser refuses it.
 */
function addressUrl(address: string): URL {
  if (URL.canParse(address)) return new URL(address);
  return new URL(
    address.replace(
      /^(postgres(?:ql)?:\/\/(?:[^@/?#]*@)?)(\/)/,
      "$1localhost$2",
    ),
  );
}

/**
 * The Unix socket a local PostgreSQL is reached by, when the address names
 * one (`host=/var/run/postgresql`). Peer authentication then knows the
 * account, and no password is asked.
 */
export function localSocket(address: string): string | undefined {
  const host = addressUrl(address).searchParams.get("host") ?? "";
  return host.startsWith("/") ? host : undefined;
}

/** As the driver reads it: a `%` that encodes nothing is itself. */
function databaseNamed(url: URL): string {
  return decodeURIComponent(
    url.pathname.slice(1).replace(/%(?![0-9a-f]{2})/gi, "%25"),
  );
}

/**
 * pg_dump, told where the database is by its environment: an argument is
 * read by whoever lists the processes. Without a password, the socket
 * already said who asks.
 */
export function dumpCommand(address: string, password?: string): Command {
  const url = addressUrl(address);
  const option = (name: string) => url.searchParams.get(name) ?? undefined;
  const socket = localSocket(address);
  return {
    command: "pg_dump",
    // Never the superuser's rights, with which it would run what someone
    // put in its way; a subscription is the cluster's, not the instance's.
    args: ["--format=custom", "--no-subscriptions", "--no-password"],
    env: {
      PATH: process.env.PATH,
      PGHOST: socket ?? url.hostname,
      PGPORT: url.port || "5432",
      PGDATABASE: databaseNamed(url),
      PGUSER: BACKUP_ROLE,
      ...(password ? { PGPASSWORD: password } : {}),
      PGSSLMODE: option("sslmode"),
      PGSSLROOTCERT: option("sslrootcert"),
      PGAPPNAME: "tableurdb-backups",
      PGCONNECT_TIMEOUT: "30",
    },
  };
}

/** What the service's environment fixes, over what Administration sets. */
export function fixedSettings(
  source: NodeJS.ProcessEnv,
): Pick<ServiceOptions, "fixedRecipient" | "fixedKeepDays"> {
  const recipient = source.BACKUP_AGE_RECIPIENT?.trim();
  if (recipient && !isAgeRecipient(recipient)) {
    throw new SettingRefused(
      "BACKUP_AGE_RECIPIENT must be an age public key (age1…)",
    );
  }
  const days = source.BACKUP_KEEP_DAYS?.trim();
  if (days && !/^[1-9]\d{0,2}$/.test(days)) {
    throw new SettingRefused(
      "BACKUP_KEEP_DAYS must be a number of days, 1 to 999",
    );
  }
  return {
    fixedRecipient: recipient ? recipient : null,
    fixedKeepDays: days ? Number(days) : null,
  };
}

/** One JSON object a line, as the application's own log. */
function write(level: number, message: string, error?: unknown): void {
  process.stdout.write(
    `${JSON.stringify({
      level,
      time: Date.now(),
      component: "backups",
      ...(error instanceof Error ? { err: errorSaid(error) } : {}),
      msg: message,
    })}\n`,
  );
}

/** What went wrong, down to what the system said: why is read here alone. */
export function errorSaid({ message, stack, cause }: Error): object {
  return {
    message,
    stack,
    ...(cause instanceof Error ? { cause: cause.message } : {}),
  };
}

/**
 * Leaves a file dated of the last time the instance was told the service
 * is there: the container's health is read from it, where asking a
 * process that serves nothing would start another one every few seconds.
 * A file that cannot be written leaves the container unhealthy and the
 * service at work; its log says so once.
 */
export function heardIn(
  file: string | undefined,
  said: (message: string, error: unknown) => void,
): (() => void) | undefined {
  if (!file) return undefined;
  let failed = false;
  return () => {
    try {
      writeFileSync(file, "");
      failed = false;
    } catch (error) {
      if (!failed) said("the sign of life could not be written", error);
      failed = true;
    }
  };
}

export async function serveBackups(source: NodeJS.ProcessEnv): Promise<number> {
  const address = databaseAddress(source);
  if (!address) throw new SettingRefused("DATABASE_URL is required");
  assertDatabaseFiles(address);
  const stack = source.BACKUP_STACK;
  if (!stack) throw new SettingRefused("BACKUP_STACK is required");
  let password: string | undefined;
  try {
    password = secretFromEnv(source, "BACKUP_DATABASE_PASSWORD");
  } catch (error) {
    // The service stays up without it, for Administration to say why no
    // backup is made.
    write(50, "the backup role's password could not be read", error);
  }
  const { db, close } = createDb(address, { max: 2 });
  const dump = password
    ? dumpCommand(address, password)
    : localSocket(address)
      ? dumpCommand(address)
      : null;
  const service = new BackupService({
    db,
    folder: source.BACKUP_FOLDER || "/backups",
    sources: source.BACKUP_SOURCES || "/source",
    stack,
    dump,
    filesInStore: source.STORAGE_DRIVER === "s3",
    ...fixedSettings(source),
    heard: heardIn(source.BACKUP_HEARD_FILE, (message, error) => {
      write(50, message, error);
    }),
    log: {
      info: (message) => {
        write(30, message);
      },
      error: (message, error) => {
        write(50, message, error);
      },
    },
  });
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.once(signal, () => {
      service.stop();
    });
  }
  write(30, "the backup service is up");
  try {
    await service.run();
  } finally {
    await close();
  }
  return 0;
}
