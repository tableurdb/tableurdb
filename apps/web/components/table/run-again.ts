import { type AutomationTrigger, triggerRow } from "@tableurdb/core";

type TriggerType = AutomationTrigger["type"];

/** What a listed run says of itself, as far as starting it again asks. */
type RunShown = {
  status: string;
  /** What started it: a trigger, or `manual`. */
  trigger: string;
  row: { id: string; title: string | null } | null;
};

/** Runs that were given what the log does not keep: a call's body, a comment, a row now gone. */
const GIVEN: ReadonlySet<string> = new Set<TriggerType>([
  "webhook",
  "commented",
  "row_deleted",
]);

/**
 * Whether a run that did not go to its end can be started again as it was:
 * on the row it was about, still there, or on none. `trigger` is what
 * starts the automation now, which may have changed since.
 */
export function canRunAgain(run: RunShown, trigger: TriggerType): boolean {
  if (["success", "waiting"].includes(run.status)) return false;
  if (GIVEN.has(run.trigger)) return false;
  if (triggerRow(trigger) === "none") return true;
  return (
    triggerRow(trigger) === "row" &&
    !GIVEN.has(trigger) &&
    typeof run.row?.title === "string"
  );
}
