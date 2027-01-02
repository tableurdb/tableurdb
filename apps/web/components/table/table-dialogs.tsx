import type { CatalogColumn, CatalogTable } from "../../lib/types";
import { FieldEditor, type FieldEditorTarget } from "../fields/field-editor";
import { ProposalsWaitingDialog } from "../record/proposals-waiting-dialog";
import { ConfirmDialog } from "../shell/dialogs";
import { DeleteFieldDialog } from "./delete-field-dialog";
import {
  RowTemplateDialog,
  RowTemplatesDialog,
  type TemplateDraft,
} from "./row-templates";
import { RowTrashDialog } from "./row-trash-dialog";
import type { AskedPress } from "./table-context";
import { TakeSettingsDialog, type ShownView } from "./take-settings";
import type { ReasonAnswer } from "./use-reason";
import type { ViewTrial } from "./use-view-settings";
import type { ViewPatch } from "./view-toolbar";

/** The dialog a table's page has open: one at a time, each modal. */
export type TableDialog =
  | { kind: "field"; target: FieldEditorTarget }
  | { kind: "delete-field"; column: CatalogColumn }
  | { kind: "press"; press: AskedPress }
  | { kind: "trash" }
  | { kind: "proposals" }
  | { kind: "take-settings" }
  | { kind: "templates" }
  | { kind: "template"; draft: TemplateDraft; listed: boolean };

/**
 * The dialog the page opened, with what it changes read again once it
 * is done: the catalog, the rows, or both.
 */
export function TableDialogs(props: {
  dialog: TableDialog | null;
  onClose: () => void;
  onOpen: (dialog: TableDialog) => void;
  /** The fields in the view's order, as a template asks them. */
  columns: readonly CatalogColumn[];
  table: CatalogTable;
  tables: readonly CatalogTable[];
  removeField: (column: CatalogColumn) => Promise<void>;
  refreshRows: () => void;
  /** Rows came back from the trash, some under another key. */
  followKeys: (became: ReadonlyArray<{ was: string; is: string }>) => void;
  /** Asks why, for a restore out of the trash. */
  askReason: () => Promise<ReasonAnswer>;
  /** Opens a row on the changes proposed to it. */
  openRow: (rowId: string) => void;
  /** The open view, and those that may give it their settings. */
  taking: { to: ShownView; others: readonly ShownView[] } | undefined;
  /** Changes the open view's settings, for whom its bar says. */
  onPatch: (patch: ViewPatch) => void;
  trial: ViewTrial | undefined;
}) {
  const { dialog, onClose, table } = props;
  switch (dialog?.kind) {
    case undefined:
      return null;
    case "field":
      return (
        <FieldEditor
          open
          onOpenChange={(open) => !open && onClose()}
          target={dialog.target}
          table={table}
          tables={props.tables}
          onDelete={(column) => props.onOpen({ kind: "delete-field", column })}
        />
      );
    case "delete-field":
      return (
        <DeleteFieldDialog
          column={dialog.column}
          table={table}
          tables={props.tables}
          onClose={onClose}
          onDelete={props.removeField}
        />
      );
    case "press":
      return (
        <ConfirmDialog
          open
          onOpenChange={(open) => !open && onClose()}
          title={dialog.press.label}
          description={dialog.press.question}
          confirmLabel={dialog.press.label}
          onConfirm={dialog.press.act}
        />
      );
    case "trash":
      return (
        <RowTrashDialog
          tableId={table.id}
          external={table.external !== null}
          askReason={props.askReason}
          onClose={onClose}
          onRestored={(became) => {
            props.followKeys(became);
            props.refreshRows();
          }}
        />
      );
    case "proposals":
      return (
        <ProposalsWaitingDialog
          onClose={onClose}
          onOpenRow={(rowId) => {
            onClose();
            props.openRow(rowId);
          }}
        />
      );
    case "take-settings":
      return props.taking ? (
        <TakeSettingsDialog
          to={props.taking.to}
          others={props.taking.others}
          trial={props.trial}
          onTake={props.onPatch}
          onClose={onClose}
        />
      ) : null;
    case "templates":
      return (
        <RowTemplatesDialog
          onEdit={(draft) =>
            props.onOpen({ kind: "template", draft, listed: true })
          }
          onClose={onClose}
        />
      );
    case "template":
      return (
        <RowTemplateDialog
          draft={dialog.draft}
          columns={props.columns}
          // Opened from the list, it goes back to it.
          onClose={
            dialog.listed ? () => props.onOpen({ kind: "templates" }) : onClose
          }
        />
      );
  }
}
