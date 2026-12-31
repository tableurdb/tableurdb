import { laneField, stackField } from "@tableurdb/core";
import { Loading, SkeletonRows } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useTableCircuit } from "../record/use-table-circuit";
import { LoadFailed } from "../shell/load-failed";
import { useTable } from "../table/table-context";
import { KanbanBoard } from "./kanban-board";
import { type ViewProps, ViewSetupPrompt } from "./view-common";

/** A view's rows as cards, in a stack for each value of a field. */
export function KanbanView(props: ViewProps) {
  const { t } = useLingui();
  const { table } = useTable();
  const circuit = useTableCircuit(table.id);
  const stack = stackField(props.config, props.allColumns);
  if (!stack) {
    // A list is there, kept in TableurDB beside a client's rows: it
    // cannot stack them, and another one added would not either.
    return props.allColumns.some(
      (column) => column.fieldType === "single_select",
    ) ? (
      <ViewSetupPrompt
        title={t`A field kept in TableurDB cannot arrange the rows of a live client table in columns.`}
        description={t`A kanban needs a single select field, or a link to one row, that the client's database holds.`}
      />
    ) : (
      <ViewSetupPrompt
        title={t`Add a single select field to arrange cards in columns.`}
        description={t`A field of one person, or a link to one row, arranges them too.`}
        onAddField={
          props.onOpenFieldEditor &&
          (() => props.onOpenFieldEditor?.("single_select"))
        }
      />
    );
  }
  const byState = stack.fieldType === "row_state";
  if (byState && circuit.isPending) {
    return (
      <Loading className="flex-1 overflow-hidden p-3">
        <SkeletonRows rows={8} columns={4} />
      </Loading>
    );
  }
  if (byState && circuit.isError && !circuit.data) {
    return <LoadFailed error={circuit.error} />;
  }
  return (
    <KanbanBoard
      view={props}
      fields={{
        stack,
        lane: laneField(props.config, props.allColumns),
        circuit: byState ? circuit.data : undefined,
      }}
    />
  );
}
