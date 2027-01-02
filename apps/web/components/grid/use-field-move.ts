import type { Virtualizer } from "@tanstack/react-virtual";
import { useEffect, useRef } from "react";
import type { CatalogColumn } from "../../lib/types";
import { placeAfterMove } from "../table/column-layout";

/**
 * Moves a field to the place of another. Once the view has it at its new
 * place, the page shows it there.
 */
export function useFieldMove(input: {
  columns: readonly CatalogColumn[];
  frozenCount: number;
  columnVirtualizer: Virtualizer<HTMLDivElement, Element>;
  onReorder: (from: string, to: string) => void;
}): (from: string, to: string) => void {
  const { columns, frozenCount, columnVirtualizer } = input;
  const movedField = useRef<{ name: string; from: number } | null>(null);
  useEffect(() => {
    const moved = movedField.current;
    if (!moved) return;
    const index = columns.findIndex((column) => column.name === moved.name);
    if (index === moved.from) return;
    movedField.current = null;
    if (index < 0) return;
    if (index >= frozenCount) {
      columnVirtualizer.scrollToIndex(index - frozenCount, { align: "auto" });
    }
  }, [columns, frozenCount, columnVirtualizer]);

  return function reorderField(from: string, to: string) {
    const index = columns.findIndex((column) => column.name === from);
    // A drop that changes nothing leaves nothing to follow later.
    movedField.current =
      placeAfterMove(columns, from, to) === index
        ? null
        : { name: from, from: index };
    input.onReorder(from, to);
  };
}
