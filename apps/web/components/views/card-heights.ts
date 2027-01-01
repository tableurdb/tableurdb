import { useState } from "react";

/** What a card takes before any of a board has been measured, in pixels. */
const CARD = 88;

/** Tells the mean of the heights given one after the other, once all are. */
export function meanOfAll(): (
  heights: readonly number[],
  tell: (mean: number) => void,
) => void {
  let all: number[] = [];
  return (heights, tell) => {
    if (heights.length === 0) return;
    if (all.length === 0)
      queueMicrotask(() => {
        const total = all.reduce((sum, height) => sum + height, 0);
        tell(Math.round(total / all.length));
        all = [];
      });
    all.push(...heights);
  };
}

/** How tall a card not drawn yet is taken to be. */
export type CardHeight = {
  height: number;
  /** Told how tall those drawn are; unset once that is known. */
  learn: ((drawn: readonly number[]) => void) | undefined;
};

/**
 * How tall a card not drawn yet is taken to be on a board: as the first ones
 * drawn are, and the same from then on, or its lanes would move each time
 * another is measured. It is learnt again once its cards show something else.
 */
export function useCardHeight(shows: string): CardHeight {
  const [known, setKnown] = useState({ shows: "", height: CARD });
  // Those of every column drawn together.
  const [together] = useState(meanOfAll);
  return {
    height: known.height,
    learn:
      known.shows === shows
        ? undefined
        : (drawn) => together(drawn, (height) => setKnown({ shows, height })),
  };
}
