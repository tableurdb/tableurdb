/**
 * A button pressed on several rows, one after the other: each is a press of
 * its own (`pressButton`), held to the button's condition, and one the button
 * does not act on is left as it is without stopping the others.
 */
import { AppError, ceilingOf } from "@tableurdb/core";
import { type AutomationDeps, pressButton } from "./automations.js";
import type { TableRow } from "./data/engine.js";

/** How long one request goes on starting presses, in milliseconds. */
export const PRESSING_MS = ceilingOf("automation.pressing_ms");

type Results = Awaited<ReturnType<typeof pressButton>>;

type PressedRow = {
  rowId: string;
  /**
   * `left`: the button does not act on it, or it is out of their reach.
   * `running`: someone had just pressed it.
   */
  status: "success" | "failed" | "running" | "left";
  error?: string;
  /** How many actions failed and were passed over, where it ran. */
  passed?: number;
};

export type PressedRows = {
  /** The first of the rows asked for, those there was time for. */
  rows: PressedRow[];
  /** The next one waits for a minute with a place left for its runs. */
  paced: boolean;
};

/** Presses a button on these rows; `reached` are those they may write. */
export function pressButtonOnRows(
  deps: AutomationDeps,
  input: {
    userId: string;
    table: TableRow;
    rowIds: readonly string[];
    reached: ReadonlySet<string>;
    column: string;
    timeZone?: string | undefined;
    readsWhole: boolean;
  },
): Promise<PressedRows> {
  const { rowIds, reached, ...press } = input;
  return pressInTurn(rowIds, async (rowId) => {
    if (!reached.has(rowId)) throw new AppError("button_inactive");
    return pressButton(deps, { ...press, rowId });
  });
}

/**
 * Presses these rows in their order, for as long as a request may take: those
 * answered for come first in the list given, and whoever asked sends the rest
 * again. A press that throws ran nothing (`pressButton`): what was done is told
 * first, and the same refusal comes back alone when the rest is asked.
 */
export async function pressInTurn(
  rowIds: readonly string[],
  press: (rowId: string) => Promise<Results>,
  now: () => number = Date.now,
): Promise<PressedRows> {
  const until = now() + PRESSING_MS;
  const rows: PressedRow[] = [];
  for (const rowId of rowIds) {
    if (rows.length > 0 && now() >= until) break;
    try {
      const results = await press(rowId);
      if (results.some(({ status }) => status === "paced")) {
        return { rows, paced: true };
      }
      rows.push(pressedRow(rowId, results));
    } catch (error) {
      if (error instanceof AppError && error.code === "button_inactive") {
        rows.push({ rowId, status: "left" });
        continue;
      }
      if (rows.length > 0) break;
      throw error;
    }
  }
  return { rows, paced: false };
}

/**
 * One row's press, whatever number of automations stand behind the button: one
 * that did not run says why, as one that failed does.
 */
function pressedRow(rowId: string, results: Results): PressedRow {
  const undone =
    results.find(({ status }) => status === "failed") ??
    results.find(({ status }) => status === "skipped");
  if (undone) {
    const { error } = undone;
    return {
      rowId,
      status: "failed",
      ...(error === undefined ? {} : { error }),
    };
  }
  const running = results.some(({ status }) => status === "running");
  const passed = results.reduce((all, one) => all + (one.passed ?? 0), 0);
  return {
    rowId,
    status: running ? "running" : "success",
    ...(passed > 0 ? { passed } : {}),
  };
}
