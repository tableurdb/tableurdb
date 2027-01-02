import { reasonOf, unreached } from "./errors";

/**
 * Whether what was asked may have been made all the same: no answer came, or
 * the server does not know yet.
 */
export function maybeMade(cause: unknown): boolean {
  return unreached(cause) || reasonOf(cause).code === "creation_unsettled";
}

/**
 * Names each addition, of rows, a view or a base, so that the server makes
 * it once (ADRs 0247 and 0311). Asked for again after an answer that never
 * came, it keeps its name: what it added then is given back, and nothing is
 * added twice. One of these serves one gesture and its retry, or one form
 * until it is put away: another gesture that asks for the same is another
 * addition.
 */
export class Additions {
  private readonly unanswered = new Map<string, string>();

  async add<T>(
    what: unknown,
    send: (attempt: string) => Promise<T>,
  ): Promise<T> {
    const same = JSON.stringify(what);
    const attempt = this.unanswered.get(same) ?? crypto.randomUUID();
    this.unanswered.delete(same);
    try {
      return await send(attempt);
    } catch (cause) {
      if (maybeMade(cause)) this.unanswered.set(same, attempt);
      throw cause;
    }
  }
}
