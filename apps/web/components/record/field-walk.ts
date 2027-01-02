import { focusOutside, type Place, placeBy } from "../../lib/tab-out";

/**
 * On the control that changes a field in a row's panel: the pencil that opens
 * its editor, or the box that is ticked. A field its reader may not change
 * has none, and neither has one that is not drawn.
 */
export const CHANGES_FIELD = "data-changes-field";

/**
 * The control to go to from a field: that of the next one that may be changed,
 * or of the one before; none past the last, where the keyboard goes on out of
 * the fields.
 */
export function controlBeside<T>(
  controls: readonly T[],
  placeOf: (control: T) => Place,
  backward: boolean,
): T | undefined {
  return backward
    ? controls.findLast((control) => placeOf(control) === "before")
    : controls.find((control) => placeOf(control) === "after");
}

/**
 * A row being filled from the keyboard: Tab goes from the editor of a field to
 * the next field, as in a grid, and goes on from the control it is left on
 * then, a box come to that way or the pencil of a value just kept. From any
 * other control, and after Escape, Tab is the page's.
 */
export class RowFilling {
  private at: EventTarget | null = null;

  /** The keyboard stands on this control of a field: Tab goes on from it. */
  standsOn(control: HTMLElement | null): void {
    this.at = control;
  }

  /** The keyboard leaves this control, for somewhere of the person's choice. */
  leaves(control: EventTarget): void {
    if (this.at === control) this.at = null;
  }

  goesOnFrom(control: EventTarget): boolean {
    return this.at === control;
  }

  /**
   * Goes from a field to the one beside it that may be changed: its editor
   * opens, or its box waits to be ticked. Past the last one the keyboard goes
   * to what Tab would have reached.
   */
  goOn(field: HTMLElement, backward: boolean): void {
    const controls = field
      .closest("aside")
      ?.querySelectorAll<HTMLElement>(`[${CHANGES_FIELD}]`);
    const next = controlBeside([...(controls ?? [])], placeBy(field), backward);
    if (!next) {
      focusOutside(field, backward);
      return;
    }
    // Its field comes in view first, with room under it for a list (the
    // scroll margins of the pencil).
    next.scrollIntoView({ block: "nearest" });
    if (next.getAttribute("role") === "checkbox") {
      next.focus();
      this.standsOn(next);
    } else {
      next.click();
    }
  }
}
