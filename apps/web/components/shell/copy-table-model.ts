import { grants, type CatalogBase, type CatalogTable } from "../../lib/types";

/** What a base says of itself where a table may go. */
type Target = Pick<
  CatalogBase,
  "id" | "name" | "role" | "homeSchema" | "workspaceId" | "workspaceName"
>;

/**
 * The bases a table may be copied into: the others whose tables its reader
 * may make, but one whose tables live in a source, where none is copied.
 */
export function copyTargets<T extends Target>(
  bases: readonly T[],
  fromBaseId: string,
): T[] {
  return bases.filter(
    (base) =>
      base.id !== fromBaseId &&
      base.homeSchema === null &&
      grants(base.role, "schema.manage"),
  );
}

type Field = Pick<CatalogTable["columns"][number], "fieldType" | "label"> & {
  relation?: { direction: string; targetTableId: string } | null | undefined;
};

/**
 * What a table's copy in another base has otherwise than the table: the
 * links to other tables, which become text, or stay where the names of the
 * rows they lead to are not its reader's to take out (`namesGo`), and
 * whether some fields hold files or people. A link to its own rows goes as
 * it is.
 */
export function changedElsewhere(
  table: { id: string; columns: readonly Field[] },
  namesGo: (tableId: string) => boolean,
): { links: string[]; linksLeft: string[]; files: boolean; people: boolean } {
  const holds = (fieldType: string) =>
    table.columns.some((column) => column.fieldType === fieldType);
  const links = (go: boolean) =>
    table.columns.flatMap(({ label, relation }) =>
      relation?.direction === "forward" &&
      relation.targetTableId !== table.id &&
      namesGo(relation.targetTableId) === go
        ? [label]
        : [],
    );
  return {
    links: links(true),
    linksLeft: links(false),
    files: holds("attachment"),
    people: holds("user"),
  };
}
