/**
 * How much longer than a source's own time limit TableurDB waits for its
 * server to answer a statement, as for its own database. The server's
 * limit answers first, with its own error; this one frees a request whose
 * server, or the network to it, stops answering without closing anything.
 */
export { ANSWER_GRACE_MS } from "@tableurdb/db";

/** A statement its server did not answer within the limit and its grace. */
export function unanswered(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  // pg's `query_timeout`; mysql2's `timeout` of a statement.
  return (
    error.message === "Query read timeout" ||
    ("code" in error && error.code === "PROTOCOL_SEQUENCE_TIMEOUT")
  );
}

/**
 * A connection's statements, and whether it was lost: a statement left
 * unanswered still holds it, so nothing more is sent on it, a rollback
 * included, and it is closed rather than given back. So is one whose server
 * was told to end its statement and did not answer: it may end the next.
 */
export class Watched {
  lost = false;

  async send<T>(statement: () => Promise<T>): Promise<T> {
    if (this.lost) throw new Error("Connection lost");
    try {
      return await statement();
    } catch (error) {
      if (unanswered(error)) this.lost = true;
      throw error;
    }
  }

  /** Undoes the transaction; a connection that cannot is lost. */
  async rollback(statement: () => Promise<unknown>): Promise<void> {
    try {
      await this.send(statement);
    } catch (error) {
      this.lost = true;
      throw error;
    }
  }
}
