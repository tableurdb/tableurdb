import { useLingui } from "@lingui/react/macro";
import { useTrashDays } from "../../lib/trash";
import type { CatalogColumn, CatalogTable } from "../../lib/types";
import { nextMain } from "../fields/field-draft";
import { isLinkField } from "../fields/field-meta";
import { ConfirmDialog } from "../shell/dialogs";

/**
 * Asks before a field goes to the trash, naming what goes with it, and
 * the field that names the rows in its place.
 */
export function DeleteFieldDialog({
  column,
  table,
  onClose,
  onDelete,
}: {
  column: CatalogColumn;
  table: CatalogTable;
  onClose: () => void;
  onDelete: (column: CatalogColumn) => Promise<void>;
}) {
  const { t } = useLingui();
  const days = useTrashDays();
  const next = nextMain(table, column);
  return (
    <ConfirmDialog
      open
      danger
      onOpenChange={(open) => !open && onClose()}
      title={t`Delete the field “${{ name: column.label }}”?`}
      description={[
        isLinkField(column.fieldType)
          ? t`The field, and its inverse field if any, go to the base's trash for ${{ days }} days with their links.`
          : t`The field goes to the base's trash for ${{ days }} days with its values.`,
        ...(next
          ? [t`“${{ name: next.label }}” becomes the primary field.`]
          : []),
      ].join(" ")}
      confirmLabel={t`Delete`}
      onConfirm={() => onDelete(column)}
    />
  );
}
