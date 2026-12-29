import { useLingui } from "@lingui/react/macro";
import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogFooter,
  Label,
  Select,
} from "@tableurdb/ui";
import { useId, useState } from "react";
import { grants, type CatalogBase, type CatalogTable } from "../../lib/types";
import { workspaceGroups } from "../../lib/workspace-groups";
import { changedElsewhere } from "./copy-table-model";
import { Refusal, useAction } from "./dialogs";

/**
 * Copies a table into another base: which one, with its rows or without,
 * and what the copy has otherwise, said before it is made.
 */
export function CopyTableDialog(props: {
  table: CatalogTable;
  /** Those of its base, which its links lead to. */
  siblings: readonly CatalogTable[];
  /** The bases it may go to, one at least. */
  targets: readonly CatalogBase[];
  onCopy: (target: CatalogBase, withData: boolean) => Promise<unknown>;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const { table, targets, onClose } = props;
  const mayTakeRows = grants(table.role, "data.export");
  const [baseId, setBaseId] = useState(targets[0]?.id);
  const [withRows, setWithRows] = useState(mayTakeRows);
  const [busy, setBusy] = useState(false);
  const { run, refusal } = useAction();
  const listId = useId();
  // One that went away while the dialog is open leaves none chosen: the rows
  // go where they were sent, or nowhere.
  const target = targets.find((base) => base.id === baseId);
  const groups = workspaceGroups(targets);
  const options = (bases: readonly CatalogBase[]) =>
    bases.map((base) => (
      <option key={base.id} value={base.id}>
        {base.name}
      </option>
    ));
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        disposable
        title={t`Copy “${{ name: table.name }}” to another base`}
      >
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!target) return;
            setBusy(true);
            void run(() => props.onCopy(target, withRows)).then((done) => {
              setBusy(false);
              if (done) onClose();
            });
          }}
        >
          <div className="flex flex-col gap-1">
            <Label htmlFor={listId}>{t`Base`}</Label>
            <Select
              id={listId}
              value={target?.id ?? ""}
              onChange={(event) => setBaseId(event.target.value)}
            >
              {target ? null : (
                <option value="" disabled>
                  {t`Choose a base`}
                </option>
              )}
              {groups.length > 1
                ? groups.map((group) => (
                    <optgroup key={group.id} label={group.name ?? t`Workspace`}>
                      {options(group.bases)}
                    </optgroup>
                  ))
                : options(targets)}
            </Select>
          </div>
          {mayTakeRows ? (
            <label className="flex min-h-6 items-center gap-2 text-sm">
              <Checkbox
                checked={withRows}
                onChange={(event) => setWithRows(event.target.checked)}
              />
              {t`With its rows`}
            </label>
          ) : null}
          {target ? (
            <CopyDiffers
              table={table}
              siblings={props.siblings}
              target={target}
              withRows={withRows}
            />
          ) : null}
          <Refusal text={refusal} />
          <DialogFooter>
            <Button variant="ghost" onClick={onClose}>
              {t`Cancel`}
            </Button>
            <Button type="submit" disabled={busy || !target}>
              {t`Copy`}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** What the copy has otherwise than the table, and who will read it. */
function CopyDiffers(props: {
  table: CatalogTable;
  siblings: readonly CatalogTable[];
  target: CatalogBase;
  withRows: boolean;
}) {
  const { t } = useLingui();
  const { links, linksLeft, files, people } = changedElsewhere(
    props.table,
    (tableId) =>
      props.siblings.some(
        ({ id, role }) =>
          id === tableId && (!props.withRows || grants(role, "data.export")),
      ),
  );
  const said = [
    ...(props.withRows
      ? [
          t`Whoever reads the base “${{ base: props.target.name }}” will read these rows and their comments.`,
        ]
      : []),
    ...(links.length > 0
      ? [
          t`Links to other tables become text, the names they show: ${{ fields: links.join(", ") }}. The fields that read through them stay here.`,
        ]
      : []),
    ...(linksLeft.length > 0
      ? [
          t`Links to tables you may not export stay here: ${{ fields: linksLeft.join(", ") }}.`,
        ]
      : []),
    ...(props.withRows && files ? [t`Its files stay here.`] : []),
    ...(props.withRows && people
      ? [
          t`A person without access to that base is left out of Collaborator fields. Authors keep their names.`,
        ]
      : []),
  ];
  if (said.length === 0) return null;
  return (
    <ul className="flex list-disc flex-col gap-1 pl-4 text-sm text-muted-foreground">
      {said.map((line) => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  );
}
