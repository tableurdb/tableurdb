/** What a scroll is read from: an element, or what stands for one in a test. */
type Scroller = Pick<
  Element,
  "scrollTop" | "scrollLeft" | "scrollHeight" | "scrollWidth"
> &
  Pick<Element, "clientHeight" | "clientWidth">;

/** A place is rounded to the screen's own pixels. */
const ROUNDED = 2;

/** At a place, or at the end of what has become too short to go there. */
const at = (place: number, now: number, end: number) =>
  Math.abs(now - Math.min(place, Math.max(0, end))) <= ROUNDED;

/**
 * Where a view has put some of its scrollers by itself. One found elsewhere
 * was scrolled by someone, whatever they did it with: the browser's own
 * search, a screen reader and a voice command press nothing in the page.
 */
export class OwnScrolls {
  private readonly places = new WeakMap<
    Scroller,
    { top: number; left: number }
  >();

  /** Says that a scroller is where the view has put it. */
  readonly note = (scroller: Scroller | null | undefined): void => {
    if (!scroller) return;
    const { scrollTop: top, scrollLeft: left } = scroller;
    this.places.set(scroller, { top, left });
  };

  /** Whether one the view has put somewhere is elsewhere. */
  readonly left = (scroller: Scroller): boolean => {
    const put = this.places.get(scroller);
    if (!put) return false;
    return !(
      at(
        put.top,
        scroller.scrollTop,
        scroller.scrollHeight - scroller.clientHeight,
      ) &&
      at(
        put.left,
        scroller.scrollLeft,
        scroller.scrollWidth - scroller.clientWidth,
      )
    );
  };
}
