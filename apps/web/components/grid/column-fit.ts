import { COLUMN_WIDTH, headerWidth } from "./column-width";

/** Past it a text is cut: one long note would push the others out of sight. */
const WIDEST_FIT = 600;

/** The width that shows the header and these cells whole, within bounds. */
export function fittedWidth(
  labelWidth: number,
  cells: readonly number[],
): number {
  const widest = cells.reduce(
    (most, cell) => Math.max(most, Math.ceil(cell)),
    headerWidth(labelWidth),
  );
  return Math.min(WIDEST_FIT, Math.max(COLUMN_WIDTH.min, widest));
}

/**
 * How wide each cell the sheet draws of these fields would be with nothing to
 * hold it, by field: copies laid out unseen, all at once, on one line each,
 * and taken away.
 */
export function cellWidths(
  sheet: HTMLElement,
  fields: readonly string[],
): ReadonlyMap<string, number[]> {
  const asked = new Set(fields);
  const place = document.createElement("div");
  place.inert = true;
  place.style.cssText =
    "position: absolute; top: 0; left: 0; visibility: hidden; width: max-content";
  const copies: Array<{ field: string; copy: HTMLElement }> = [];
  for (const cell of sheet.querySelectorAll<HTMLElement>(
    '[role="gridcell"][data-column]',
  )) {
    const field = cell.dataset.column ?? "";
    if (!asked.has(field)) continue;
    const copy = cell.cloneNode(true) as HTMLElement;
    copy.removeAttribute("id");
    copy.style.cssText =
      "position: static; width: max-content; white-space: nowrap";
    const [content] = copy.children;
    if (content instanceof HTMLElement) content.style.flex = "none";
    copies.push({ field, copy });
  }
  place.append(...copies.map(({ copy }) => copy));
  sheet.append(place);
  const widths = new Map<string, number[]>(fields.map((name) => [name, []]));
  for (const { field, copy } of copies) {
    widths.get(field)?.push(copy.getBoundingClientRect().width);
  }
  place.remove();
  return widths;
}
