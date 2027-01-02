import {
  type CatalogTable,
  grants,
  type Grant,
  type ViewItem,
} from "../../lib/types";

/**
 * Whether a person's settings of a view are stored with it. A personal
 * view is its owner's, the only one who has it, a locked one the base's
 * owners', any other an editor's too; whoever is kept to some of a table's
 * views (`bound`) changes none that is shared. Where they are not stored,
 * they stay the person's own for as long as the page is open.
 */
export function canEditView(
  view: ViewItem | undefined,
  role: Grant | null,
  bound: boolean,
): boolean {
  if (!view) return false;
  if (view.personal) return true;
  if (bound) return false;
  return grants(role, view.locked ? "schema.manage" : "views.manage");
}

/**
 * Whether a person manages the webhooks of a base's tables. One sends their
 * rows out of the instance: it asks the export too.
 */
export function managesWebhooks(role: Grant | null | undefined): boolean {
  return grants(role, "webhooks.manage") && grants(role, "data.export");
}

/**
 * What a person may do on a table's page, from their role and the table.
 * A client's table is read where it lives, and written only as an
 * administrator enabled it: editing, adding and deleting apart. A field
 * TableurDB keeps beside it, or a link another table holds, is edited even
 * when the client's own are read-only (ADR 0006, 0032): its fields say so.
 * Its row trash is there where a row deleted can be added again. Automations
 * stay with TableurDB's own tables. An import writes a client's table only as
 * its inserts or its updates are enabled.
 */
export function tableRights(input: {
  role: Grant | null;
  /** A client's table, as far as what an administrator enabled on it. */
  external: Pick<
    NonNullable<CatalogTable["external"]>,
    "writes" | "givesBack"
  > | null;
  /** Whether one of its fields takes changes (`fieldTakesChanges`). */
  takesChanges: boolean;
  /** Whether the view puts its rows in an order of its own. */
  sorted: boolean;
}) {
  const { external } = input;
  const may = (permission: Parameters<typeof grants>[1]) =>
    grants(input.role, permission);
  const own = external === null;
  return {
    writable: may("rows.write") && (own || input.takesChanges),
    canAdd: may("rows.write") && (own || external.writes.insert),
    canDelete: may("rows.delete") && (own || external.writes.delete),
    /** Fields, the status circuit (a client's rows have states when a key names them, ADR 0137). */
    manage: may("schema.manage"),
    /**
     * TableurDB's own rows keep the order people give them, which a view
     * shows when it sorts nothing (ADR 0060); a client's keep its
     * database's.
     */
    byHand: own && may("rows.write") && !input.sorted,
    export: may("data.export"),
    import:
      may("data.import") &&
      (own || external.writes.insert || external.writes.update),
    trash: may("rows.delete") && (own || external.givesBack),
    /**
     * The table's proposals that wait: whoever may make or answer one, where
     * one can be made (a client's rows only where they are updated).
     */
    proposals:
      (may("rows.comment") || may("rows.write")) &&
      (own || external.writes.update),
    automations: own && may("automations.manage"),
  };
}
