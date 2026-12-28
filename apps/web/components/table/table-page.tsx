import type { Locale } from "@tableurdb/core";
import { useLingui } from "@lingui/react/macro";
import { createContext, use, type ReactNode } from "react";
import { useLocale } from "../../lib/i18n";
import { useCatalog } from "../../lib/session";
import type { CatalogColumn, CatalogTable, Grant } from "../../lib/types";
import { LoadFailed } from "../shell/load-failed";
import { EmptyState, NotebookPage } from "../shell/notebook-page";
import { NotShared } from "../shell/not-shared";
import { fieldTakesChanges } from "./cell-lets";
import { tableRights } from "./table-rights";
import { BackLink } from "../shell/back-link";
import type { People } from "../../lib/people";
import { usePeople } from "../../lib/use-people";

/** What a page of a table that is not one of its views reads of it. */
export type TableFrame = {
  baseId: string;
  table: CatalogTable;
  tables: readonly CatalogTable[];
  columns: readonly CatalogColumn[];
  people: People;
  locale: Locale;
  role: Grant | null;
  rights: TableRights;
};

const TableFrameContext = createContext<TableFrame | null>(null);

export function useTableFrame(): TableFrame {
  const frame = use(TableFrameContext);
  if (!frame) throw new Error("Table frame missing");
  return frame;
}

type TableRights = ReturnType<typeof tableRights>;

/**
 * A page of a table's own beside its views (its automations, its status
 * circuit, an import into it), at an address under the table's: its
 * title, a link back to the table, and what it holds only for a reader
 * who may use it. Drawn inside `InBase`, which read the catalog.
 */
export function TablePage(props: {
  baseId: string;
  tableId: string;
  title: string;
  description?: ReactNode;
  width?: "page" | "wide";
  /** Whether the reader may use the page, from what they may do here. */
  may: (rights: TableRights) => boolean;
  children: ReactNode;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const catalog = useCatalog();
  const { people, failed } = usePeople(props.baseId);
  const base = catalog.data?.find((item) => item.id === props.baseId);
  const table = base?.tables.find((item) => item.id === props.tableId);
  if (!base || !table) {
    return <NotShared table baseId={base ? props.baseId : undefined} />;
  }
  const role = table.role ?? base.role ?? null;
  const rights = tableRights({
    role,
    external: table.external,
    takesChanges: table.columns.some(fieldTakesChanges),
    sorted: false,
  });
  const back = (
    <BackLink
      to="/b/$baseId/t/$tableId/{-$viewId}"
      params={{ baseId: props.baseId, tableId: props.tableId }}
    >
      {table.name}
    </BackLink>
  );
  const frame: TableFrame = {
    baseId: props.baseId,
    table,
    tables: base.tables,
    columns: table.columns,
    people,
    locale,
    role,
    rights,
  };
  return (
    <div className="flex-1 overflow-y-auto">
      <NotebookPage
        title={props.title}
        description={props.description}
        back={back}
        width={props.width}
      >
        {props.may(rights) ? (
          <TableFrameContext value={frame}>
            {failed ? <LoadFailed error={failed} part /> : null}
            {props.children}
          </TableFrameContext>
        ) : (
          <EmptyState
            title={t`This page is not open to you.`}
            description={t`Your role on this table does not let you use it. Its owner or an administrator can change that.`}
          />
        )}
      </NotebookPage>
    </div>
  );
}
