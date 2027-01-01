/**
 * Two people who set the same thing at the same moment each keep what they
 * set (ADR 0311): a setting is written only where it is still as it was
 * read, held until the end, and what was to be written is worked out anew
 * from what the other one left.
 */
import { AppError } from "@tableurdb/core";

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
