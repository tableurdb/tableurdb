import { useEffect, useState } from "react";

/** What a card takes before any of a board has been measured, in pixels. */
const CARD = 88;

/** How tall the cards of a board are, as those drawn were measured. */
export class CardHeights {
  private readonly heights = new Map<string, number>();
  private total = 0;
  private readonly waiting = new Set<() => void>();

  /** Notes how tall a row's card is. */
  note(rowId: string, height: number): void {
    const first = this.heights.size === 0;
    this.total += height - (this.heights.get(rowId) ?? 0);
    this.heights.set(rowId, height);
    // Told once those drawn with it are measured too.
    if (first) queueMicrotask(() => this.tell());
  }

  /** Their mean height; none before one is measured. */
  mean(): number | undefined {
    const { size } = this.heights;
    return size === 0 ? undefined : Math.round(this.total / size);
  }

  /** Tells once, as soon as the first ones are measured. */
  onceKnown(listener: () => void): () => void {
    this.waiting.add(listener);
    return () => {
      this.waiting.delete(listener);
    };
  }

  private tell(): void {
    const told = [...this.waiting];
    this.waiting.clear();
    for (const listener of told) listener();
  }
}

/**
 * How tall a card not drawn yet is taken to be in a stack: as the board's are
 * when the stack comes to know it, and the same from then on, or the lanes
 * under it would move each time another card is measured.
 */
export function useCardEstimate(heights: CardHeights): number {
  const [known, setKnown] = useState(() => heights.mean());
  useEffect(() => {
    if (known !== undefined) return;
    const learn = () => setKnown(heights.mean());
    // Measured as this one was drawn, they are known already.
    if (heights.mean() === undefined) return heights.onceKnown(learn);
    learn();
  }, [heights, known]);
  return known ?? CARD;
}
