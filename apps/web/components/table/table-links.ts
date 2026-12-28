import { trpc } from "../../lib/trpc";
import { linkDetailText, linkTarget } from "../fields/link-actions";
import type { LinkSource } from "../views/link-answer";
import { useTable } from "./table-context";

/** The most rows a list shows before a search. */
const LISTED = 30;

/** The rows the links of this table may take, as its reader sees them. */
export function useTableLinks(): LinkSource {
  const { table, tables, people, locale } = useTable();
  return {
    key: ["table-links", table.id, locale],
    read: async (column, asked) => {
      const { rows } = await trpc.rows.linkCandidates.query({
        tableId: table.id,
        column: column.name,
        limit: LISTED,
        ...asked,
      });
      const target = linkTarget(column, tables);
      return rows.map(({ id, label, details }) => {
        const description = linkDetailText(details, target, { locale, people });
        return { id, label, ...(description ? { description } : {}) };
      });
    },
  };
}
