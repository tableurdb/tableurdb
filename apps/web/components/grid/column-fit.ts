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
 * How wide each cell the sheet draws of a field would be with nothing to
 * hold it: copies laid out unseen, on one line each, and taken away at once.
 */
export function cellWidths(sheet: HTMLElement, column: string): number[] {
  const cells = sheet.querySelectorAll<HTMLElement>(
    `[role="gridcell"][data-column="${CSS.escape(column)}"]`,
  );
  const copies = [...cells].map((cell) => {
    const copy = cell.cloneNode(true) as HTMLElement;
    copy.removeAttribute("id");
    copy.style.cssText =
      "position: static; width: max-content; white-space: nowrap";
    const [content] = copy.children;
    if (content instanceof HTMLElement) content.style.flex = "none";
    return copy;
  });
  const place = document.createElement("div");
  place.inert = true;
  place.style.cssText =
    "position: absolute; top: 0; left: 0; visibility: hidden; width: max-content";
  place.append(...copies);
  sheet.append(place);
  const widths = copies.map((copy) => copy.getBoundingClientRect().width);
  place.remove();
  return widths;
}
