import { ceilingOf } from "./limits";
import { z } from "zod";
import { rowIdSchema, WEBHOOK_EVENTS } from "./schemas";

/** Automations may write rows that trigger automations, this deep at most. */
export const MAX_EVENT_DEPTH = ceilingOf("automation.event_depth");

/**
 * A change to rows of one table, queued for webhooks and automations.
 * `columns` lists the fields an update touched, when known.
 */
export const rowEventSchema = z.object({
  tableId: z.uuid(),
  event: z.enum(WEBHOOK_EVENTS),
  /** A uuid, or a client table's key as text. */
  rowId: rowIdSchema.optional(),
  /**
   * The key that a client's row was named by: its table may take another
   * before the event is told. Never told itself.
   */
  key: z.array(z.string()).readonly().optional(),
  columns: z.array(z.string().max(63)).max(500).optional(),
  source: z.string().max(100).optional(),
  actorId: z.uuid().optional(),
  depth: z.int().min(0).max(MAX_EVENT_DEPTH).optional(),
  count: z.int().min(0).optional(),
  at: z.string().max(40).optional(),
  /** The audit entry the event comes from, when it comes from one. */
  auditId: z.uuid().optional(),
  /** The comment added, or the first of the thread resolved: its text is read
   * when the event is told, by whoever it is told for. */
  comment: z.object({ id: z.uuid() }).optional(),
  /** A step of the circuit: the state the row left and the one it took. */
  status: z
    .object({ from: z.string().max(64), to: z.string().max(64) })
    .optional(),
});

export type RowEvent = z.infer<typeof rowEventSchema>;

/** What a deleted row comes back by: from the trash, or its deletion undone. */
const PUTS_BACK: ReadonlySet<string> = new Set(["restore", "revert"]);

/**
 * Whether the event is a deleted row put back. It is told as added, for whoever
 * keeps a copy of the table, but it is the row it was: nothing that waits for a
 * new one begins again.
 */
export function rowPutBack(event: Pick<RowEvent, "event" | "source">): boolean {
  return (
    event.event === "insert" &&
    event.source !== undefined &&
    PUTS_BACK.has(event.source)
  );
}

/**
 * Seconds before each attempt after the first; then the delivery fails. A
 * webhook's outlast a day (ADR 0283), so that a night's outage loses nothing.
 * A channel's stay within the hour: an alert a day late misleads.
 */
const RETRY_DELAYS_SECONDS = {
  webhook: [60, 300, 1_800, 7_200, 18_000, 36_000, 36_000],
  integration: [60, 300, 1_800],
} as const;

export function nextRetryDelay(
  origin: keyof typeof RETRY_DELAYS_SECONDS,
  attempts: number,
): number | null {
  return RETRY_DELAYS_SECONDS[origin][attempts - 1] ?? null;
}

const SHORTEST_QUIET_MS = 60_000;
const LONGEST_QUIET_MS = ceilingOf("webhook.quiet_ms");

/**
 * How long an address that does not answer is left alone, after it has been
 * failing for `failingMs`: as long again, a minute at least, an hour at most.
 */
export function quietAfter(failingMs: number): number {
  return Math.min(Math.max(failingMs, SHORTEST_QUIET_MS), LONGEST_QUIET_MS);
}

/**
 * Whether a webhook or automation watching `watched` cares about an update
 * of `changed`. An empty watch list, or an unknown change, always matches.
 */
export function touchesWatched(
  watched: readonly string[] | null | undefined,
  changed: readonly string[] | undefined,
): boolean {
  if (!watched || watched.length === 0 || !changed) return true;
  return changed.some((name) => watched.includes(name));
}
