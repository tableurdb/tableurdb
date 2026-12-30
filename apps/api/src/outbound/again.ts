import { setTimeout as sleep } from "node:timers/promises";
import { AppError, ceilingOf } from "@tableurdb/core";
import { ProxyFailed } from "./proxy.js";

/*
 * What an automation sends and nobody took is sent again (ADR 0268). Only
 * what certainly did nothing at the other end: a connection never made, and
 * an address that answers that it takes no more for now. An answer that may
 * hide work done (a 500, a gateway's 502 or 504, a time limit) stays a
 * failure: a second order is worse than one to start again by hand. A call
 * that only reads orders nothing (ADR 0282).
 */

const TRIES = ceilingOf("automation.call_tries");
/** The first wait, where the other end asked for none: each next is four times it. */
const FIRST_WAIT_MS = 1_000;
/** How long after giving up its calls are tried once. */
const GIVEN_UP_MS = 60_000;
/** The most of those that are kept, the oldest leaving first. */
const GIVEN_UP_KEPT = 1_000;

/** An answer that is not a success, and the wait it asked for. */
export class HttpRefused extends Error {
  constructor(
    readonly status: number,
    readonly waitMs?: number,
  ) {
    super(`HTTP ${String(status)}`);
    this.name = "HttpRefused";
  }
}

/** The wait a `Retry-After` asks for, in seconds or until a date. */
export function askedWait(
  headers: Readonly<Record<string, string>>,
  now = Date.now(),
): number | undefined {
  const asked = headers["retry-after"]?.trim();
  if (!asked) return undefined;
  if (/^\d{1,9}$/.test(asked)) return Number(asked) * 1_000;
  const until = Date.parse(asked);
  return Number.isNaN(until) ? undefined : Math.max(0, until - now);
}

/** Whether a call failed before anything was said to the other end, or was turned away for now. */
export function callNotTaken(error: unknown): boolean {
  if (error instanceof HttpRefused) {
    return error.status === 429 || error.status === 503;
  }
  // No tunnel: nothing reached the target. A proxy that refuses the
  // target, or who asks, would refuse again.
  if (error instanceof ProxyFailed) {
    return error.status === undefined || error.status >= 500;
  }
  if (!(error instanceof Error)) return false;
  // An address refused is refused again, but for a name DNS did not answer
  // for in time.
  if (error instanceof AppError) return callNotTaken(error.cause);
  const { code, syscall } = error as { code?: unknown; syscall?: unknown };
  // Every address of a name failed: one that connected would have been used.
  if (error instanceof AggregateError) return true;
  // By the step that failed, not by its code alone: a route that goes away
  // ends a connection already used with EHOSTUNREACH too.
  return code === "EAI_AGAIN" || syscall === "connect";
}

/**
 * The same of a call that only reads: made twice, it changes nothing, so that
 * a gateway's 502 or 504, a time limit and a connection lost are tried again.
 */
export function readNotTaken(error: unknown): boolean {
  if (error instanceof HttpRefused && [502, 504].includes(error.status)) {
    return true;
  }
  if (callNotTaken(error)) return true;
  if (!(error instanceof Error) || error instanceof AppError) return false;
  const { code } = error as { code?: unknown };
  return code === "ECONNRESET" || error.message === "Timeout";
}

/** Whose calls were given up, and until when they are tried once. */
const givenUp = new Map<string, number>();

function giveUp(whose: string): void {
  const oldest = givenUp.keys().next();
  if (givenUp.size >= GIVEN_UP_KEPT && !oldest.done) {
    givenUp.delete(oldest.value);
  }
  givenUp.set(whose, Date.now() + GIVEN_UP_MS);
}

function wasGivenUp(whose: string): boolean {
  const until = givenUp.get(whose);
  if (until === undefined) return false;
  if (until > Date.now()) return true;
  givenUp.delete(whose);
  return false;
}

/**
 * What one run may still wait, all its steps together: it holds a worker
 * meanwhile. An action whose call was given up a moment ago waits for nothing,
 * so that an address out of order does not hold the workers of a burst.
 */
export class Patience {
  private left = ceilingOf("automation.call_again_ms");

  constructor(
    /** The automation. */
    private readonly whose: string,
    private readonly pause: (ms: number) => Promise<unknown> = sleep,
  ) {}

  /** Makes a call until it is taken, or fails as its last try did. */
  async untilTaken<T>(
    /** Which of the automation's actions makes it. */
    place: string,
    call: () => Promise<T>,
    notTaken: (error: unknown) => boolean,
    /** Told of each try, as it begins. */
    tried: (count: number) => void,
  ): Promise<T> {
    // One given up says nothing of what another action calls.
    const whose = `${this.whose} ${place}`;
    for (let count = 1; ; count += 1) {
      tried(count);
      try {
        const answer = await call();
        givenUp.delete(whose);
        return answer;
      } catch (error) {
        if (!notTaken(error)) throw error;
        const wait = Math.max(
          FIRST_WAIT_MS * 4 ** (count - 1),
          (error instanceof HttpRefused && error.waitMs) || 0,
        );
        if (count >= TRIES || wait > this.left || wasGivenUp(whose)) {
          giveUp(whose);
          throw error;
        }
        this.left -= wait;
        await this.pause(wait);
      }
    }
  }
}
