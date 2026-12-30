import {
  AppError,
  type Binding,
  effectiveTableRole,
  type EngineCatalog,
  type EngineColumn,
  fieldsHolding,
  LINK_PERMISSIONS,
  roleGrants,
  takingOut,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { type Reader, readerAccess, readerEngine } from "./acl.js";
import type { CatalogRows } from "./engine.js";
import { linkCandidates } from "./link-candidates.js";

/** Who made a form's link: what it offers, and takes, is within their reach. */
export type FormMaker = { userId: string; bindings: readonly Binding[] };

/** The most rows a form offers at once: past them, its visitor searches. */
const OFFERED = 50;

/**
 * The links a form may ask of a stranger. Its row holds the link: one that
 * shows from its other side would take a row from the one that has it. And
 * the names it offers leave the base, as a view's link lets them out: its
 * maker may do so for the table they are in, and none names a person.
 */
export function askableLinks(
  { engine, rows }: { engine: EngineCatalog; rows: CatalogRows },
  bindings: readonly Binding[],
): ReadonlySet<string> {
  return new Set(
    engine.table.columns.flatMap((column) => {
      const { relation } = column;
      const target = relation && engine.tables.get(relation.targetTableId);
      const table = rows.tables.find(({ id }) => id === target?.id);
      const naming = target?.primaryColumn;
      if (
        relation?.direction !== "forward" ||
        !target ||
        !table ||
        naming === undefined ||
        engine.access?.hidden(engine.table.id, column.name) ||
        engine.access?.readOnly(engine.table.id, column.name) ||
        engine.access?.hidden(target.id, naming) ||
        fieldsHolding({ ...engine, table: target }, "people").has(naming)
      ) {
        return [];
      }
      const role = effectiveTableRole([...bindings], table.id, table.baseId);
      const lets = (["rows.read", ...LINK_PERMISSIONS.view] as const).every(
        (asked) => roleGrants(role, asked),
      );
      return lets ? [column.name] : [];
    }),
  );
}

/**
 * Whether someone may have a form offer the rows of each of these links to
 * whoever holds its public link: they read the whole of the table it leads
 * to, no rule of theirs keeping rows or names from them, and may let it out.
 */
export async function mayOffer(
  db: Database,
  reader: Reader,
  tableId: string,
  links: readonly string[],
): Promise<boolean> {
  if (links.length === 0) return true;
  const own = { ...reader, bindings: takingOut(reader.bindings) };
  const loaded = await readerEngine(db, tableId, own);
  const askable = askableLinks(loaded, reader.bindings);
  return links.every((name) => {
    const column = loaded.engine.table.columns.find(
      (item) => item.name === name,
    );
    const table = loaded.rows.tables.find(
      ({ id }) => id === column?.relation?.targetTableId,
    );
    return (
      askable.has(name) &&
      table !== undefined &&
      readerAccess(own, [table]) === undefined
    );
  });
}

/**
 * The rows a form offers for one of its links, by their names alone: what
 * tells two namesakes apart in the application is other fields, which nobody
 * said the form shows. `ids` asks for those named, where they are offered.
 */
export async function offeredRows(
  db: Database,
  engine: EngineCatalog,
  column: EngineColumn,
  maker: FormMaker,
  asked: { search?: string | undefined; ids?: readonly string[] | undefined },
): Promise<{ id: string; label: string }[]> {
  const rows = await linkCandidates(
    db,
    engine,
    column,
    { userId: maker.userId, bindings: takingOut(maker.bindings) },
    { ...asked, limit: OFFERED, namesOnly: true },
  );
  return rows.map(({ id, label }) => ({ id, label }));
}

/** The rows a form offers in one of the fields it asks. */
export async function offeredBy(
  db: Database,
  form: {
    engine: EngineCatalog;
    fields: readonly string[];
    maker: FormMaker;
  },
  asked: Parameters<typeof offeredRows>[4] & { column: string },
): Promise<{ id: string; label: string }[]> {
  const column = form.engine.table.columns.find(
    ({ name }) => name === asked.column && form.fields.includes(name),
  );
  if (!column?.relation) throw new AppError("unknown_column");
  return offeredRows(db, form.engine, column, form.maker, asked);
}

/** Refuses an answer that names a row its form does not offer. */
export async function assertOffered(
  db: Database,
  engine: EngineCatalog,
  column: EngineColumn,
  maker: FormMaker,
  ids: readonly string[],
): Promise<void> {
  const offered = await offeredRows(db, engine, column, maker, { ids });
  const known = new Set(offered.map(({ id }) => id));
  if (ids.some((id) => !known.has(id))) {
    const refusal = new AppError("link_outside_selection", column.label);
    refusal.field = column.name;
    throw refusal;
  }
}
