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

/**
 * Where a list goes for one of its cards to be in sight, and no further: from
 * where it is, and for what it is long, which is as true of what goes across.
 */
export function placeToShow(
  from: number,
  length: number,
  card: { start: number; end: number },
): number {
  // One taller than the list is shown from its top.
  return Math.min(Math.max(from, card.end - length), card.start);
}

/** A place it is at already is not written: a scroll on its way would stop. */
function put(
  one: Pick<Scroller, "scrollTop" | "scrollLeft">,
  side: "scrollTop" | "scrollLeft",
  place: number,
): void {
  if (Math.abs(place - one[side]) >= 1) one[side] = place;
}

/** Scrolls a list down or up for one of its cards to be in sight. */
export function showCard(
  list: Pick<Scroller, "scrollTop" | "scrollLeft" | "clientHeight">,
  card: { start: number; end: number },
): void {
  put(list, "scrollTop", placeToShow(list.scrollTop, list.clientHeight, card));
}

/**
 * Brings a column into sight in all that scrolls around it, and where it is
 * taller than what shows it, what one looks for in it. `scrollIntoView` would
 * also move the part of the page one has zoomed into with two fingers, away
 * from what they look at.
 */
export function bringIntoSight(column: Element, part?: Element | null): void {
  for (let one = column.parentElement; one; one = one.parentElement) {
    // The page's own box goes with what it scrolls: its window does not.
    const window = one.parentElement ? one.getBoundingClientRect() : undefined;
    const { scrollPaddingTop } = getComputedStyle(one);
    const clear = Number.parseFloat(scrollPaddingTop) || 0;
    const height = one.clientHeight - clear;
    const whole = column.getBoundingClientRect();
    const down =
      part && whole.height > height ? part.getBoundingClientRect() : whole;
    const top =
      one.scrollTop - (window ? window.top + one.clientTop + clear : 0);
    const left = one.scrollLeft - (window ? window.left + one.clientLeft : 0);
    put(
      one,
      "scrollTop",
      placeToShow(one.scrollTop, height, {
        start: down.top + top,
        end: down.bottom + top,
      }),
    );
    put(
      one,
      "scrollLeft",
      placeToShow(one.scrollLeft, one.clientWidth, {
        start: whole.left + left,
        end: whole.right + left,
      }),
    );
  }
}
