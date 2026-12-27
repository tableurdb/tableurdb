/**
 * What the formula editor writes when a completion is chosen: what stands
 * after the cursor is taken into account, so that the formula still reads.
 */
type CompletionEdit = {
  /** Where the replaced text ends. */
  to: number;
  insert: string;
  cursor: number;
};

/**
 * A field chosen over `{Na` at `from`. The rest of a reference already
 * closed goes with it: `{Na|me}` becomes `{Price}`, not `{Price}me}`.
 */
export function completeField(
  after: string,
  from: number,
  to: number,
  field: string,
): CompletionEdit {
  const rest = /^[^{}"\n]*\}/.exec(after)?.[0].length ?? 0;
  return { to: to + rest, insert: field, cursor: from + field.length };
}

/**
 * A function chosen over `LE` at `from`, the cursor between its
 * parentheses. Before one already open the name alone is written:
 * `LE|({Name})` becomes `LEN({Name})`, not `LEN()({Name})`.
 */
export function completeFunction(
  after: string,
  from: number,
  to: number,
  name: string,
): CompletionEdit {
  return {
    to,
    insert: after.startsWith("(") ? name : `${name}()`,
    cursor: from + name.length + 1,
  };
}
