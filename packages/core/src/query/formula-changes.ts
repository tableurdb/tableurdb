import { dialectOf } from "./dialect";
import type { EngineCatalog } from "./engine";
import { compileColumn, type ExprContext } from "./expressions";
import { type ParameterizedSql, quoteIdent, SqlParams } from "./params";

/**
 * Which formulas of a row give another value after a change than before it:
 * one line, a true or a false for each. The row is read from what the trail
 * kept of it on both sides, so that what was written since says nothing. The
 * formulas read their own row alone (`toldByFields`).
 */
export function buildFormulasChanged(
  catalog: EngineCatalog,
  formulas: readonly string[],
  row: { before: unknown; after: unknown },
  timeZone: string,
): ParameterizedSql {
  const { table } = catalog;
  const d = dialectOf(table);
  const params = new SqlParams();
  const side = (value: unknown, alias: string) =>
    `jsonb_populate_record(null::${quoteIdent(table.physicalName)}, ${params.bind(JSON.stringify(value))}::text::jsonb) ${alias}`;
  const from = `${side(row.before, "b")}, ${side(row.after, "a")}`;
  let zone: string | undefined;
  const ctx: ExprContext = {
    catalog,
    d,
    params,
    aliases: { next: 0 },
    // Bound on first use: PostgreSQL refuses a parameter nothing names.
    get tz() {
      return (zone ??= d.textParam(params.bind(d.zone(timeZone))));
    },
    zone: timeZone,
  };
  const changed = table.columns
    .filter((column) => formulas.includes(column.name))
    .map((column) => {
      const [before, after] = ["b", "a"].map(
        (alias) => compileColumn(ctx, table, alias, column, []).sql,
      );
      return `(${before}) is distinct from (${after}) as ${quoteIdent(column.name)}`;
    });
  return {
    text: `select ${changed.join(", ")} from ${from}`,
    values: params.values,
  };
}
