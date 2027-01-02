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

/**
 * The same, of what holds a secret the page is not shown: reading what is
 * kept does not tell one's own from a colleague's who changed the secret
 * alone. What had no answer is sent again, which the server lets through
 * where it is the one kept, and the next one goes over it.
 */
export class SecretWhole<Kept, Sent> {
  /** The last one sent with no answer, over `over`, by an editor opened on `opened`. */
  private unheard: { opened: Kept; over: Kept; sent: Sent } | undefined;

  /** `named`: what tells one save of it from another. */
  constructor(private readonly named: (kept: Kept) => unknown) {}

  async save<Answer extends Kept>(whole: {
    opened: Kept;
    sent: Sent;
    /** In place of the one kept now, whoever saved it. */
    any: boolean;
    read: () => Promise<Kept>;
    /** Saves it over this one; null, over any. */
    write: (sent: Sent, over: Kept | null) => Promise<Answer>;
  }): Promise<Answer> {
    const { opened, sent, any, write } = whole;
    const over = any ? opened : await this.from(whole);
    try {
      const answer = await write(sent, any ? null : over);
      this.unheard = undefined;
      return answer;
    } catch (cause) {
      if (worthAsking(cause)) this.unheard = { opened, over, sent };
      throw cause;
    }
  }

  /** What the next one goes over: one's own, where that is what is kept. */
  private async from(whole: {
    opened: Kept;
    read: () => Promise<Kept>;
    write: (sent: Sent, over: Kept) => Promise<Kept>;
  }): Promise<Kept> {
    const { unheard } = this;
    if (unheard?.opened !== whole.opened) return whole.opened;
    const now = await whole.read();
    // It never was saved: what it was sent over is still there.
    if (sameDocument(this.named(now), this.named(unheard.over))) return now;
    try {
      return await whole.write(unheard.sent, unheard.over);
    } catch (cause) {
      if (worthAsking(cause)) throw cause;
      return whole.opened;
    }
  }
}
