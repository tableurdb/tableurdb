/**
 * What a funnel draws of each step, from the figure of the rows that
 * reached it: how it stands to the step before and to the first, and how
 * long its bar is.
 */

/** A step at least one row reached. */
export type FunnelStep = {
  /** Its place among the steps. */
  place: number;
  value: number;
  /** Per cent of the step before; none for the first, or of nothing. */
  ofBefore: number | null;
  /** Per cent of the first step; none for the first, or of nothing. */
  ofFirst: number | null;
  /** Its bar, and the bar of the step before, per cent of the longest. */
  length: number;
  lengthBefore: number;
};

/** `value` per cent of `whole`, to a tenth; none of nothing, or of a debt. */
function share(value: number, whole: number | undefined): number | null {
  return whole === undefined || whole <= 0
    ? null
    : Math.round((value / whole) * 1000) / 10;
}

/** The steps to draw, and the places of the last ones no row reached. */
export function funnelSteps(figures: ReadonlyArray<number | null>): {
  steps: FunnelStep[];
  unreached: number[];
} {
  const reached = figures.flatMap((value, place) =>
    value === null ? [] : [{ value, place }],
  );
  const longest = Math.max(0, ...reached.map(({ value }) => value));
  const length = (value: number) =>
    longest === 0 ? 0 : (Math.max(0, value) / longest) * 100;
  return {
    steps: reached.map(({ value, place }, index) => {
      const before = reached[index - 1]?.value;
      return {
        place,
        value,
        ofBefore: share(value, before),
        ofFirst: index === 0 ? null : share(value, reached[0]?.value),
        length: length(value),
        lengthBefore: length(before ?? value),
      };
    }),
    unreached: figures.flatMap((value, place) =>
      value === null ? [place] : [],
    ),
  };
}
