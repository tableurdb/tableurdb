/** What a scroll is read from: an element, or what stands for one in a test. */
type Scroller = Pick<
  Element,
  | "scrollTop"
  | "scrollLeft"
  | "scrollHeight"
  | "scrollWidth"
  | "clientHeight"
  | "clientWidth"
> & { parentElement: Scroller | null };

/** A place is rounded to the screen's own pixels. */
const ROUNDED = 2;

/** At a place, or at the end of what has become too short to go there. */
const at = (place: number, now: number, end: number) =>
  Math.abs(now - Math.min(place, Math.max(0, end))) <= ROUNDED;

/** What scrolls in a page to show something: the list it is in, and all around. */
function around(list: Scroller): Scroller[] {
  const all: Scroller[] = [];
  for (let one: Scroller | null = list; one; one = one.parentElement)
    all.push(one);
  return all;
}

/**
 * Where a view puts what it scrolls by itself, for something to stay in sight.
 * What is found elsewhere was scrolled by someone, whatever they did it with:
 * a scroll is told a moment after it is made, and the browser's own search or a
 * screen reader press nothing in the page. So it is looked at before each move.
 */
export class OwnScrolls {
  private readonly places = new WeakMap<
    Scroller,
    { top: number; left: number }
  >();

  private moved(one: Scroller): boolean {
    const put = this.places.get(one);
    return (
      put !== undefined &&
      !(
        at(put.top, one.scrollTop, one.scrollHeight - one.clientHeight) &&
        at(put.left, one.scrollLeft, one.scrollWidth - one.clientWidth)
      )
    );
  }

  /** Whether someone has scrolled a list, or what it is in, since the view. */
  left(list: Scroller): boolean {
    return around(list).some((one) => this.moved(one));
  }

  /**
   * Scrolls a list, or what it is in, by the view's own doing. Where someone
   * has gone first does not become a place of the view's.
   */
  move(list: Scroller, scroll: () => void): void {
    const own = around(list).filter((one) => !this.moved(one));
    scroll();
    for (const one of own)
      this.places.set(one, { top: one.scrollTop, left: one.scrollLeft });
  }
}

/** Where a list goes for one of its cards to be in sight, and no further. */
export function topToShow(
  list: Pick<Scroller, "scrollTop" | "clientHeight">,
  card: { start: number; end: number },
): number {
  // One taller than the list is shown from its top.
  const least = Math.min(card.end - list.clientHeight, card.start);
  return Math.min(Math.max(list.scrollTop, least), card.start);
}
