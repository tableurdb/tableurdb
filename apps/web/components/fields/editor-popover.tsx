import { AnchoredPopover } from "@tableurdb/ui";
import { type RefObject, useEffect, useEffectEvent, useRef } from "react";
import { useGiveBack } from "../../lib/give-back";
import type { CatalogColumn, RowItem } from "../../lib/types";
import { CellEditor } from "./cell-editor";
import { opensPanel } from "./field-editing";
import { InPopover } from "./in-popover";

/**
 * A field's editor beside what shows its value, where there is no cell for it
 * to fill: a card. Left by a press outside, it keeps what it holds, as a cell
 * does, and stays open on what the field refuses. Gone with its card, it gives
 * back what was being typed.
 */
export function EditorPopover({
  anchor,
  column,
  row,
  onDone,
}: {
  anchor: RefObject<Element | null>;
  column: CatalogColumn;
  row: RowItem;
  onDone: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  // A panel of choices has written each as it was made. Another editor ends as
  // the keyboard leaves it, and is still there where it refused to.
  const chosen = opensPanel(column.fieldType);
  const giveBack = useGiveBack();
  const draft = useRef<(() => string) | null>(null);
  const gone = useEffectEvent(() => giveBack(draft.current?.() ?? ""));
  useEffect(() => () => gone(), []);
  function leave() {
    if (chosen) {
      onDone();
      return;
    }
    const held = document.activeElement;
    if (held instanceof HTMLElement && box.current?.contains(held)) held.blur();
    // There, it takes the keyboard back: Escape lets go of what it refused.
    requestAnimationFrame(() =>
      box.current?.querySelector<HTMLElement>('[role="spinbutton"]')?.focus(),
    );
  }
  return (
    <AnchoredPopover
      anchor={anchor}
      aria-label={column.label}
      onClose={leave}
      className="w-72"
    >
      <InPopover value={true}>
        <div
          ref={box}
          className={chosen ? "flex min-h-0 flex-col" : "relative h-9"}
        >
          <CellEditor
            column={column}
            row={row}
            onDraft={(read) => {
              draft.current = read;
            }}
            onDone={() => {
              draft.current = null;
              onDone();
            }}
          />
        </div>
      </InPopover>
    </AnchoredPopover>
  );
}
