import {
  type ButtonConfig,
  evaluateFilter,
  type FilterEvalContext,
  filterConditions,
  keepsOutLostOption,
} from "@tableurdb/core";
import type { CatalogColumn, RowItem } from "../../lib/types";

/**
 * What a button does on a row: it acts, the row does not meet its condition,
 * or the condition no longer reads, as when a field it names was deleted.
 */
export type ButtonState = "acts" | "unmet" | "unread";

/**
 * Whether a button acts on a row, read as the server will before it runs
 * anything. A condition on what is kept from the reader is not sent to them:
 * the button is offered, and the server answers.
 */
export function buttonState(
  when: ButtonConfig["when"],
  row: RowItem,
  reading: FilterEvalContext,
  columns: readonly Pick<CatalogColumn, "name" | "options">[],
): ButtonState {
  if (!when) return "acts";
  for (const condition of filterConditions(when)) {
    if (!reading.kinds.has(condition.column)) return "unread";
    const field = columns.find((column) => column.name === condition.column);
    if (keepsOutLostOption(condition, field?.options ?? undefined)) {
      return "unread";
    }
  }
  const met = evaluateFilter(when, row, reading);
  return met === null ? "unread" : met ? "acts" : "unmet";
}

/** What the server says of one automation behind a button that was pressed. */
type PressResult = {
  status: "success" | "waiting" | "failed" | "skipped" | "running" | "paced";
  error?: string | undefined;
  /** How many of its actions failed and were passed over. */
  passed?: number | undefined;
};

/**
 * What one press came to, of all the automations behind the button: the fault
 * of one is told before the others' success, and any that did not run says why.
 * One that waits did what comes before its wait, as it was asked to. What was
 * passed over, as its author asked, is counted.
 */
export function pressOutcome(
  results: readonly PressResult[],
): { ran: true; passed: number } | "running" | { error: string | undefined } {
  const undone =
    results.find(({ status }) => status === "failed") ??
    results.find(({ status }) => !["success", "waiting"].includes(status));
  if (!undone) {
    const passed = results.reduce((all, one) => all + (one.passed ?? 0), 0);
    return { ran: true, passed };
  }
  return undone.status === "running" ? "running" : { error: undone.error };
}
