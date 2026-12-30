import { createHash } from "node:crypto";
import type { AutomationAction, AutomationStep } from "@tableurdb/core";
import { z } from "zod";

const stepPlace = z.int().min(0);

/** What the history writes where a run goes on, and for the rows a loop leaves out then. */
export const TAKEN_UP = "taken_up";
export const LEFT_OUT = "left_out";

/** A step as the history names it: `2.send_email`, `1[3].2.call_webhook:…`. */
const STEP = /^(\d+)(?:\[\d+\])?(?:\.(\d+))?\.([a-z_]+)/;

/**
 * Where a run that failed stopped, among the actions as they were then
 * (ADR 0286). It is found again by what comes before it: whatever is corrected
 * from there on, the run may go on, and once an action already done has
 * changed, it may not.
 */
export const runPlaceSchema = z
  .object({
    /** The place of the action it stopped at. */
    at: stepPlace,
    /** The fingerprint of what was done before it. */
    done: z.string(),
    /** The side a branch had taken, and the action it stopped at there. */
    branch: z
      .object({ side: z.enum(["then", "otherwise"]), step: stepPlace })
      .optional(),
    /** A loop's rows left to do, each from the action it is at. */
    rows: z
      .array(
        z.object({
          id: z.string(),
          step: stepPlace,
          /** Its number among the loop's. */
          nth: z.int().min(1),
          /** Its turn had come: it goes on whatever the loop's filter keeps since. */
          begun: z.literal(true).optional(),
        }),
      )
      .min(1)
      .optional(),
    /** Whether that loop had done none of its rows. */
    noneDone: z.literal(true).optional(),
    /** How many steps that failed are done again there: one, or none, or a loop's all. */
    failed: z.int().min(0),
    /**
     * Whom what its steps gave was for, where some is kept: nobody else goes
     * on with it.
     */
    heldFor: z.uuid().optional(),
    /** Once it is taken up, the actions whoever asked for it saw (`actionsSeen`). */
    seen: z.string().optional(),
  })
  .strict();

export type RunPlace = z.infer<typeof runPlaceSchema>;

/**
 * What an action does, without what is said of it nor what follows its failure,
 * nor of those within it.
 */
function bare(action: AutomationAction): unknown {
  const unsaid = { description: undefined, goOn: undefined };
  if (action.type === "branch") {
    const { then: taken, otherwise, ...does } = action;
    const sides = [taken, otherwise ?? null];
    return { ...does, ...unsaid, sides: sides.map((side) => side?.map(bare)) };
  }
  return action.type === "for_each"
    ? { ...action, ...unsaid, actions: action.actions.map(bare) }
    : { ...action, ...unsaid };
}

/** A value written one way, whatever the order its keys were kept in. */
function written(value: unknown): string {
  return JSON.stringify(value, (_key, held: unknown) =>
    held !== null && typeof held === "object" && !Array.isArray(held)
      ? Object.fromEntries(
          Object.entries(held).sort(([a], [b]) => (a < b ? -1 : 1)),
        )
      : held,
  );
}

/** What was done before this place, or null where these actions have no such place. */
function doneBefore(
  actions: readonly AutomationAction[],
  { at, branch, rows }: Pick<RunPlace, "at" | "branch" | "rows">,
): string | null {
  const action = actions[at];
  if (!action) return null;
  const done: unknown[] = actions.slice(0, at).map(bare);
  const within = (steps: readonly AutomationStep[], step: number) =>
    steps.slice(0, step).map(bare);
  if (branch) {
    if (action.type !== "branch") return null;
    const { side, step } = branch;
    done.push(side, action.when, within(action[side] ?? [], step));
  } else if (rows) {
    if (action.type !== "for_each") return null;
    const furthest = Math.max(...rows.map(({ step }) => step));
    done.push(action.tableId, within(action.actions, furthest));
  }
  return createHash("sha256").update(written(done)).digest("base64");
}

/** The place a run stopped at, as it is kept. */
export function placeIn(
  actions: readonly AutomationAction[],
  place: Omit<RunPlace, "done">,
): RunPlace | null {
  const done = doneBefore(actions, place);
  return done === null ? null : { ...place, done };
}

/** Whether a run may go on from there: what it did before is still what comes before. */
export function placeStands(
  actions: readonly AutomationAction[],
  place: RunPlace,
): boolean {
  return doneBefore(actions, place) === place.done;
}

/** `placeStands`, for the places of many runs of the same actions. */
export function placesStanding(
  actions: readonly AutomationAction[],
): (place: RunPlace) => boolean {
  const known = new Map<string, string | null>();
  return (place) => {
    const { at, branch, rows } = place;
    const step = rows && Math.max(...rows.map((row) => row.step));
    const key = JSON.stringify([at, branch ?? null, step ?? null]);
    if (!known.has(key)) known.set(key, doneBefore(actions, place));
    return known.get(key) === place.done;
  };
}

/** The action a run goes on from, as the screens number them: `3`, `2.1`. */
export function placeNamed({ at, branch, rows }: RunPlace): string {
  const step = branch?.step ?? rows?.[0]?.step;
  return [at, ...(step === undefined ? [] : [step])]
    .map((place) => String(place + 1))
    .join(".");
}

/**
 * An action's number, and its number inside its branch or its loop, 0 outside
 * one: compared in that order, they say which comes first.
 */
export type ActionNumber = readonly [number, number];

/**
 * The first action a run has left to do. In a loop, any of its actions: which
 * of its rows another run did, nothing tells.
 */
export function firstLeft({ at, branch, rows }: RunPlace): ActionNumber {
  return [at + 1, branch ? branch.step + 1 : rows ? 1 : 0];
}

/** What the history says of a run that is no action. */
const NO_ACTION = new Set(["branch", "for_each", "wait", TAKEN_UP, LEFT_OUT]);

/** The last action these steps did, or null when they did none. */
export function lastDone(
  steps: ReadonlyArray<{ type: string; ok: boolean }>,
): ActionNumber | null {
  let last: ActionNumber | null = null;
  for (const { type, ok } of steps) {
    const [, top, inside, kind = ""] = STEP.exec(type) ?? [];
    if (!ok || top === undefined || NO_ACTION.has(kind)) continue;
    const done: ActionNumber = [Number(top), Number(inside ?? 0)];
    if (!last || atLeast(done, last)) last = done;
  }
  return last;
}

/** Whether one action comes after another, or is the same. */
export function atLeast(one: ActionNumber, other: ActionNumber): boolean {
  return one[0] === other[0] ? one[1] >= other[1] : one[0] > other[0];
}
