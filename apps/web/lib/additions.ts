import { reasonOf, unreached } from "./errors";

/**
 * Names each addition, of rows, a view or a base, so that the server makes
 * it once (ADRs 0247 and 0311). The same one asked for again, after an answer that never came, keeps its
 * name: what it added then is given back, and nothing is added twice.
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
      const unsettled = reasonOf(cause).code === "creation_unsettled";
      if (unreached(cause) || unsettled) this.unanswered.set(same, attempt);
      throw cause;
    }
  }
}
