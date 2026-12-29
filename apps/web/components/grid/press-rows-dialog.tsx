import { MAX_PRESSED_ROWS } from "@tableurdb/core";
import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  Label,
  Select,
} from "@tableurdb/ui";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { useErrorText } from "../../lib/errors";
import { shownText } from "../../lib/formatted-text";
import { trpc } from "../../lib/trpc";
import type { RowItem } from "../../lib/types";
import { Refusal, useRefusal } from "../shell/dialogs";
import { useTable } from "../table/table-context";
import {
  NONE_PRESSED,
  pressEach,
  type PressableButton,
  type PressTally,
  rowsActedOn,
} from "./press-rows";

/** How many rows that failed are named: their runs say the others. */
const NAMED = 10;

type PressProps = {
  /** The view's buttons that run automations. */
  buttons: readonly PressableButton[];
  /** The rows ticked, as the view holds them now. */
  rows: readonly RowItem[];
  onClose: () => void;
};

/**
 * Presses one button on every ticked row, one after the other, saying how far
 * it is. Closed or stopped on its way, it finishes what it asked and says what
 * was done and what was not.
 */
export function PressRowsDialog(props: PressProps) {
  const { t } = useLingui();
  const { buttons, rows, onClose } = props;
  const table = useTable();
  const id = useId();
  const refusal = useRefusal();
  const [name, setName] = useState(buttons[0]?.column.name ?? "");
  const [phase, setPhase] = useState<"asked" | "pressing" | "told">("asked");
  const [tally, setTally] = useState<PressTally>(NONE_PRESSED);
  const [waiting, setWaiting] = useState(false);
  const [stopping, setStopping] = useState(false);
  const stopped = useRef(false);
  useEffect(
    () => () => {
      stopped.current = true;
    },
    [],
  );
  // The one chosen may have left the view since: the list shows its first.
  const chosen =
    buttons.find(({ column }) => column.name === name) ?? buttons[0];
  const { rowIds, unmet, unread } = rowsActedOn(
    rows,
    chosen?.button.when,
    table,
  );
  // Fixed as the presses begin: they change the rows the condition reads, and
  // may take one off the view.
  const [pressed, setPressed] = useState({ rows, total: 0 });
  const count = phase === "asked" ? rows.length : pressed.rows.length;

  async function press(column: string) {
    setPressed({ rows, total: rowIds.length });
    setPhase("pressing");
    stopped.current = false;
    const { tally: last, refused } = await pressEach(rowIds, {
      atOnce: MAX_PRESSED_ROWS,
      press: (some) =>
        trpc.automations.pressButtonOnRows.mutate({
          tableId: table.table.id,
          rowIds: some,
          column,
          timeZone: table.reading.timeZone,
        }),
      onStep: (step, waits) => {
        setTally(step);
        setWaiting(waits);
      },
      stopped: () => stopped.current,
      pause: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    });
    setTally(last);
    if (last.unsure > 0) {
      refusal.show(
        plural(last.unsure, {
          one: "No answer came for # row: the button may have run on it. Look at it before you press again.",
          other:
            "No answer came for # rows: the button may have run on some of them. Look at them before you press again.",
        }),
      );
    } else if (refused !== null) {
      refusal.say(refused);
    }
    if (last.ran > 0 && last.ran === rowIds.length && last.passed === 0) {
      toast.success(
        plural(last.ran, {
          one: "The button ran on # row.",
          other: "The button ran on # rows.",
        }),
      );
      onClose();
      return;
    }
    setPhase("told");
  }

  function stop() {
    stopped.current = true;
    setStopping(true);
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (open) return;
        if (phase === "pressing") stop();
        else onClose();
      }}
    >
      <DialogContent
        disposable
        title={plural(count, {
          one: "Press a button on # row",
          other: "Press a button on # rows",
        })}
      >
        {phase === "asked" ? (
          <form
            noValidate
            className="flex flex-col gap-4 text-sm"
            onSubmit={(event) => {
              event.preventDefault();
              if (chosen) void press(chosen.column.name);
            }}
          >
            <div className="flex flex-col gap-1">
              <Label htmlFor={`${id}-button`}>{t`Button`}</Label>
              <Select
                id={`${id}-button`}
                autoFocus
                value={chosen?.column.name ?? ""}
                onChange={(event) => setName(event.target.value)}
              >
                {buttons.map(({ column, button }) => (
                  <option key={column.name} value={column.name}>
                    {column.label === button.label
                      ? button.label
                      : `${button.label} (${column.label})`}
                  </option>
                ))}
              </Select>
            </div>
            {unread ? (
              <p role="status" className="text-muted-foreground">
                {t`The button’s condition names a field that is gone or has changed: whoever manages the table can set it again.`}
              </p>
            ) : unmet > 0 ? (
              <p role="status" className="text-muted-foreground">
                {plural(unmet, {
                  one: "# row does not meet the button’s condition: it stays as it is.",
                  other:
                    "# rows do not meet the button’s condition: they stay as they are.",
                })}
              </p>
            ) : null}
            {chosen?.button.confirm ? <p>{chosen.button.confirm}</p> : null}
            <DialogFooter className="mt-0">
              <Button variant="ghost" onClick={onClose}>
                {t`Cancel`}
              </Button>
              <Button type="submit" disabled={!chosen || rowIds.length === 0}>
                {plural(rowIds.length, {
                  one: "Press on # row",
                  other: "Press on # rows",
                })}
              </Button>
            </DialogFooter>
          </form>
        ) : phase === "pressing" ? (
          <Pressing
            done={tally.done}
            total={pressed.total}
            waiting={waiting}
            stopping={stopping}
            onStop={stop}
          />
        ) : (
          <div className="flex flex-col gap-4 text-sm">
            <Told tally={tally} total={pressed.total} rows={pressed.rows} />
            <Refusal text={refusal.text} />
            <DialogFooter className="mt-0">
              <Button autoFocus onClick={onClose}>
                {t`Close`}
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** How far the presses are, and the way to stop them. */
function Pressing(props: {
  done: number;
  total: number;
  /** This minute's runs are all taken: the rest waits for the next. */
  waiting: boolean;
  stopping: boolean;
  onStop: () => void;
}) {
  const { t } = useLingui();
  const { done, total, waiting, stopping } = props;
  return (
    <div className="flex flex-col gap-3 text-sm">
      <p role="status">
        {stopping ? t`Stopping…` : t`Rows pressed: ${{ done }} of ${{ total }}`}
      </p>
      <div
        className="h-2 contrast-edge overflow-hidden rounded bg-muted"
        role="progressbar"
        aria-label={t`Rows pressed`}
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={done}
      >
        <div
          className="h-full bg-primary transition-[width]"
          style={{ width: `${total > 0 ? (done / total) * 100 : 0}%` }}
        />
      </div>
      <p role="status" className="text-muted-foreground empty:hidden">
        {waiting && !stopping
          ? t`The runs of this minute are all taken: the rest waits for the next one.`
          : null}
      </p>
      <DialogFooter className="mt-0">
        <Button
          variant="ghost"
          autoFocus
          disabled={stopping}
          onClick={props.onStop}
        >
          {t`Stop`}
        </Button>
      </DialogFooter>
    </div>
  );
}

/** What became of each row, the ones that failed by their name. */
function Told(props: {
  tally: PressTally;
  total: number;
  rows: readonly RowItem[];
}) {
  const { t } = useLingui();
  const errorText = useErrorText();
  const { columns, locale, people } = useTable();
  const { tally, total, rows } = props;
  const primary = columns.find((column) => column.isPrimary);
  const nameOf = (rowId: string) => {
    const row = rows.find((item) => item.id === rowId);
    const said =
      primary && row
        ? shownText(row[primary.name as keyof RowItem], primary, locale, people)
        : "";
    return said || t`Untitled`;
  };
  const kept = total - tally.done - tally.unsure;
  const more = tally.failed.length - NAMED;
  return (
    <div role="status" className="flex flex-col gap-2">
      <p>
        {plural(tally.ran, {
          one: "The button ran on # row.",
          other: "The button ran on # rows.",
        })}
      </p>
      {tally.passed > 0 ? (
        <p>
          {plural(tally.passed, {
            one: "On # row, an action failed and what follows was done.",
            other: "On # rows, an action failed and what follows was done.",
          })}
        </p>
      ) : null}
      {tally.left > 0 ? (
        <p>
          {plural(tally.left, {
            one: "It did not act on # row, left as it is.",
            other: "It did not act on # rows, left as they are.",
          })}
        </p>
      ) : null}
      {tally.running > 0 ? (
        <p>
          {plural(tally.running, {
            one: "It was already running on # row.",
            other: "It was already running on # rows.",
          })}
        </p>
      ) : null}
      {kept > 0 ? (
        <p>
          {plural(kept, {
            one: "It was not pressed on # row.",
            other: "It was not pressed on # rows.",
          })}
        </p>
      ) : null}
      {tally.failed.length > 0 ? (
        <>
          <p>
            {plural(tally.failed.length, {
              one: "It failed on # row:",
              other: "It failed on # rows:",
            })}
          </p>
          <ul className="flex flex-col gap-1 border-l-2 border-danger pl-3">
            {tally.failed.slice(0, NAMED).map(({ rowId, error }) => (
              <li key={rowId} className="break-words">
                <span className="font-medium">{nameOf(rowId)}</span>
                {": "}
                {error ? errorText(error) : "—"}
              </li>
            ))}
          </ul>
          {more > 0 ? (
            <p>{plural(more, { one: "and # more", other: "and # more" })}</p>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
