/**
 * Two people who set the same thing at the same moment each keep what they
 * set (ADR 0311): a setting is written only where it is still as it was
 * read, held until the end, and what was to be written is worked out anew
 * from what the other one left.
 */
import { AppError, sameDocument } from "@tableurdb/core";
import { z } from "zod";

/** What was read is no longer so: nothing worked out from it is written. */
export class ReadMoved extends AppError {
  constructor() {
    super("saved_meanwhile");
  }
}

/** How many times a change is made again over someone else's. */
const TRIES = 10;

/**
 * Runs `act`, which reads a setting, checks who may change what there, then
 * writes it, and begins it anew, its checks included, when someone else
 * wrote it in between (`ReadMoved`).
 */
export async function overOthers<T>(act: () => Promise<T>): Promise<T> {
  for (let tried = 1; ; tried += 1) {
    try {
      return await act();
    } catch (error) {
      if (!(error instanceof ReadMoved) || tried === TRIES) throw error;
    }
  }
}

/**
 * Refuses what is saved whole once it is no longer what its editor was
 * `opened` on. Sent again, its answer lost, a save finds what it `asked` and
 * goes through; a caller that names nothing is not refused.
 */
export function assertAsOpened(
  now: unknown,
  opened: unknown,
  asked: unknown,
): void {
  if (opened === undefined || sameDocument(now, opened)) return;
  if (!sameDocument(now, asked)) throw new AppError("saved_meanwhile");
}

/** When what an editor was opened on was saved; `null`, before it ever was. */
export const openedAtSchema = z.iso.datetime().nullable().optional();

type Saved = { updatedAt: Date } | null | undefined;

/**
 * The same, of what holds a secret its editor is not shown: it names when
 * what it was opened on was saved.
 */
export async function assertOpenedAt(
  held: Saved,
  opened: string | null | undefined,
  /**
   * Whether what is held is already what is asked. Asked only of what was
   * saved since: it reads the secret held, which a key that was lost no longer
   * opens, and typing that secret anew is how one mends it.
   */
  already: () => boolean | Promise<boolean>,
): Promise<void> {
  if (opened === undefined) return;
  if ((held?.updatedAt.toISOString() ?? null) === opened) return;
  try {
    if (await already()) return;
  } catch (error) {
    const unreadable =
      error instanceof AppError && error.code === "sealed_unreadable";
    if (!unreadable) throw error;
  }
  throw new AppError("saved_meanwhile");
}

/** What was worked out from `read` is not written once it was saved again. */
export function assertAsRead(now: Saved, read: Saved): void {
  if (now?.updatedAt.getTime() !== read?.updatedAt.getTime()) {
    throw new ReadMoved();
  }
}
