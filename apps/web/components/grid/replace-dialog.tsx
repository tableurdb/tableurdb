import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogFooter,
  Input,
  Label,
  Select,
} from "@tableurdb/ui";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useId, useState, type SubmitEvent } from "react";
import { readingInCell } from "../../lib/cell-reading";
import { useSubmitGuard } from "../../lib/submit-guard";
import type { CatalogColumn, RowItem } from "../../lib/types";
import type { CellUpdate } from "../table/row-writes";
import { useTable } from "../table/table-context";
import { MAX_RANGE_ROWS } from "./grid-edits";
import {
  excerpt,
  isReplaceable,
  planReplace,
  type Replacement,
  type ReplacePlan,
} from "./grid-replace";

/** The rows a replacement reads, or why there are none to read. */
export type RowsToReplace = RowItem[] | NoRows;
/** `moved`: the cells selected are no longer those, or not together. */
type NoRows = "too_many" | "unread" | "moved";

type ReplaceProps = {
  /** The view's fields, in its order: those it cannot write are counted. */
  columns: readonly CatalogColumn[];
  /** The selected cells, when they are more than one. */
  selected: { cells: number; columns: readonly CatalogColumn[] } | null;
  read: (selected: boolean) => Promise<RowsToReplace>;
  onReplace: (updates: CellUpdate[], cells: number) => void;
  onClose: () => void;
};

/**
 * How many of the cells found are shown before they are written: few enough
 * for the button that writes them to stay in sight on a laptop.
 */
const SHOWN = 3;
const SELECTED = "selected";
const EVERY = "every";
/** Before a field's name in the list, which could be one of the two above. */
const FIELD = "field:";

/**
 * Finds a text in the cells and puts another in its place. What it is about
 * to write is counted and shown first; written, it is one step to undo.
 */
export function ReplaceDialog(props: ReplaceProps) {
  const { t } = useLingui();
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent disposable title={t`Find and replace`}>
        <ReplaceForm {...props} />
      </DialogContent>
    </Dialog>
  );
}

function ReplaceForm(props: ReplaceProps) {
  const { t } = useLingui();
  const table = useTable();
  const id = useId();
  const { busy, guard } = useSubmitGuard();
  const [given, setGiven] = useState<Replacement>({
    find: "",
    replace: "",
    matchCase: false,
    wholeCell: false,
  });
  const [where, setWhere] = useState(props.selected ? SELECTED : EVERY);
  // What was found, and for which words and place: once another is asked
  // for, even while it is read, it is found again before any is written.
  const [answer, setAnswer] = useState<{
    given: Replacement;
    where: string;
    found: ReplacePlan | NoRows;
  }>();
  const found =
    answer?.given === given && answer.where === where
      ? answer.found
      : undefined;
  const plan = typeof found === "object" ? found : undefined;
  const count = plan?.changes.length ?? 0;

  function change(patch: Partial<Replacement>) {
    setGiven({ ...given, ...patch });
  }

  function columnsThere(): readonly CatalogColumn[] {
    if (where === SELECTED) return props.selected?.columns ?? [];
    if (where === EVERY) return props.columns;
    return props.columns.filter(({ name }) => `${FIELD}${name}` === where);
  }

  async function find() {
    const rows = await props.read(where === SELECTED);
    setAnswer({
      given,
      where,
      found:
        typeof rows === "string"
          ? rows
          : planReplace({
              rows,
              columns: columnsThere(),
              replacement: given,
              states: table.states,
              reading: readingInCell(table.locale),
            }),
    });
  }

  function submit(event: SubmitEvent) {
    event.preventDefault();
    if (given.find === "") return;
    if (plan && count > 0) {
      props.onReplace(plan.updates, count);
      return;
    }
    void guard(find);
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <Label htmlFor={`${id}-find`}>{t`Find`}</Label>
        <Input
          id={`${id}-find`}
          autoFocus
          autoComplete="off"
          value={given.find}
          onChange={(event) => change({ find: event.target.value })}
        />
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor={`${id}-replace`}>{t`Replace with`}</Label>
        <Input
          id={`${id}-replace`}
          autoComplete="off"
          value={given.replace}
          onChange={(event) => change({ replace: event.target.value })}
        />
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor={`${id}-where`}>{t`Look in`}</Label>
        <Select
          id={`${id}-where`}
          value={where}
          onChange={(event) => setWhere(event.target.value)}
        >
          {props.selected ? (
            <option value={SELECTED}>
              {plural(props.selected.cells, {
                one: "The # cell selected",
                other: "The # cells selected",
              })}
            </option>
          ) : null}
          <option value={EVERY}>{t`Every text field of this view`}</option>
          {props.columns.filter(isReplaceable).map((column) => (
            <option key={column.name} value={`${FIELD}${column.name}`}>
              {column.label}
            </option>
          ))}
        </Select>
      </div>
      <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
        <label className="flex min-h-6 items-center gap-2">
          <Checkbox
            checked={given.matchCase}
            onChange={(event) => change({ matchCase: event.target.checked })}
          />
          {t`Match upper and lower case`}
        </label>
        <label className="flex min-h-6 items-center gap-2">
          <Checkbox
            checked={given.wholeCell}
            onChange={(event) => change({ wholeCell: event.target.checked })}
          />
          {t`The whole cell only`}
        </label>
      </div>
      <div role="status" className="flex flex-col gap-2 text-sm">
        {found === "too_many"
          ? plural(MAX_RANGE_ROWS, {
              one: "This reads # row at most. Search or filter the view first, or select the cells.",
              other:
                "This reads # rows at most. Search or filter the view first, or select the cells.",
            })
          : null}
        {found === "unread" ? t`Could not load the rows` : null}
        {found === "moved"
          ? t`The rows changed meanwhile: select the cells again.`
          : null}
        {plan ? <Found plan={plan} /> : null}
      </div>
      <DialogFooter>
        <Button variant="ghost" onClick={props.onClose}>
          {t`Cancel`}
        </Button>
        <Button type="submit" disabled={busy || given.find === ""}>
          {count > 0
            ? plural(count, {
                one: "Replace in # cell",
                other: "Replace in # cells",
              })
            : t`Find`}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** What a replacement will write, its first cells shown, and what it leaves. */
function Found(props: { plan: ReplacePlan }) {
  const { t } = useLingui();
  const { changes, locked, refused } = props.plan;
  const more = changes.length - SHOWN;
  return (
    <>
      {changes.length === 0 ? <p>{t`Nothing to replace`}</p> : null}
      {changes.length > 0 ? (
        <ul className="flex flex-col gap-1.5 rounded-md border border-border px-3 py-2">
          {changes.slice(0, SHOWN).map((change, index) => (
            <li key={index} className="grid grid-cols-[6rem_1fr] gap-x-3">
              <span className="row-span-2 truncate text-xs leading-5 text-muted-foreground">
                {change.column.label}
              </span>
              <del className="truncate text-muted-foreground">
                {excerpt(change.before, change.at)}
              </del>
              <ins className="truncate no-underline">
                {change.after === ""
                  ? t`No value`
                  : excerpt(change.after, change.at)}
              </ins>
            </li>
          ))}
          {more > 0 ? (
            <li className="text-muted-foreground">
              {plural(more, {
                one: "and # more cell",
                other: "and # more cells",
              })}
            </li>
          ) : null}
        </ul>
      ) : null}
      {locked > 0 ? (
        <p>
          {plural(locked, {
            one: "# cell holds it and cannot be changed: it stays as it is.",
            other:
              "# cells hold it and cannot be changed: they stay as they are.",
          })}
        </p>
      ) : null}
      {refused > 0 ? (
        <p>
          {plural(refused, {
            one: "# cell stays as it is: its field does not take the new text.",
            other:
              "# cells stay as they are: their fields do not take the new text.",
          })}
        </p>
      ) : null}
    </>
  );
}
