/**
 * What a field can do for a view beyond being shown. A field TableurDB
 * keeps in its own database beside the rows of a live client table
 * (ADR 0046) is read once the client's database has chosen and ordered
 * the rows of a page: it cannot order them, group them, stack them, or
 * choose them by a period. The server refuses each; a screen offers a
 * field only what it can do, and a link draws a board only by a field
 * that can.
 */

/** What these rules read of a field, as the catalog describes it. */
type RoleField = {
  name: string;
  fieldType: string;
  controlPlane?: boolean | undefined;
  noCompare?: boolean | undefined;
  noGroup?: boolean | undefined;
  config?: { multiple?: boolean | undefined } | undefined;
  relation?: { kind: string; direction?: string | undefined } | null;
};

/** Rows can be sorted by the field. */
export function canSortBy(column: RoleField): boolean {
  return !column.controlPlane && !column.noCompare;
}

/**
 * Rows can be grouped by the field: files make no group, nor does what the
 * table's engine cannot compare, which the server says of the field.
 */
export function canGroupBy(column: RoleField): boolean {
  return (
    canSortBy(column) && column.fieldType !== "attachment" && !column.noGroup
  );
}

/**
 * A link that names one row at most: a key of the row that shows it, in a
 * table of TableurDB's own as in a client's.
 */
export function linksOneRow(column: RoleField): boolean {
  return (
    column.relation?.kind === "one_to_many" &&
    column.relation.direction === "forward"
  );
}

/**
 * The fields a list can nest its rows by: a link to one row of the same
 * table, which each row holds itself. The other side of such a link, the
 * rows under a row, is the same nesting read backwards, and is left out.
 */
export function linksAbove<
  Field extends RoleField & {
    relation?: { targetTableId: string } | null | undefined;
  },
>(columns: readonly Field[], tableId: string): Field[] {
  return columns.filter(
    (column) =>
      linksOneRow(column) && column.relation?.targetTableId === tableId,
  );
}

/** A list of one option, or the row's state in its circuit (ADR 0133). */
function isList(column: RoleField): boolean {
  return (
    column.fieldType === "single_select" || column.fieldType === "row_state"
  );
}

/**
 * A kanban can stack its cards by the field: one that holds a single thing,
 * so that a card is in one stack. An option of a list or the row's state,
 * a person, a row of another table.
 */
export function canStackBy(column: RoleField): boolean {
  return (
    canGroupBy(column) &&
    (isList(column) ||
      (column.fieldType === "user" && column.config?.multiple !== true) ||
      linksOneRow(column))
  );
}

/**
 * The field a kanban stacks its cards by: the one its view names while
 * rows can be grouped by it, else the table's first list, whose stacks are
 * known before any row is there, else its first field that can stack.
 */
export function stackField<Field extends RoleField>(
  config: { stackColumn?: string | undefined },
  columns: readonly Field[],
): Field | undefined {
  const named = columns.find((column) => column.name === config.stackColumn);
  if (named && canGroupBy(named)) return named;
  const stacking = columns.filter(canStackBy);
  return stacking.find(isList) ?? stacking[0];
}

/**
 * A kanban can put its cards in lanes by the field, across its stacks: any
 * that it stacks by, but the row's state. A card changes state by a step,
 * which may ask for a reason: its stacks say it, one at a time.
 */
export function canLaneBy(column: RoleField): boolean {
  return canStackBy(column) && column.fieldType !== "row_state";
}

/**
 * The field a kanban's lanes are made by: the one its view names, another
 * than its stacks'. None unless a view asks for them.
 */
export function laneField<Field extends RoleField>(
  config: {
    stackColumn?: string | undefined;
    laneColumn?: string | undefined;
  },
  columns: readonly Field[],
): Field | undefined {
  const named = columns.find((column) => column.name === config.laneColumn);
  return named && canLaneBy(named) && named !== stackField(config, columns)
    ? named
    : undefined;
}
