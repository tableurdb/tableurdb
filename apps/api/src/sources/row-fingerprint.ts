/**
 * What a client's row holds in the client's own columns, in one fingerprint:
 * two readings of a row that nobody has changed give the same one. A column
 * goes by the client's name for it, whatever its field is called since.
 */
import { createHash } from "node:crypto";
import { type EngineTable, sealRow, sealText } from "@tableurdb/core";

/** The fields that show a column of the client's own table, by their names. */
export function storedNames(table: EngineTable): string[] {
  return table.columns.flatMap(({ name, physical, relation }) =>
    physical &&
    !physical.side &&
    !physical.controlPlane &&
    (!relation || relation.direction === "forward")
      ? [name]
      : [],
  );
}

/** Of a row read with every one of `storedNames`. */
export function rowFingerprint(
  table: EngineTable,
  row: Readonly<Record<string, unknown>> | undefined,
): string | undefined {
  if (!row) return undefined;
  const stored = new Set(storedNames(table));
  const columns = table.columns.filter(({ name }) => stored.has(name));
  const sealed = sealRow({ ...table, columns }, row);
  const held = Object.fromEntries(
    columns.map(({ name, physical }) => [physical?.name ?? name, sealed[name]]),
  );
  return createHash("sha256").update(sealText(held)).digest("hex");
}
