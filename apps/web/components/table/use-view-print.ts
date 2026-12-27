import type { LinkedFrom, PageSettings } from "@tableurdb/core";
import { useLingui } from "@lingui/react/macro";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useErrorText } from "../../lib/errors";
import { printAlone } from "../../lib/print-alone";
import { trpc } from "../../lib/trpc";
import type { ViewPrint } from "./view-print";
import { sayAndReport } from "../../lib/act";

/**
 * Prints a view whole (ADR 0153): its rows are read once, as the reader
 * may read them, and the server keeps the print on the change trail; they
 * are drawn under <body>, the browser's print dialog opens on them, and
 * they are let go once it closes.
 */
export function useViewPrint(input: {
  tableId: string;
  viewId: string | undefined;
  /** The view's name as the page shows it when the print is asked. */
  viewName: string | undefined;
  search: string;
  /** What the page holds of the view's settings (`withPageSettings`). */
  settings: PageSettings;
  /** The rows a link names on one row, when the page shows these alone. */
  linkedFrom: LinkedFrom | undefined;
}) {
  const { tableId, viewId, viewName, search, settings, linkedFrom } = input;
  const { t } = useLingui();
  const errorText = useErrorText();
  const [printed, setPrinted] = useState<{
    sheet: ViewPrint;
    viewName: string | undefined;
  } | null>(null);
  // One print at a time: a second click while the first is read asks
  // nothing more, nor writes a second line on the trail.
  const asking = useRef(false);
  useEffect(() => {
    if (!printed) return;
    const done = () => setPrinted(null);
    window.addEventListener("afterprint", done, { once: true });
    printAlone(window, "view");
    return () => window.removeEventListener("afterprint", done);
  }, [printed]);

  async function printView() {
    if (asking.current) return;
    asking.current = true;
    const shown = viewName;
    const asked = {
      tableId,
      viewId,
      search: search || undefined,
      settings,
      linkedFrom,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    };
    const waiting = toast.loading(t`Preparing the print…`);
    try {
      setPrinted({
        sheet: await trpc.rows.print.mutate(asked),
        viewName: shown,
      });
    } catch (cause) {
      sayAndReport(cause, errorText);
    }
    toast.dismiss(waiting);
    asking.current = false;
  }

  return { printed, printView };
}
