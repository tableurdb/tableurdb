import type { ButtonConfig } from "@tableurdb/core";
import { unreached } from "../../lib/errors";
import { type CatalogColumn, grants, type RowItem } from "../../lib/types";
import { buttonOf } from "../fields/button-cell";
import { type ButtonState, buttonState } from "../fields/button-state";
import type { TableContextValue } from "../table/table-context";

/** A button field whose press runs automations. */
export type PressableButton = { column: CatalogColumn; button: ButtonConfig };

/**
 * The buttons of a view that several rows may be pressed on at once: those
 * that run automations, for who may run them. One that opens an address would
 * open as many windows, which a browser stops.
 */
export function pressableButtons(
  columns: readonly CatalogColumn[],
  role: TableContextValue["role"],
): PressableButton[] {
  if (!grants(role, "rows.write")) return [];
  return columns.flatMap((column) => {
    const button = buttonOf(column);
    return button?.action === "run_automation" ? [{ column, button }] : [];
  });
}

/** Of these rows, those the button acts on, and why not on the others. */
export function rowsActedOn(
  rows: readonly RowItem[],
  when: ButtonConfig["when"],
  { reading, columns }: Pick<TableContextValue, "reading" | "columns">,
): { rowIds: string[]; unmet: number; unread: boolean } {
  const states = rows.map((row): [string, ButtonState] => [
    row.id,
    buttonState(when, row, reading, columns),
  ]);
  return {
    rowIds: states.flatMap(([id, state]) => (state === "acts" ? [id] : [])),
    unmet: states.filter(([, state]) => state === "unmet").length,
    unread: states.some(([, state]) => state === "unread"),
  };
}

/** What the server says of one row it was asked to press the button on. */
type PressedRow = {
  rowId: string;
  status: "success" | "failed" | "running" | "left";
  error?: string | undefined;
  passed?: number | undefined;
};

/** What it says of a request: `paced`, the rest waits for its automations' next minute. */
type PressedRows = { rows: readonly PressedRow[]; paced: boolean };

/** How many seconds go by before the rows of a full minute are asked again. */
const PACED_SECONDS = 5;

/** What became of the rows pressed so far. */
export type PressTally = {
  /** The rows answered for. */
  done: number;
  ran: number;
  /** Of those, the rows where an action failed and was passed over. */
  passed: number;
  /** Rows the server left as they were: changed since the page read them. */
  left: number;
  /** Rows whose button someone had just pressed. */
  running: number;
  /** Rows sent to a server that never answered: the button may have run. */
  unsure: number;
  failed: Array<{ rowId: string; error: string | undefined }>;
};

export const NONE_PRESSED: PressTally = {
  done: 0,
  ran: 0,
  passed: 0,
  left: 0,
  running: 0,
  unsure: 0,
  failed: [],
};

/** The tally with what the server says of some more rows. */
export function withPressed(
  tally: PressTally,
  rows: readonly PressedRow[],
): PressTally {
  const count = (status: PressedRow["status"]) =>
    rows.filter((row) => row.status === status).length;
  return {
    done: tally.done + rows.length,
    ran: tally.ran + count("success"),
    passed: tally.passed + rows.filter((row) => row.passed).length,
    left: tally.left + count("left"),
    running: tally.running + count("running"),
    unsure: tally.unsure,
    failed: [
      ...tally.failed,
      ...rows.flatMap(({ rowId, status, error }) =>
        status === "failed" ? [{ rowId, error }] : [],
      ),
    ],
  };
}

/**
 * Presses the button on these rows, asking again for those the server had no
 * time for, until all are answered for or `stopped` says so. Tells `onStep`
 * the tally after each answer, and whether the rest waits. What was done is
 * known when a request is refused (`refused`), and so is what may have been
 * when none came back.
 */
export async function pressEach(
  rowIds: readonly string[],
  input: {
    atOnce: number;
    press: (rowIds: string[]) => Promise<PressedRows>;
    onStep: (tally: PressTally, waiting: boolean) => void;
    stopped: () => boolean;
    pause: (ms: number) => Promise<void>;
  },
): Promise<{ tally: PressTally; refused: unknown }> {
  let tally = NONE_PRESSED;
  while (tally.done < rowIds.length && !input.stopped()) {
    const asked = rowIds.slice(tally.done, tally.done + input.atOnce);
    let answer: PressedRows;
    try {
      answer = await input.press(asked);
    } catch (cause) {
      const unsure = unreached(cause) ? asked.length : 0;
      return { tally: { ...tally, unsure }, refused: cause };
    }
    const { rows, paced } = answer;
    // A server that answers for none would be asked for ever.
    if (rows.length === 0 && !paced) break;
    tally = withPressed(tally, rows);
    input.onStep(tally, paced);
    for (let s = 0; paced && s < PACED_SECONDS && !input.stopped(); s += 1) {
      await input.pause(1000);
    }
  }
  return { tally, refused: null };
}
