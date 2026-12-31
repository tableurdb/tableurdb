import { useRef, useState } from "react";
import type { RowItem } from "../../lib/types";
import { whileUnsent } from "../../lib/unsent-changes";
import type { CarriedCard } from "./carried-cards";

/** What a move wrote in its row; null when it was not taken. */
type Moved = Readonly<Record<string, unknown>> | null;

/** A card on its way, and its row as this move leaves it. */
type OnItsWay = CarriedCard & { left: Promise<RowItem> };

/**
 * The cards on their way (`withCarried`). `carry` draws one where it goes
 * while `save` puts it there, and says whether it did: once the rows are read
 * again, or at once when it was refused and its card goes back. Cards sent
 * one after the other are saved in that order: a card is often put beside
 * the one sent before it.
 *
 * `save` is given the row as the person knows it, and not as it is read when
 * its turn comes: someone else may have moved it meanwhile.
 */
export function useCarriedCards(readsEnd: (() => Promise<void>) | undefined): {
  carried: readonly CarriedCard[];
  carry: (
    row: RowItem,
    to: Omit<CarriedCard, "rowId">,
    save: (known: RowItem) => Promise<Moved>,
  ) => Promise<boolean>;
} {
  const [carried, setCarried] = useState<readonly OnItsWay[]>([]);
  const last = useRef<Promise<unknown>>(Promise.resolve());
  function carry(
    row: RowItem,
    to: Omit<CarriedCard, "rowId">,
    save: (known: RowItem) => Promise<Moved>,
  ): Promise<boolean> {
    // Sent again while on its way: as the move before leaves it, taken or not.
    const known =
      carried.findLast((one) => one.rowId === row.id)?.left ??
      Promise.resolve(row);
    const before = last.current;
    // Not sent yet while the one before it is not: a page left would lose it.
    const moved = whileUnsent(() => before).then(async () => save(await known));
    last.current = moved.catch(() => undefined);
    const card: OnItsWay = {
      ...to,
      rowId: row.id,
      left: Promise.all([known, moved.catch(() => null)]).then(
        ([seen, wrote]) => ({ ...seen, ...wrote }),
      ),
    };
    setCarried((cards) => [...cards, card]);
    return moved
      .then(async (wrote) => {
        if (wrote) await readsEnd?.();
        return wrote !== null;
      })
      .finally(() => {
        setCarried((cards) => cards.filter((one) => one !== card));
      });
  }
  return { carried, carry };
}
