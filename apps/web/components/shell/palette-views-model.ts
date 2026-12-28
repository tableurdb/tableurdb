/** A view the palette goes to, with what it is found and told apart by. */
export type ViewOption = {
  id: string;
  tableId: string;
  viewType: string;
  name: string;
  tableName: string;
  /** What it is for, as whoever made it wrote. */
  description?: string;
  /** What is typed against, and what tells the option from every other. */
  value: string;
};

/**
 * The views of a base as the palette offers them: those of the table on
 * screen first, the others in the base's order. A view is found by its
 * name and its table's. Two views of one table may share a name, and the
 * list selects an option by its value: the second takes its rank, so the
 * keyboard reaches each.
 */
export function viewOptions(
  views: ReadonlyArray<{
    id: string;
    name: string;
    viewType: string;
    tableId: string;
    description?: string;
  }>,
  tables: ReadonlyArray<{ id: string; name: string }>,
  tableOnScreen?: string,
): ViewOption[] {
  const nameOf = new Map(tables.map((table) => [table.id, table.name]));
  const seen = new Map<string, number>();
  const options = views.flatMap((view) => {
    const tableName = nameOf.get(view.tableId);
    // A table the catalog no longer holds: nothing to go to.
    if (tableName === undefined) return [];
    const text = `${tableName} ${view.name}`;
    const rank = (seen.get(text) ?? 0) + 1;
    seen.set(text, rank);
    return [
      {
        id: view.id,
        tableId: view.tableId,
        viewType: view.viewType,
        name: view.name,
        tableName,
        description: view.description,
        value: rank === 1 ? text : `${text} (${String(rank)})`,
      },
    ];
  });
  return [
    ...options.filter((option) => option.tableId === tableOnScreen),
    ...options.filter((option) => option.tableId !== tableOnScreen),
  ];
}
