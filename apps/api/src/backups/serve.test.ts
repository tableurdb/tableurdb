import { mkdtemp, rm, stat, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { BackupStopped } from "./make.js";
import {
  dumpCommand,
  errorSaid,
  fixedSettings,
  heardIn,
  localSocket,
  serveBackups,
} from "./serve.js";

const recipient =
  "age1ql3z7hjy54pw3hyww5ayyfg7zqgvc7w3j2elw8zmrj2kg5sfn9aqmcac8p";

describe("the backup service's environment", () => {
  it("gives pg_dump the database and the role by its environment alone", () => {
    const { command, args, env } = dumpCommand(
      "postgres://tableurdb_app:secret@db:5433/my%20grid?sslmode=verify-full&sslrootcert=/certs/ca.crt",
      "its own",
    );
    expect(command).toBe("pg_dump");
    expect(args.join(" ")).not.toMatch(/secret|its own|db/);
    expect(env).toMatchObject({
      PGHOST: "db",
      PGPORT: "5433",
      PGDATABASE: "my grid",
      PGUSER: "tableurdb_backup",
      PGPASSWORD: "its own",
      PGSSLMODE: "verify-full",
      PGSSLROOTCERT: "/certs/ca.crt",
    });
    // Nothing else of the service's own environment goes with it.
    expect(env).not.toHaveProperty("DATABASE_URL");
    expect(dumpCommand("postgres://u@db/grid", "x").env?.PGPORT).toBe("5432");
  });

  it.each(["50%", "a%b", "a/b:c", "Grille é"])(
    "dumps the database %s, named as the stack writes it in the address",
    (name) => {
      const address = `postgres://tableurdb_app@db:5432/${name}?sslmode=verify-full`;
      expect(dumpCommand(address, "x").env?.PGDATABASE).toBe(name);
    },
  );

  it("dumps through a local socket without a password, as the backup role", () => {
    const address =
      "postgres://tableurdb_backup@/tableurdb?host=/var/run/postgresql";
    expect(localSocket(address)).toBe("/var/run/postgresql");
    expect(localSocket("postgres://tableurdb_app@db/grid")).toBeUndefined();
    expect(localSocket("postgres://u@db/grid?host=/var/run/postgresql")).toBe(
      "/var/run/postgresql",
    );
    const { env } = dumpCommand(address);
    expect(env).toMatchObject({
      PGHOST: "/var/run/postgresql",
      PGDATABASE: "tableurdb",
      PGUSER: "tableurdb_backup",
    });
    expect(env).not.toHaveProperty("PGPASSWORD");
  });

  it("fixes the key and the days only when the operator gave them", () => {
    expect(fixedSettings({})).toEqual({
      fixedRecipient: null,
      fixedKeepDays: null,
    });
    expect(
      fixedSettings({
        BACKUP_AGE_RECIPIENT: ` ${recipient} `,
        BACKUP_KEEP_DAYS: "14",
      }),
    ).toEqual({ fixedRecipient: recipient, fixedKeepDays: 14 });
    expect(
      fixedSettings({ BACKUP_AGE_RECIPIENT: "", BACKUP_KEEP_DAYS: "" }),
    ).toEqual({ fixedRecipient: null, fixedKeepDays: null });
  });

  it("refuses a key or a number of days it would not keep to", () => {
    expect(() =>
      fixedSettings({ BACKUP_AGE_RECIPIENT: recipient.slice(0, -1) }),
    ).toThrow("BACKUP_AGE_RECIPIENT");
    for (const days of ["0", "1000", "a week", "-1"]) {
      expect(() => fixedSettings({ BACKUP_KEEP_DAYS: days })).toThrow(
        "BACKUP_KEEP_DAYS",
      );
    }
  });

  it("says in its log what the system said of a failure", () => {
    const cause = new Error("EACCES: permission denied, mkdir '/backups/x'");
    expect(errorSaid(new BackupStopped("folder", { cause }))).toMatchObject({
      message: "folder",
      cause: cause.message,
    });
    expect(errorSaid(new Error("alone"))).not.toHaveProperty("cause");
  });

  it("dates a file when it was heard, and says once that it cannot", async () => {
    const folder = await mkdtemp(join(tmpdir(), "tableurdb-heard-"));
    onTestFinished(() => rm(folder, { recursive: true }));
    const said: string[] = [];
    const say = (message: string) => {
      said.push(message);
    };
    const file = join(folder, "heard");
    const heard = heardIn(file, say);
    heard?.();
    await utimes(file, 0, 0);
    heard?.();
    expect((await stat(file)).mtimeMs).toBeGreaterThan(0);
    expect(said).toEqual([]);

    const lost = heardIn(join(folder, "nowhere", "heard"), say);
    lost?.();
    lost?.();
    expect(said).toEqual(["the sign of life could not be written"]);
    // A stack whose Compose file names none has no file to date.
    expect(heardIn(undefined, say)).toBeUndefined();
  });

  it("does not start without its database or its stack's name", async () => {
    await expect(serveBackups({})).rejects.toThrow("DATABASE_URL");
    await expect(
      serveBackups({
        DATABASE_URL:
          "postgres://u@db/grid?sslmode=verify-full&sslrootcert=/certs/absent.crt",
        BACKUP_STACK: "trial",
      }),
    ).rejects.toThrow(
      /^DATABASE_URL: the file sslrootcert names, \/certs\/absent\.crt,/,
    );
    await expect(
      serveBackups({ DATABASE_URL: "postgres://u@db/grid" }),
    ).rejects.toThrow("must use verified TLS");
    await expect(
      serveBackups({
        DATABASE_URL: "postgres://u@db/grid?sslmode=verify-full",
      }),
    ).rejects.toThrow("BACKUP_STACK");
  });
});
