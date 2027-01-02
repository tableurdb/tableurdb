/**
 * The backup service (ADR 0197): a process of its own beside the
 * application, which reads the schedule an administrator set and makes the
 * backups. It serves nothing, and the application can neither read what it
 * keeps nor remove it.
 */
import { access, constants, readdir, rm, statfs } from "node:fs/promises";
import { join } from "node:path";
import {
  backupName,
  ceilingOf,
  expiredBackups,
  hasRoom,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import {
  BackupStopped,
  clearPartial,
  holdsStore,
  makeBackup,
  type Command,
} from "./make.js";
import {
  beginBackup,
  endBackup,
  lastSize,
  nextScheduled,
  readBackupSettings,
  reportIn,
  stillThere,
  underWay,
  type EndedBackup,
  type ServiceFindings,
} from "./state.js";

export type ServiceOptions = {
  db: Database;
  /** Where backups are kept, and the volumes they are made of. */
  folder: string;
  sources: string;
  stack: string;
  /** pg_dump, as the role that reads everything; null when it cannot sign in. */
  dump: Command | null;
  /** Whether the instance keeps its files in an object store. */
  filesInStore: boolean;
  /** What the service's environment holds wins over the settings. */
  fixedRecipient: string | null;
  fixedKeepDays: number | null;
  log: {
    info: (message: string) => void;
    error: (message: string, error?: unknown) => void;
  };
  /** Called each time the instance was told the service is there. */
  heard?: () => void;
  now?: () => Date;
};

const TICK_MS = ceilingOf("backup.service_tick_ms");

type Order = Pick<EndedBackup, "origin" | "askedBy">;

export class BackupService {
  private readonly stopping = new AbortController();
  private unreached = false;
  /** Ended, and not written down yet: the database went away meanwhile. */
  private untold: EndedBackup | null = null;

  constructor(private readonly options: ServiceOptions) {}

  private now(): Date {
    return this.options.now?.() ?? new Date();
  }

  /** Ends the backup under way, if any, and the loop after it. */
  stop(): void {
    this.stopping.abort();
  }

  /** Looks, works, and waits, until it is stopped. */
  async run(): Promise<void> {
    const { signal } = this.stopping;
    let started = false;
    while (!signal.aborted) {
      try {
        if (!started) await this.start();
        started = true;
        await this.tick();
        if (this.unreached) this.options.log.info("the database answers again");
        this.unreached = false;
      } catch (error) {
        // The database restarts, or is being restored: said once, not at
        // every turn, and tried again.
        if (!this.unreached) {
          this.options.log.error("the service could not work", error);
        }
        this.unreached = true;
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(done, TICK_MS);
        function done() {
          clearTimeout(timer);
          signal.removeEventListener("abort", done);
          resolve();
        }
        signal.addEventListener("abort", done);
        if (signal.aborted) done();
      });
    }
  }

  /** What was under way when the service was killed is told as it ended. */
  async start(): Promise<void> {
    const { db, folder, stack } = this.options;
    // A folder that cannot be read is told at each turn, as its trouble.
    const readable = await access(folder, constants.R_OK).then(
      () => true,
      () => false,
    );
    if (!readable) return;
    const cut = await underWay(db);
    await clearPartial(folder, stack, (startedAt) => {
      const name = backupName(stack, startedAt);
      const askedBy =
        cut && backupName(stack, cut.startedAt) === name ? cut.askedBy : null;
      return endBackup(db, {
        name,
        startedAt,
        origin: askedBy === null ? "schedule" : "person",
        askedBy,
        bytes: null,
        encrypted: false,
        failure: "interrupted",
      });
    });
  }

  private async writeDown(): Promise<void> {
    if (!this.untold) return;
    await endBackup(this.options.db, this.untold);
    this.untold = null;
  }

  private async findings(): Promise<ServiceFindings> {
    const { folder, sources, dump, filesInStore } = this.options;
    let freeBytes: number | null = null;
    let writable = true;
    try {
      await access(folder, constants.W_OK);
      const disk = await statfs(folder);
      freeBytes = disk.bavail * disk.bsize;
    } catch {
      writable = false;
    }
    return {
      freeBytes,
      trouble: writable ? (dump ? null : "sign_in") : "folder",
      filesElsewhere: filesInStore && !(await holdsStore(sources)),
      fixedRecipient: this.options.fixedRecipient,
      fixedKeepDays: this.options.fixedKeepDays,
    };
  }

  /** One look: says it is there, then makes the backup that is wanted. */
  async tick(): Promise<void> {
    const { db } = this.options;
    await this.writeDown();
    const settings = await readBackupSettings(db);
    const now = this.now();
    const findings = await this.findings();
    const asked = await reportIn(db, findings, now);
    this.options.heard?.();
    let order: Order | null = null;
    if (asked) {
      order = { origin: "person", askedBy: asked.by };
    } else {
      const due = await nextScheduled(db, settings);
      if (due && due <= now) order = { origin: "schedule", askedBy: null };
    }
    if (!order) return;
    await this.make(order, now, findings, {
      recipient: this.options.fixedRecipient ?? settings.recipient,
      keepDays: this.options.fixedKeepDays ?? settings.keepDays,
    });
  }

  private async make(
    order: Order,
    startedAt: Date,
    { freeBytes }: ServiceFindings,
    { recipient, keepDays }: { recipient: string | null; keepDays: number },
  ): Promise<void> {
    const { db, folder, stack, dump, heard, log } = this.options;
    const name = backupName(stack, startedAt);
    await beginBackup(db, startedAt);
    const alive = setInterval(() => {
      void stillThere(db, this.now()).then(heard, () => undefined);
    }, TICK_MS);
    const ended: EndedBackup = {
      ...order,
      name,
      startedAt,
      bytes: null,
      encrypted: recipient !== null,
      failure: null,
    };
    try {
      if (!dump) {
        throw new BackupStopped("database", {
          said: "the backup role has no password: start the whole stack again",
        });
      }
      if (!hasRoom(freeBytes, await lastSize(db))) {
        throw new BackupStopped("room");
      }
      const made = await makeBackup({
        folder,
        stack,
        startedAt,
        dump,
        sources: this.options.sources,
        recipient,
        signal: this.stopping.signal,
      });
      ended.bytes = made.bytes;
      log.info(`${name} made, ${String(made.bytes)} bytes`);
    } catch (error) {
      ended.failure = error instanceof BackupStopped ? error.failure : "other";
      log.error(`${name} failed`, error);
    } finally {
      clearInterval(alive);
    }
    this.untold = ended;
    await this.writeDown();
    if (ended.failure === null) await this.removeExpired(name, keepDays);
  }

  private async removeExpired(made: string, keepDays: number): Promise<void> {
    const { folder, stack, log } = this.options;
    try {
      const expired = expiredBackups(await readdir(folder), {
        stack,
        keepDays,
        made,
        now: this.now(),
      });
      for (const name of expired) {
        await rm(join(folder, name), { recursive: true, force: true });
        log.info(`${name} removed, older than ${String(keepDays)} days`);
      }
    } catch (error) {
      // The backup is made all the same: the next one tries again.
      log.error("older backups could not be removed", error);
    }
  }
}
