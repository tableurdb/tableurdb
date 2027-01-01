import { sameDocument } from "@tableurdb/core";
import { worthAsking } from "./errors";

/**
 * The changes sent that had no answer, by the thing they change: each may
 * have been saved all the same. Found saved as the next one goes, it is what
 * that one goes on from, and nobody else's change (ADR 0311).
 */
export class Unheard<Change> {
  private readonly changes = new Map<string, Change[]>();

  /** Sends one, and remembers it where no answer came. */
  async send<Answer>(
    thing: string,
    change: Change,
    write: () => Promise<Answer>,
  ): Promise<Answer> {
    try {
      return await write();
    } catch (cause) {
      if (worthAsking(cause)) {
        this.changes.set(thing, [...(this.changes.get(thing) ?? []), change]);
      }
      throw cause;
    }
  }

  /**
   * Those of them that the thing now is, which is read only where one of them
   * waits; undefined where none was saved, or was changed again since.
   */
  async made<Now>(
    thing: string,
    read: () => Promise<Now>,
    is: (change: Change, now: Now) => boolean,
  ): Promise<{ changes: Change[]; now: Now } | undefined> {
    const waiting = this.changes.get(thing);
    if (!waiting) return undefined;
    const now = await read();
    const changes = waiting.filter((one) => is(one, now));
    return changes.length > 0 ? { changes, now } : undefined;
  }

  /** The thing was saved whole since: what was sent before is past. */
  settle(thing: string): void {
    this.changes.delete(thing);
  }
}

/**
 * What a page saves whole, in place of what its editor was opened on: over
 * what the page itself saved since with no answer, and nobody else's.
 */
export class Wholes<Now, Sent = Now> {
  private readonly unheard = new Unheard<{ opened: Now; sent: Sent }>();

  constructor(private readonly is: (sent: Sent, now: Now) => boolean) {}

  async save<Answer>(
    thing: string,
    whole: {
      opened: Now;
      sent: Sent;
      /** What is saved now, whoever saved it. */
      read: () => Promise<Now>;
      write: (opened: Now) => Promise<Answer>;
    },
  ): Promise<Answer> {
    const { opened, sent } = whole;
    const made = await this.unheard.made(
      thing,
      whole.read,
      (one, now) => sameDocument(one.opened, opened) && this.is(one.sent, now),
    );
    const answer = await this.unheard.send(thing, { opened, sent }, () =>
      whole.write(made ? made.now : opened),
    );
    this.unheard.settle(thing);
    return answer;
  }
}
