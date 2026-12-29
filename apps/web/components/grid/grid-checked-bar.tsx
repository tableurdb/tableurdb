import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";

/**
 * Over the grid while rows are ticked in its margin: how many, and what
 * is done to them all, one thing at a time: a second click while the
 * first is under way would copy them twice.
 */
export function CheckedRowsBar(props: {
  count: number;
  onDeselect: () => void;
  /** Gives one field the same value in them; unset where none can change. */
  onChange: (() => void) | undefined;
  /** Presses a button on them; unset where the view has none to press. */
  onPress: (() => void) | undefined;
  /** Copies them; unset where rows cannot be added. */
  onDuplicate: (() => void) | undefined;
  /** Deletes them; unset where rows cannot be deleted. */
  onDelete: (() => void) | undefined;
  /** A copy or a deletion is under way. */
  busy: boolean;
}) {
  const { t } = useLingui();
  return (
    <div className="absolute top-1 left-1/2 z-panel flex w-max max-w-full -translate-x-1/2 flex-wrap items-center gap-x-2 rounded-sm border border-border bg-card px-3 py-1.5 text-sm shadow-lg">
      <span>
        {plural(props.count, {
          one: "# row selected",
          other: "# rows selected",
        })}
      </span>
      <button
        type="button"
        className="rounded-md px-2 py-0.5 hover:bg-muted"
        onClick={props.onDeselect}
      >
        {t`Deselect`}
      </button>
      {props.onChange ? (
        <button
          type="button"
          className="rounded-md px-2 py-0.5 hover:bg-muted disabled:opacity-50"
          disabled={props.busy}
          onClick={props.onChange}
        >
          {t`Change a field`}
        </button>
      ) : null}
      {props.onPress ? (
        <button
          type="button"
          className="rounded-md px-2 py-0.5 hover:bg-muted disabled:opacity-50"
          disabled={props.busy}
          onClick={props.onPress}
        >
          {t`Press a button`}
        </button>
      ) : null}
      {props.onDuplicate ? (
        <button
          type="button"
          className="rounded-md px-2 py-0.5 hover:bg-muted disabled:opacity-50"
          disabled={props.busy}
          onClick={props.onDuplicate}
        >
          {t`Duplicate`}
        </button>
      ) : null}
      {props.onDelete ? (
        <button
          type="button"
          className="rounded-md px-2 py-0.5 text-danger hover:bg-muted disabled:opacity-50"
          disabled={props.busy}
          onClick={props.onDelete}
        >
          {t`Delete`}
        </button>
      ) : null}
    </div>
  );
}
