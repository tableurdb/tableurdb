import { whileUnsent } from "../../lib/unsent-changes";

/**
 * The saves of a row, one after the other. A change sent while another of
 * its row is still unanswered waits for that one: the server compares a
 * change of cells with what the person saw (ADR 0103), which was the first
 * change's value, and would refuse it as changed by someone else had the
 * second arrived first; a change of links sends the whole list, and the
 * first arriving last would put back what the second replaced. Saves of
 * other rows go at once.
 */
export class RowsInOrder {
  private readonly last = new Map<string, Promise<unknown>>();

  /**
   * Sends once every save before it of these rows has answered. The page is
   * held meanwhile: one that waits has not left, and would be lost with it.
   */
  send<T>(rowIds: readonly string[], send: () => Promise<T>): Promise<T> {
    const ids = [...new Set(rowIds)];
    const before = ids.flatMap((id) => {
      const pending = this.last.get(id);
      return pending ? [pending] : [];
    });
    // A save before it that failed holds nothing back: it said so itself.
    const sent = whileUnsent(() => Promise.allSettled(before)).then(send);
    for (const id of ids) this.last.set(id, sent);
    const forget = () => {
      for (const id of ids)
        if (this.last.get(id) === sent) this.last.delete(id);
    };
    sent.then(forget, forget);
    return sent;
  }
}
