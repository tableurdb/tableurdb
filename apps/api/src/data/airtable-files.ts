/**
 * The files an Airtable base's cells name, read one by one into a local folder
 * as the base that is made of it asks for them (ADR 0312). Airtable gives each
 * an address of its own, signed, that answers for about two hours: the token
 * never goes there. Each request follows the outbound service's rules.
 */
import { randomUUID } from "node:crypto";
import { rm, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  type AirtableFile,
  type AirtableFileNote,
  type AirtableFilePlace,
  AppError,
  ceilingOf,
} from "@tableurdb/core";
import { downloadOutbound } from "../outbound/index.js";
import type { FileToStore } from "./base-snapshot.js";

const DOWNLOAD_MS = ceilingOf("timeout.download_ms");
const MIB_MS = ceilingOf("timeout.import_file_mib_ms");
const MIB = 1024 * 1024;

/** So many files in a row without an answer: where they are is out of reach. */
const AWAY_AFTER = 20;
/** Then the files wait for it, asked again at this pace, */
const AWAY_PAUSE_MS = 15_000;
/** and once nothing has answered for so long, the others are left unasked. */
const AWAY_MS = 300_000;

export type AirtableFiles = {
  /** The file of this id, in the folder; undefined when it is left out. */
  read: (
    id: string,
    maxBytes: number,
    table: string,
  ) => Promise<FileToStore | undefined>;
  /** A file that was read, and that a rule or a quota here refused. */
  refused: (id: string, why: "refused" | "no_room", table: string) => void;
};

export function airtableFiles(input: {
  files: ReadonlyMap<string, AirtableFile>;
  /** A record's file addresses, asked again (`readAirtableBase`). */
  addresses: (
    tableId: string,
    recordId: string,
  ) => Promise<ReadonlyMap<string, string>>;
  folder: string;
  /** Hears each file left in Airtable, for each field that loses it. */
  onLeft: (
    place: AirtableFilePlace,
    note: AirtableFileNote,
    name: string,
  ) => void;
  /** Hears each cause of a file unread, once: it may be this instance's. */
  onUnread: (error: unknown) => void;
  /** Waits; rejects only when the import is to stop. */
  pause: (ms: number) => Promise<void>;
  download?: typeof downloadOutbound;
}): AirtableFiles {
  const download = input.download ?? downloadOutbound;
  const renewed = new Map<string, string>();
  const renewing = new Map<string, Promise<void>>();
  /** The smallest file a quota refused: none as large is read any more. */
  let noRoomFrom = Number.POSITIVE_INFINITY;
  const sizes = new Map<string, number>();
  /** Files in a row that no answer came for, and when the first was. */
  let unanswered = 0;
  let unansweredSince = 0;
  let away = false;
  let answers = 0;
  const causes = new Set<unknown>();

  const leave = (
    file: AirtableFile,
    note: AirtableFileNote,
    table: string,
  ): void => {
    for (const place of file.heldBy.get(table) ?? []) {
      input.onLeft(place, note, file.name);
    }
  };

  /** Why a file is not asked for, by what is known before it is. */
  const unasked = (
    file: AirtableFile,
    maxBytes: number,
  ): AirtableFileNote | undefined => {
    const size = file.size ?? 0;
    if (size > maxBytes) return "files_too_large";
    if (size >= noRoomFrom) return "files_no_room";
    return away ? "files_unread" : undefined;
  };

  const answered = (): void => {
    unanswered = 0;
    away = false;
    answers += 1;
  };

  /**
   * Counts a file that no answer came for. True when it is to be asked for
   * again: a network cut for a minute costs the files met then, not the
   * thousands after them, and one that stays cut ends the wait for them all.
   */
  const waited = async (): Promise<boolean> => {
    if (unanswered === 0) unansweredSince = Date.now();
    unanswered += 1;
    if (unanswered < AWAY_AFTER) return false;
    away = Date.now() - unansweredSince >= AWAY_MS;
    if (!away) await input.pause(AWAY_PAUSE_MS);
    return true;
  };

  const addressOf = (file: AirtableFile) => renewed.get(file.id) ?? file.url;

  /** One reading, at the address known by then. */
  const fetched = async (
    file: AirtableFile,
    maxBytes: number,
  ): Promise<FileToStore> => {
    const path = join(input.folder, randomUUID());
    const remove = () => rm(path, { force: true });
    try {
      const { size } = await download({
        url: addressOf(file),
        path,
        maxBytes,
        timeoutMs:
          DOWNLOAD_MS + Math.ceil((file.size ?? maxBytes) / MIB) * MIB_MS,
      });
      answered();
      sizes.set(file.id, size);
      return { path, size, remove };
    } catch (error) {
      if (aboutTheFile(error) || (await begun(path))) answered();
      await remove();
      throw error;
    }
  };

  /**
   * New addresses for a record's files, asked once for all of them, however
   * many are being read. When none comes, the same is tried once more.
   */
  const renew = ({ tableId, recordId }: AirtableFile): Promise<void> => {
    const key = `${tableId}/${recordId}`;
    const asked =
      renewing.get(key) ??
      input
        .addresses(tableId, recordId)
        .then(
          (addresses) => {
            for (const [id, url] of addresses) renewed.set(id, url);
          },
          () => undefined,
        )
        .finally(() => renewing.delete(key));
    renewing.set(key, asked);
    return asked;
  };

  /** A file, read again at a new address when its own may have ended. */
  const readTwice = async (
    file: AirtableFile,
    maxBytes: number,
  ): Promise<FileToStore> => {
    const tried = addressOf(file);
    try {
      return await fetched(file, maxBytes);
    } catch (error) {
      if (tooLarge(error)) throw error;
      // Another file of its record may have brought its new address meanwhile.
      if (addressOf(file) === tried) await renew(file);
      return fetched(file, maxBytes);
    }
  };

  return {
    read: async (id, maxBytes, table) => {
      const file = input.files.get(id);
      if (!file) return undefined;
      for (;;) {
        const stays = unasked(file, maxBytes);
        if (stays) {
          leave(file, stays, table);
          return undefined;
        }
        const before = answers;
        try {
          return await readTwice(file, maxBytes);
        } catch (error) {
          if (tooLarge(error)) {
            leave(file, "files_too_large", table);
            return undefined;
          }
          const cause = causeOf(error);
          if (!causes.has(cause)) input.onUnread(error);
          causes.add(cause);
        }
        // Where the files are answers: this one alone is lost.
        if (answers !== before || !(await waited())) {
          leave(file, "files_unread", table);
          return undefined;
        }
      }
    },
    refused: (id, why, table) => {
      const file = input.files.get(id);
      if (!file) return;
      if (why === "no_room") {
        noRoomFrom = Math.min(noRoomFrom, sizes.get(id) ?? file.size ?? 0);
      }
      leave(file, why === "no_room" ? "files_no_room" : "files_refused", table);
    },
  };
}

/** What tells a cause from another: its code, or the words of one without. */
function causeOf(error: unknown): unknown {
  const cause = error instanceof AppError ? (error.cause ?? error) : error;
  if (!(cause instanceof Error)) return undefined;
  return (cause as { code?: unknown }).code ?? cause.message;
}

/** Whether some of a file came before it failed. */
const begun = (path: string): Promise<boolean> =>
  stat(path).then(
    ({ size }) => size > 0,
    () => false,
  );

/** An answer about one file, where a 408, a 429 or a 5xx is about them all. */
const aboutTheFile = (error: unknown): boolean =>
  tooLarge(error) || /^HTTP_4(?!08|29)/.test(String(causeOf(error)));

const tooLarge = (error: unknown): boolean =>
  error instanceof AppError && error.code === "download_too_large";
