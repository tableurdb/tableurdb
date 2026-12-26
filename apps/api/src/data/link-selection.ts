/**
 * Which rows a link field offers and accepts: those of a shared view of
 * the linked table, or those matching a filter. The picker offers only
 * them, and a link added to another row is refused, whatever writes it:
 * the grid, a paste, the record panel, the API, a form, an automation.
 * Links already there stay when the selection changes. Where the linked
 * table shows the same links in a field of its own, a link added from there
 * is held to the selection too (`OtherSides`).
 */
import {
  AppError,
  buildReadRows,
  type EngineCatalog,
  type EngineColumn,
  type ParameterizedSql,
  MAX_READ_LIMIT,
  normalizeViewConfig,
  type LinkSelection,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { type AuditTx, runRows } from "./audit-context.js";
import { readTransaction } from "./rows.js";
import {
  assertStoredFilter,
  type ViewScope,
  viewScope,
} from "./stored-filter.js";

/**
 * The filter a link field's selection applies, if any, read on the linked
 * table (`target`) for `me`, whoever picks or writes the link. A selection
 * that no longer holds keeps every row out, never none: a view that is
 * gone, personal or of another table refuses (`invalid_link_selection`),
 * and so does a filter that does not read as written (`invalid_filter`,
 * `assertStoredFilter`).
 */
export async function selectionFilter(
  db: Database,
  column: EngineColumn,
  target: EngineCatalog,
  me: string,
): Promise<ViewScope> {
  const selection = column.config.selectFrom;
  if (!selection) return {};
  if ("filter" in selection) {
    assertStoredFilter(target, selection.filter, me);
    return { filter: selection.filter, me };
  }
  const view = await db
    .selectFrom("views")
    .select(["tableId", "ownerId", "config", "viewType", "deletedAt"])
    .where("id", "=", selection.view)
    .executeTakeFirst();
  if (
    !view ||
    view.deletedAt !== null ||
    view.ownerId !== null ||
    view.tableId !== column.relation?.targetTableId
  ) {
    throw new AppError("invalid_link_selection");
  }
  return viewScope(
    target,
    {
      id: selection.view,
      config: normalizeViewConfig(view.config, view.viewType),
    },
    me,
  );
}

/**
 * Checks a selection as a link field is configured: a view shared on the
 * linked table, or a filter on its fields.
 */
export async function assertSelectionConfig(
  db: Database,
  target: EngineCatalog,
  selection: LinkSelection,
): Promise<void> {
  if ("filter" in selection) {
    buildReadRows(target, { limit: 1, filter: selection.filter });
    return;
  }
  const view = await db
    .selectFrom("views")
    .select(["tableId", "ownerId", "deletedAt"])
    .where("id", "=", selection.view)
    .executeTakeFirst();
  if (
    !view ||
    view.deletedAt !== null ||
    view.ownerId !== null ||
    view.tableId !== target.table.id
  ) {
    throw new AppError("invalid_link_selection");
  }
}

/**
 * The rows of `ids` outside a field's selection, read with the actor's
 * rights on the linked table, "me" being the actor (`me`): none when the
 * field has no selection.
 */
export async function outsideSelection(
  db: Database,
  engine: EngineCatalog,
  column: EngineColumn,
  ids: readonly string[],
  me: string,
): Promise<ReadonlySet<string>> {
  if (ids.length === 0) return new Set();
  const target = column.relation
    ? engine.tables.get(column.relation.targetTableId)
    : undefined;
  if (!target) return new Set();
  const targetEngine: EngineCatalog = { ...engine, table: target };
  const kept = await selectionFilter(db, column, targetEngine, me);
  return leftOut(targetEngine, kept, ids, (statement) =>
    readTransaction(db, targetEngine, (run) => run(statement)),
  );
}

/** Those of `ids` that `kept` does not show, of the engine's own table. */
async function leftOut(
  engine: EngineCatalog,
  kept: ViewScope,
  ids: readonly string[],
  read: (statement: ParameterizedSql) => Promise<Record<string, unknown>[]>,
): Promise<ReadonlySet<string>> {
  if (!kept.filter && !kept.within) return new Set();
  const unique = [...new Set(ids)];
  const found = new Set<string>();
  for (let from = 0; from < unique.length; from += MAX_READ_LIMIT) {
    const part = unique.slice(from, from + MAX_READ_LIMIT);
    const rows = await read(
      buildReadRows(engine, {
        limit: part.length,
        rowIds: part,
        ...kept,
        fields: [],
      }),
    );
    for (const row of rows) found.add(String(row.id));
  }
  return new Set(unique.filter((id) => !found.has(id)));
}

/**
 * Refuses links to rows outside a field's selection (`added`: the ids not
 * linked before), "me" being the actor (`me`).
 */
export async function assertLinksInSelection(
  db: Database,
  engine: EngineCatalog,
  column: EngineColumn,
  added: readonly string[],
  me: string,
): Promise<void> {
  if ((await outsideSelection(db, engine, column, added, me)).size > 0) {
    throw new AppError("link_outside_selection", column.label);
  }
}

/**
 * The field of the linked table that shows the links of `column` from there,
 * when it keeps to a selection.
 */
function limitedOtherSide(
  engine: EngineCatalog,
  column: EngineColumn,
): EngineColumn | undefined {
  const own = column.relation;
  if (!own) return undefined;
  return engine.tables.get(own.targetTableId)?.columns.find(
    ({ config, relation }) =>
      config.selectFrom !== undefined &&
      relation !== undefined &&
      relation.targetTableId === engine.table.id &&
      relation.direction !== own.direction &&
      // One of the two is where the links are kept, and it is theirs alone.
      relation.kind === own.kind &&
      relation.junction === own.junction &&
      relation.fkColumn === own.fkColumn,
  );
}

/**
 * The rows of one of TableurDB's own tables that a write links to more rows,
 * where the field that shows those links on the other table keeps to a
 * selection: they must be among the rows it offers. Asked in the write's own
 * transaction, once all of it is written, as a row may enter the selection by
 * the values written beside its links.
 */
export class OtherSides {
  readonly #linked = new Map<
    string,
    { limited: EngineColumn; ids: string[] }
  >();

  /** Notes that `rowId` was given a link in `column`. */
  gained(engine: EngineCatalog, column: EngineColumn, rowId: string): void {
    const noted = this.#linked.get(column.id);
    if (noted) {
      noted.ids.push(rowId.toLowerCase());
      return;
    }
    const limited = limitedOtherSide(engine, column);
    if (limited) {
      this.#linked.set(column.id, { limited, ids: [rowId.toLowerCase()] });
    }
  }

  /** The first row noted that the other side does not offer, if any. */
  async refused(
    tx: AuditTx,
    engine: EngineCatalog,
    me: string,
  ): Promise<string | undefined> {
    for (const { limited, ids } of this.#linked.values()) {
      const kept = await selectionFilter(tx, limited, engine, me);
      const [outside] = await leftOut(engine, kept, ids, (statement) =>
        runRows(tx, statement),
      );
      if (outside !== undefined) return outside;
    }
    return undefined;
  }
}
