import { useState } from "react";
import { useInOrder } from "../../lib/in-order";
import type { RowItem } from "../../lib/types";
import type { Keep } from "../../lib/undo-stack";
import { whileUnsent } from "../../lib/unsent-changes";
import { useTable } from "../table/table-context";
import type { CarriedCard } from "./carried-cards";

/** What a move wrote in its row; null when it was not taken. */
type Moved = Readonly<Record<string, unknown>> | null;

/** A card on its way, and its row as this move leaves it, taken or not. */
type OnItsWay = CarriedCard & { left: Promise<RowItem> };

/**
 * The cards on their way (`withCarried`). `carry` draws one where it goes
 * while `save` puts it there, and says whether it did: once the rows are read
 * again, or at once when it was refused and its card goes back. Cards sent
 * one after the other are saved in that order: a card is often put beside
 * the one sent before it. Each is a step to undo from when it is sent, which
 * `save` keeps.
 *
 * `save` is given the row as the person knows it, and not as it is read when
 * its turn comes: someone else may have moved it meanwhile. Sent while an undo
 * is still to be done, it goes after it, from where that leaves the row.
 */
export function useCarriedCards(readsEnd: (() => Promise<void>) | undefined): {
  carried: readonly CarriedCard[];
  carry: (
    row: RowItem,
    to: Omit<CarriedCard, "rowId">,
    save: (known: RowItem, keep: Keep) => Promise<Moved>,
  ) => Promise<boolean>;
} {
  const { gesture, rowNow } = useTable();
  const [carried, setCarried] = useState<readonly OnItsWay[]>([]);
  const inOrder = useInOrder();
  function carry(
    row: RowItem,
    to: Omit<CarriedCard, "rowId">,
    save: (known: RowItem, keep: Keep) => Promise<Moved>,
  ): Promise<boolean> {
    // Sent again while on its way: as the move before leaves it.
    const before =
      carried.findLast((one) => one.rowId === row.id)?.left ??
      Promise.resolve(row);
    const moved = gesture((keep, undoing) =>
      inOrder(async () => {
        if (undoing) await whileUnsent(() => undoing);
        const known = (undoing && rowNow(row.id)) ?? (await before);
        return { known, wrote: await save(known, keep) };
      }),
    );
    const card: OnItsWay = {
      ...to,
      rowId: row.id,
      left: moved.then(
        ({ known, wrote }) => ({ ...known, ...wrote }),
        () => before,
      ),
    };
    setCarried((cards) => [...cards, card]);
    return moved
      .then(async ({ wrote }) => {
        if (wrote) await readsEnd?.();
        return wrote !== null;
      })
      .finally(() => {
        setCarried((cards) => cards.filter((one) => one !== card));
      });
  }
  return { carried, carry };
}
