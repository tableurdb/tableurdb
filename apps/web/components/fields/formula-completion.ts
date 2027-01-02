/**
 * What the formula editor writes when a completion is chosen, and where what
 * explains one stands. What is after the cursor is taken into account, so
 * that the formula still reads.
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

type Edges = { left: number; right: number; top: number; bottom: number };

/**
 * Where the explanation of the `option` the keyboard is on stands, as the
 * style of a part of its `list`: beside the list, level with the option; or
 * where neither side has the room, as on a phone, under the list or over it.
 * Never on an option one may still choose. `space` is what the page shows.
 */
export function explanationStyle(
  list: Edges,
  option: Edges,
  explanation: Edges,
  space: Edges,
): string {
  const width = explanation.right - explanation.left;
  const height = explanation.bottom - explanation.top;
  const before = list.left - space.left;
  const after = space.right - list.right;
  if (width <= Math.max(before, after)) {
    const level = Math.min(option.top, space.bottom - height);
    const top = Math.max(space.top, level) - list.top;
    return `top: ${String(top)}px; ${width <= after ? "left" : "right"}: 100%`;
  }
  const over = list.top - space.top;
  const under = space.bottom - list.bottom;
  const side = height <= under || under >= over ? "top" : "bottom";
  return `${side}: 100%; left: 0; max-width: ${String(space.right - list.left)}px`;
}
