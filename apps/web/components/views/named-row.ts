import type { Additions } from "../../lib/additions";
import type { CatalogColumn } from "../../lib/types";
import type { Keep } from "../../lib/undo-stack";
import { fieldTakesChanges } from "../table/cell-lets";
import type { ViewProps } from "./view-common";

/** How a row is added to a place of a view by its title alone. */
export type NamedRow = {
  /** The name of the field its title is. */
  label: string;
  /**
   * Adds it, as `keep` has it undone and `additions` names it, and gives its id;
   * none when refused.
   */
  add: (
    title: string,
    how: { keep: Keep; additions: Additions },
  ) => Promise<string | undefined>;
};

/**
 * How a row that holds `added`, what its place says, is added by its title:
 * where that is a text to write, and no other field has to be filled.
 */
export function namedRow(
  { onAddFilled, needed }: Pick<ViewProps, "onAddFilled" | "needed">,
  title: CatalogColumn | undefined,
  added: Readonly<Record<string, unknown>>,
): NamedRow | undefined {
  if (!onAddFilled || title?.fieldType !== "text") return undefined;
  // What puts the row in its place is not typed over.
  if (title.name in added || !fieldTakesChanges(title)) return undefined;
  const given = (name: string) =>
    name === title.name || (added[name] ?? null) !== null;
  if (needed && !needed.every(given)) return undefined;
  return {
    label: title.label,
    add: (text, how) => onAddFilled({ ...added, [title.name]: text }, how),
  };
}
