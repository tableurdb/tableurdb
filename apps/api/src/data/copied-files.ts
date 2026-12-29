/**
 * The files of a table that go with its rows into a copy of it (ADR 0280). A
 * file belongs to one table: the copy has its own of each, made by the store
 * and named after the one it copies, so that the rows, written in SQL, find
 * those the copy has (`filesInCopy`, in the core).
 */
import { AppError } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { createHash } from "node:crypto";
import { loadAttachmentMeta } from "../attachments.js";
import { assertStorageRoom } from "../files/release.js";
import type { FileStore } from "../files/store.js";

/** Files looked up, counted and written down together. */
const TOGETHER = 100;
/**
 * Files the store copies at once: a folder's are written by the threads the
 * rest of the server reads files and hashes passwords with, one of the four.
 */
const AT_ONCE = { disk: 1, s3: 4 } as const;

/** The key a file takes in the copy of its table. */
export function keyInCopy(tableId: string, key: string): string {
  return `att${createHash("sha256").update(`${tableId}:${key}`).digest("base64url")}`;
}

/** Whether a quota refuses what is asked: the base's, or the account's. */
function refusedByQuota(error: unknown): boolean {
  return (
    error instanceof AppError &&
    (error.code === "base_storage_full" ||
      error.code === "account_storage_full")
  );
}

/** The keys a statement answers. */
function keysOf(named: unknown): string[] {
  return Array.isArray(named) ? named.map(String) : [];
}

/** Undoes what named a file whose turn had not come (`FilesOfCopy.carry`). */
class NamedSince extends Error {}

/** What a statement that wrote rows or comments answers. */
type Written = Record<string, unknown> | undefined;

type Copied = {
  key: string;
  thumbKey: string | null;
  filename: string;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
};

export class FilesOfCopy {
  /** Files refused before any was copied. */
  private refused = 0;
  /** The quota was reached on the way: no other is tried. */
  private full = false;
  private readonly noRoom = new Set<string>();
  private readonly missing = new Set<string>();
  /** Files there is nothing to copy of: the store or the table has none. */
  private readonly lost = new Set<string>();

  constructor(
    private readonly db: Database,
    private readonly store: FileStore,
    private readonly tables: { from: string; to: string; userId: string },
  ) {}

  /** What the copy lacks: files the store lost, or that a quota refused. */
  get left(): { filesMissing: number; filesNoRoom: number } {
    return {
      filesMissing: this.missing.size,
      filesNoRoom: this.refused + this.noRoom.size,
    };
  }

  private assertRoom(db: Database, size: number): Promise<void> {
    const { to, userId } = this.tables;
    return assertStorageRoom(db, { tableId: to, userId, size });
  }

  /**
   * Whether so many files, of this size in all, fit in the base the copy is in
   * and with who makes it; those that do not are told as left.
   */
  async fit(files: { count: number; size: number }): Promise<boolean> {
    if (files.count === 0) return true;
    try {
      await this.assertRoom(this.db, files.size);
      return true;
    } catch (error) {
      if (!refusedByQuota(error)) throw error;
      this.refused = files.count;
      return false;
    }
  }

  /**
   * Copies the files these keys name, then has `write` write the rows or the
   * comments that name them, and answers what it wrote. The store takes its
   * time: one may have been given a file since they were listed. `write`
   * hands what it wrote to `settle` before it is kept, which undoes it when
   * it left out a file that was not tried; that one is copied, and it is
   * written again. `onBatch` is called before each few files, and stops it
   * all by failing.
   */
  async carry(
    named: unknown,
    onBatch: () => Promise<unknown> | undefined,
    write: (settle: (written: Written) => void) => Promise<Written>,
  ): Promise<Written> {
    const tried = new Set<string>();
    for (let keys = keysOf(named); ;) {
      await this.copy(keys, onBatch);
      for (const key of keys) tried.add(key);
      let since: string[] = [];
      try {
        const written = await write((said) => {
          since = this.full
            ? []
            : keysOf(said?.files).filter((key) => !tried.has(key));
          if (since.length > 0) throw new NamedSince();
        });
        this.leave(keysOf(written?.files));
        return written;
      } catch (error) {
        if (!(error instanceof NamedSince)) throw error;
        keys = since;
      }
    }
  }

  private async copy(
    keys: readonly string[],
    onBatch: () => Promise<unknown> | undefined,
  ): Promise<void> {
    for (let at = 0; at < keys.length && !this.full; at += TOGETHER) {
      await onBatch();
      await this.copyTogether(keys.slice(at, at + TOGETHER));
    }
  }

  /** Notes the files the rows and comments just written go without. */
  private leave(keys: readonly string[]): void {
    for (const key of keys) {
      (this.full && !this.lost.has(key) ? this.noRoom : this.missing).add(key);
    }
  }

  private async copyTogether(keys: readonly string[]): Promise<void> {
    const { from, to, userId } = this.tables;
    const there = await loadAttachmentMeta(
      this.db,
      keys.map((key) => keyInCopy(to, key)),
    );
    const known = await loadAttachmentMeta(this.db, keys);
    for (const key of keys) {
      if (known.get(key)?.tableId !== from) this.lost.add(key);
    }
    const wanted = [...known.values()].filter(
      (file) => !this.lost.has(file.key) && !there.has(keyInCopy(to, file.key)),
    );
    if (wanted.length === 0) return;
    const copied: Copied[] = [];
    const made: string[] = [];
    const copyOf = async (from: string, size: number) => {
      const key = keyInCopy(to, from);
      if (!(await this.store.copy(from, key, size))) return null;
      made.push(key);
      return key;
    };
    const queue = [...wanted];
    const work = async () => {
      for (let file = queue.shift(); file; file = queue.shift()) {
        const { filename, mime, size, width, height } = file;
        const key = await copyOf(file.key, size);
        if (!key) {
          this.lost.add(file.key);
          continue;
        }
        // An image without its thumbnail is shown whole.
        const thumbKey = file.thumbKey && (await copyOf(file.thumbKey, size));
        copied.push({ key, thumbKey, filename, mime, size, width, height });
      }
    };
    try {
      await this.together(work, () => (queue.length = 0));
      if (copied.length === 0) return;
      await this.db.transaction().execute(async (tx) => {
        // Asked again where they are counted: the room may be taken since.
        await this.assertRoom(
          tx,
          copied.reduce((size, file) => size + file.size, 0),
        );
        await tx
          .insertInto("attachments")
          .values(
            copied.map((file) => ({ ...file, tableId: to, createdBy: userId })),
          )
          .execute();
      });
    } catch (error) {
      await this.drop(made);
      if (!refusedByQuota(error)) throw error;
      this.full = true;
    }
  }

  /** Runs `work` as many times at once as the store takes; one that fails `stop`s the others, which are waited for. */
  private async together(
    work: () => Promise<void>,
    stop: () => void,
  ): Promise<void> {
    const ended = await Promise.allSettled(
      Array.from({ length: AT_ONCE[this.store.driver] }, () =>
        work().catch((error: unknown) => {
          stop();
          throw error;
        }),
      ),
    );
    for (const one of ended) {
      if (one.status === "rejected") throw one.reason;
    }
  }

  /**
   * Removes files that no row will name, rather than leave them to the
   * sweep: what a store that no longer answers keeps is the sweep's.
   */
  private async drop(keys: readonly string[]): Promise<void> {
    try {
      for (const key of keys) await this.store.delete(key);
    } catch {
      return;
    }
  }
}
