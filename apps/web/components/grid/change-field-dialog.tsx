import {
  Button,
  Dialog,
  DialogContent,
  DialogDraft,
  DialogFooter,
  Label,
  Select,
} from "@tableurdb/ui";
import { isBlankCell, ownValue } from "@tableurdb/core";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useId, useState, type SubmitEvent } from "react";
import type { LinkValue } from "../../lib/format";
import { sendFile, tableFileUrl } from "../../lib/send-file";
import type { CatalogColumn, RowItem } from "../../lib/types";
import { blankAnswer } from "../fields/field-editing";
import { LinkInput } from "../table/link-input";
import type { CellUpdate } from "../table/row-writes";
import { useTable, type CellValue } from "../table/table-context";
import { AnswerFields } from "../views/answer-fields";
import { useAnswers } from "../views/use-answers";
import { planFieldChange, takesOneValue } from "./field-change";

type ChangeProps = {
  /** The view's fields, in its order. */
  columns: readonly CatalogColumn[];
  rows: readonly RowItem[];
  onChange: (updates: CellUpdate[]) => void;
  onClose: () => void;
};

/** Gives one field the same value in every ticked row: one step to undo. */
export function ChangeFieldDialog(props: ChangeProps) {
  const { t } = useLingui();
  const id = useId();
  const { table } = useTable();
  const fields = props.columns.filter((column) =>
    takesOneValue(column, table.external !== null),
  );
  const [name, setName] = useState("");
  const column = fields.find((field) => field.name === name);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent
        title={plural(props.rows.length, {
          one: "Change a field in # row",
          other: "Change a field in # rows",
        })}
      >
        <div className="mb-4 flex flex-col gap-1">
          <Label htmlFor={`${id}-field`}>{t`Field`}</Label>
          <Select
            id={`${id}-field`}
            autoFocus
            value={name}
            onChange={(event) => setName(event.target.value)}
          >
            <option value="" disabled>
              {t`Choose a field`}
            </option>
            {fields.map((field) => (
              <option key={field.name} value={field.name}>
                {field.label}
              </option>
            ))}
          </Select>
        </div>
        {column ? (
          <ValueForm key={column.name} {...props} column={column} />
        ) : (
          <DialogFooter>
            <Button variant="ghost" onClick={props.onClose}>
              {t`Cancel`}
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** The value given to the field chosen, and what becomes of each row. */
function ValueForm(props: ChangeProps & { column: CatalogColumn }) {
  const { t } = useLingui();
  const { column, rows } = props;
  const { people, peopleFailed, locale, table, states } = useTable();
  const link = Boolean(column.relation);
  const [linked, setLinked] = useState<LinkValue[]>([]);
  const answers = useAnswers({
    given: {},
    opens: { [column.name]: link ? "" : blankAnswer(column.fieldType) },
    locale,
  });
  const asked = [{ column, label: t`New value`, required: column.required }];
  const answer = ownValue(answers.values, column.name);
  const empties =
    !column.required && (link ? linked.length === 0 : isBlankCell(answer));
  const plan = (value: CellValue | LinkValue[]) =>
    planFieldChange({
      rows,
      column,
      value,
      states,
      external: table.external !== null,
    });
  // Counted before the value is read: the rows that cannot change do not
  // depend on it.
  const { locked } = plan(link ? linked : null);
  const count = rows.length - locked;

  function submit(event: SubmitEvent) {
    event.preventDefault();
    if (link) {
      props.onChange(plan(linked).updates);
      return;
    }
    const read = answers.read(asked);
    if (!read) return;
    const value = (ownValue(read, column.name) ?? null) as CellValue;
    props.onChange(plan(value).updates);
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4">
      <DialogDraft changed={answers.changed || linked.length > 0} />
      <AnswerFields
        asked={asked}
        answers={answers}
        people={people}
        peopleFailed={peopleFailed}
        send={(_column, file) => sendFile(tableFileUrl(table.id), file)}
        control={() =>
          link ? (
            <LinkInput
              column={column}
              value={linked[0]?.id ?? ""}
              onChange={(rowId, label) =>
                setLinked(rowId === "" ? [] : [{ id: rowId, label }])
              }
            />
          ) : null
        }
      />
      {locked > 0 ? (
        <p role="status" className="text-sm text-muted-foreground">
          {plural(locked, {
            one: "# row cannot change here: it stays as it is.",
            other: "# rows cannot change here: they stay as they are.",
          })}
        </p>
      ) : null}
      <DialogFooter>
        <Button variant="ghost" onClick={props.onClose}>
          {t`Cancel`}
        </Button>
        <Button
          type="submit"
          variant={empties ? "danger" : "default"}
          disabled={count === 0}
        >
          {empties
            ? plural(count, {
                one: "Empty the field in # row",
                other: "Empty the field in # rows",
              })
            : plural(count, { one: "Change # row", other: "Change # rows" })}
        </Button>
      </DialogFooter>
    </form>
  );
}
