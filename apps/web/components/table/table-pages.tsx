import { useLingui } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { grants } from "../../lib/types";
import { useCatalog } from "../../lib/session";
import { useTRPC } from "../../lib/trpc";
import { useInvalidateCatalog } from "../shell/sidebar";
import { EmptyState, NotebookPage } from "../shell/notebook-page";
import { AutomationsPage } from "./automations-page";
import { CircuitPage } from "./circuit-editor";
import { ImportPage, type ImportStep } from "./import-page";
import { TablePage, useTableFrame } from "./table-page";
import { BackLink } from "../shell/back-link";

/** A table's automations, at `/b/…/t/…/automations`. */
export function TableAutomations(props: {
  baseId: string;
  tableId: string;
  automationId?: string;
  runs: boolean;
  from?: string | undefined;
}) {
  const { t } = useLingui();
  return (
    <TablePage
      baseId={props.baseId}
      tableId={props.tableId}
      title={t`Automations`}
      description={t`What the table does by itself: when a row is added, changed or deleted, on a schedule, or when a webhook calls it.`}
      width="wide"
      may={(rights) => rights.automations}
    >
      <AutomationsPage
        automationId={props.automationId}
        runs={props.runs}
        from={props.from}
      />
    </TablePage>
  );
}

/** A table's status circuit, at `/b/…/t/…/circuit`. */
export function TableCircuit(props: { baseId: string; tableId: string }) {
  const { t } = useLingui();
  return (
    <TablePage
      baseId={props.baseId}
      tableId={props.tableId}
      title={t`Status circuit`}
      description={t`The states a row goes through and the steps between them: what each step asks, and who takes it.`}
      may={(rights) => rights.manage}
    >
      <CircuitPage />
    </TablePage>
  );
}

/** Rows imported into a table, at `/b/…/t/…/import?step=…`. */
export function TableImport(props: {
  baseId: string;
  tableId: string;
  step?: ImportStep;
}) {
  const { t } = useLingui();
  return (
    <TablePage
      baseId={props.baseId}
      tableId={props.tableId}
      title={t`Import rows`}
      width="wide"
      may={(rights) => rights.import}
    >
      <ImportInto step={props.step} />
    </TablePage>
  );
}

function ImportInto(props: { step?: ImportStep }) {
  const navigate = useNavigate();
  const frame = useTableFrame();
  const read = useReadAgain();
  const params = { baseId: frame.baseId, tableId: frame.table.id };
  return (
    <ImportPage
      target={{
        kind: "existing",
        tableId: frame.table.id,
        columns: frame.table.columns,
        canManage: frame.rights.manage,
        external: frame.table.external !== null,
      }}
      step={props.step}
      mayFollow={frame.rights.automations}
      onStep={(step) =>
        void navigate({
          to: "/b/$baseId/t/$tableId/import",
          params,
          search: { step },
        })
      }
      onDone={read}
      onFinish={() =>
        void navigate({ to: "/b/$baseId/t/$tableId/{-$viewId}", params })
      }
    />
  );
}

/** A new table imported into a base, at `/b/…/import?step=…`. */
export function BaseImport(props: { baseId: string; step?: ImportStep }) {
  const { t } = useLingui();
  const navigate = useNavigate();
  const catalog = useCatalog();
  const read = useReadAgain();
  const base = catalog.data?.find((item) => item.id === props.baseId);
  if (!base) return null;
  const back = (
    <BackLink to="/b/$baseId" params={{ baseId: base.id }}>
      {base.name}
    </BackLink>
  );
  return (
    <div className="flex-1 overflow-y-auto">
      <NotebookPage title={t`Import a new table`} back={back} width="wide">
        {grants(base.role, "data.import") &&
        grants(base.role, "schema.manage") ? (
          <ImportPage
            target={{ kind: "new", baseId: base.id }}
            step={props.step}
            mayFollow={grants(base.role, "automations.manage")}
            onStep={(step) =>
              void navigate({
                to: "/b/$baseId/import",
                params: { baseId: base.id },
                search: { step },
              })
            }
            onStarted={read}
            onDone={read}
            onFinish={(tableId) =>
              void (tableId
                ? navigate({
                    to: "/b/$baseId/t/$tableId/{-$viewId}",
                    params: { baseId: base.id, tableId },
                  })
                : navigate({ to: "/b/$baseId", params: { baseId: base.id } }))
            }
          />
        ) : (
          <EmptyState
            title={t`This page is not open to you.`}
            description={t`Your role on this base does not let you add a table to it. Its owner or an administrator can change that.`}
          />
        )}
      </NotebookPage>
    </div>
  );
}

/** Once rows came in: the catalog (fields an import added) and the rows. */
function useReadAgain() {
  const api = useTRPC();
  const queryClient = useQueryClient();
  const invalidateCatalog = useInvalidateCatalog();
  return () => {
    void invalidateCatalog();
    void queryClient.invalidateQueries({ queryKey: api.rows.pathKey() });
  };
}
