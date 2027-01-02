import { useLingui } from "@lingui/react/macro";
import { useEffect, useState } from "react";
import { type GridSelection, useSelectionState } from "./selection";

/** How long rows may be on their way from one page to another, in ms. */
const SETTLED_MS = 1000;

/**
 * Tells a screen reader that the frame, or the range, which others see go,
 * is gone with a row or a field: nobody pressed a key.
 */
export function SelectionLost({ selection }: { selection: GridSelection }) {
  const { t } = useLingui();
  const { lost, editing } = useSelectionState(selection);
  const [settled, setSettled] = useState<typeof lost>(null);
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(lost), SETTLED_MS);
    return () => window.clearTimeout(timer);
  }, [lost]);
  const said = editing === null && settled === lost ? lost : null;
  return (
    <p role="status" className="sr-only">
      {said?.what === "cell"
        ? t`The row or the field selected is no longer shown: no cell is selected.`
        : said?.what === "range"
          ? t`Rows or fields moved within the selection: one cell is left selected.`
          : null}
    </p>
  );
}
