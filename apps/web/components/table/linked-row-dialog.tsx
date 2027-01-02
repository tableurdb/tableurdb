import { useLingui } from "@lingui/react/macro";
import type { ComponentProps } from "react";
import type { CatalogTable } from "../../lib/types";
import { NewRowDialog } from "./new-row-dialog";
import { TableContext, useTable } from "./table-context";

/**
 * A row filled for the table a link points to, before it is added there: the
 * form of a new row, on that table and not on the one in view.
 */
export function LinkedRowDialog({
  target,
  ...dialog
}: { target: CatalogTable } & Pick<
  ComponentProps<typeof NewRowDialog>,
  "columns" | "initial" | "onClose" | "onCreate"
>) {
  const { t } = useLingui();
  const page = useTable();
  return (
    <TableContext.Provider
      value={{
        ...page,
        table: target,
        columns: target.columns,
        role: target.role,
        view: null,
        states: [],
      }}
    >
      <NewRowDialog
        {...dialog}
        open
        external={false}
        title={t`New row in ${{ table: target.name }}`}
      />
    </TableContext.Provider>
  );
}
